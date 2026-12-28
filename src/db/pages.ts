import { randomBytes } from 'node:crypto';
import { appDb } from './client.ts';

/** Its own value (`window.anton.setState`), its form fields' values when it keeps none, and its localStorage. */
export type PageState = { state: unknown; fields: Record<string, string | boolean>; storage: Record<string, string>; version: number };

export type PageRow = {
	sessionId: string;
	path: string;
	title: string;
	updatedAt: string;
	slug: string | null;
	revision: number;
	pinned: boolean;
	toolsJson: string | null;
};

const EMPTY = { state: null, fields: {}, storage: {} };

export function makeSlug(seed: string): string {
	const cleaned = seed
		.replace(/^.*\//, '')
		.replace(/\.html?$/i, '')
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '')
		.slice(0, 56);
	return cleaned || 'app';
}

function rowToPage(row: Record<string, unknown>): PageRow {
	return {
		sessionId: String(row.session_id),
		path: String(row.path),
		title: String(row.title),
		updatedAt: String(row.updated_at),
		slug: row.slug ? String(row.slug) : null,
		revision: Number(row.revision ?? 0),
		pinned: Boolean(Number(row.pinned ?? 0)),
		toolsJson: row.tools_json ? String(row.tools_json) : null,
	};
}

async function allocateUniqueSlug(db: Awaited<ReturnType<typeof appDb>>, base: string): Promise<string> {
	const root = makeSlug(base);
	for (let attempt = 0; attempt < 8; attempt++) {
		const candidate = attempt === 0 ? root : `${root.slice(0, 49)}-${randomBytes(3).toString('hex')}`;
		const existing = await db.execute({ sql: 'SELECT 1 FROM pages WHERE slug = ?', args: [candidate] });
		if (!existing.rows.length) return candidate;
	}
	return `${root.slice(0, 47)}-${randomBytes(4).toString('hex')}`;
}

export async function getPageState(sessionId: string, path: string): Promise<PageState> {
	const db = await appDb();
	const result = await db.execute({ sql: 'SELECT state_json, version FROM pages WHERE session_id = ? AND path = ?', args: [sessionId, path] });
	const row = result.rows[0];
	if (!row) return { ...EMPTY, version: 0 };
	const saved = row.state_json ? (JSON.parse(String(row.state_json)) as Omit<PageState, 'version'>) : EMPTY;
	return { state: saved.state ?? null, fields: saved.fields ?? {}, storage: saved.storage ?? {}, version: Number(row.version) };
}

export async function getPageTitle(sessionId: string, path: string): Promise<string | null> {
	const db = await appDb();
	const result = await db.execute({ sql: 'SELECT title FROM pages WHERE session_id = ? AND path = ?', args: [sessionId, path] });
	return result.rows[0] ? String(result.rows[0].title) : null;
}

/** Saving it again under the same path keeps its state and slug. Returns how many times it has been saved. */
export async function notePage(sessionId: string, path: string, title: string): Promise<number> {
	const db = await appDb();
	const now = new Date().toISOString();
	const existing = await db.execute({ sql: 'SELECT slug FROM pages WHERE session_id = ? AND path = ?', args: [sessionId, path] });
	const slug = existing.rows[0]?.slug ? String(existing.rows[0].slug) : await allocateUniqueSlug(db, path);
	const result = await db.execute({
		sql: `INSERT INTO pages (session_id, path, title, revision, slug, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?, ?)
			ON CONFLICT(session_id, path) DO UPDATE SET title = excluded.title, revision = pages.revision + 1, slug = COALESCE(pages.slug, excluded.slug), updated_at = excluded.updated_at
			RETURNING revision`,
		args: [sessionId, path, title, slug, now, now],
	});
	return Number(result.rows[0]?.revision ?? 1);
}

