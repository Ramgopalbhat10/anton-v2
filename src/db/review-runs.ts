import { randomUUID } from 'node:crypto';
import type { ShadowVerdict } from '../core/review-rules.ts';
import { appDb } from './client.ts';

/** One pull request review Anton ran. `postedAt` is null until it posts; one that never posts stays unfinished. */
export type ReviewRun = {
	id: string;
	sessionId: string;
	repo: string;
	prUrl: string;
	head: string | null;
	model: string | null;
	automatic: boolean;
	startedAt: string;
	postedAt: string | null;
	findings: number;
	flags: number;
	cost: number;
	verdict: ShadowVerdict | null;
};

type Row = Record<string, unknown>;

function toRun(row: Row): ReviewRun {
	let verdict: ShadowVerdict | null = null;
	try {
		verdict = row.verdict_json ? (JSON.parse(String(row.verdict_json)) as ShadowVerdict) : null;
	} catch {
		verdict = null;
	}
	return {
		id: String(row.id),
		sessionId: String(row.session_id),
		repo: String(row.repo),
		prUrl: String(row.pr_url),
		head: row.head == null ? null : String(row.head),
		model: row.model == null ? null : String(row.model),
		automatic: Number(row.automatic) === 1,
		startedAt: String(row.started_at),
		postedAt: row.posted_at == null ? null : String(row.posted_at),
		findings: Number(row.findings ?? 0),
		flags: Number(row.flags ?? 0),
		cost: Number(row.cost_usd ?? 0),
		verdict,
	};
}

export async function startReviewRun(run: Pick<ReviewRun, 'sessionId' | 'repo' | 'prUrl' | 'head' | 'model' | 'automatic'>, at = new Date()): Promise<string> {
	const db = await appDb();
	const id = randomUUID();
	await db.execute({
		sql: 'INSERT INTO review_runs (id, session_id, repo, pr_url, head, model, automatic, started_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
		args: [id, run.sessionId, run.repo, run.prUrl, run.head, run.model, run.automatic ? 1 : 0, at.toISOString()],
	});
	return id;
}

/** The task's latest review that has not posted yet. */
export async function openReviewRun(sessionId: string): Promise<ReviewRun | null> {
	const db = await appDb();
	const result = await db.execute({ sql: 'SELECT * FROM review_runs WHERE session_id = ? AND posted_at IS NULL ORDER BY started_at DESC LIMIT 1', args: [sessionId] });
	return result.rows[0] ? toRun(result.rows[0] as Row) : null;
}

/** Its cost is what the task spent between its start and now: a review runs while the task does nothing else. */
export async function finishReviewRun(id: string, { findings, flags, verdict }: { findings: number; flags: number; verdict: ShadowVerdict | null }, at = new Date()): Promise<ReviewRun | null> {
	const db = await appDb();
	await db.execute({
		sql: `UPDATE review_runs SET posted_at = ?, findings = ?, flags = ?, verdict_json = ?,
			cost_usd = (SELECT COALESCE(SUM(cost_usd), 0) FROM usage_log WHERE usage_log.session_id = review_runs.session_id AND usage_log.at >= review_runs.started_at AND usage_log.at <= ?)
			WHERE id = ?`,
		args: [at.toISOString(), findings, flags, verdict ? JSON.stringify(verdict) : null, at.toISOString(), id],
	});
	const result = await db.execute({ sql: 'SELECT * FROM review_runs WHERE id = ?', args: [id] });
	return result.rows[0] ? toRun(result.rows[0] as Row) : null;
}

export async function setRunVerdict(id: string, verdict: ShadowVerdict): Promise<void> {
	const db = await appDb();
	await db.execute({ sql: 'UPDATE review_runs SET verdict_json = ? WHERE id = ?', args: [JSON.stringify(verdict), id] });
}

/** What a pull request's reviews have cost, those still running included. */
export async function pullReviewSpend(prUrl: string): Promise<number> {
	const db = await appDb();
	const result = await db.execute({
		sql: `SELECT COALESCE(SUM(CASE WHEN r.posted_at IS NOT NULL THEN r.cost_usd ELSE
			(SELECT COALESCE(SUM(u.cost_usd), 0) FROM usage_log u WHERE u.session_id = r.session_id AND u.at >= r.started_at) END), 0) AS cost
			FROM review_runs r WHERE r.pr_url = ?`,
		args: [prUrl],
	});
	return Number(result.rows[0]?.cost ?? 0);
}

export async function latestPostedRun(prUrl: string): Promise<ReviewRun | null> {
	const db = await appDb();
	const result = await db.execute({ sql: 'SELECT * FROM review_runs WHERE pr_url = ? AND posted_at IS NOT NULL ORDER BY posted_at DESC LIMIT 1', args: [prUrl] });
	return result.rows[0] ? toRun(result.rows[0] as Row) : null;
}

export async function latestPostedRuns(prUrls: string[]): Promise<Map<string, ReviewRun>> {
	const byUrl = new Map<string, ReviewRun>();
	if (prUrls.length === 0) return byUrl;
	const db = await appDb();
	const unique = [...new Set(prUrls)];
	for (let at = 0; at < unique.length; at += 400) {
		const slice = unique.slice(at, at + 400);
		const marks = slice.map(() => '?').join(', ');
		const result = await db.execute({ sql: `SELECT * FROM review_runs WHERE pr_url IN (${marks}) AND posted_at IS NOT NULL ORDER BY posted_at DESC`, args: slice });
		for (const row of result.rows) {
			const run = toRun(row as Row);
			if (!byUrl.has(run.prUrl)) byUrl.set(run.prUrl, run);
		}
	}
	return byUrl;
}

export async function listReviewRuns(since: Date): Promise<ReviewRun[]> {
	const db = await appDb();
	const result = await db.execute({ sql: 'SELECT * FROM review_runs WHERE started_at >= ? ORDER BY started_at DESC', args: [since.toISOString()] });
	return result.rows.map((row) => toRun(row as Row));
}
