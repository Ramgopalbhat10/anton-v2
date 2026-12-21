import { asRoute } from '../core/model-route.ts';
import { autoStateOf } from '../core/auto-models.ts';
import type { Reasoning } from '../core/ports.ts';
import { ROW_TEXT_CHARS, WHOLE_REPLY_THREADS } from '../core/task-rows.ts';
import type { PullRequestStatus, ReviewOf, ReviewSkip, SessionRecord, Usage } from '../core/types.ts';
import { announce } from '../core/changes.ts';
import { appDb } from './client.ts';

type Row = Record<string, unknown>;
/** A reply's failure, kept apart from a sandbox setup's (`error`) so starting a sandbox never clears it. */
const REPLY_ERROR = 'reply-error';
const FAILURE_STATUS = { setup: 'error', reply: REPLY_ERROR } as const;
const optional = (value: unknown) => (value == null ? null : String(value));

function toRecord(row: Row): SessionRecord {
	return {
		id: String(row.id),
		// A chat has no repository; the column cannot be null, so it holds ''.
		projectId: row.project_id ? String(row.project_id) : null,
		repo: String(row.repo ?? ''),
		title: String(row.title),
		model: String(row.model),
		reasoning: optional(row.reasoning) as Reasoning | null,
		route: row.route_json == null ? null : asRoute(JSON.parse(String(row.route_json))),
		branch: String(row.branch ?? ''),
		baseBranch: String(row.base_branch ?? ''),
		baseSha: String(row.base_sha ?? ''),
		pushedSha: optional(row.pushed_sha),
		prUrl: optional(row.pr_url),
		errorMessage: optional(row.error_message),
		checkpointAt: optional(row.checkpoint_at),
		createdAt: String(row.created_at),
		failed: row.status === 'error' || row.status === REPLY_ERROR,
		failure: row.status === REPLY_ERROR ? 'reply' : row.status === 'error' ? 'setup' : null,
		machineState: optional(row.machine_state),
		followState: optional(row.follow_json),
		usage: { inputTokens: Number(row.input_tokens ?? 0), outputTokens: Number(row.output_tokens ?? 0), cost: Number(row.cost_usd ?? 0), cachedTokens: Number(row.cached_tokens ?? 0) },
		legacySetup: Number(row.legacy_setup ?? 0) === 1,
		planMode: Number(row.plan_mode ?? 0) === 1,
		pinnedAt: optional(row.pinned_at),
		pullRequest: pullRequestOf(row),
		lastInput: optional(row.last_input),
		lastInputAt: optional(row.last_input_at),
		asking: optional(row.asking),
		plan: optional(row.plan),
		spaceId: optional(row.space_id),
		resolvedAt: optional(row.resolved_at),
		stoppedAt: optional(row.stopped_at),
		brief: optional(row.brief),
		handingBrief: optional(row.handing_brief),
		lastReply: optional(row.last_reply),
		reportedState: optional(row.reported_state),
		review: row.review_json == null ? null : (JSON.parse(String(row.review_json)) as ReviewOf),
		reviewSkip: row.review_skip_json == null ? null : (JSON.parse(String(row.review_skip_json)) as ReviewSkip),
		automationId: optional(row.automation_id),
		runOn: row.run_on === 'host' ? 'host' : 'sandbox',
		auto: row.auto_json == null ? null : autoStateOf(JSON.parse(String(row.auto_json))),
	};
}

/** The saved status, only while it is for the task's current pull request. */
function pullRequestOf(row: Row): PullRequestStatus | null {
	if (row.pr_json == null || row.pr_url == null) return null;
	// `runs` is missing from statuses saved before it was kept.
	const { url, ...status } = JSON.parse(String(row.pr_json)) as Omit<PullRequestStatus, 'runs'> & { url: string; runs?: PullRequestStatus['runs'] };
	return url === row.pr_url ? { ...status, runs: status.runs ?? [] } : null;
}

