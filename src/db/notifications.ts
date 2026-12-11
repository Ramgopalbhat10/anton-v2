import { appDb } from './client.ts';

type Row = Record<string, unknown>;

export type NotificationRecord = {
	id: string;
	/** A newer row with the same key replaces it. */
	key: string;
	kind: string;
	sessionId: string | null;
	spaceId: string | null;
	title: string;
	body: string;
	url: string;
	createdAt: string;
	readAt: string | null;
};

export type TaskEventRecord = {
	id: string;
	kind: string;
	sessionId: string | null;
	spaceId: string | null;
	title: string;
	url: string;
	createdAt: string;
};

export const EVENT_DAYS = 400;

const optional = (value: unknown) => (value == null ? null : String(value));

function toRecord(row: Row): NotificationRecord {
	return {
		id: String(row.id),
		key: String(row.key),
		kind: String(row.kind),
		sessionId: optional(row.session_id),
		spaceId: optional(row.space_id),
		title: String(row.title),
		body: String(row.body),
		url: String(row.url),
		createdAt: String(row.created_at),
		readAt: optional(row.read_at),
	};
}

function toEventRecord(row: Row): TaskEventRecord {
	return {
		id: String(row.id),
		kind: String(row.kind),
		sessionId: optional(row.session_id),
		spaceId: optional(row.space_id),
		title: String(row.title),
		url: String(row.url),
		createdAt: String(row.created_at),
	};
}

export async function insertNotification(record: Omit<NotificationRecord, 'readAt'>, keep: number, event = false): Promise<void> {
	const db = await appDb();
	const statements = [
		{ sql: 'DELETE FROM notifications WHERE key = ?', args: [record.key] },
		{
			sql: 'INSERT INTO notifications (id, key, kind, session_id, space_id, title, body, url, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
			args: [record.id, record.key, record.kind, record.sessionId, record.spaceId, record.title, record.body, record.url, record.createdAt],
		},
		{ sql: 'DELETE FROM notifications WHERE id NOT IN (SELECT id FROM notifications ORDER BY created_at DESC LIMIT ?)', args: [keep] },
	];
	if (event) {
		const cutoff = new Date(Date.parse(record.createdAt) - EVENT_DAYS * 24 * 60 * 60_000).toISOString();
		statements.push(
			{
				sql: 'INSERT INTO task_events (id, kind, session_id, space_id, title, url, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
				args: [record.id, record.kind, record.sessionId, record.spaceId, record.title, record.url, record.createdAt],
			},
			{ sql: 'DELETE FROM task_events WHERE created_at < ?', args: [cutoff] },
		);
	}
	await db.batch(statements, 'write');
}

export async function listNotificationRecords(limit: number): Promise<NotificationRecord[]> {
	const db = await appDb();
	return (await db.execute({ sql: 'SELECT * FROM notifications ORDER BY created_at DESC LIMIT ?', args: [limit] })).rows.map(toRecord);
}

export async function listTaskEvents(since: string, limit: number): Promise<TaskEventRecord[]> {
	const db = await appDb();
	return (await db.execute({ sql: 'SELECT * FROM task_events WHERE created_at >= ? ORDER BY created_at DESC LIMIT ?', args: [since, limit] })).rows.map(toEventRecord);
}

export async function setNotificationsRead(which: { ids?: string[]; sessionId?: string; all?: boolean }, readAt: string | null): Promise<number> {
	const db = await appDb();
	const changed = readAt ? 'read_at IS NULL' : 'read_at IS NOT NULL';
	if (which.all) return (await db.execute({ sql: `UPDATE notifications SET read_at = ? WHERE ${changed}`, args: [readAt] })).rowsAffected;
	if (which.sessionId) return (await db.execute({ sql: `UPDATE notifications SET read_at = ? WHERE session_id = ? AND ${changed}`, args: [readAt, which.sessionId] })).rowsAffected;
	const ids = which.ids ?? [];
	if (ids.length === 0) return 0;
	return (await db.execute({ sql: `UPDATE notifications SET read_at = ? WHERE id IN (${ids.map(() => '?').join(', ')}) AND ${changed}`, args: [readAt, ...ids] })).rowsAffected;
}

export async function deleteNotificationsOf(sessionId: string): Promise<number> {
	const db = await appDb();
	const results = await db.batch(
		[
			{ sql: 'DELETE FROM notifications WHERE session_id = ?', args: [sessionId] },
			{ sql: 'DELETE FROM task_events WHERE session_id = ?', args: [sessionId] },
		],
		'write',
	);
	return results.reduce((total, result) => total + result.rowsAffected, 0);
}
