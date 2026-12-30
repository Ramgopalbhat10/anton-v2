import { announce } from '../../core/changes.ts';
import { InvalidInputError, NotFoundError } from '../../core/errors.ts';
import {
	commentBody,
	type Finding,
	FINDING_MARK,
	FINDING_REF,
	findingRef,
	isFlag,
	type FindingResolver,
	type FindingSource,
	type FindingStatus,
	SEVERITIES,
	type Severity,
	titleOf,
} from '../../core/findings.ts';
import type { PullRequestComment } from '../../core/ports.ts';
import type { Verdict } from '../../core/review-follow-up.ts';
import { type FindingRecord, getFindingRecord, insertFindingRecords, listFindingRecords, type NewFinding, releaseFindingClaims, updateFindingRecord } from '../../db/review-findings.ts';
import { getSessionRecord } from '../../db/sessions.ts';
import { gateSoon } from './review-gate.ts';
import { getProviders } from '../../providers/index.ts';
import { onIdle } from '../tasks/activity.ts';

/*
 * A review's findings used to reach the user only as prose: the reviewer subagent's answer to the agent, or line comments
 * on GitHub. Kept as records, the thread and the pull request panel list them as Bugs the user can act on (fix, quote,
 * mark fixed or invalid, post to GitHub), and the agent's answers settle them.
 */

const changed = (id: string) => {
	announce({ kind: 'task', id, what: 'findings' });
	gateSoon(id);
};