/** The largest input a task's turns on `model` sent since `since` (its subagents' included); null when there were none. */
export async function largestTurnSince(id: string, model: string, since: Date): Promise<number | null> {
	const db = await appDb();
	const result = await db.execute({
		sql: 'SELECT MAX(input_tokens) AS most FROM usage_log WHERE session_id = ? AND model = ? AND turn_id IS NOT NULL AND at >= ?',
		args: [id, model, since.toISOString()],
	});
	const most = result.rows[0]?.most;
	return most == null ? null : Number(most);
}

/** `model` is the one that did the work when it is not the task's own (a subagent's, or the decision model). */
export async function addSessionUsage(id: string, usage: Usage, at = new Date(), model: string | null = null, turnId: string | null = null): Promise<boolean> {
	const db = await appDb();
	const result = await db.batch(
		[
			{
				// A coordinator has no task: its turns are logged under its own id, its project's or a channel's, and count toward that project.
				sql: `INSERT INTO usage_log (session_id, at, input_tokens, output_tokens, cost_usd, project_id, model, turn_id, cached_tokens, space_id)
					VALUES (?, ?, ?, ?, ?, (SELECT project_id FROM sessions WHERE id = ?), COALESCE(?, (SELECT model FROM sessions WHERE id = ?)), ?, ?,
						COALESCE((SELECT space_id FROM sessions WHERE id = ?), (SELECT id FROM spaces WHERE id = ?), (SELECT space_id FROM space_channels WHERE id = ?)))
					ON CONFLICT (session_id, turn_id) WHERE turn_id IS NOT NULL DO NOTHING`,
				args: [id, at.toISOString(), usage.inputTokens, usage.outputTokens, usage.cost, id, model, id, turnId, usage.cachedTokens ?? 0, id, id, id],
			},
			{
				// changes() refers to the insert immediately above, on the same transaction/connection.
				sql: 'UPDATE sessions SET input_tokens = input_tokens + ?, output_tokens = output_tokens + ?, cost_usd = cost_usd + ?, cached_tokens = cached_tokens + ? WHERE id = ? AND changes() > 0',
				args: [usage.inputTokens, usage.outputTokens, usage.cost, usage.cachedTokens ?? 0, id],
			},
		],
		'write',
	);
	return result[0].rowsAffected > 0;
}

export async function spentSince(since: Date): Promise<number> {
	const db = await appDb();
	const result = await db.execute({ sql: 'SELECT COALESCE(SUM(cost_usd), 0) AS cost FROM usage_log WHERE at >= ?', args: [since.toISOString()] });
	return Number(result.rows[0]?.cost ?? 0);
}

/** `key` is null for responses logged before it was recorded. */
export type SpendRow = { key: string | null; tokens: number; cost: number };

/** A chat's spend is logged with project_id '' and grouped under '', apart from repositories since removed (null). */
const GROUPS = { repo: "CASE WHEN u.project_id = '' THEN '' ELSE p.repo_full_name END", model: 'u.model' } as const;

export async function spendBy(group: keyof typeof GROUPS, since: Date): Promise<SpendRow[]> {
	const db = await appDb();
	const result = await db.execute({
		sql: `SELECT ${GROUPS[group]} AS key, SUM(u.input_tokens + u.output_tokens) AS tokens, SUM(u.cost_usd) AS cost
			FROM usage_log u LEFT JOIN projects p ON p.id = u.project_id
			WHERE u.at >= ? GROUP BY 1 ORDER BY cost DESC`,
		args: [since.toISOString()],
	});
	return result.rows.map((row) => ({ key: row.key == null ? null : String(row.key), tokens: Number(row.tokens), cost: Number(row.cost) }));
}

export async function sessionCalls(id: string): Promise<{ calls: number; tokens: number }> {
	const db = await appDb();
	const result = await db.execute({ sql: 'SELECT COUNT(*) AS calls, COALESCE(SUM(input_tokens + output_tokens), 0) AS tokens FROM usage_log WHERE session_id = ?', args: [id] });
	return { calls: Number(result.rows[0]?.calls ?? 0), tokens: Number(result.rows[0]?.tokens ?? 0) };
}

