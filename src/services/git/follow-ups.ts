import type { CheckResult, PullRequestActivity, PullRequestComment } from '../../core/ports.ts';
import type { SessionRecord } from '../../core/types.ts';
import { getProject } from '../../db/projects.ts';
import { getSessionRecord, listSessionRecords, updateSession } from '../../db/sessions.ts';
import { isWorking } from '../tasks/activity.ts';
import { sendToAgent } from '../tasks/agent-runner.ts';
import { budget } from '../models/budget.ts';
import { CLEAN_MARK, REVIEW_MARK } from './code-review.ts';
import { FINDING_MARK, isFlagComment, REPRO_RULE, type Severity, severityOfComment } from '../../core/findings.ts';
import { claimCommentFindings, claimFindings, findingComment, linkFindingComments, unpostedFindings } from './findings.ts';
import { generalSettings } from '../models/general.ts';
import { decide, yesOf } from '../models/decisions.ts';
import { logProblem } from '../../core/log.ts';
import { withFailureExcerpts } from './ci-log.ts';
import { readPullRequest } from './pr-status.ts';
import { ANSWER_MARK, guidance, PR_COMMENTS_HEAD } from '../../core/review-follow-up.ts';

/** So a fix that keeps failing cannot loop. */
export const MAX_FOLLOW_UPS = 5;

type FollowState = { url?: string; sha: string | null; conflict?: string | null; seen: string[]; sent: number; done?: boolean };

const initial: FollowState = { sha: null, seen: [], sent: 0 };

function stateFor(session: SessionRecord): FollowState {
	const state = session.followState ? (JSON.parse(session.followState) as FollowState) : initial;
	return state.url === undefined || state.url === session.prUrl ? state : initial;
}

/** Deploy and status bots comment on every push; review bots' reviews and line comments are kept. */
const isNoise = (comment: PullRequestComment) => (comment.author.endsWith('[bot]') && comment.id.startsWith('comment-')) || comment.body.includes(CLEAN_MARK);

export const unseenComments = (activity: PullRequestActivity, state: FollowState) => activity.comments.filter((comment) => !state.seen.includes(comment.id) && !isNoise(comment));

/** At or below this chance a comment is taken as thanks or approval and never wakes the agent. */
const ASKS_NOTHING = 0.1;

async function askingNothing(id: string, comments: PullRequestComment[]): Promise<string[]> {
	const asks = { type: 'yes-no', instructions: 'Does this pull request comment ask the author to change something, answer a question, or do anything else?' } as const;
	const answers = await Promise.all(comments.map((comment) => decide(id, { comment: comment.body.slice(0, 20_000) }, { asks })));
	return comments.filter((_, index) => (yesOf(answers[index]?.asks) ?? 1) <= ASKS_NOTHING).map((comment) => comment.id);
}

