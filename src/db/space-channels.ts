import { randomUUID } from 'node:crypto';
import type { InStatement } from '@libsql/client';
import { ConflictError } from '../core/errors.ts';
import { announce } from '../core/changes.ts';
import type { Reasoning } from '../core/ports.ts';
import type { Channel, ChannelGroup, ChannelSettings, SpaceChannels } from '../core/space-channels.ts';
import { appDb } from './client.ts';

type Row = Record<string, unknown>;

const toGroup = (row: Row): ChannelGroup => ({ id: String(row.id), spaceId: String(row.space_id), name: String(row.name), position: Number(row.position) });

const toChannel = (row: Row): Channel => ({
	id: String(row.id),
	spaceId: String(row.space_id),
	groupId: row.group_id == null ? null : String(row.group_id),
	name: String(row.name),
	description: String(row.description ?? ''),
	position: Number(row.position),
	archivedAt: row.archived_at == null ? null : String(row.archived_at),
	instructions: String(row.instructions ?? ''),
	memory: String(row.memory ?? ''),
	coordinatorModel: row.coordinator_model == null ? null : String(row.coordinator_model),
	coordinatorReasoning: row.coordinator_reasoning == null ? null : (String(row.coordinator_reasoning) as Reasoning),
	autonomy: row.autonomy === 'start' || row.autonomy === 'propose' ? row.autonomy : null,
	maxParallel: row.max_parallel == null ? null : Number(row.max_parallel),
});

const SETTING_COLUMNS = {
	instructions: 'instructions',
	memory: 'memory',
	coordinatorModel: 'coordinator_model',
	coordinatorReasoning: 'coordinator_reasoning',
	autonomy: 'autonomy',
	maxParallel: 'max_parallel',
} as const satisfies Record<keyof ChannelSettings, string>;

const changed = (spaceId: string) => announce({ kind: 'space', id: spaceId, what: 'channels' });

/**
 * Homes count only for a thread still in this project and a to-do still in it, in a channel still in it: a thread moved
 * to another project or deleted, or a channel removed, leaves its row behind without placing anything.
 */
export async function readSpaceChannels(spaceId: string): Promise<SpaceChannels> {
	const db = await appDb();
	const [groups, channels, threads, todos] = await Promise.all([
		db.execute({ sql: 'SELECT * FROM space_channel_groups WHERE space_id = ? ORDER BY position, created_at', args: [spaceId] }),
		db.execute({ sql: 'SELECT * FROM space_channels WHERE space_id = ? ORDER BY position, created_at', args: [spaceId] }),
		db.execute({
			sql: `SELECT h.session_id AS id, h.channel_id FROM space_thread_channels h
				INNER JOIN sessions s ON s.id = h.session_id AND s.space_id = h.space_id
				INNER JOIN space_channels c ON c.id = h.channel_id AND c.space_id = h.space_id
				WHERE h.space_id = ?`,
			args: [spaceId],
		}),
		db.execute({
			sql: `SELECT h.todo_id AS id, h.channel_id FROM space_todo_channels h
				INNER JOIN space_todos t ON t.id = h.todo_id AND t.space_id = h.space_id
				INNER JOIN space_channels c ON c.id = h.channel_id AND c.space_id = h.space_id
				WHERE h.space_id = ?`,
			args: [spaceId],
		}),
	]);
	const homes = (rows: Row[]) => Object.fromEntries(rows.map((row) => [String(row.id), String(row.channel_id)]));
	return {
		groups: (groups.rows as Row[]).map(toGroup),
		channels: (channels.rows as Row[]).map(toChannel),
		threads: homes(threads.rows as Row[]),
		todos: homes(todos.rows as Row[]),
	};
}

export async function getChannelGroup(id: string): Promise<ChannelGroup | null> {
	const db = await appDb();
	const row = (await db.execute({ sql: 'SELECT * FROM space_channel_groups WHERE id = ?', args: [id] })).rows[0] as Row | undefined;
	return row ? toGroup(row) : null;
}

export async function getChannel(id: string): Promise<Channel | null> {
	const db = await appDb();
	const row = (await db.execute({ sql: 'SELECT * FROM space_channels WHERE id = ?', args: [id] })).rows[0] as Row | undefined;
	return row ? toChannel(row) : null;
}

