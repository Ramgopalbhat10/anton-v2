import type { AttachedFile } from '../core/attachments.ts';
import { appDb } from './client.ts';

type Row = Record<string, unknown>;

export type QueuedRow = {
	id: string;
	sessionId: string;
	text: string;
	message: string;
	/** What the agent reads about an element picked on a page; empty without one. */
	context: string;
	files: AttachedFile[];
	error: string | null;
	/** Handed to the agent, perhaps received: while it is, or for good when a stopped server or a failed write left it so. */
	unsure: boolean;
	createdAt: string;
};
/** `data` is base64, kept apart from the message so listing a queue never reads it. */
export type QueuedImage = { id: string; filename: string; mimeType: string; data: string };

const toRow = (row: Row): QueuedRow => ({
	id: String(row.id),
	sessionId: String(row.session_id),
	text: String(row.text),
	message: String(row.message),
	context: String(row.context),
	files: JSON.parse(String(row.files_json)) as AttachedFile[],
	error: row.error == null ? null : String(row.error),
	unsure: Number(row.sending) === 1,
	createdAt: String(row.created_at),
});

const insertImages = (row: Pick<QueuedRow, 'id' | 'sessionId'>, images: QueuedImage[]) =>
	images.map((image) => ({
		sql: `INSERT INTO queued_message_images (id, message_id, session_id, filename, mime_type, data, position)
			SELECT ?, ?, ?, ?, ?, ?, (SELECT COALESCE(MAX(position), 0) + 1 FROM queued_message_images WHERE message_id = ?)
			WHERE EXISTS (SELECT 1 FROM queued_messages WHERE id = ?)`,
		args: [image.id, row.id, row.sessionId, image.filename, image.mimeType, image.data, row.id, row.id],
	}));

/** A deleted task gets no row: nothing would remove it. */
export async function insertQueued(row: Omit<QueuedRow, 'error' | 'unsure'>, images: QueuedImage[]): Promise<void> {
	const db = await appDb();
	await db.batch(
		[
			{
				sql: `INSERT INTO queued_messages (id, session_id, position, text, message, context, files_json, created_at)
					SELECT ?, ?, (SELECT COALESCE(MAX(position), 0) + 1 FROM queued_messages WHERE session_id = ?), ?, ?, ?, ?, ?
					WHERE NOT EXISTS (SELECT 1 FROM deleted_sessions WHERE session_id = ?)`,
				args: [row.id, row.sessionId, row.sessionId, row.text, row.message, row.context, JSON.stringify(row.files), row.createdAt, row.sessionId],
			},
			...insertImages(row, images),
		],
		'write',
	);
}

/** Replaces what it says and carries; it keeps its place, and one that may already have gone still may have. */
export async function updateQueued(row: Omit<QueuedRow, 'error' | 'unsure' | 'createdAt'>, keepImages: string[], images: QueuedImage[]): Promise<void> {
	const db = await appDb();
	await db.batch(
		[
			{
				sql: 'UPDATE queued_messages SET text = ?, message = ?, context = ?, files_json = ?, error = NULL WHERE id = ?',
				args: [row.text, row.message, row.context, JSON.stringify(row.files), row.id],
			},
			{ sql: 'DELETE FROM queued_message_images WHERE message_id = ? AND id NOT IN (SELECT value FROM json_each(?))', args: [row.id, JSON.stringify(keepImages)] },
			...insertImages(row, images),
		],
		'write',
	);
}

export async function listQueued(sessionId: string): Promise<QueuedRow[]> {
	const db = await appDb();
	return (await db.execute({ sql: 'SELECT * FROM queued_messages WHERE session_id = ? ORDER BY position', args: [sessionId] })).rows.map(toRow);
}

export async function getQueued(sessionId: string, id: string): Promise<QueuedRow | null> {
	const db = await appDb();
	const row = (await db.execute({ sql: 'SELECT * FROM queued_messages WHERE id = ? AND session_id = ?', args: [id, sessionId] })).rows[0];
	return row ? toRow(row) : null;
}

export async function queuedImageNames(sessionId: string): Promise<Map<string, Array<Omit<QueuedImage, 'data'>>>> {
	const db = await appDb();
	const rows = (await db.execute({ sql: 'SELECT id, message_id, filename, mime_type FROM queued_message_images WHERE session_id = ? ORDER BY position', args: [sessionId] })).rows;
	const byMessage = new Map<string, Array<Omit<QueuedImage, 'data'>>>();
	for (const row of rows) {
		const id = String(row.message_id);
		byMessage.set(id, [...(byMessage.get(id) ?? []), { id: String(row.id), filename: String(row.filename), mimeType: String(row.mime_type) }]);
	}
	return byMessage;
}

export async function queuedImages(messageId: string): Promise<QueuedImage[]> {
	const db = await appDb();
	const rows = (await db.execute({ sql: 'SELECT * FROM queued_message_images WHERE message_id = ? ORDER BY position', args: [messageId] })).rows;
	return rows.map((row) => ({ id: String(row.id), filename: String(row.filename), mimeType: String(row.mime_type), data: String(row.data) }));
}

/** How much base64 the named pictures of a message hold. */
export async function queuedImagesLength(messageId: string, ids: string[]): Promise<number> {
	const db = await appDb();
	const sql = 'SELECT COALESCE(SUM(LENGTH(data)), 0) AS total FROM queued_message_images WHERE message_id = ? AND id IN (SELECT value FROM json_each(?))';
	return Number((await db.execute({ sql, args: [messageId, JSON.stringify(ids)] })).rows[0]!.total);
}

export async function getQueuedImage(sessionId: string, id: string): Promise<QueuedImage | null> {
	const db = await appDb();
	const row = (await db.execute({ sql: 'SELECT * FROM queued_message_images WHERE id = ? AND session_id = ?', args: [id, sessionId] })).rows[0];
	return row ? { id: String(row.id), filename: String(row.filename), mimeType: String(row.mime_type), data: String(row.data) } : null;
}

export async function deleteQueued(id: string): Promise<void> {
	const db = await appDb();
	await db.batch(
		[
			{ sql: 'DELETE FROM queued_message_images WHERE message_id = ?', args: [id] },
			{ sql: 'DELETE FROM queued_messages WHERE id = ?', args: [id] },
		],
		'write',
	);
}

/** Those named go in this order, ahead of any added meanwhile. */
export async function orderQueued(sessionId: string, ids: string[]): Promise<void> {
	const rows = await listQueued(sessionId);
	const place = new Map(ids.map((id, index) => [id, index]));
	const ordered = [...rows].sort((a, b) => (place.get(a.id) ?? ids.length) - (place.get(b.id) ?? ids.length));
	const db = await appDb();
	if (ordered.length) await db.batch(ordered.map((row, index) => ({ sql: 'UPDATE queued_messages SET position = ? WHERE id = ?', args: [index + 1, row.id] })), 'write');
}

/** Before it is handed to the agent, so a restart meanwhile never sends it a second time on its own. */
export async function markQueuedSending(id: string): Promise<void> {
	const db = await appDb();
	await db.execute({ sql: 'UPDATE queued_messages SET sending = 1, error = NULL WHERE id = ?', args: [id] });
}

export async function refuseQueued(id: string, error: string): Promise<void> {
	const db = await appDb();
	await db.execute({ sql: 'UPDATE queued_messages SET sending = 0, error = ? WHERE id = ?', args: [error, id] });
}

export async function sessionsWithQueued(): Promise<string[]> {
	const db = await appDb();
	return (await db.execute('SELECT DISTINCT session_id FROM queued_messages')).rows.map((row) => String(row.session_id));
}
