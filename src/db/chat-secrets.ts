import { appDb } from './client.ts';

/** Values here are sealed (`services/secrets/chat-secrets.ts` opens them). */
export async function chatSecretRows(sessionId: string): Promise<Array<{ name: string; value: string }>> {
	const db = await appDb();
	const result = await db.execute({ sql: 'SELECT name, value FROM chat_secrets WHERE session_id = ? ORDER BY name', args: [sessionId] });
	return result.rows.map((row) => ({ name: String(row.name), value: String(row.value) }));
}

/** False, with nothing kept, for a task that is gone: asked in the write itself, as it may be deleted just before. */
export async function putChatSecrets(sessionId: string, secrets: Record<string, string>): Promise<boolean> {
	const db = await appDb();
	const at = new Date().toISOString();
	const results = await db.batch(
		Object.entries(secrets).map(([name, value]) => ({
			sql: `INSERT INTO chat_secrets (session_id, name, value, created_at) SELECT ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM sessions WHERE id = ?)
				ON CONFLICT (session_id, name) DO UPDATE SET value = excluded.value, created_at = excluded.created_at`,
			args: [sessionId, name, value, at, sessionId],
		})),
		'write',
	);
	return results.every((result) => result.rowsAffected > 0);
}

export async function removeChatSecret(sessionId: string, name: string): Promise<void> {
	const db = await appDb();
	await db.execute({ sql: 'DELETE FROM chat_secrets WHERE session_id = ? AND name = ?', args: [sessionId, name] });
}
