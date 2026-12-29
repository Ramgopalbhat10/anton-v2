import { appDb } from './client.ts';

/** `golden`: written by hand with what good looks like; `real`: a past task's first message, whose merged pull request is the reference. */
export type EvalCaseKind = 'golden' | 'real';

export type SkillEvalCase = {
	id: string;
	skill: string;
	kind: EvalCaseKind;
	projectId: string;
	prompt: string;
	expectation: string | null;
	baseSha: string | null;
	sourceSessionId: string | null;
	sourcePrUrl: string | null;
	createdAt: string;
};

export type SkillEvalStatus = 'running' | 'done' | 'stopped';

export type SkillEval = { id: string; skill: string; status: SkillEvalStatus; createdAt: string; finishedAt: string | null; draftFix: string | null; draftAt: string | null };

/** `model`: the blind judge picks; `you`: the pair waits for you to pick without knowing which arm had the skill. */
export type EvalGrader = 'model' | 'you';
export type EvalRunStatus = 'queued' | 'running' | 'judging' | 'waiting_you' | 'done' | 'failed';
export type EvalVerdict = 'with' | 'without' | 'tie';

export type SkillEvalRun = {
	id: string;
	evalId: string;
	position: number;
	caseId: string;
	caseKind: EvalCaseKind;
	grader: EvalGrader;
	withSession: string;
	withoutSession: string;
	/** Which arm shows as A; drawn at random so neither judge can learn a side. */
	aIsWith: boolean;
	status: EvalRunStatus;
	verdict: EvalVerdict | null;
	reason: string | null;
	withPatch: string | null;
	withoutPatch: string | null;
	withCost: number | null;
	withoutCost: number | null;
	withActivated: boolean | null;
	judgeCost: number | null;
	error: string | null;
	startedAt: string | null;
	decidedAt: string | null;
};

type Row = Record<string, unknown>;
const text = (value: unknown) => (value == null ? null : String(value));
const num = (value: unknown) => (value == null ? null : Number(value));

const toCase = (row: Row): SkillEvalCase => ({
	id: String(row.id),
	skill: String(row.skill),
	kind: String(row.kind) === 'golden' ? 'golden' : 'real',
	projectId: String(row.project_id),
	prompt: String(row.prompt),
	expectation: text(row.expectation),
	baseSha: text(row.base_sha),
	sourceSessionId: text(row.source_session_id),
	sourcePrUrl: text(row.source_pr_url),
	createdAt: String(row.created_at),
});

const toEval = (row: Row): SkillEval => ({
	id: String(row.id),
	skill: String(row.skill),
	status: String(row.status) as SkillEvalStatus,
	createdAt: String(row.created_at),
	finishedAt: text(row.finished_at),
	draftFix: text(row.draft_fix),
	draftAt: text(row.draft_at),
});

const toRun = (row: Row): SkillEvalRun => ({
	id: String(row.id),
	evalId: String(row.eval_id),
	position: Number(row.position),
	caseId: String(row.case_id),
	caseKind: String(row.case_kind) === 'golden' ? 'golden' : 'real',
	grader: String(row.grader) === 'you' ? 'you' : 'model',
	withSession: String(row.with_session),
	withoutSession: String(row.without_session),
	aIsWith: Number(row.a_is_with) === 1,
	status: String(row.status) as EvalRunStatus,
	verdict: text(row.verdict) as EvalVerdict | null,
	reason: text(row.reason),
	withPatch: text(row.with_patch),
	withoutPatch: text(row.without_patch),
	withCost: num(row.with_cost),
	withoutCost: num(row.without_cost),
	withActivated: row.with_activated == null ? null : Number(row.with_activated) === 1,
	judgeCost: num(row.judge_cost),
	error: text(row.error),
	startedAt: text(row.started_at),
	decidedAt: text(row.decided_at),
});

