import type { RuntimeSessionStore, SavedConversation } from '../core/ports.ts';
import { appDb } from './client.ts';

/** As long as the runtime keeps its own copy (`SAVED_FOR_MS` in src/providers/claude-code/runtime.ts). */
const KEEP_MS = 24 * 60 * 60_000;

export const runtimeSessionStore: RuntimeSessionStore = {
	async load(gateway, key) {
		const db = await appDb();
		const result = await db.execute({
			sql: 'SELECT resume_id, seen_json, settings FROM runtime_sessions WHERE gateway = ? AND session_key = ? AND updated_at >= ?',
			args: [gateway, key, new Date(Date.now() - KEEP_MS).toISOString()],
		});
		const row = result.rows[0];
		if (!row) return null;
		try {
			const seen: unknown = JSON.parse(String(row.seen_json));
			if (!Array.isArray(seen) || !seen.every((print) => typeof print === 'string')) return null;
			return { resumeId: String(row.resume_id), seen, settings: String(row.settings) } satisfies SavedConversation;
		} catch {
			return null;
		}
	},
	async save(gateway, key, saved) {
		const db = await appDb();
		const now = new Date();
		await db.batch(
			[
				{
					sql: `INSERT INTO runtime_sessions (gateway, session_key, resume_id, seen_json, settings, updated_at) VALUES (?, ?, ?, ?, ?, ?)
						ON CONFLICT (gateway, session_key) DO UPDATE SET resume_id = excluded.resume_id, seen_json = excluded.seen_json, settings = excluded.settings, updated_at = excluded.updated_at`,
					args: [gateway, key, saved.resumeId, JSON.stringify(saved.seen), saved.settings, now.toISOString()],
				},
				{ sql: 'DELETE FROM runtime_sessions WHERE updated_at < ?', args: [new Date(now.getTime() - KEEP_MS).toISOString()] },
			],
			'write',
		);
	},
	async drop(gateway, key) {
		const db = await appDb();
		await db.execute({ sql: 'DELETE FROM runtime_sessions WHERE gateway = ? AND session_key = ?', args: [gateway, key] });
	},
};
