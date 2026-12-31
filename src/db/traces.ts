import type { Trace } from '../core/trace.ts';
import { appDb } from './client.ts';

export const KEEP_TRACES = 100;

/** The latest traces, also kept in memory: a trace whose save failed (a locked database, say) still opens until a restart. */
const recent = new Map<string, Trace>();
const KEEP_IN_MEMORY = 50;

export async function saveTrace(trace: Trace): Promise<void> {
	recent.delete(`${trace.sessionId}/${trace.id}`);
	recent.set(`${trace.sessionId}/${trace.id}`, trace);
	for (const key of recent.keys()) {
		if (recent.size <= KEEP_IN_MEMORY) break;
		recent.delete(key);
	}
	const db = await appDb();
	const submissions = [...new Set(trace.settled?.submissions ?? [])];
	await db.batch(
		[
			{ sql: 'INSERT OR REPLACE INTO response_traces (id, session_id, created_at, trace_json) VALUES (?, ?, ?, ?)', args: [trace.id, trace.sessionId, trace.startedAt, JSON.stringify(trace)] },
			{ sql: 'DELETE FROM settled_trace_submissions WHERE trace_id = ?', args: [trace.id] },
			...submissions.map((submissionId) => ({
				sql: 'INSERT OR REPLACE INTO settled_trace_submissions (session_id, submission_id, trace_id, created_at) VALUES (?, ?, ?, ?)',
				args: [trace.sessionId, submissionId, trace.id, trace.startedAt],
			})),
			{
				sql: 'DELETE FROM response_traces WHERE session_id = ? AND id NOT IN (SELECT id FROM response_traces WHERE session_id = ? ORDER BY created_at DESC LIMIT ?)',
				args: [trace.sessionId, trace.sessionId, KEEP_TRACES],
			},
			{
				sql: 'DELETE FROM settled_trace_submissions WHERE session_id = ? AND trace_id NOT IN (SELECT id FROM response_traces WHERE session_id = ?)',
				args: [trace.sessionId, trace.sessionId],
			},
		],
		'write',
	);
}

/**
 * A copy of a running reply's trace (`src/services/replies/trace-checkpoint.ts`), linked to the submissions it serves.
 * It never replaces a finished trace, which a copy taken just before the finish could otherwise land after.
 */
export async function saveLiveTrace(trace: Trace): Promise<void> {
	const db = await appDb();
	await db.batch(
		[
			{
				sql: `INSERT INTO response_traces (id, session_id, created_at, trace_json) VALUES (?, ?, ?, ?)
					ON CONFLICT (id) DO UPDATE SET trace_json = excluded.trace_json WHERE json_extract(response_traces.trace_json, '$.live') = 1`,
				args: [trace.id, trace.sessionId, trace.startedAt, JSON.stringify({ ...trace, live: true })],
			},
			...[...new Set(trace.submissions ?? [])].map((submissionId) => ({
				sql: 'INSERT OR IGNORE INTO settled_trace_submissions (session_id, submission_id, trace_id, created_at) VALUES (?, ?, ?, ?)',
				args: [trace.sessionId, submissionId, trace.id, trace.startedAt],
			})),
		],
		'write',
	);
}

/** The last copy saved of a reply that was still running for this submission, if it never finished. */
export async function getLiveTrace(sessionId: string, submissionId: string): Promise<Trace | null> {
	const db = await appDb();
	const result = await db.execute({
		sql: `SELECT rt.trace_json
			FROM settled_trace_submissions s
			JOIN response_traces rt ON rt.id = s.trace_id AND rt.session_id = s.session_id
			WHERE s.session_id = ? AND s.submission_id = ? AND json_extract(rt.trace_json, '$.live') = 1
			ORDER BY s.created_at DESC
			LIMIT 1`,
		args: [sessionId, submissionId],
	});
	const row = result.rows[0];
	return row ? (JSON.parse(String(row.trace_json)) as Trace) : null;
}

export async function getTrace(sessionId: string, id: string): Promise<Trace | null> {
	const kept = recent.get(`${sessionId}/${id}`);
	if (kept) return kept;
	const db = await appDb();
	const result = await db.execute({ sql: 'SELECT trace_json FROM response_traces WHERE session_id = ? AND id = ?', args: [sessionId, id] });
	const row = result.rows[0];
	return row ? (JSON.parse(String(row.trace_json)) as Trace) : null;
}

/** The trace of a reply that failed or was stopped, by any submission it settled (`src/services/replies/settled-reply.ts`). */
export async function getSettledTrace(sessionId: string, submissionId: string): Promise<Trace | null> {
	for (const trace of [...recent.values()].reverse()) if (trace.sessionId === sessionId && trace.settled?.submissions.includes(submissionId)) return trace;
	const db = await appDb();
	const result = await db.execute({
		sql: `SELECT rt.trace_json
			FROM settled_trace_submissions s
			JOIN response_traces rt ON rt.id = s.trace_id AND rt.session_id = s.session_id
			WHERE s.session_id = ? AND s.submission_id = ?
			ORDER BY s.created_at DESC
			LIMIT 1`,
		args: [sessionId, submissionId],
	});
	const row = result.rows[0];
	return row ? (JSON.parse(String(row.trace_json)) as Trace) : null;
}