export async function putPageState(
	sessionId: string,
	path: string,
	change: { state?: unknown; fields?: Record<string, string | boolean>; storage?: Record<string, string> },
	title: string,
): Promise<number> {
	const db = await appDb();
	const tx = await db.transaction('write');
	try {
		const current = await tx.execute({ sql: 'SELECT state_json FROM pages WHERE session_id = ? AND path = ?', args: [sessionId, path] });
		const saved = current.rows[0]?.state_json ? (JSON.parse(String(current.rows[0].state_json)) as Omit<PageState, 'version'>) : EMPTY;
		const next = { state: change.state === undefined ? (saved.state ?? null) : change.state, fields: change.fields ?? saved.fields ?? {}, storage: change.storage ?? saved.storage ?? {} };
		const now = new Date().toISOString();
		const result = await tx.execute({
			sql: `INSERT INTO pages (session_id, path, title, state_json, version, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?)
				ON CONFLICT(session_id, path) DO UPDATE SET state_json = excluded.state_json, version = pages.version + 1, updated_at = excluded.updated_at
				RETURNING version`,
			args: [sessionId, path, title, JSON.stringify(next), now, now],
		});
		await tx.commit();
		return Number(result.rows[0]?.version ?? 1);
	} finally {
		tx.close();
	}
}

export async function deletePage(sessionId: string, path: string): Promise<void> {
	const db = await appDb();
	await db.execute({ sql: 'DELETE FROM pages WHERE session_id = ? AND path = ?', args: [sessionId, path] });
}

export async function getPageBySlug(slug: string): Promise<PageRow | null> {
	const db = await appDb();
	const result = await db.execute({
		sql: 'SELECT session_id, path, title, updated_at, slug, revision, pinned, tools_json FROM pages WHERE slug = ?',
		args: [slug],
	});
	return result.rows[0] ? rowToPage(result.rows[0] as Record<string, unknown>) : null;
}

export async function getPageByKey(sessionId: string, path: string): Promise<PageRow | null> {
	const db = await appDb();
	const result = await db.execute({
		sql: 'SELECT session_id, path, title, updated_at, slug, revision, pinned, tools_json FROM pages WHERE session_id = ? AND path = ?',
		args: [sessionId, path],
	});
	return result.rows[0] ? rowToPage(result.rows[0] as Record<string, unknown>) : null;
}

/** Ensures a Library HTML output has a `pages` row and a unique `slug` without bumping its revision. */
export async function ensurePageRow(sessionId: string, path: string, title: string): Promise<PageRow> {
	const existing = await getPageByKey(sessionId, path);
	if (existing?.slug) return existing;
	const db = await appDb();
	const slug = await allocateUniqueSlug(db, path);
	const now = new Date().toISOString();
	await db.execute({
		sql: `INSERT INTO pages (session_id, path, title, revision, slug, created_at, updated_at) VALUES (?, ?, ?, 0, ?, ?, ?)
			ON CONFLICT(session_id, path) DO UPDATE SET slug = COALESCE(pages.slug, excluded.slug)`,
		args: [sessionId, path, title, slug, now, now],
	});
	return (await getPageByKey(sessionId, path))!;
}

export async function updatePageMeta(slug: string, patch: { title?: string; pinned?: boolean }): Promise<PageRow | null> {
	const current = await getPageBySlug(slug);
	if (!current) return null;
	const db = await appDb();
	const nextTitle = patch.title !== undefined ? patch.title : current.title;
	const nextPinned = patch.pinned !== undefined ? (patch.pinned ? 1 : 0) : (current.pinned ? 1 : 0);
	await db.execute({
		sql: 'UPDATE pages SET title = ?, pinned = ?, updated_at = ? WHERE slug = ?',
		args: [nextTitle, nextPinned, new Date().toISOString(), slug],
	});
	return getPageBySlug(slug);
}

export async function updatePageTools(slug: string, toolsJson: string): Promise<void> {
	const db = await appDb();
	await db.execute({ sql: 'UPDATE pages SET tools_json = ? WHERE slug = ?', args: [toolsJson, slug] });
}

