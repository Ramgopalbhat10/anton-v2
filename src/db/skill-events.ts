import { appDb } from './client.ts';

export type SkillEventKind = 'offered' | 'requested' | 'activated' | 'resource_read' | 'script_run' | 'file_change' | 'problem_reported' | 'window_closed';

/** `user_named`: asked for with `/name` earlier in the reply; `subagent`: a subagent activated it. */
export type SkillTrigger = 'user_named' | 'agent_chose' | 'subagent';

/** `skills` lists the skills active when a file changed or a problem was reported; `hashes` the added lines' short hashes. */
export type SkillEventDetail = { skills?: string[]; hashes?: string[]; script?: string; text?: string; backfill?: boolean };

export type SkillEvent = {
	id: string;
	sessionId: string;
	submissionId: string | null;
	/** `main`, or the subagent run's id. */
	lane: string;
	kind: SkillEventKind;
	skill: string | null;
	version: string | null;
	trigger: SkillTrigger | null;
	toolCallId: string | null;
	path: string | null;
	added: number | null;
	removed: number | null;
	ok: boolean | null;
	detail: SkillEventDetail | null;
	at: string;
};

export type SkillVersion = { hash: string; name: string; source: 'repo' | 'installed'; origin: string };

type Row = Record<string, unknown>;

const text = (value: unknown) => (value == null ? null : String(value));
const count = (value: unknown) => (value == null ? null : Number(value));

function detailOf(value: unknown): SkillEventDetail | null {
	if (value == null) return null;
	try {
		return JSON.parse(String(value)) as SkillEventDetail;
	} catch {
		return null;
	}
}

function toEvent(row: Row): SkillEvent {
	return {
		id: String(row.id),
		sessionId: String(row.session_id),
		submissionId: text(row.submission_id),
		lane: String(row.lane ?? 'main'),
		kind: String(row.kind) as SkillEventKind,
		skill: text(row.skill),
		version: text(row.version),
		trigger: text(row.trigger) as SkillTrigger | null,
		toolCallId: text(row.tool_call_id),
		path: text(row.path),
		added: count(row.added),
		removed: count(row.removed),
		ok: row.ok == null ? null : Number(row.ok) === 1,
		detail: detailOf(row.detail_json),
		at: String(row.at),
	};
}

/** A version already seen keeps the time it was first seen. */
export async function saveSkillVersions(list: SkillVersion[], at = new Date()): Promise<void> {
	if (!list.length) return;
	const db = await appDb();
	await db.batch(
		list.map((version) => ({
			sql: 'INSERT OR IGNORE INTO skill_versions (hash, name, source, origin, first_seen) VALUES (?, ?, ?, ?, ?)',
			args: [version.hash, version.name, version.source, version.origin, at.toISOString()],
		})),
		'write',
	);
}

/** An event whose id is already stored is left as it is, so an `offered` event keyed by task and version is written once. */
export async function saveSkillEvents(events: SkillEvent[]): Promise<void> {
	if (!events.length) return;
	const db = await appDb();
	await db.batch(
		events.map((event) => ({
			sql: `INSERT OR IGNORE INTO skill_events (id, session_id, submission_id, lane, kind, skill, version, trigger, tool_call_id, path, added, removed, ok, detail_json, at)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			args: [
				event.id,
				event.sessionId,
				event.submissionId,
				event.lane,
				event.kind,
				event.skill,
				event.version,
				event.trigger,
				event.toolCallId,
				event.path,
				event.added,
				event.removed,
				event.ok == null ? null : event.ok ? 1 : 0,
				event.detail ? JSON.stringify(event.detail) : null,
				event.at,
			],
		})),
		'write',
	);
}

export async function listSkillEvents(sessionId: string): Promise<SkillEvent[]> {
	const db = await appDb();
	const result = await db.execute({ sql: 'SELECT * FROM skill_events WHERE session_id = ? ORDER BY at, rowid', args: [sessionId] });
	return result.rows.map((row) => toEvent(row as Row));
}

/** The main conversation's skills still in its context: activated since its last compaction. */
export async function openMainSkills(sessionId: string): Promise<Array<{ skill: string; version: string | null }>> {
	const db = await appDb();
	const result = await db.execute({
		sql: `SELECT skill, version FROM skill_events WHERE session_id = ? AND lane = 'main' AND kind = 'activated'
			AND at > COALESCE((SELECT MAX(at) FROM skill_events WHERE session_id = ? AND lane = 'main' AND kind = 'window_closed'), '') ORDER BY at, rowid`,
		args: [sessionId, sessionId],
	});
	return result.rows.map((row) => ({ skill: String((row as Row).skill), version: text((row as Row).version) }));
}

export async function hasSkillEvents(sessionId: string): Promise<boolean> {
	const db = await appDb();
	const result = await db.execute({ sql: 'SELECT 1 FROM skill_events WHERE session_id = ? LIMIT 1', args: [sessionId] });
	return result.rows.length > 0;
}
