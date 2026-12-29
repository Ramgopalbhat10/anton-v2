import { appDb } from './client.ts';

export async function getSetting<T>(key: string, fallback: T): Promise<T> {
	const db = await appDb();
	const result = await db.execute({ sql: 'SELECT value FROM settings WHERE key = ?', args: [key] });
	const value = result.rows[0]?.value;
	return value == null ? fallback : (JSON.parse(String(value)) as T);
}

function writeSetting(key: string, value: unknown) {
	return {
		sql: `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
			ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
		args: [key, JSON.stringify(value), new Date().toISOString()],
	};
}

export async function setSetting(key: string, value: unknown): Promise<void> {
	const db = await appDb();
	await db.execute(writeSetting(key, value));
}

/** Retry a pure edit if another writer changed the value between the read and the upsert. */
export async function updateSetting<T>(key: string, edit: (current: unknown) => T): Promise<T> {
	const db = await appDb();
	for (;;) {
		const result = await db.execute({ sql: 'SELECT value FROM settings WHERE key = ?', args: [key] });
		const before = result.rows[0]?.value ?? null;
		const next = edit(before === null ? null : JSON.parse(String(before)));
		const write = writeSetting(key, next);
		const saved = await db.execute({ sql: `${write.sql} WHERE settings.value IS ?`, args: [...write.args, before] });
		if (saved.rowsAffected) return next;
	}
}

export async function setSettingsTogether(values: Record<string, unknown>): Promise<void> {
	const db = await appDb();
	await db.batch(Object.entries(values).map(([key, value]) => writeSetting(key, value)), 'write');
}
