import { isIncognitoId } from '../src/core/incognito.ts';
import { appDb } from '../src/db/client.ts';
import { saveSkillEvents } from '../src/db/skill-events.ts';
import type { Trace } from '../src/core/trace.ts';
import { skillEventsFromTraces } from '../src/services/insights/skill-backfill.ts';

/**
 * Fills `skill_events` from the reply traces kept before skill usage was recorded (`response_traces`, the latest 100
 * replies a task). For a task that already has recorded events, only replies that started before the first one are read.
 * Safe to run again: each event's id comes from its trace and span.
 *
 *   npm run skills:backfill
 */

const db = await appDb();
const sessions = await db.execute('SELECT DISTINCT session_id FROM response_traces');
let written = 0;
for (const row of sessions.rows) {
	const sessionId = String(row.session_id);
	if (isIncognitoId(sessionId)) continue;
	const first = await db.execute({ sql: "SELECT MIN(at) AS at FROM skill_events WHERE session_id = ? AND id NOT LIKE 'backfill:%'", args: [sessionId] });
	const before = first.rows[0]?.at == null ? null : String(first.rows[0].at);
	const result = await db.execute({ sql: 'SELECT trace_json FROM response_traces WHERE session_id = ? ORDER BY created_at', args: [sessionId] });
	const traces: Trace[] = [];
	for (const traceRow of result.rows) {
		try {
			const trace = JSON.parse(String(traceRow.trace_json)) as Trace;
			if (!before || trace.startedAt < before) traces.push(trace);
		} catch {
			// A trace that does not parse is skipped.
		}
	}
	const events = skillEventsFromTraces(traces);
	for (let at = 0; at < events.length; at += 200) await saveSkillEvents(events.slice(at, at + 200));
	written += events.length;
}
console.log(`Read ${sessions.rows.length} tasks' traces; wrote up to ${written} skill events (ones already there were kept).`);
