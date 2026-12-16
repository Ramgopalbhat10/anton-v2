import { randomUUID } from 'node:crypto';
import { announce } from '../core/changes.ts';
import type { DigestView } from '../core/project-digest.ts';
import { appDb } from './client.ts';

export type DigestRecord = Omit<DigestView, 'defaultModel'> & {
	revision: string | null;
	seen: Record<string, string>;
	/** Settled work already observed when the completion trigger was armed. */
	landed: Record<string, string>;
	pending: string | null;
};

export async function readDigest(spaceId: string): Promise<DigestRecord | null> {
	const db = await appDb();
	const { rows } = await db.execute({ sql: 'SELECT * FROM space_digests WHERE space_id = ?', args: [spaceId] });
	const row = rows[0];
	return row ? { ...JSON.parse(String(row.data)), revision: String(row.revision), nextAt: row.next_at === null ? null : Number(row.next_at) } : null;
}

export async function dueDigests(now: number): Promise<string[]> {
	const db = await appDb();
	const { rows } = await db.execute({
		sql: `SELECT d.space_id FROM space_digests d JOIN spaces s ON s.id = d.space_id WHERE s.state = 'active' AND d.next_at <= ? ORDER BY d.next_at`,
		args: [now],
	});
	return rows.map((row) => String(row.space_id));
}

/** A changed setting, a newer run or a deleted project invalidates an in-flight result. */
export async function writeDigest(spaceId: string, { revision, nextAt, ...data }: DigestRecord, quiet = false): Promise<boolean> {
	const db = await appDb();
	const values = [nextAt, randomUUID(), JSON.stringify(data), spaceId];
	const result = await db.execute(revision ? {
		sql: 'UPDATE space_digests SET next_at = ?, revision = ?, data = ? WHERE space_id = ? AND revision = ?',
		args: [...values, revision],
	} : {
		sql: 'INSERT OR IGNORE INTO space_digests (next_at, revision, data, space_id) SELECT ?, ?, ?, id FROM spaces WHERE id = ?',
		args: values,
	});
	if (!result.rowsAffected) return false;
	if (!quiet) announce({ kind: 'space', id: spaceId, what: 'digest' });
	return true;
}
