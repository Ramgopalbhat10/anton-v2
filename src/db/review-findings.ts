import { randomUUID } from 'node:crypto';
import type { Evidence, FindingKind, FindingResolver, FindingSource, FindingStatus, SecondOpinion, Severity } from '../core/findings.ts';
import { appDb } from './client.ts';

export type FindingRecord = {
	id: string;
	sessionId: string;
	/** Per task, from 1: the agent answers it as `bug-<number>`. */
	number: number;
	source: FindingSource;
	/** The reviewer subagent's run that found it. */
	runId: string | null;
	prUrl: string | null;
	head: string | null;
	severity: Severity;
	kind: FindingKind;
	title: string;
	body: string;
	exploit: string | null;
	evidence: Evidence | null;
	/** The command run and what it printed, or a failing test: what a fix must turn green. */
	repro: string | null;
	/** Another model's reading of it, when one was asked (`src/services/git/second-opinion.ts`). */
	second: SecondOpinion | null;
	path: string | null;
	line: number | null;
	status: FindingStatus;
	resolvedBy: FindingResolver | null;
	note: string | null;
	/** The pull request comment it is, once known (`line-123`). */
	commentId: string | null;
	postedAt: string | null;
	/** Handed to the agent's reply in flight (its own fix severities, a follow-up, or the user's Fix); cleared when it is settled or the reply ends. */
	claimedAt: string | null;
	createdAt: string;
	updatedAt: string;
};

export type NewFinding = Pick<FindingRecord, 'source' | 'runId' | 'prUrl' | 'head' | 'severity' | 'kind' | 'title' | 'body' | 'exploit' | 'path' | 'line'> &
	Partial<Pick<FindingRecord, 'evidence' | 'repro'>> & { claimedAt?: string | null };

type Row = Record<string, unknown>;
const text = (value: unknown) => (value == null ? null : String(value));

function secondOf(value: unknown): SecondOpinion | null {
	if (value == null) return null;
	try {
		return JSON.parse(String(value)) as SecondOpinion;
	} catch {
		return null;
	}
}

function toRecord(row: Row): FindingRecord {
	return {
		id: String(row.id),
		sessionId: String(row.session_id),
		number: Number(row.number),
		source: String(row.source) as FindingSource,
		runId: text(row.run_id),
		prUrl: text(row.pr_url),
		head: text(row.head),
		severity: String(row.severity) as Severity,
		kind: String(row.kind) as FindingKind,
		title: String(row.title),
		body: String(row.body),
		exploit: text(row.exploit),
		evidence: text(row.evidence) as Evidence | null,
		repro: text(row.repro),
		second: secondOf(row.second_json),
		path: text(row.path),
		line: row.line == null ? null : Number(row.line),
		status: String(row.status) as FindingStatus,
		resolvedBy: text(row.resolved_by) as FindingResolver | null,
		note: text(row.note),
		commentId: text(row.comment_id),
		postedAt: text(row.posted_at),
		claimedAt: text(row.claimed_at),
		createdAt: String(row.created_at),
		updatedAt: String(row.updated_at),
	};
}

export async function listFindingRecords(sessionId: string): Promise<FindingRecord[]> {
	const db = await appDb();
	const result = await db.execute({ sql: 'SELECT * FROM review_findings WHERE session_id = ? ORDER BY number', args: [sessionId] });
	return result.rows.map((row) => toRecord(row as Row));
}

export async function listFindingsForSessions(sessionIds: string[]): Promise<Map<string, FindingRecord[]>> {
	const bySession = new Map<string, FindingRecord[]>();
	if (sessionIds.length === 0) return bySession;
	const db = await appDb();
	for (let at = 0; at < sessionIds.length; at += 400) {
		const slice = sessionIds.slice(at, at + 400);
		const marks = slice.map(() => '?').join(', ');
		const result = await db.execute({ sql: `SELECT * FROM review_findings WHERE session_id IN (${marks}) ORDER BY number`, args: slice });
		for (const row of result.rows) {
			const record = toRecord(row as Row);
			const list = bySession.get(record.sessionId);
			if (list) list.push(record);
			else bySession.set(record.sessionId, [record]);
		}
	}
	return bySession;
}

