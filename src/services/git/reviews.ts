import type { InboxPullRequest, InboxReason, PullRequestActivity } from '../../core/ports.ts';
import { isFlag, SEVERITIES, type Severity } from '../../core/findings.ts';
import type { SessionRecord } from '../../core/types.ts';
import { logProblem } from '../../core/log.ts';
import { type FindingRecord, listFindingsForSessions } from '../../db/review-findings.ts';
import { latestPostedRuns, type ReviewRun } from '../../db/review-runs.ts';
import { listSessionsWithPr } from '../../db/sessions.ts';
import { getProviders } from '../../providers/index.ts';
import { isAntonReview, reviewProgress } from './code-review.ts';

export type ReviewGroup = 'failing' | 'checking' | 'ready' | 'merged' | 'closed' | 'unknown';

/** Why a pull request is on the Reviews page: a task of Anton's has it, or GitHub's search found it for the account. */
export type ReviewReason = 'anton' | InboxReason;

/**
 * Anton's own reading of the pull request. `state`: `running` while a review is under way, `reviewed` when the last one
 * read the head GitHub has now (or the head is not known, after a restart), `outdated` when commits came since, `none`
 * when Anton has not reviewed it. `open` counts the findings that still need settling, by severity; `fixing` those a
 * reply has in hand.
 */
export type ReviewState = {
	state: 'none' | 'running' | 'reviewed' | 'outdated';
	head: string | null;
	reviews: number;
	open: Record<Severity, number>;
	fixing: number;
	/** Shadow approval after its latest review: whether Anton would approve it, and why not. It never approves. */
	verdict: { approve: boolean; reasons: string[]; head: string | null; at: string } | null;
};

export type ReviewItem = {
	/** The task that opened or reviews it; null for one only GitHub's search found, until Anton is asked to review it. */
	sessionId: string | null;
	title: string;
	repo: string;
	url: string;
	number: number;
	author: string | null;
	group: ReviewGroup;
	draft: boolean;
	/** Someone else's pull request a task reviews: its author's login. */
	reviewing: string | null;
	conflicts: boolean;
	/** Counts from the head's checks; null when only their combined state is known (`group` carries it). */
	checks: { passed: number; failed: number; pending: number } | null;
	comments: number;
	additions: number | null;
	deletions: number | null;
	reasons: ReviewReason[];
	createdAt: string;
	updatedAt: string;
	review: ReviewState;
};

/** `viewer` is the account's login, null when the git host has no search; `inboxError` says why the search failed. */
export type ReviewQueue = { viewer: string | null; inboxError: string | null; reviews: ReviewItem[] };

const ORDER: ReviewGroup[] = ['ready', 'failing', 'checking', 'unknown', 'merged', 'closed'];

function groupOf(activity: PullRequestActivity | null, saved?: SessionRecord['pullRequest']): ReviewGroup {
	if (!activity) return saved?.state === 'merged' ? 'merged' : 'unknown';
	if (activity.state === 'merged' || activity.state === 'closed') return activity.state;
	if (activity.conflicts || activity.checks.some((check) => check.status === 'failed')) return 'failing';
	return activity.checks.some((check) => check.status === 'pending') ? 'checking' : 'ready';
}

function inboxGroupOf(pull: InboxPullRequest): ReviewGroup {
	if (pull.conflicts || pull.checks === 'failed') return 'failing';
	return pull.checks === 'pending' ? 'checking' : 'ready';
}

const count = (activity: PullRequestActivity | null, status: string) => activity?.checks.filter((check) => check.status === status).length ?? 0;

/** The host announces nothing, so answers are kept briefly; a merged or closed one is kept for good. */
const cache = new Map<string, { at: number; activity: PullRequestActivity }>();
const FRESH_MS = 60_000;
const MAX_CACHE = 500;
const PR_READS_AT_ONCE = 8;

async function activityOf(url: string): Promise<PullRequestActivity | null> {
	const hit = cache.get(url);
	const final = hit && (hit.activity.state === 'merged' || hit.activity.state === 'closed');
	if (hit && (final || Date.now() - hit.at < FRESH_MS)) return hit.activity;
	try {
		const activity = await getProviders().git.pullRequestActivity(url);
		if (!cache.has(url) && cache.size >= MAX_CACHE) cache.delete(cache.keys().next().value!);
		cache.set(url, { at: Date.now(), activity });
		return activity;
	} catch {
		return hit?.activity ?? null;
	}
}

async function mapLimited<T, R>(items: T[], limit: number, work: (item: T) => Promise<R>): Promise<R[]> {
	if (items.length === 0) return [];
	const out = new Array<R>(items.length);
	let next = 0;
	await Promise.all(
		Array.from({ length: Math.min(limit, items.length) }, async () => {
			while (next < items.length) {
				const index = next++;
				out[index] = await work(items[index]!);
			}
		}),
	);
	return out;
}

/** The search is one request for every repository, so it is kept as long as a pull request's own reads. */
let inboxCache: { at: number; login: string; pulls: InboxPullRequest[] } | null = null;

async function inbox(): Promise<{ login: string | null; pulls: InboxPullRequest[]; error: string | null }> {
	const { git } = getProviders();
	if (!git.reviewInbox) return { login: null, pulls: [], error: null };
	if (inboxCache && Date.now() - inboxCache.at < FRESH_MS) return { ...inboxCache, error: null };
	try {
		const found = await git.reviewInbox();
		inboxCache = { at: Date.now(), ...found };
		return { ...found, error: null };
	} catch (error) {
		logProblem('warn', 'Could not read the pull requests waiting on you', error);
		const message = error instanceof Error ? error.message : String(error);
		return { login: inboxCache?.login ?? null, pulls: inboxCache?.pulls ?? [], error: message.slice(0, 300) };
	}
}