const rank = (finding: Pick<Finding, 'severity'>) => (finding.severity ? SEVERITIES.indexOf(finding.severity) : SEVERITIES.length);
const sameFinding = (record: FindingRecord, finding: Finding) => record.path === finding.path.replace(/^\.?\//, '') && record.title.toLowerCase() === titleOf(finding).toLowerCase();

/**
 * Most severe first. One the task already has open from the same kind of review, at the same file and with the same title,
 * is the same problem reported again (a re-review is told to report what still holds): it is updated, not listed twice.
 * Those of the `claim` severities are the reply's own to fix (Settings › Fix on its own), so the list shows them as
 * being fixed and offers no Fix for them until the reply ends.
 */
export async function recordFindings(
	id: string,
	source: FindingSource,
	findings: Finding[],
	meta: { runId?: string | null; prUrl?: string | null; head?: string | null; claim?: Severity[] } = {},
): Promise<FindingRecord[]> {
	if (findings.length === 0) return [];
	const known = (await listFindingRecords(id)).filter((record) => record.source === source && record.status === 'open');
	const ordered = [...findings].sort((a, b) => rank(a) - rank(b));
	const kept: FindingRecord[] = [];
	const fresh: NewFinding[] = [];
	const at = new Date().toISOString();
	// A flag is for a person to weigh: no reply ever claims one on its own.
	const claimed = (severity: Severity, kind?: Finding['kind']) => (!isFlag(kind) && meta.claim?.includes(severity) ? at : null);
	for (const finding of ordered) {
		const again = known.find((record) => sameFinding(record, finding) && !kept.includes(record));
		if (again) {
			const severity = finding.severity ?? again.severity;
			const update = {
				severity,
				body: finding.body.trim(),
				line: finding.line,
				evidence: finding.evidence ?? again.evidence,
				repro: finding.repro?.trim() || again.repro,
				head: meta.head ?? again.head,
				runId: meta.runId ?? again.runId,
				claimedAt: claimed(severity, again.kind) ?? again.claimedAt,
			};
			await updateFindingRecord(again.id, update);
			kept.push({ ...again, ...update });
			continue;
		}
		fresh.push({
			source,
			runId: meta.runId ?? null,
			prUrl: meta.prUrl ?? null,
			head: meta.head ?? null,
			severity: finding.severity ?? 'medium',
			kind: finding.kind ?? 'bug',
			title: titleOf(finding),
			body: finding.body.trim(),
			exploit: finding.exploit?.trim() || null,
			evidence: finding.evidence ?? null,
			repro: finding.repro?.trim() || null,
			path: finding.path.replace(/^\.?\//, '') || null,
			line: finding.line || null,
			claimedAt: claimed(finding.severity ?? 'medium', finding.kind),
		});
	}
	const added = await insertFindingRecords(id, fresh);
	changed(id);
	return [...kept, ...added].sort((a, b) => rank(a) - rank(b) || a.number - b.number);
}

export type FindingView = FindingRecord & { ref: string; url: string | null };

/** The pull request comment's own link when it is known, else the pull request's. */
function urlOf(record: FindingRecord, prUrl: string | null): string | null {
	const pr = record.prUrl ?? prUrl;
	if (!pr) return null;
	const line = record.commentId?.match(/^line-(\d+)$/)?.[1];
	if (line) return `${pr}#discussion_r${line}`;
	return record.source === 'pr' || record.postedAt ? `${pr}/files` : null;
}

export async function findingsView(id: string): Promise<FindingView[]> {
	const [records, session] = await Promise.all([listFindingRecords(id), getSessionRecord(id)]);
	return records.map((record) => ({ ...record, ref: findingRef(record.number), url: urlOf(record, session?.prUrl ?? null) }));
}

async function findingOf(id: string, number: number): Promise<FindingRecord> {
	const record = await getFindingRecord(id, number);
	if (!record) throw new NotFoundError(`No finding ${findingRef(number)} in this task.`);
	return record;
}

export async function setFindingStatus(id: string, number: number, status: FindingStatus, by: FindingResolver, note?: string | null): Promise<FindingRecord> {
	const record = await findingOf(id, number);
	// A verdict, whoever gives it, ends the reply's claim on it.
	const change = { status, resolvedBy: status === 'open' ? null : by, claimedAt: null, ...(note === undefined ? {} : { note }) };
	await updateFindingRecord(record.id, change);
	changed(id);
	return { ...record, ...change };
}

const STATUS_OF: Record<Verdict, FindingStatus> = { fixed: 'fixed', declined: 'invalid', question: 'open' };

/** The agent's answer to a finding of its reviewer subagent, by `bug-<number>`; null when `ref` names none. */
export async function answerFinding(id: string, ref: string, verdict: Verdict, note: string): Promise<string | null> {
	const number = Number(FINDING_REF.exec(ref)?.[1]);
	if (!Number.isInteger(number)) return null;
	const record = await getFindingRecord(id, number);
	if (!record) throw new InvalidInputError(`Unknown finding "${ref}": pass the id your reviewer gave, such as bug-3.`);
	await setFindingStatus(id, number, STATUS_OF[verdict], 'agent', note);
	if (verdict === 'question') return `Noted on ${ref}; it stays open for the user. Once the rest is done, end your reply by asking the user with the ask tool, with two to four options to pick from.`;
	return `Marked ${ref} ${STATUS_OF[verdict]}.`;
}

/** The agent answered a pull request comment: the finding it is, if any, follows. */
export async function answeredComment(id: string, comment: string, verdict: Verdict, note: string): Promise<void> {
	const record = (await listFindingRecords(id)).find((entry) => entry.commentId === comment);
	if (!record) return;
	await updateFindingRecord(record.id, { status: STATUS_OF[verdict], resolvedBy: verdict === 'question' ? null : 'agent', note, claimedAt: null });
	changed(id);
}

/**
 * Line comments on the pull request are matched to the findings they carry by file and text (the host's review call
 * returns no ids), so an answer to the comment settles its finding. Returns the findings now linked.
 */
export async function linkFindingComments(id: string, prUrl: string, comments: PullRequestComment[]): Promise<FindingRecord[]> {
	const records = await listFindingRecords(id);
	const linked = records.filter((record) => record.commentId);
	const taken = new Set(linked.map((record) => record.commentId));
	let changes = 0;
	for (const record of records) {
		if (record.commentId || !record.path || (record.source === 'pr' ? record.prUrl !== prUrl : !record.postedAt)) continue;
		const match = comments.find((comment) => comment.id.startsWith('line-') && !taken.has(comment.id) && !comment.replyTo && comment.path === record.path && comment.body.includes(record.body));
		if (!match) continue;
		taken.add(match.id);
		await updateFindingRecord(record.id, { commentId: match.id });
		linked.push({ ...record, commentId: match.id });
		changes++;
	}
	if (changes) changed(id);
	return linked;
}

/** How long a review's line comments get to show up on the host before its findings without one count as unposted. */
export const UNPOSTED_GRACE_MS = 2 * 60_000;

/**
 * Open findings of a pull request review that never became a line comment and are the agent's to fix (`fix` severities,
 * no flags), unclaimed and older than the grace. The host folds every line comment into the review body when it refuses
 * one (a line outside the diff, or a stale head), and a body is never sent as a follow-up: PR 546's second review
 * (29 Dec 2026) put two medium findings there, and neither the agent nor read_review_comments ever saw them.
 */
export async function unpostedFindings(id: string, prUrl: string, fix: readonly Severity[], now = Date.now()): Promise<FindingRecord[]> {
	return (await listFindingRecords(id)).filter(
		(record) =>
			record.source === 'pr' &&
			record.prUrl === prUrl &&
			record.status === 'open' &&
			!record.commentId &&
			!record.claimedAt &&
			!isFlag(record.kind) &&
			fix.includes(record.severity) &&
			now - Date.parse(record.createdAt) >= UNPOSTED_GRACE_MS,
	);
}

/** An unposted finding as a comment a follow-up can send, under the id answer_review_comment takes for it. */
export const findingComment = (record: FindingRecord): PullRequestComment => ({
	id: findingRef(record.number),
	author: 'Anton',
	path: record.path,
	line: record.line,
	at: record.createdAt,
	body: commentBody({
		path: record.path ?? '',
		line: record.line ?? 0,
		body: record.body,
		kind: record.kind,
		severity: record.severity,
		exploit: record.exploit ?? undefined,
		evidence: record.evidence ?? undefined,
		repro: record.repro ?? undefined,
	}),
});

/**
 * Posts a finding the pull request does not have yet as a line comment, marked so follow-ups never wake the agent for
 * it: the user asks for a fix with Fix in the list.
 */
export async function postFinding(id: string, number: number): Promise<FindingRecord> {
	const record = await findingOf(id, number);
	const session = await getSessionRecord(id);
	if (!session?.prUrl) throw new InvalidInputError('This task has no pull request to post on yet.');
	if (record.source === 'pr' || record.postedAt) throw new InvalidInputError(`${findingRef(number)} is already on the pull request.`);
	if (!record.path || !record.line) throw new InvalidInputError(`${findingRef(number)} names no line to comment on.`);
	const body = commentBody({
		path: record.path,
		line: record.line,
		body: record.body,
		kind: record.kind,
		severity: record.severity,
		exploit: record.exploit ?? undefined,
		evidence: record.evidence ?? undefined,
		repro: record.repro ?? undefined,
	});
	await getProviders().git.postReview(session.prUrl, {
		commit: null,
		body: `**${record.title}**, from Anton's review before the push.\n\n${FINDING_MARK}`,
		comments: [{ path: record.path, line: record.line, body: `${body}\n\n${FINDING_MARK}` }],
	});
	const postedAt = new Date().toISOString();
	await updateFindingRecord(record.id, { postedAt });
	changed(id);
	return { ...record, postedAt };
}

/**
 * Hands findings to a reply: the user's Fix (sent as their message right after) or a follow-up that sends their comments.
 * A settled one is reopened, as Fix on one Anton declined asks it to be fixed anyway.
 */
export async function claimFindings(id: string, numbers: number[]): Promise<void> {
	const at = new Date().toISOString();
	for (const number of new Set(numbers)) {
		const record = await findingOf(id, number);
		await updateFindingRecord(record.id, { status: 'open', resolvedBy: null, claimedAt: at });
	}
	if (numbers.length) changed(id);
}

/** The findings whose pull request comments a follow-up just sent the agent. */
export async function claimCommentFindings(id: string, commentIds: string[]): Promise<void> {
	const numbers = (await listFindingRecords(id)).filter((record) => record.status === 'open' && record.commentId && commentIds.includes(record.commentId)).map((record) => record.number);
	await claimFindings(id, numbers);
}

/**
 * A reply that ends without answering a finding it was handed leaves it to the user again: nothing is left looking fixed
 * by a reply that is over.
 */
export function releaseClaimsWhenIdle(): void {
	onIdle((id) => {
		void releaseFindingClaims(id)
			.then((released) => released && changed(id))
			.catch(() => undefined);
	});
}
