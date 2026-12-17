import { randomUUID } from 'node:crypto';
import type { InStatement } from '@libsql/client';
import { homeStatement, homeWriteError } from './space-channels.ts';
import type { RunOn } from '../core/types.ts';
import { announce } from '../core/changes.ts';
import { SPACE_TODO_STATUSES, type SpaceTodo, type SpaceTodoStatus, type TodoAttachment } from '../core/space-todos.ts';
import { appDb } from './client.ts';

type Row = Record<string, unknown>;

/** Counts only threads that still exist; `open_threads` those of them not resolved. */
const SELECT = `SELECT t.*,
	(SELECT COUNT(*) FROM space_todo_threads l INNER JOIN sessions s ON s.id = l.session_id WHERE l.todo_id = t.id) AS threads,
	(SELECT COUNT(*) FROM space_todo_threads l INNER JOIN sessions s ON s.id = l.session_id WHERE l.todo_id = t.id AND s.resolved_at IS NULL) AS open_threads
	FROM space_todos t`;

function attachmentsOf(json: unknown): TodoAttachment[] {
	try {
		const list: unknown = JSON.parse(String(json ?? '[]'));
		if (!Array.isArray(list)) return [];
		return list.flatMap((item: Record<string, unknown>) =>
			item && typeof item.path === 'string' && typeof item.name === 'string' ? [{ name: item.name, path: item.path, kind: String(item.kind ?? ''), size: Number(item.size ?? 0) }] : [],
		);
	} catch {
		return [];
	}
}

function reposOf(json: unknown): string[] {
	try {
		const list: unknown = JSON.parse(String(json ?? '[]'));
		return Array.isArray(list) ? list.filter((item): item is string => typeof item === 'string') : [];
	} catch {
		return [];
	}
}

function toTodo(row: Row): SpaceTodo {
	const status = String(row.status);
	const assignee = row.assignee == null ? null : String(row.assignee);
	return {
		id: String(row.id),
		spaceId: String(row.space_id),
		title: String(row.title),
		description: String(row.description ?? ''),
		attachments: attachmentsOf(row.attachments_json),
		threadModel: row.thread_model_json == null ? null : JSON.parse(String(row.thread_model_json)),
		repos: reposOf(row.repos_json),
		runOn: row.run_on === 'host' ? 'host' : 'sandbox',
		status: (SPACE_TODO_STATUSES as readonly string[]).includes(status) ? (status as SpaceTodoStatus) : 'open',
		assignee: assignee === 'coordinator' || assignee === 'thread' ? assignee : null,
		createdBy: row.created_by === 'coordinator' ? 'coordinator' : 'user',
		threads: Number(row.threads ?? 0),
		createdAt: String(row.created_at),
		updatedAt: String(row.updated_at),
		completedAt: row.completed_at == null ? null : String(row.completed_at),
	};
}

/**
 * A to-do's state follows its threads, read here rather than hooked into every way a thread resolves, reopens or is
 * deleted: one in progress is done once every linked thread is resolved, and back to open when its threads are all gone.
 * A coordinator's to-do with no thread yet stays with it.
 */
function settled(row: Row): Partial<SpaceTodo> | null {
	if (row.status !== 'in_progress') return null;
	const threads = Number(row.threads ?? 0);
	if (threads > 0 && Number(row.open_threads ?? 0) === 0) return { status: 'done', completedAt: new Date().toISOString() };
	if (threads === 0 && row.assignee === 'thread') return { status: 'open', assignee: null };
	// Claimed for threads that never came: a start cut off by a restart.
	if (threads === 0 && row.assignee == null && Date.now() - Date.parse(String(row.updated_at)) > CLAIM_MS) return { status: 'open' };
	return null;
}

/** Longer than any start of a to-do's threads takes. */
const CLAIM_MS = 10 * 60_000;

/**
 * Open to in progress in one write, so two presses (or two tabs) never both start it. Claimed for threads, it has no
 * assignee until its first thread links, so a list read meanwhile does not set it back to open.
 */
export async function claimSpaceTodo(id: string, assignee: 'coordinator' | null): Promise<boolean> {
	const db = await appDb();
	const result = await db.execute({
		sql: "UPDATE space_todos SET status = 'in_progress', assignee = ?, completed_at = NULL, updated_at = ? WHERE id = ? AND status = 'open'",
		args: [assignee, new Date().toISOString(), id],
	});
	return result.rowsAffected > 0;
}

export async function listSpaceTodos(spaceId: string): Promise<SpaceTodo[]> {
	const db = await appDb();
	const result = await db.execute({ sql: `${SELECT} WHERE t.space_id = ? ORDER BY t.created_at ASC`, args: [spaceId] });
	const todos: SpaceTodo[] = [];
	for (const row of result.rows as Row[]) {
		const change = settled(row);
		todos.push(change ? ((await updateSpaceTodo(String(row.id), change, { quiet: true })) ?? toTodo(row)) : toTodo(row));
	}
	return todos;
}