export async function saveEvalCase(item: SkillEvalCase): Promise<void> {
	const db = await appDb();
	await db.execute({
		sql: `INSERT INTO skill_eval_cases (id, skill, kind, project_id, prompt, expectation, base_sha, source_session_id, source_pr_url, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		args: [item.id, item.skill, item.kind, item.projectId, item.prompt, item.expectation, item.baseSha, item.sourceSessionId, item.sourcePrUrl, item.createdAt],
	});
}

export async function deleteEvalCase(id: string): Promise<void> {
	const db = await appDb();
	await db.execute({ sql: "DELETE FROM skill_eval_cases WHERE id = ? AND kind = 'golden'", args: [id] });
}

export async function evalCasesFor(skill: string): Promise<SkillEvalCase[]> {
	const db = await appDb();
	const result = await db.execute({ sql: 'SELECT * FROM skill_eval_cases WHERE skill = ? ORDER BY created_at', args: [skill] });
	return result.rows.map((row) => toCase(row as Row));
}

export async function getEvalCase(id: string): Promise<SkillEvalCase | null> {
	const db = await appDb();
	const row = (await db.execute({ sql: 'SELECT * FROM skill_eval_cases WHERE id = ?', args: [id] })).rows[0];
	return row ? toCase(row as Row) : null;
}

/** An eval and its runs, written together so a half-planned eval never starts. */
export async function saveEval(item: SkillEval, cases: SkillEvalCase[], runs: SkillEvalRun[]): Promise<void> {
	const db = await appDb();
	await db.batch(
		[
			{ sql: 'INSERT INTO skill_evals (id, skill, status, created_at) VALUES (?, ?, ?, ?)', args: [item.id, item.skill, item.status, item.createdAt] },
			...cases.map((entry) => ({
				sql: `INSERT OR IGNORE INTO skill_eval_cases (id, skill, kind, project_id, prompt, expectation, base_sha, source_session_id, source_pr_url, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
				args: [entry.id, entry.skill, entry.kind, entry.projectId, entry.prompt, entry.expectation, entry.baseSha, entry.sourceSessionId, entry.sourcePrUrl, entry.createdAt],
			})),
			...runs.map((run) => ({
				sql: `INSERT INTO skill_eval_runs (id, eval_id, position, case_id, case_kind, grader, with_session, without_session, a_is_with, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
				args: [run.id, run.evalId, run.position, run.caseId, run.caseKind, run.grader, run.withSession, run.withoutSession, run.aIsWith ? 1 : 0, run.status],
			})),
		],
		'write',
	);
}

export async function getEval(id: string): Promise<SkillEval | null> {
	const db = await appDb();
	const row = (await db.execute({ sql: 'SELECT * FROM skill_evals WHERE id = ?', args: [id] })).rows[0];
	return row ? toEval(row as Row) : null;
}

export async function evalsFor(skill: string): Promise<SkillEval[]> {
	const db = await appDb();
	const result = await db.execute({ sql: 'SELECT * FROM skill_evals WHERE skill = ? ORDER BY created_at DESC', args: [skill] });
	return result.rows.map((row) => toEval(row as Row));
}

export async function runningEvals(): Promise<SkillEval[]> {
	const db = await appDb();
	const result = await db.execute("SELECT * FROM skill_evals WHERE status = 'running' ORDER BY created_at");
	return result.rows.map((row) => toEval(row as Row));
}

export async function updateEval(id: string, fields: Partial<Pick<SkillEval, 'status' | 'finishedAt' | 'draftFix' | 'draftAt'>>): Promise<void> {
	const columns: Record<string, string> = { status: 'status', finishedAt: 'finished_at', draftFix: 'draft_fix', draftAt: 'draft_at' };
	const entries = Object.entries(fields).filter(([key]) => key in columns);
	if (!entries.length) return;
	const db = await appDb();
	await db.execute({ sql: `UPDATE skill_evals SET ${entries.map(([key]) => `${columns[key]} = ?`).join(', ')} WHERE id = ?`, args: [...entries.map(([, value]) => value ?? null), id] });
}

export async function evalRuns(evalId: string): Promise<SkillEvalRun[]> {
	const db = await appDb();
	const result = await db.execute({ sql: 'SELECT * FROM skill_eval_runs WHERE eval_id = ? ORDER BY position', args: [evalId] });
	return result.rows.map((row) => toRun(row as Row));
}

export async function getEvalRun(id: string): Promise<SkillEvalRun | null> {
	const db = await appDb();
	const row = (await db.execute({ sql: 'SELECT * FROM skill_eval_runs WHERE id = ?', args: [id] })).rows[0];
	return row ? toRun(row as Row) : null;
}

const RUN_COLUMNS: Record<string, string> = {
	status: 'status',
	verdict: 'verdict',
	reason: 'reason',
	withPatch: 'with_patch',
	withoutPatch: 'without_patch',
	withCost: 'with_cost',
	withoutCost: 'without_cost',
	withActivated: 'with_activated',
	judgeCost: 'judge_cost',
	error: 'error',
	startedAt: 'started_at',
	decidedAt: 'decided_at',
};

export async function updateEvalRun(id: string, fields: Partial<Omit<SkillEvalRun, 'id' | 'evalId' | 'position' | 'caseId' | 'caseKind' | 'grader' | 'withSession' | 'withoutSession' | 'aIsWith'>>): Promise<void> {
	const entries = Object.entries(fields).filter(([key]) => key in RUN_COLUMNS);
	if (!entries.length) return;
	const db = await appDb();
	const value = (entry: unknown) => (typeof entry === 'boolean' ? (entry ? 1 : 0) : (entry ?? null));
	await db.execute({ sql: `UPDATE skill_eval_runs SET ${entries.map(([key]) => `${RUN_COLUMNS[key]} = ?`).join(', ')} WHERE id = ?`, args: [...entries.map(([, entry]) => value(entry)), id] as never });
}

/** Each replay pair has a dedicated task on each side. */
export async function evalSkillsFor(sessionId: string): Promise<{ withheld: string[]; tested?: string }> {
	const db = await appDb();
	const { rows } = await db.execute({
		sql: `SELECT e.skill, r.with_session, r.without_session FROM skill_eval_runs r JOIN skill_evals e ON e.id = r.eval_id
			WHERE r.without_session = ? OR r.with_session = ?`,
		args: [sessionId, sessionId],
	});
	const tested = rows.find((row) => row.with_session === sessionId);
	return {
		withheld: rows.filter((row) => row.without_session === sessionId).map((row) => String(row.skill)),
		tested: tested ? String(tested.skill) : undefined,
	};
}

export async function isEvalArm(sessionId: string): Promise<boolean> {
	const db = await appDb();
	const result = await db.execute({ sql: 'SELECT 1 FROM skill_eval_runs WHERE with_session = ? OR without_session = ? LIMIT 1', args: [sessionId, sessionId] });
	return result.rows.length > 0;
}

/** Every replay task, so the usage numbers leave them out. */
export async function evalArmSessions(): Promise<Set<string>> {
	const db = await appDb();
	const result = await db.execute('SELECT with_session, without_session FROM skill_eval_runs');
	return new Set(result.rows.flatMap((row) => [String((row as Row).with_session), String((row as Row).without_session)]));
}
