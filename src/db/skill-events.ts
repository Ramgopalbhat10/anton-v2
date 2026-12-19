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

export type SkillVersion = { hash: string; name: string; source: 'repo' | 'installed'; origin: string; listingTokens?: number; bodyTokens?: number };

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
			// Versions seen before their sizes were kept get them the next time they are offered.
			sql: `INSERT INTO skill_versions (hash, name, source, origin, first_seen, listing_tokens, body_tokens) VALUES (?, ?, ?, ?, ?, ?, ?)
				ON CONFLICT(hash) DO UPDATE SET listing_tokens = excluded.listing_tokens, body_tokens = excluded.body_tokens WHERE skill_versions.listing_tokens = 0`,
			args: [version.hash, version.name, version.source, version.origin, at.toISOString(), version.listingTokens ?? 0, version.bodyTokens ?? 0],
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

/** One skill's credit in a pull request; `skill` '' holds the added lines no skill wrote. `byFile`: some lines were credited by file, without line hashes. */
export type SkillPrLink = {
	prUrl: string;
	skill: string;
	version: string | null;
	sessionId: string;
	repo: string;
	outcome: 'merged' | 'closed';
	lines: number;
	share: number;
	files: number;
	byFile: boolean;
	spend: number;
	decidedAt: string;
};

function toLink(row: Row): SkillPrLink {
	return {
		prUrl: String(row.pr_url),
		skill: String(row.skill),
		version: text(row.version),
		sessionId: String(row.session_id),
		repo: String(row.repo),
		outcome: String(row.outcome) === 'merged' ? 'merged' : 'closed',
		lines: Number(row.lines ?? 0),
		share: Number(row.share ?? 0),
		files: Number(row.files ?? 0),
		byFile: Number(row.by_file ?? 0) === 1,
		spend: Number(row.spend_usd ?? 0),
		decidedAt: String(row.decided_at),
	};
}

/** A pull request's links are replaced whole, so attributing it again (a reopened one merging later) leaves no stale rows. */
export async function replaceSkillPrLinks(prUrl: string, links: SkillPrLink[]): Promise<void> {
	const db = await appDb();
	await db.batch(
		[
			{ sql: 'DELETE FROM skill_pr_links WHERE pr_url = ?', args: [prUrl] },
			...links.map((link) => ({
				sql: `INSERT INTO skill_pr_links (pr_url, skill, version, session_id, repo, outcome, lines, share, files, by_file, spend_usd, decided_at)
					VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
				args: [link.prUrl, link.skill, link.version, link.sessionId, link.repo, link.outcome, link.lines, link.share, link.files, link.byFile ? 1 : 0, link.spend, link.decidedAt],
			})),
		],
		'write',
	);
}

export async function listSkillPrLinks(since: string): Promise<SkillPrLink[]> {
	const db = await appDb();
	const result = await db.execute({ sql: 'SELECT * FROM skill_pr_links WHERE decided_at >= ? ORDER BY decided_at DESC', args: [since] });
	return result.rows.map((row) => toLink(row as Row));
}

export async function skillPrLinksFor(prUrl: string): Promise<SkillPrLink[]> {
	const db = await appDb();
	const result = await db.execute({ sql: 'SELECT * FROM skill_pr_links WHERE pr_url = ? ORDER BY lines DESC', args: [prUrl] });
	return result.rows.map((row) => toLink(row as Row));
}

/** Every event since a time, for the insights; file contents are never stored, so this stays small. */
export async function skillEventsSince(since: string): Promise<SkillEvent[]> {
	const db = await appDb();
	const result = await db.execute({ sql: 'SELECT * FROM skill_events WHERE at >= ? ORDER BY at, rowid', args: [since] });
	return result.rows.map((row) => toEvent(row as Row));
}

export async function listSkillVersions(): Promise<Array<SkillVersion & { firstSeen: string }>> {
	const db = await appDb();
	const result = await db.execute('SELECT * FROM skill_versions ORDER BY first_seen');
	return result.rows.map((row) => {
		const r = row as Row;
		return {
			hash: String(r.hash),
			name: String(r.name),
			source: String(r.source) === 'repo' ? 'repo' : 'installed',
			origin: String(r.origin),
			firstSeen: String(r.first_seen),
			listingTokens: Number(r.listing_tokens ?? 0),
			bodyTokens: Number(r.body_tokens ?? 0),
		};
	});
}

/** High and critical review findings by pull request. */
export async function severeFindingsByPr(): Promise<Map<string, number>> {
	const db = await appDb();
	const result = await db.execute("SELECT pr_url, COUNT(*) AS n FROM review_findings WHERE pr_url IS NOT NULL AND severity IN ('critical', 'high') GROUP BY pr_url");
	return new Map(result.rows.map((row) => [String((row as Row).pr_url), Number((row as Row).n)]));
}

/** The repository of each task that recorded a skill event since then; a chat has none. */
export async function sessionReposSince(since: string): Promise<Map<string, string>> {
	const db = await appDb();
	const result = await db.execute({
		sql: `SELECT s.id AS id, p.repo_full_name AS repo FROM sessions s JOIN projects p ON p.id = s.project_id
			WHERE s.id IN (SELECT DISTINCT session_id FROM skill_events WHERE at >= ?)`,
		args: [since],
	});
	return new Map(result.rows.map((row) => [String((row as Row).id), String((row as Row).repo)]));
}

export async function skillPrLinksForSession(sessionId: string): Promise<SkillPrLink[]> {
	const db = await appDb();
	const result = await db.execute({ sql: 'SELECT * FROM skill_pr_links WHERE session_id = ? ORDER BY decided_at DESC', args: [sessionId] });
	return result.rows.map((row) => toLink(row as Row));
}

export type UsageTick = { sessionId: string; at: string; cost: number };

/** Each model call's cost in the tasks that activated a skill since then, for the spend inside skill windows. */
export async function skillTaskUsageSince(since: string): Promise<UsageTick[]> {
	const db = await appDb();
	const result = await db.execute({
		sql: `SELECT session_id, at, cost_usd FROM usage_log WHERE at >= ?
			AND session_id IN (SELECT DISTINCT session_id FROM skill_events WHERE kind = 'activated' AND at >= ?) ORDER BY at`,
		args: [since, since],
	});
	return result.rows.map((row) => ({ sessionId: String((row as Row).session_id), at: String((row as Row).at), cost: Number((row as Row).cost_usd ?? 0) }));
}

export async function taskUsage(sessionId: string): Promise<UsageTick[]> {
	const db = await appDb();
	const result = await db.execute({ sql: 'SELECT session_id, at, cost_usd FROM usage_log WHERE session_id = ? ORDER BY at', args: [sessionId] });
	return result.rows.map((row) => ({ sessionId, at: String((row as Row).at), cost: Number((row as Row).cost_usd ?? 0) }));
}

/** Model calls per task since then, among tasks that were offered a skill: each call sent the whole skill list. */
export async function modelCallsSince(since: string): Promise<Map<string, number>> {
	const db = await appDb();
	const result = await db.execute({
		sql: `SELECT session_id, COUNT(*) AS n FROM usage_log WHERE at >= ?
			AND session_id IN (SELECT DISTINCT session_id FROM skill_events WHERE kind = 'offered' AND at >= ?) GROUP BY session_id`,
		args: [since, since],
	});
	return new Map(result.rows.map((row) => [String((row as Row).session_id), Number((row as Row).n)]));
}
