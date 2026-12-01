import { appDb } from './client.ts';

/** The brief a pull request had at a head, as JSON (`ReviewBrief` in `src/services/git/review-brief.ts`). */
export type BriefRow = { url: string; head: string; json: string; createdAt: string };

const KEEP = 3;

export async function latestBrief(url: string): Promise<BriefRow | null> {
	const db = await appDb();
	const result = await db.execute({ sql: 'SELECT * FROM review_briefs WHERE url = ? ORDER BY created_at DESC LIMIT 1', args: [url] });
	const row = result.rows[0];
	return row ? { url: String(row.url), head: String(row.head), json: String(row.json), createdAt: String(row.created_at) } : null;
}

/** Older heads' briefs go once a few newer ones are kept: only the newest is shown. */
export async function saveBrief(row: BriefRow): Promise<void> {
	const db = await appDb();
	await db.batch(
		[
			{
				sql: 'INSERT INTO review_briefs (url, head, json, created_at) VALUES (?, ?, ?, ?) ON CONFLICT (url, head) DO UPDATE SET json = excluded.json, created_at = excluded.created_at',
				args: [row.url, row.head, row.json, row.createdAt],
			},
			{
				sql: 'DELETE FROM review_briefs WHERE url = ? AND head NOT IN (SELECT head FROM review_briefs WHERE url = ? ORDER BY created_at DESC LIMIT ?)',
				args: [row.url, row.url, KEEP],
			},
		],
		'write',
	);
}