export async function insertChannelGroup(spaceId: string, name: string, position: number): Promise<string> {
	const db = await appDb();
	const id = `grp_${randomUUID()}`;
	await db.execute({ sql: 'INSERT INTO space_channel_groups (id, space_id, name, position, created_at) VALUES (?, ?, ?, ?, ?)', args: [id, spaceId, name, position, new Date().toISOString()] });
	changed(spaceId);
	return id;
}

export async function insertChannel(input: { spaceId: string; groupId: string | null; name: string; description: string; position: number }): Promise<string> {
	const db = await appDb();
	const id = `ch_${randomUUID()}`;
	const now = new Date().toISOString();
	await db.execute({
		sql: 'INSERT INTO space_channels (id, space_id, group_id, name, name_key, description, position, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
		args: [id, input.spaceId, input.groupId, input.name, input.name.toLowerCase(), input.description, input.position, now, now],
	}).catch((error: unknown) => channelWriteError(error, input.name));
	changed(input.spaceId);
	return id;
}

export async function updateChannelGroupName(group: ChannelGroup, name: string): Promise<void> {
	const db = await appDb();
	await db.execute({ sql: 'UPDATE space_channel_groups SET name = ? WHERE id = ?', args: [name, group.id] });
	changed(group.spaceId);
}

function channelWriteError(error: unknown, name: string): never {
	if (error instanceof Error && error.message.includes('UNIQUE constraint failed: space_channels.space_id, space_channels.name_key')) {
		throw new ConflictError(`There is already a #${name} in this project`);
	}
	throw error;
}

export async function updateChannelFields(channel: Channel, fields: { name?: string; description?: string; archivedAt?: string | null } & Partial<ChannelSettings>): Promise<void> {
	const sets: string[] = [];
	const args: Array<string | number | null> = [];
	for (const [key, column] of Object.entries(SETTING_COLUMNS)) {
		const value = fields[key as keyof ChannelSettings];
		if (value !== undefined) (sets.push(`${column} = ?`), args.push(value));
	}
	if (fields.name !== undefined) {
		sets.push('name = ?', 'name_key = ?');
		args.push(fields.name, fields.name.toLowerCase());
	}
	if (fields.description !== undefined) (sets.push('description = ?'), args.push(fields.description));
	if (fields.archivedAt !== undefined) (sets.push('archived_at = ?'), args.push(fields.archivedAt));
	if (!sets.length) return;
	const db = await appDb();
	await db.execute({ sql: `UPDATE space_channels SET ${sets.join(', ')}, updated_at = ? WHERE id = ?`, args: [...args, new Date().toISOString(), channel.id] }).catch((error: unknown) => channelWriteError(error, fields.name ?? channel.name));
	changed(channel.spaceId);
}

/** Writes the whole order at once: each group's position, and each channel's group and position. */
export async function writeChannelOrder(spaceId: string, groups: string[], channels: Array<{ id: string; groupId: string | null }>): Promise<void> {
	const db = await appDb();
	const now = new Date().toISOString();
	await db.batch(
		[
			...groups.map((id, position) => ({ sql: 'UPDATE space_channel_groups SET position = ? WHERE id = ? AND space_id = ?', args: [position, id, spaceId] })),
			...channels.map((channel, position) => ({
				sql: 'UPDATE space_channels SET group_id = ?, position = ?, updated_at = ? WHERE id = ? AND space_id = ?',
				args: [channel.groupId, position, now, channel.id, spaceId],
			})),
		],
		'write',
	);
	changed(spaceId);
}

/** Its channels stay, ungrouped. */
export async function deleteChannelGroupRecord(group: ChannelGroup): Promise<void> {
	const db = await appDb();
	await db.batch(
		[
			{ sql: 'UPDATE space_channels SET group_id = NULL WHERE group_id = ? AND space_id = ?', args: [group.id, group.spaceId] },
			{ sql: 'DELETE FROM space_channel_groups WHERE id = ?', args: [group.id] },
		],
		'write',
	);
	changed(group.spaceId);
}

