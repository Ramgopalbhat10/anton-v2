import { appDb } from './client.ts';

export type PruneStateRow = { sessionKey: string; sessionId: string | null; stateJson: string };

export async function listPruneStateRows(limit = 200): Promise<PruneStateRow[]> {
	const db = await appDb();
	const result = await db.execute({
		sql: 'SELECT session_key, session_id, state_json FROM prune_state ORDER BY updated_at DESC LIMIT ?',
		args: [limit],
	});
	return result.rows.map((row) => ({
		sessionKey: String(row.session_key),
		sessionId: row.session_id === null || row.session_id === undefined ? null : String(row.session_id),
		stateJson: String(row.state_json),
	}));
}

/** A task this database deleted gets no row back: a debounced write finished after deletion would leave one nothing removes. */
export async function savePruneStateRow(sessionKey: string, sessionId: string | null, json: string, at = new Date()): Promise<void> {
	const db = await appDb();
	if (sessionId) {
		await db.execute({
			sql: `INSERT INTO prune_state (session_key, session_id, state_json, updated_at)
				SELECT ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM deleted_sessions WHERE session_id = ?)
				ON CONFLICT (session_key) DO UPDATE SET session_id = excluded.session_id, state_json = excluded.state_json, updated_at = excluded.updated_at`,
			args: [sessionKey, sessionId, json, at.toISOString(), sessionId],
		});
		return;
	}
	await db.execute({
		sql: `INSERT INTO prune_state (session_key, session_id, state_json, updated_at) VALUES (?, NULL, ?, ?)
			ON CONFLICT (session_key) DO UPDATE SET state_json = excluded.state_json, updated_at = excluded.updated_at`,
		args: [sessionKey, json, at.toISOString()],
	});
}

export async function trimPruneStateRows(keep = 400): Promise<void> {
	const db = await appDb();
	await db.execute({
		sql: 'DELETE FROM prune_state WHERE session_key NOT IN (SELECT session_key FROM prune_state ORDER BY updated_at DESC LIMIT ?)',
		args: [keep],
	});
}