const BLOCK_START =
	/^(?:#{1,6}(?:\s|$)|```|~~~|>|\s*[-*+]\s|\s*\d+[.)]\s|\|.*\||(?:[-*_]\s*){3,}$|<(?:!--|!\[CDATA\[|\?|\/?(?:pre|script|style|textarea|details|summary|table|div|p|blockquote|ul|ol|li|h[1-6]|hr)\b))/i;
const SETEXT_UNDERLINE = /^\s*(?:=+|-+)\s*$/;
const TABLE_DELIMITER = /^\s*(?:\|\s*:?-{1,}:?(?:\s*\|\s*:?-{1,}:?)*\s*\|?|:?-{1,}:?\s*\|(?:\s*:?-{1,}:?\s*\|?)*)\s*$/;

function needsBlockBreak(lines: string[]): boolean {
	const first = lines[0] ?? '';
	if (SETEXT_UNDERLINE.test(first)) return true;
	const second = lines[1];
	if (second === undefined) return false;
	if (SETEXT_UNDERLINE.test(second)) return true;
	return first.includes('|') && TABLE_DELIMITER.test(second);
}

function fenceFor(text: string): string {
	let longest = 2;
	for (const match of text.matchAll(/`+/g)) {
		if (match[0].length > longest) longest = match[0].length;
	}
	return '`'.repeat(longest + 1);
}

function formatCheck(check: CheckResult): string {
	const name = check.name.replace(/\r?\n/g, ' ').trim() || 'check';
	const link = check.url ? ` (${check.url})` : '';
	const summary = (check.summary || 'failed').replace(/\r\n?/g, '\n').trim() || 'failed';
	if (!summary.includes('\n')) return `- ${name}: ${summary}${link}`;
	const fence = fenceFor(summary);
	const body = summary
		.split('\n')
		.map((line) => (line ? `  ${line}` : ''))
		.join('\n');
	return `- ${name}${link}:\n  ${fence}\n${body}\n  ${fence}`;
}

function checksMessage(url: string, sha: string, failed: CheckResult[]): string {
	return [
		`Checks failed on your pull request (${url}) at ${sha.slice(0, 7)}:`,
		'',
		...failed.map(formatCheck),
		guidance('Start from the failure shown: run only the failing test or check in the sandbox, not the whole suite, and if more of the log is needed, read_ci_log searches it. If it passes in the sandbox, look in the test for what depends on timing, order or the machine. Fix the cause, then call open_pull_request to update the pull request.'),
	].join('\n');
}

function conflictsMessage(url: string, base: string): string {
	return [
		`Your pull request (${url}) has merge conflicts with ${base}, so it cannot be merged.`,
		guidance(`Call merge_base_branch to merge the latest ${base} into your branch, resolve the conflicts it leaves, run the relevant checks, commit the merge, then call open_pull_request to update the pull request.`),
	].join('\n');
}

/*
 * A fix aimed only at the reported line tends to move the problem: over five production pull requests (Nov 2026), 7 of 19
 * review findings were caused or left half-fixed by the previous round's fix, each a full round of the agent's context.
 */
function commentsMessage(url: string, comments: PullRequestComment[]): string {
	return [
		`${PR_COMMENTS_HEAD} (${url}):`,
		'',
		...comments.map((comment, index) => {
			const prefix = `${index + 1}. `;
			const indent = ' '.repeat(prefix.length);
			const where = comment.path ? ` on ${comment.path}${comment.line ? ` line ${comment.line}` : ''}` : '';
			const body = comment.body.replace(/\r\n?/g, '\n').replace(/^\n+|\n+$/g, '');
			const lines = body.split('\n');
			const indented = lines
				.map((line, lineIndex) => (lineIndex > 0 && line ? `${indent}${line}` : line))
				.join('\n');
			const separator = BLOCK_START.test(lines[0] ?? '') || needsBlockBreak(lines) ? `\n\n${indent}` : ' ';
			return `${prefix}[${comment.id}] @${comment.author}${where}:${separator}${indented}`;
		}),
		guidance(
			[
				'For each one, first check it against the code and what the user asked for: a reviewer can be wrong, and one that is wrong, or rests on a risk the code already accepts elsewhere, gets a one-line reason in your reply instead of a fix. ' +
					'For the rest: find the cause, not only the line named, and fix it wherever the same mistake appears in your change. ' +
					'Then ask what your fix could break (state it leaves behind, ordering and timing, error paths, what moved on screen) and check that too. ' +
					'Cover each fix with a test that runs the real code path with data shaped as the system produces it, not a stand-in that skips it. ' +
					`${REPRO_RULE} ` +
					'Do not build a new feature, data model, approval flow, or authorization check or guard to answer a comment, whatever its severity: answer it as a question for the user.',
				'Then call open_pull_request to update the pull request, and answer each comment with answer_review_comment by its id in brackets: fixed, declined with why it does not hold, or question for the user. ' +
					'Anton posts your answers on the pull request, resolves the fixed and declined threads, and the next review reads them. read_review_comments shows earlier threads and their answers. ' +
					'If one is a question for the user, end your reply by asking it with the ask tool, with options to pick from.',
			].join('\n'),
		),
	].join('\n');
}

/**
 * Comments that never wake the agent: Anton's review summary, whose findings arrive as its line comments, the agent's own
 * answers (`answer_review_comment`), findings the user posted from the Bugs list or already settled there (`settled`),
 * Anton's flags (Check this, FYI), and Anton's findings of a severity the user did not pick in Settings › General (by default low ones), which stay on the
 * pull request for a person to weigh. A fix round resumes the agent's whole conversation, about ten times a review's tokens.
 */
export const heldBack = (comments: PullRequestComment[], fix: readonly Severity[], settled: readonly string[] = []): string[] =>
	comments
		.filter((comment) => {
			if (comment.body.includes(REVIEW_MARK) || comment.body.includes(ANSWER_MARK) || comment.body.includes(FINDING_MARK) || settled.includes(comment.id)) return true;
			// Flags (Check this, FYI) are for a person to weigh; one they want fixed they send with Fix.
			if (isFlagComment(comment.body)) return true;
			const severity = severityOfComment(comment.body);
			return severity !== null && !fix.includes(severity);
		})
		.map((comment) => comment.id);

/** `quiet` comments are marked seen without a message. Conflicts are sent once for each head and base. */
export function nextFollowUp(
	url: string,
	activity: PullRequestActivity,
	state: FollowState,
	quiet: string[] = [],
	base = 'the base branch',
): { message: string | null; state: FollowState } {
	const settled = !activity.checks.some((check) => check.status === 'pending');
	const failed = activity.checks.filter((check) => check.status === 'failed');
	const reportChecks = settled && failed.length > 0 && state.sha !== activity.headSha;
	const conflict = activity.conflicts ? `${activity.headSha} ${activity.baseSha ?? ''}` : null;
	const reportConflict = conflict !== null && state.conflict !== conflict;
	const unseen = unseenComments(activity, state);
	const fresh = unseen.filter((comment) => !quiet.includes(comment.id));
	const parts = [
		...(reportConflict ? [conflictsMessage(url, base)] : []),
		...(reportChecks ? [checksMessage(url, activity.headSha, failed)] : []),
		...(fresh.length ? [commentsMessage(url, fresh)] : []),
	];
	if (parts.length === 0 && fresh.length === unseen.length) return { message: null, state };
	return {
		message: parts.length ? parts.join('\n\n') : null,
		state: {
			sha: reportChecks ? activity.headSha : state.sha,
			conflict: reportConflict ? conflict : (state.conflict ?? null),
			seen: [...state.seen, ...unseen.map((comment) => comment.id)].slice(-500),
			sent: state.sent + (parts.length ? 1 : 0),
		},
	};
}

/** The 5-minute poll and the pull request watcher both follow up; one at a time per task, so the same comments never go twice. */
const following = new Set<string>();

export async function followUp(given: SessionRecord, read?: PullRequestActivity): Promise<boolean> {
	if (following.has(given.id)) return false;
	following.add(given.id);
	try {
		// Read again once it holds the turn: the poll lists every task before it reaches this one.
		const session = await getSessionRecord(given.id);
		return session ? await followUpNow(session, read) : false;
	} finally {
		following.delete(given.id);
	}
}

async function followUpNow(session: SessionRecord, read?: PullRequestActivity): Promise<boolean> {
	// A task reviewing someone else's pull request has nothing to fix there; its reviews follow pushes instead.
	if (!session.prUrl || session.review || isWorking(session.id)) return false;
	// The user stopped the agent: new comments wait on the pull request until their next message starts a reply,
	// which clears the stop, rather than starting the agent again behind their back.
	if (session.stoppedAt) return false;
	const project = await getProject(session.projectId);
	const state = stateFor(session);
	// Done while it stays merged or closed; a closed pull request reopened (its status read open again) is followed again.
	const reopened = session.pullRequest?.state === 'open' || session.pullRequest?.state === 'draft';
	if (!project?.followUps || (state.done && !reopened) || state.sent >= MAX_FOLLOW_UPS) return false;
	const activity = read ?? (await readPullRequest({ ...session, prUrl: session.prUrl }));
	const save = (next: FollowState) => updateSession(session.id, { followState: JSON.stringify({ ...next, url: session.prUrl }) });
	if (activity.state === 'merged' || activity.state === 'closed') {
		// Never looked at again, so finished tasks cost no requests on every poll.
		await save({ ...state, done: true });
		return false;
	}
	const linked = await linkFindingComments(session.id, session.prUrl, activity.comments).catch((error: unknown) => {
		logProblem('warn', 'Could not match review findings to their comments', error, session.id);
		return [];
	});
	const fix = (await generalSettings()).fixSeverities;
	// Matched after linking, so a finding whose line comment is on the pull request is never sent twice.
	const unposted = await unpostedFindings(session.id, session.prUrl, fix).catch((error: unknown) => {
		logProblem('warn', 'Could not read the review findings', error, session.id);
		return [];
	});
	const withFindings = { ...activity, comments: [...activity.comments, ...unposted.map(findingComment)] };
	const unseen = unseenComments(withFindings, state);
	const settled = linked.filter((finding) => finding.status !== 'open' && finding.commentId).map((finding) => finding.commentId!);
	const held = heldBack(unseen, fix, settled);
	const findingIds = new Set(unposted.map((record) => findingComment(record).id));
	const quiet = [...held, ...(await askingNothing(session.id, unseen.filter((comment) => !held.includes(comment.id) && !findingIds.has(comment.id))))];
	let next = nextFollowUp(session.prUrl, withFindings, state, quiet, session.baseBranch);
	// Logs are read only for a message that reports checks, which comes once for each head.
	if (next.state.sha !== state.sha) next = nextFollowUp(session.prUrl, { ...withFindings, checks: await withFailureExcerpts(activity.checks) }, state, quiet, session.baseBranch);
	if (next.message) {
		await sendToAgent(session.id, next.message);
		// What the message carried is the reply's to fix now, so Bugs offers no Fix for it until the reply ends.
		const sent = unseen.filter((comment) => !quiet.includes(comment.id)).map((comment) => comment.id);
		await claimCommentFindings(session.id, sent).catch((error: unknown) => logProblem('warn', 'Could not mark the findings sent', error, session.id));
		const numbers = unposted.filter((record) => sent.includes(findingComment(record).id)).map((record) => record.number);
		await claimFindings(session.id, numbers).catch((error: unknown) => logProblem('warn', 'Could not mark the findings sent', error, session.id));
	}
	if (next.state !== state) await save(next.state);
	return next.message !== null;
}

export async function resetFollowUps(id: string, preloaded?: SessionRecord | null): Promise<void> {
	const session = preloaded !== undefined ? preloaded : await getSessionRecord(id);
	if (!session?.followState) return;
	const state = stateFor(session);
	if (state.sent > 0) await updateSession(id, { followState: JSON.stringify({ ...state, sent: 0 }) });
}

export async function runFollowUps(): Promise<void> {
	if ((await budget()).blocked) return;
	for (const session of (await listSessionRecords()).filter((record) => record.prUrl)) {
		await followUp(session).catch((error: unknown) => logProblem('warn', 'Pull request follow-up failed', error, session.id));
	}
}