export async function tokensByMinute(prefix: string, since: Date): Promise<Array<{ minute: string; model: string; input: number; cached: number; output: number; calls: number }>> {
	const db = await appDb();
	const result = await db.execute({
		sql: `SELECT substr(at, 1, 16) AS minute, model, SUM(input_tokens) AS input, SUM(cached_tokens) AS cached, SUM(output_tokens) AS output, COUNT(*) AS calls
			FROM usage_log WHERE at >= ? AND model LIKE ? GROUP BY 1, 2 ORDER BY 1`,
		args: [since.toISOString(), `${prefix.replace(/[%_]/g, '')}%`],
	});
	return result.rows.map((row) => ({
		minute: String(row.minute),
		model: String(row.model),
		input: Number(row.input),
		cached: Number(row.cached ?? 0),
		output: Number(row.output),
		calls: Number(row.calls),
	}));
}

export async function spendByMinute(since: Date): Promise<Array<{ minute: string; model: string | null; tokens: number; cost: number }>> {
	const db = await appDb();
	const result = await db.execute({
		sql: `SELECT substr(at, 1, 16) AS minute, model, SUM(input_tokens + output_tokens) AS tokens, SUM(cost_usd) AS cost
			FROM usage_log WHERE at >= ? GROUP BY 1, 2 ORDER BY 1`,
		args: [since.toISOString()],
	});
	return result.rows.map((row) => ({
		minute: String(row.minute),
		model: row.model == null ? null : String(row.model),
		tokens: Number(row.tokens),
		cost: Number(row.cost),
	}));
}

export type NewSession = Pick<SessionRecord, 'id' | 'projectId' | 'title' | 'model' | 'reasoning' | 'branch' | 'baseBranch' | 'baseSha' | 'planMode'> &
	Partial<Pick<SessionRecord, 'spaceId' | 'brief' | 'review' | 'automationId' | 'route' | 'runOn' | 'auto'>> & { prUrl?: string };

/** A chat has no repository, and a task whose repository is gone is left out; todos_json and joins_json are kept apart and read on demand. */
const SESSION_COLUMNS =
	's.id, s.project_id, s.title, s.model, s.reasoning, s.route_json, s.branch, s.base_branch, s.base_sha, s.pushed_sha, s.pr_url, s.error_message, s.checkpoint_at, s.created_at, s.status, s.machine_state, s.follow_json, s.input_tokens, s.output_tokens, s.cost_usd, s.cached_tokens, s.legacy_setup, s.plan_mode, s.pinned_at, s.pr_json, s.last_input, s.last_input_at, s.asking, s.plan, s.space_id, s.resolved_at, s.stopped_at, s.brief, s.handing_brief, s.last_reply, s.reported_state, s.review_json, s.automation_id, s.run_on, s.review_skip_json, s.auto_json';
const SELECT = `SELECT ${SESSION_COLUMNS}, p.repo_full_name AS repo FROM sessions s LEFT JOIN projects p ON p.id = s.project_id WHERE (s.project_id = '' OR p.id IS NOT NULL)`;