export async function getSpaceTodo(id: string): Promise<SpaceTodo | null> {
	const db = await appDb();
	const result = await db.execute({ sql: `${SELECT} WHERE t.id = ?`, args: [id] });
	const row = result.rows[0] as Row | undefined;
	return row ? toTodo(row) : null;
}

const modelJson = (choice: SpaceTodo['threadModel'] | undefined) => choice ? JSON.stringify(choice) : null;

export async function insertSpaceTodo(input: { spaceId: string; title: string; description: string; attachments?: TodoAttachment[]; threadModel?: SpaceTodo['threadModel']; repos?: string[]; runOn?: RunOn; createdBy: SpaceTodo['createdBy']; channelId?: string | null }): Promise<SpaceTodo> {
	const db = await appDb();
	const id = `todo_${randomUUID()}`;
	const now = new Date().toISOString();
	const insert: InStatement = {
		sql: 'INSERT INTO space_todos (id, space_id, title, description, attachments_json, thread_model_json, repos_json, run_on, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
		args: [id, input.spaceId, input.title, input.description, JSON.stringify(input.attachments ?? []), modelJson(input.threadModel), JSON.stringify(input.repos ?? []), input.runOn === 'host' ? 'host' : null, input.createdBy, now, now],
	};
	if (input.channelId) {
		await db.batch([insert, homeStatement('todo', input.spaceId, id, input.channelId, now)], 'write').catch(homeWriteError);
		announce({ kind: 'space', id: input.spaceId, what: 'channels' });
	} else await db.execute(insert);
	announce({ kind: 'space', id: input.spaceId, what: 'todos' });
	return (await getSpaceTodo(id))!;
}

const COLUMNS = { title: 'title', description: 'description', attachments: 'attachments_json', threadModel: 'thread_model_json', repos: 'repos_json', runOn: 'run_on', status: 'status', assignee: 'assignee', completedAt: 'completed_at' } as const;

export type SpaceTodoUpdate = Partial<Pick<SpaceTodo, keyof typeof COLUMNS>>;

/** `quiet` while a read settles it: the read already returns the new state. */
export async function updateSpaceTodo(id: string, update: SpaceTodoUpdate, { quiet = false, home, revokeGrants }: { quiet?: boolean; home?: { spaceId: string; channelId: string | null }; revokeGrants?: boolean } = {}): Promise<SpaceTodo | null> {
	const entries = Object.entries(COLUMNS).filter(([key]) => key in update);
	const db = await appDb();
	const now = new Date().toISOString();
	const fields: InStatement = {
		sql: `UPDATE space_todos SET ${entries.map(([, column]) => `${column} = ?, `).join('')}updated_at = ? WHERE id = ?`,
		args: [...entries.map(([key]) => {
			if (key === 'attachments') return JSON.stringify(update.attachments ?? []);
			if (key === 'threadModel') return modelJson(update.threadModel);
			if (key === 'repos') return JSON.stringify(update.repos ?? []);
			if (key === 'runOn') return update.runOn === 'host' ? 'host' : null;
			return update[key as Exclude<keyof SpaceTodoUpdate, 'attachments' | 'threadModel' | 'repos' | 'runOn'>] ?? null;
		}), now, id],
	};
	const statements: InStatement[] = [fields];
	if (home) statements.push(homeStatement('todo', home.spaceId, id, home.channelId, now));
	if (revokeGrants) statements.push({ sql: 'UPDATE space_todo_handoffs SET revoked_at = ? WHERE todo_id = ? AND revoked_at IS NULL', args: [now, id] });
	if (statements.length === 1) await db.execute(fields);
	else await db.batch(statements, 'write').catch(homeWriteError);
	if (home) announce({ kind: 'space', id: home.spaceId, what: 'channels' });
	const todo = await getSpaceTodo(id);
	if (todo && !quiet) announce({ kind: 'space', id: todo.spaceId, what: 'todos' });
	return todo;
}

export async function deleteSpaceTodoRecord(todo: SpaceTodo): Promise<void> {
	const db = await appDb();
	await db.batch(
		[
			{ sql: 'DELETE FROM space_todo_handoffs WHERE todo_id = ?', args: [todo.id] },
			{ sql: 'DELETE FROM space_todo_threads WHERE todo_id = ?', args: [todo.id] },
			{ sql: 'DELETE FROM space_todo_channels WHERE todo_id = ?', args: [todo.id] },
			{ sql: 'DELETE FROM space_todos WHERE id = ?', args: [todo.id] },
		],
		'write',
	);
	announce({ kind: 'space', id: todo.spaceId, what: 'todos' });
}