const none = (): Record<Severity, number> => Object.fromEntries(SEVERITIES.map((severity) => [severity, 0])) as Record<Severity, number>;

export const NO_REVIEW: ReviewState = { state: 'none', head: null, reviews: 0, open: none(), fixing: 0, verdict: null };

function reviewStateOf(
	session: SessionRecord,
	url: string,
	activity: PullRequestActivity | null,
	records: FindingRecord[],
	run: ReviewRun | null,
): ReviewState {
	const open = none();
	let fixing = 0;
	// Those found before the pull request opened belong to the one the task works on.
	for (const record of records) {
		// Flags are for a person to weigh, not bugs to settle.
		if (record.status !== 'open' || isFlag(record.kind) || (record.prUrl !== url && record.prUrl !== null)) continue;
		open[record.severity] += 1;
		if (record.claimedAt) fixing += 1;
	}
	const progress = reviewProgress(session);
	const reviews = activity?.comments.filter(isAntonReview).length ?? 0;
	const head = progress.head;
	const state: ReviewState['state'] = progress.running
		? 'running'
		: head && activity && head !== activity.headSha
			? 'outdated'
			: head || reviews > 0 || records.some((record) => record.prUrl === url)
				? 'reviewed'
				: 'none';
	const verdict = run?.verdict ? { ...run.verdict, head: run.head, at: run.postedAt ?? run.startedAt } : null;
	return { state, head, reviews, open, fixing, verdict };
}

function presentTaskItem(
	session: SessionRecord,
	activity: PullRequestActivity | null,
	records: FindingRecord[],
	run: ReviewRun | null,
): ReviewItem {
	const url = session.prUrl as string;
	return {
		sessionId: session.id,
		title: session.title,
		repo: session.repo,
		url,
		number: Number(/\/pull\/(\d+)/.exec(url)?.[1] ?? 0),
		author: session.review?.author ?? activity?.author ?? null,
		group: groupOf(activity, session.pullRequest),
		draft: activity?.state === 'draft',
		reviewing: session.review?.author ?? null,
		conflicts: activity?.conflicts ?? false,
		checks: { passed: count(activity, 'passed'), failed: count(activity, 'failed'), pending: count(activity, 'pending') },
		comments: activity?.comments.length ?? 0,
		additions: activity?.additions ?? null,
		deletions: activity?.deletions ?? null,
		reasons: ['anton'],
		createdAt: session.createdAt,
		updatedAt: session.createdAt,
		review: reviewStateOf(session, url, activity, records, run),
	};
}

function inboxItem(pull: InboxPullRequest): ReviewItem {
	return {
		sessionId: null,
		title: pull.title,
		repo: pull.repo,
		url: pull.url,
		number: pull.number,
		author: pull.author,
		group: inboxGroupOf(pull),
		draft: pull.draft,
		reviewing: null,
		conflicts: pull.conflicts,
		checks: null,
		comments: 0,
		additions: pull.additions,
		deletions: pull.deletions,
		reasons: [...pull.reasons],
		createdAt: pull.createdAt,
		updatedAt: pull.updatedAt,
		review: NO_REVIEW,
	};
}

/**
 * Every pull request a person may want to read: those Anton's tasks opened or review, and those GitHub says were asked of
 * the account or opened by it. One both know is listed once, as the task's, with the search's reasons added.
 */
export async function reviewQueue(): Promise<ReviewQueue> {
	const sessions = await listSessionsWithPr();
	const urls = sessions.map((session) => session.prUrl as string);
	const mergedUrls = new Set(sessions.filter((session) => session.pullRequest?.state === 'merged').map((session) => session.prUrl as string));
	const fetchUrls = [...new Set(urls)].filter((url) => cache.has(url) || !mergedUrls.has(url));
	const [activities, findingsBySession, runsByUrl, found] = await Promise.all([
		mapLimited(fetchUrls, PR_READS_AT_ONCE, async (url) => [url, await activityOf(url)] as const),
		listFindingsForSessions(sessions.map((session) => session.id)).catch(() => new Map<string, FindingRecord[]>()),
		latestPostedRuns(urls).catch(() => new Map<string, ReviewRun>()),
		inbox(),
	]);
	const activityByUrl = new Map(activities);
	const tasks = sessions.map((session) => {
		const url = session.prUrl as string;
		return presentTaskItem(session, activityByUrl.get(url) ?? null, findingsBySession.get(session.id) ?? [], runsByUrl.get(url) ?? null);
	});
	const byUrl = new Map<string, ReviewItem>();
	// Sessions come newest first; a pull request two tasks share is the newest one's.
	for (const item of tasks) if (!byUrl.has(item.url)) byUrl.set(item.url, item);
	for (const pull of found.pulls) {
		const known = byUrl.get(pull.url);
		if (known) {
			for (const reason of pull.reasons) if (!known.reasons.includes(reason)) known.reasons.push(reason);
			known.updatedAt = pull.updatedAt;
			continue;
		}
		byUrl.set(pull.url, inboxItem(pull));
	}
	const reviews = [...byUrl.values()].sort((a, b) => ORDER.indexOf(a.group) - ORDER.indexOf(b.group) || b.updatedAt.localeCompare(a.updatedAt));
	return { viewer: found.login, inboxError: found.error, reviews };
}

/** After the page changed it (a review, a merge), so the next read asks the host. */
export function forgetPullRequest(url: string): void {
	cache.delete(url);
	inboxCache = null;
}