/** Its work goes back to Unassigned; the threads and to-dos themselves are untouched. */
export async function deleteChannelRecord(channel: Channel): Promise<void> {
	const db = await appDb();
	await db.batch(
		[
			{ sql: 'DELETE FROM space_thread_channels WHERE channel_id = ?', args: [channel.id] },
			{ sql: 'DELETE FROM space_todo_channels WHERE channel_id = ?', args: [channel.id] },
			{ sql: 'DELETE FROM space_channels WHERE id = ?', args: [channel.id] },
		],
		'write',
	);
	changed(channel.spaceId);
}

export function homeStatement(kind: 'thread' | 'todo', spaceId: string, id: string, channelId: string | null, now: string): InStatement {
	const table = kind === 'thread' ? 'space_thread_channels' : 'space_todo_channels';
	const key = kind === 'thread' ? 'session_id' : 'todo_id';
	if (channelId === null) return { sql: `DELETE FROM ${table} WHERE ${key} = ? AND space_id = ?`, args: [id, spaceId] };
	// If the channel disappears or is archived after validation, NOT NULL aborts the whole write batch.
	return {
		sql: `INSERT OR REPLACE INTO ${table} (${key}, space_id, channel_id, assigned_at)
			SELECT id, space_id, (SELECT id FROM space_channels WHERE id = ? AND space_id = ? AND archived_at IS NULL), ?
			FROM ${kind === 'thread' ? 'sessions' : 'space_todos'} WHERE id = ? AND space_id = ?`,
		args: [channelId, spaceId, now, id, spaceId],
	};
}

export function homeWriteError(error: unknown): never {
	if (error instanceof Error && /NOT NULL constraint failed: space_(thread|todo)_channels\.channel_id/.test(error.message)) throw new ConflictError('The channel was archived or removed');
	throw error;
}

/** One home each: a channel replaces the one before; null clears it, to Unassigned. */
export async function writeHomes(spaceId: string, channelId: string | null, work: { threads: string[]; todos: string[] }, { quiet = false } = {}): Promise<void> {
	if (!work.threads.length && !work.todos.length) return;
	const db = await appDb();
	const now = new Date().toISOString();
	await db.batch(
		[
			...work.threads.map((id) => homeStatement('thread', spaceId, id, channelId, now)),
			...work.todos.map((id) => homeStatement('todo', spaceId, id, channelId, now)),
		],
		'write',
	).catch(homeWriteError);
	if (!quiet) changed(spaceId);
}

export async function appendChannelMemory(channel: Channel, line: string, maxLength: number): Promise<boolean> {
	const db = await appDb();
	const result = await db.execute({
		sql: `UPDATE space_channels SET memory = CASE WHEN memory = '' THEN ? ELSE memory || char(10) || ? END
			WHERE id = ? AND length(memory) + length(?) + 1 <= ?`,
		args: [line, line, channel.id, line, maxLength],
	});
	if (result.rowsAffected === 1) changed(channel.spaceId);
	return result.rowsAffected === 1;
}

/** The channel a thread lives in, while both are still in the same project. */
export async function threadChannel(sessionId: string): Promise<Channel | null> {
	const db = await appDb();
	const row = (
		await db.execute({
			sql: `SELECT c.* FROM space_thread_channels h
				INNER JOIN sessions s ON s.id = h.session_id AND s.space_id = h.space_id
				INNER JOIN space_channels c ON c.id = h.channel_id AND c.space_id = h.space_id
				WHERE h.session_id = ?`,
			args: [sessionId],
		})
	).rows[0] as Row | undefined;
	return row ? toChannel(row) : null;
}

export async function listAllChannels(): Promise<Channel[]> {
	const db = await appDb();
	return ((await db.execute('SELECT * FROM space_channels')).rows as Row[]).map(toChannel);
}

export async function todoHome(todoId: string): Promise<string | null> {
	const db = await appDb();
	const row = (await db.execute({ sql: 'SELECT channel_id FROM space_todo_channels WHERE todo_id = ?', args: [todoId] })).rows[0] as Row | undefined;
	return row ? String(row.channel_id) : null;
}