export async function listSpaceTodoLinks(spaceId: string): Promise<Map<string, string[]>> {
	const db = await appDb();
	const { rows } = await db.execute({
		sql: `SELECT l.todo_id, l.session_id FROM space_todo_threads l
			JOIN space_todos t ON t.id = l.todo_id JOIN sessions s ON s.id = l.session_id
			WHERE t.space_id = ?`,
		args: [spaceId],
	});
	const links = new Map<string, string[]>();
	for (const row of rows) {
		const id = String(row.todo_id);
		const threads = links.get(id) ?? [];
		threads.push(String(row.session_id));
		links.set(id, threads);
	}
	return links;
}

/** The to-do a thread was started or messaged for, the earliest if several. */
export async function todoIdOfThread(sessionId: string): Promise<string | null> {
	const db = await appDb();
	const result = await db.execute({ sql: 'SELECT todo_id FROM space_todo_threads WHERE session_id = ? ORDER BY linked_at LIMIT 1', args: [sessionId] });
	return result.rows[0] ? String(result.rows[0].todo_id) : null;
}

export async function linkTodoThreadRecord(todoId: string, sessionId: string): Promise<void> {
	const db = await appDb();
	await db.execute({ sql: 'INSERT OR IGNORE INTO space_todo_threads (todo_id, session_id, linked_at) VALUES (?, ?, ?)', args: [todoId, sessionId, new Date().toISOString()] });
}

/** One-time server-issued authorization for a board handoff to the coordinator. */
export async function insertTodoHandoffGrant(input: { id: string; spaceId: string; todoId: string; runOn: RunOn; bodyHash: string }): Promise<void> {
	const db = await appDb();
	await db.execute({
		sql: 'INSERT INTO space_todo_handoffs (id, space_id, todo_id, run_on, body_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)',
		args: [input.id, input.spaceId, input.todoId, input.runOn, input.bodyHash, new Date().toISOString()],
	});
}

/** Atomically claims a pending board handoff grant matching this space, to-do and exact delivered body. */
export async function claimTodoHandoffGrant(spaceId: string, todoId: string, bodyHash: string): Promise<{ id: string; todoId: string; runOn: RunOn } | null> {
	const db = await appDb();
	const found = await db.execute({
		sql: 'SELECT id, todo_id, run_on FROM space_todo_handoffs WHERE space_id = ? AND todo_id = ? AND body_hash = ? AND claimed_at IS NULL AND revoked_at IS NULL ORDER BY created_at DESC LIMIT 1',
		args: [spaceId, todoId, bodyHash],
	});
	const row = found.rows[0] as Row | undefined;
	if (!row) return null;
	const id = String(row.id);
	const updated = await db.execute({
		sql: 'UPDATE space_todo_handoffs SET claimed_at = ? WHERE id = ? AND claimed_at IS NULL AND revoked_at IS NULL',
		args: [new Date().toISOString(), id],
	});
	if (!updated.rowsAffected) return null;
	return { id, todoId: String(row.todo_id), runOn: row.run_on === 'host' ? 'host' : 'sandbox' };
}

export async function hasValidTodoHostGrant(spaceId: string, todoId: string, grantId: string): Promise<boolean> {
	const db = await appDb();
	const result = await db.execute({
		sql: "SELECT 1 FROM space_todo_handoffs WHERE id = ? AND space_id = ? AND todo_id = ? AND run_on = 'host' AND claimed_at IS NOT NULL AND revoked_at IS NULL LIMIT 1",
		args: [grantId, spaceId, todoId],
	});
	return result.rows.length > 0;
}

export async function revokeHandoffGrantsByIds(grantIds: string[]): Promise<void> {
	if (!grantIds.length) return;
	const db = await appDb();
	const now = new Date().toISOString();
	await db.batch(
		grantIds.map((id) => ({ sql: 'UPDATE space_todo_handoffs SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL', args: [now, id] })),
		'write',
	);
}

/** Revokes grants already claimed by earlier replies in this project without touching pending handoffs not yet delivered. */
/**
 * Only the grants one coordinator could hold: a channel's, for its channel's to-dos; the project's, for the rest (a to-do
 * in no channel, or in an archived one). Coordinators of one project run at once, so one never revokes another's.
 */
export async function revokeSpaceClaimedHandoffGrants(spaceId: string, channelId: string | null = null): Promise<void> {
	const db = await appDb();
	const scope = channelId
		? { sql: 'todo_id IN (SELECT todo_id FROM space_todo_channels WHERE channel_id = ? AND space_id = ?)', args: [channelId, spaceId] }
		: {
				sql: `todo_id NOT IN (SELECT h.todo_id FROM space_todo_channels h INNER JOIN space_channels c ON c.id = h.channel_id AND c.space_id = h.space_id
					WHERE h.space_id = ? AND c.archived_at IS NULL)`,
				args: [spaceId],
			};
	await db.execute({
		sql: `UPDATE space_todo_handoffs SET revoked_at = ? WHERE space_id = ? AND claimed_at IS NOT NULL AND revoked_at IS NULL AND ${scope.sql}`,
		args: [new Date().toISOString(), spaceId, ...scope.args],
	});
}