export async function listPages(): Promise<PageRow[]> {
	const db = await appDb();
	const result = await db.execute('SELECT session_id, path, title, updated_at, slug, revision, pinned, tools_json FROM pages');
	return result.rows.map((row) => rowToPage(row as Record<string, unknown>));
}

/* Each task's Library as last listed, so the Artifacts page reads one table rather than every task's storage. */

export type IndexedOutput = { path: string; size: number; mtimeMs: number };

export async function readOutputIndex(): Promise<Map<string, IndexedOutput[]>> {
	const db = await appDb();
	const result = await db.execute('SELECT session_id, outputs_json FROM output_index');
	return new Map(result.rows.map((row) => [String(row.session_id), JSON.parse(String(row.outputs_json)) as IndexedOutput[]]));
}

export async function readOutputIndexFor(sessionIds: string[]): Promise<Map<string, IndexedOutput[]>> {
	if (!sessionIds.length) return new Map();
	const db = await appDb();
	const result = await db.execute({
		sql: `SELECT session_id, outputs_json FROM output_index WHERE session_id IN (${sessionIds.map(() => '?').join(', ')})`,
		args: sessionIds,
	});
	return new Map(result.rows.map((row) => [String(row.session_id), JSON.parse(String(row.outputs_json)) as IndexedOutput[]]));
}

/** Bumped each time a task's Library changes, so a listing read before the change never lands after it. */
const generations = new Map<string, number>();

export const outputIndexGeneration = (sessionId: string) => generations.get(sessionId) ?? 0;

export async function writeOutputIndex(sessionId: string, outputs: IndexedOutput[], generation: number): Promise<void> {
	if (outputIndexGeneration(sessionId) !== generation) return;
	const db = await appDb();
	await db.execute({
		sql: `INSERT INTO output_index (session_id, outputs_json, updated_at) VALUES (?, ?, ?)
			ON CONFLICT(session_id) DO UPDATE SET outputs_json = excluded.outputs_json, updated_at = excluded.updated_at`,
		args: [sessionId, JSON.stringify(outputs), new Date().toISOString()],
	});
}

export async function writeOutputIndexBatch(entries: Array<{ sessionId: string; outputs: IndexedOutput[]; generation: number }>): Promise<void> {
	const current = entries.filter((entry) => outputIndexGeneration(entry.sessionId) === entry.generation);
	if (!current.length) return;
	const db = await appDb();
	const updatedAt = new Date().toISOString();
	await db.batch(
		current.map((entry) => ({
			sql: `INSERT INTO output_index (session_id, outputs_json, updated_at) VALUES (?, ?, ?)
				ON CONFLICT(session_id) DO UPDATE SET outputs_json = excluded.outputs_json, updated_at = excluded.updated_at`,
			args: [entry.sessionId, JSON.stringify(entry.outputs), updatedAt],
		})),
		'write',
	);
}

export async function forgetOutputIndex(sessionId: string): Promise<void> {
	generations.set(sessionId, outputIndexGeneration(sessionId) + 1);
	const db = await appDb();
	await db.execute({ sql: 'DELETE FROM output_index WHERE session_id = ?', args: [sessionId] });
}

export async function noteDeletedOutput(sessionId: string, path: string): Promise<void> {
	const db = await appDb();
	await db.execute({
		sql: 'INSERT OR REPLACE INTO deleted_outputs (session_id, path, deleted_at) VALUES (?, ?, ?)',
		args: [sessionId, path, new Date().toISOString()],
	});
}

export async function deletedOutputs(sessionId: string): Promise<string[]> {
	const db = await appDb();
	const result = await db.execute({ sql: 'SELECT path FROM deleted_outputs WHERE session_id = ?', args: [sessionId] });
	return result.rows.map((row) => String(row.path));
}