export async function insertSession(session: NewSession): Promise<void> {
	const db = await appDb();
	await db.execute({
		sql: `INSERT INTO sessions (id, project_id, flue_conversation_id, status, model, reasoning, title, branch, base_branch, base_sha, plan_mode, created_at, space_id, brief, review_json, pr_url, automation_id, route_json, run_on, auto_json)
			VALUES (?, ?, ?, 'stopped', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		args: [
			session.id,
			session.projectId ?? '',
			session.id,
			session.model,
			session.reasoning,
			session.title,
			session.branch,
			session.baseBranch,
			session.baseSha,
			session.planMode ? 1 : 0,
			new Date().toISOString(),
			session.spaceId ?? null,
			session.brief ?? null,
			session.review ? JSON.stringify(session.review) : null,
			session.prUrl ?? null,
			session.automationId ?? null,
			session.route ? JSON.stringify(session.route) : null,
			session.runOn === 'host' ? 'host' : null,
			session.auto ? JSON.stringify(session.auto) : null,
		],
	});
	announce({ kind: 'sessions' });
	if (session.spaceId) announce({ kind: 'space', id: session.spaceId, what: 'threads' });
}

export async function listThreadRecords(spaceId: string): Promise<SessionRecord[]> {
	const db = await appDb();
	const result = await db.execute({ sql: `${SELECT} AND s.space_id = ? AND s.base_sha IS NOT NULL ORDER BY s.created_at DESC`, args: [spaceId] });
	return result.rows.map((row) => toRecord(row as Row));
}

export async function listSpaceThreadRecords(): Promise<SessionRecord[]> {
	const db = await appDb();
	const result = await db.execute(`${SELECT} AND s.space_id IS NOT NULL AND s.base_sha IS NOT NULL ORDER BY s.created_at DESC`);
	return result.rows.map((row) => toRecord(row as Row));
}

export async function listSessionsWithPr(): Promise<SessionRecord[]> {
	const db = await appDb();
	const result = await db.execute(`${SELECT} AND s.base_sha IS NOT NULL AND s.pr_url IS NOT NULL ORDER BY s.created_at DESC`);
	return result.rows.map((row) => toRecord(row as Row));
}

export async function listSessionSummaries(): Promise<Array<{ id: string; title: string; spaceId: string | null; projectId: string; repo: string }>> {
	const db = await appDb();
	const result = await db.execute(
		"SELECT s.id, s.title, s.space_id, s.project_id, p.repo_full_name AS repo FROM sessions s LEFT JOIN projects p ON p.id = s.project_id WHERE (s.project_id = '' OR p.id IS NOT NULL) AND s.base_sha IS NOT NULL ORDER BY s.created_at DESC",
	);
	return result.rows.map((row) => ({
		id: String(row.id),
		title: String(row.title),
		spaceId: optional(row.space_id),
		projectId: row.project_id ? String(row.project_id) : '',
		repo: String(row.repo ?? ''),
	}));
}

export async function existingSessionIds(ids: string[]): Promise<Set<string>> {
	if (!ids.length) return new Set();
	const db = await appDb();
	const result = await db.execute({
		sql: `SELECT id FROM sessions WHERE id IN (${ids.map(() => '?').join(', ')})`,
		args: ids,
	});
	return new Set(result.rows.map((row) => String(row.id)));
}

const SESSION_FIXED_COLUMNS =
	's.id, s.project_id, s.title, s.model, s.reasoning, s.route_json, s.branch, s.base_branch, s.base_sha, s.pushed_sha, s.pr_url, s.error_message, s.checkpoint_at, s.created_at, s.status, s.machine_state, s.follow_json, s.input_tokens, s.output_tokens, s.cost_usd, s.cached_tokens, s.legacy_setup, s.plan_mode, s.pinned_at, s.pr_json, s.last_input_at, s.asking, s.space_id, s.resolved_at, s.stopped_at, s.reported_state, s.review_json, s.automation_id, s.run_on, s.review_skip_json, s.auto_json';

export async function listSessionRowRecords(options: { replyChars?: number; textChars?: number; wholeReplyThreads?: number } = {}): Promise<SessionRecord[]> {
	const db = await appDb();
	const replyChars = options.replyChars ?? ROW_TEXT_CHARS.lastReply;
	const textChars = options.textChars ?? ROW_TEXT_CHARS.lastInput;
	const whole = options.wholeReplyThreads ?? WHOLE_REPLY_THREADS;
	if (whole > 0) {
		const sql = `WITH ranked AS (
				SELECT s.rowid AS rid, ROW_NUMBER() OVER (PARTITION BY s.space_id ORDER BY s.created_at DESC, s.rowid ASC) AS rn
				FROM sessions s LEFT JOIN projects p ON p.id = s.project_id
				WHERE (s.project_id = '' OR p.id IS NOT NULL) AND s.space_id IS NOT NULL AND s.base_sha IS NOT NULL
			)
			SELECT ${SESSION_FIXED_COLUMNS},
				substr(s.last_input, 1, ?) AS last_input,
				substr(s.plan, 1, ?) AS plan,
				substr(s.brief, 1, ?) AS brief,
				substr(s.handing_brief, 1, ?) AS handing_brief,
				CASE WHEN r.rn <= ? THEN s.last_reply ELSE substr(s.last_reply, 1, ?) END AS last_reply,
				p.repo_full_name AS repo
			FROM sessions s
			LEFT JOIN ranked r ON r.rid = s.rowid
			LEFT JOIN projects p ON p.id = s.project_id
			WHERE (s.project_id = '' OR p.id IS NOT NULL) AND s.base_sha IS NOT NULL
			ORDER BY s.created_at DESC, s.rowid ASC`;
		const result = await db.execute({ sql, args: [textChars + 1, textChars + 1, textChars + 1, textChars + 1, whole, replyChars + 1] });
		return result.rows.map((row) => toRecord(row as Row));
	}
	const sql = `SELECT ${SESSION_FIXED_COLUMNS},
			substr(s.last_input, 1, ?) AS last_input,
			substr(s.plan, 1, ?) AS plan,
			substr(s.brief, 1, ?) AS brief,
			substr(s.handing_brief, 1, ?) AS handing_brief,
			substr(s.last_reply, 1, ?) AS last_reply,
			p.repo_full_name AS repo
		FROM sessions s LEFT JOIN projects p ON p.id = s.project_id
		WHERE (s.project_id = '' OR p.id IS NOT NULL) AND s.base_sha IS NOT NULL
		ORDER BY s.created_at DESC, s.rowid ASC`;
	const result = await db.execute({ sql, args: [textChars + 1, textChars + 1, textChars + 1, textChars + 1, replyChars + 1] });
	return result.rows.map((row) => toRecord(row as Row));
}

export async function listSessionRecords(): Promise<SessionRecord[]> {
	const db = await appDb();
	const result = await db.execute(`${SELECT} AND s.base_sha IS NOT NULL ORDER BY s.created_at DESC, s.rowid ASC`);
	return result.rows.map((row) => toRecord(row as Row));
}

export async function getSessionRecord(id: string): Promise<SessionRecord | null> {
	const db = await appDb();
	const result = await db.execute({ sql: `${SELECT} AND s.id = ?`, args: [id] });
	return result.rows[0] ? toRecord(result.rows[0] as Row) : null;
}

export async function sessionExists(id: string): Promise<boolean> {
	const db = await appDb();
	const result = await db.execute({
		sql: "SELECT 1 FROM sessions s LEFT JOIN projects p ON p.id = s.project_id WHERE (s.project_id = '' OR p.id IS NOT NULL) AND s.id = ? LIMIT 1",
		args: [id],
	});
	return result.rows.length > 0;
}

const columns = {
	title: 'title',
	model: 'model',
	reasoning: 'reasoning',
	routeJson: 'route_json',
	prUrl: 'pr_url',
	machineState: 'machine_state',
	checkpointAt: 'checkpoint_at',
	errorMessage: 'error_message',
	followState: 'follow_json',
	pinnedAt: 'pinned_at',
	pullRequestJson: 'pr_json',
	lastInput: 'last_input',
	lastInputAt: 'last_input_at',
	asking: 'asking',
	plan: 'plan',
	spaceId: 'space_id',
	resolvedAt: 'resolved_at',
	stoppedAt: 'stopped_at',
	reportedState: 'reported_state',
	brief: 'brief',
	lastReply: 'last_reply',
	baseSha: 'base_sha',
	pushedSha: 'pushed_sha',
	branch: 'branch',
	projectId: 'project_id',
	baseBranch: 'base_branch',
	reviewJson: 'review_json',
	reviewSkipJson: 'review_skip_json',
	runOn: 'run_on',
	autoJson: 'auto_json',
} as const;

const META_ONLY = new Set(['title', 'pinnedAt', 'model', 'reasoning', 'routeJson', 'planMode', 'autoJson']);

/** `failed: false` clears either failure; `failure` sets one. */
export type SessionUpdate = Partial<{ [K in keyof typeof columns]: string | null }> & { failed?: false; failure?: Failure; planMode?: boolean };

export type Failure = keyof typeof FAILURE_STATUS;

export async function updateSession(id: string, update: SessionUpdate): Promise<void> {
	const entries = Object.entries(columns).filter(([key]) => key in update);
	const sets = entries.map(([, column]) => `${column} = ?`);
	const args: Array<string | number | null> = entries.map(([key]) => update[key as keyof typeof columns] ?? null);
	if (update.failure !== undefined || update.failed !== undefined) {
		sets.push('status = ?');
		args.push(update.failure ? FAILURE_STATUS[update.failure] : 'stopped');
	}
	if (update.planMode !== undefined) {
		sets.push('plan_mode = ?');
		args.push(update.planMode ? 1 : 0);
	}
	if (sets.length === 0) return;
	const db = await appDb();
	await db.execute({ sql: `UPDATE sessions SET ${sets.join(', ')} WHERE id = ?`, args: [...args, id] });
	const metaOnly =
		update.failure === undefined &&
		update.failed === undefined &&
		entries.every(([key]) => META_ONLY.has(key));
	announce({ kind: 'task', id, what: metaOnly ? 'meta' : 'state' });
}

/*
 * A queued thread's brief moves to `handing_brief` while it is handed to its agent, in one write, so a note sent meanwhile
 * either joins the brief before it goes or finds it gone, and a restart in between puts it back in the queue.
 */

/** The brief, now being handed over; null when the thread was no longer queued. */
export async function takeBrief(id: string): Promise<string | null> {
	const db = await appDb();
	const result = await db.execute({ sql: 'UPDATE sessions SET handing_brief = brief, brief = NULL WHERE id = ? AND brief IS NOT NULL RETURNING handing_brief', args: [id] });
	announce({ kind: 'task', id, what: 'state' });
	return optional(result.rows[0]?.handing_brief);
}

/** False when the thread has no brief waiting, so the note goes as a message instead. */
export async function appendBrief(id: string, note: string): Promise<boolean> {
	const db = await appDb();
	const result = await db.execute({ sql: "UPDATE sessions SET brief = brief || char(10) || char(10) || ? WHERE id = ? AND brief IS NOT NULL", args: [note, id] });
	return result.rowsAffected > 0;
}

/** Delivered, the brief is let go; turned away, it goes back in the queue ahead of anything added since. */
export async function settleBrief(id: string, delivered: boolean): Promise<void> {
	const db = await appDb();
	await db.execute({
		sql: delivered
			? 'UPDATE sessions SET handing_brief = NULL WHERE id = ?'
			: `UPDATE sessions SET brief = CASE WHEN brief IS NULL THEN handing_brief ELSE handing_brief || char(10) || char(10) || brief END, handing_brief = NULL WHERE id = ? AND handing_brief IS NOT NULL`,
		args: [id],
	});
	announce({ kind: 'task', id, what: 'state' });
}

/** At startup: briefs a stopped server was handing over go back to waiting. Returns those threads. */
export async function requeueHandedBriefs(): Promise<Array<{ id: string; spaceId: string | null }>> {
	const db = await appDb();
	const result = await db.execute(
		`UPDATE sessions SET brief = CASE WHEN brief IS NULL THEN handing_brief ELSE handing_brief || char(10) || char(10) || brief END, handing_brief = NULL WHERE handing_brief IS NOT NULL RETURNING id, space_id`,
	);
	return result.rows.map((row) => ({ id: String(row.id), spaceId: optional(row.space_id) }));
}

/** Clears the failure only when it is of this kind, with its message. */
export async function clearFailure(id: string, kind: Failure): Promise<void> {
	const db = await appDb();
	const result = await db.execute({ sql: "UPDATE sessions SET status = 'stopped', error_message = NULL WHERE id = ? AND status = ?", args: [id, FAILURE_STATUS[kind]] });
	if (result.rowsAffected > 0) announce({ kind: 'task', id, what: 'state' });
}

/** Kept apart from the record, which every page reads. */
export async function getSessionTodos(id: string): Promise<string | null> {
	const db = await appDb();
	const result = await db.execute({ sql: 'SELECT todos_json FROM sessions WHERE id = ?', args: [id] });
	return optional(result.rows[0]?.todos_json);
}

/** Announced on its own, so only the pill refetches as the agent ticks items off. */
export async function setSessionTodos(id: string, json: string | null): Promise<void> {
	const db = await appDb();
	await db.execute({ sql: 'UPDATE sessions SET todos_json = ? WHERE id = ?', args: [json, id] });
	announce({ kind: 'task', id, what: 'todos' });
}

export async function getSessionJoins(id: string): Promise<string | null> {
	const db = await appDb();
	const result = await db.execute({ sql: 'SELECT joins_json FROM sessions WHERE id = ?', args: [id] });
	return optional(result.rows[0]?.joins_json);
}

export async function setSessionJoins(id: string, json: string): Promise<void> {
	const db = await appDb();
	await db.execute({ sql: 'UPDATE sessions SET joins_json = ? WHERE id = ?', args: [json, id] });
	announce({ kind: 'task', id, what: 'joins' });
}

export async function deleteSessionRecord(id: string): Promise<void> {
	const db = await appDb();
	await db.batch(
		[
			...['DELETE FROM sessions WHERE id = ?', 'DELETE FROM pages WHERE session_id = ?', 'DELETE FROM output_index WHERE session_id = ?', 'DELETE FROM deleted_outputs WHERE session_id = ?', 'DELETE FROM mail_approvals WHERE session_id = ?', 'DELETE FROM response_traces WHERE session_id = ?', 'DELETE FROM settled_trace_submissions WHERE session_id = ?', 'DELETE FROM pull_requests WHERE session_id = ?', 'DELETE FROM task_gate_state WHERE session_id = ?', 'DELETE FROM prune_state WHERE session_id = ?', 'DELETE FROM review_findings WHERE session_id = ?', 'DELETE FROM review_runs WHERE session_id = ?', 'DELETE FROM tool_approvals WHERE session_id = ?', 'DELETE FROM space_thread_channels WHERE session_id = ?', 'DELETE FROM skill_events WHERE session_id = ?', 'DELETE FROM skill_pr_links WHERE session_id = ?'].map((sql) => ({ sql, args: [id] })),
			{ sql: 'INSERT OR REPLACE INTO deleted_sessions (session_id, deleted_at) VALUES (?, ?)', args: [id, new Date().toISOString()] },
		],
		'write',
	);
	announce({ kind: 'sessions' });
}

/** So its id is never given to a new task: storage cleanup removes what is left under it. */
export async function wasDeleted(id: string): Promise<boolean> {
	const db = await appDb();
	return (await db.execute({ sql: 'SELECT 1 FROM deleted_sessions WHERE session_id = ?', args: [id] })).rows.length > 0;
}

/** Tasks this database deleted. Storage cleanup removes what is left of these and of no others. */
export async function deletedSessionIds(): Promise<Set<string>> {
	const db = await appDb();
	const result = await db.execute('SELECT session_id FROM deleted_sessions');
	return new Set(result.rows.map((row) => String(row.session_id)));
}