/** Pull request reviews' findings since `since`, across every task, each with its task's repository. */
export async function listPullFindingsSince(since: Date): Promise<Array<FindingRecord & { repo: string | null }>> {
	const db = await appDb();
	const result = await db.execute({
		sql: `SELECT f.*, p.repo_full_name AS repo FROM review_findings f LEFT JOIN sessions s ON s.id = f.session_id LEFT JOIN projects p ON p.id = s.project_id
			WHERE f.source = 'pr' AND f.created_at >= ? ORDER BY f.created_at`,
		args: [since.toISOString()],
	});
	return result.rows.map((row) => ({ ...toRecord(row as Row), repo: text((row as Row).repo) }));
}

export async function getFindingRecord(sessionId: string, number: number): Promise<FindingRecord | null> {
	const db = await appDb();
	const result = await db.execute({ sql: 'SELECT * FROM review_findings WHERE session_id = ? AND number = ?', args: [sessionId, number] });
	return result.rows[0] ? toRecord(result.rows[0] as Row) : null;
}

/** Numbers follow on from the task's last, in one write, so two reviews ending together never share one. */
export async function insertFindingRecords(sessionId: string, findings: NewFinding[]): Promise<FindingRecord[]> {
	if (findings.length === 0) return [];
	const db = await appDb();
	const at = new Date().toISOString();
	const ids = findings.map(() => randomUUID());
	await db.batch(
		findings.map((finding, index) => ({
			sql: `INSERT INTO review_findings (id, session_id, number, source, run_id, pr_url, head, severity, kind, title, body, exploit, evidence, repro, path, line, status, claimed_at, created_at, updated_at)
				VALUES (?, ?, (SELECT COALESCE(MAX(number), 0) + 1 FROM review_findings WHERE session_id = ?), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?)`,
			args: [
				ids[index],
				sessionId,
				sessionId,
				finding.source,
				finding.runId,
				finding.prUrl,
				finding.head,
				finding.severity,
				finding.kind,
				finding.title,
				finding.body,
				finding.exploit,
				finding.evidence ?? null,
				finding.repro ?? null,
				finding.path,
				finding.line,
				finding.claimedAt ?? null,
				at,
				at,
			],
		})),
		'write',
	);
	const all = await listFindingRecords(sessionId);
	return ids.map((id) => all.find((record) => record.id === id)!).filter(Boolean);
}

export type FindingChange = Partial<
	Pick<FindingRecord, 'severity' | 'title' | 'body' | 'exploit' | 'evidence' | 'repro' | 'line' | 'head' | 'runId' | 'status' | 'resolvedBy' | 'note' | 'commentId' | 'postedAt' | 'claimedAt'>
> & { second?: SecondOpinion | null };

const COLUMN: Record<keyof FindingChange, string> = {
	severity: 'severity',
	title: 'title',
	body: 'body',
	exploit: 'exploit',
	evidence: 'evidence',
	repro: 'repro',
	second: 'second_json',
	line: 'line',
	head: 'head',
	runId: 'run_id',
	status: 'status',
	resolvedBy: 'resolved_by',
	note: 'note',
	commentId: 'comment_id',
	postedAt: 'posted_at',
	claimedAt: 'claimed_at',
};

export async function updateFindingRecord(id: string, change: FindingChange): Promise<void> {
	const entries = Object.entries(change).filter(([, value]) => value !== undefined) as Array<[keyof FindingChange, unknown]>;
	if (entries.length === 0) return;
	const db = await appDb();
	await db.execute({
		sql: `UPDATE review_findings SET ${entries.map(([name]) => `${COLUMN[name]} = ?`).join(', ')}, updated_at = ? WHERE id = ?`,
		args: [...entries.map(([name, value]) => (name === 'second' ? (value === null ? null : JSON.stringify(value)) : (value as string | number | null))), new Date().toISOString(), id],
	});
}

/** Ends every claim the task's findings hold; true when one did. */
export async function releaseFindingClaims(sessionId: string): Promise<boolean> {
	const db = await appDb();
	const result = await db.execute({ sql: 'UPDATE review_findings SET claimed_at = NULL WHERE session_id = ? AND claimed_at IS NOT NULL', args: [sessionId] });
	return result.rowsAffected > 0;
}
