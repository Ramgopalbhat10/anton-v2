import { attributeSkillsSoon } from '../insights/skill-attribution.ts';
import { announce } from '../../core/changes.ts';
import type { CheckResult, PullRequestActivity } from '../../core/ports.ts';
import type { PullRequestStatus, SessionRecord } from '../../core/types.ts';
import { setPullRequestState } from '../../db/pull-requests.ts';
import { listSessionRecords, updateSession } from '../../db/sessions.ts';
import { getProviders } from '../../providers/index.ts';
import { logProblem } from '../../core/log.ts';
import { notifyPullRequest } from '../notify/notifications.ts';
import { threadChanged } from '../projects/thread-reports.ts';

const FRESH_MS = 4 * 60_000;
const readAt = new Map<string, number>();
const heads = new Map<string, string>();

function checksOf(checks: CheckResult[]): PullRequestStatus['checks'] {
	if (checks.some((check) => check.status === 'failed')) return 'failed';
	if (checks.some((check) => check.status === 'pending')) return 'pending';
	return checks.some((check) => check.status === 'passed') ? 'passed' : null;
}

export async function savePullRequestStatus(session: SessionRecord, status: PullRequestStatus): Promise<void> {
	if (!session.prUrl) return;
	if (JSON.stringify(session.pullRequest) === JSON.stringify(status)) return;
	await updateSession(session.id, { pullRequestJson: JSON.stringify({ url: session.prUrl, ...status }) });
	// A pull request read for the first time is not news: only a change seen here is.
	if (session.pullRequest) notifyPullRequest(session, session.pullRequest, status);
	if (status.state !== session.pullRequest?.state) {
		await setPullRequestState(session.prUrl, status.state);
		attributeSkillsSoon(session.prUrl);
	}
	// A task is done when its pull request merges or closes, once: a message later reopens it for good, even with the pull request still merged.
	const finishedNow = (status.state === 'merged' || status.state === 'closed') && status.state !== session.pullRequest?.state;
	if (finishedNow && !session.resolvedAt) await updateSession(session.id, { resolvedAt: new Date().toISOString() });
	// Reopened, it is open work again.
	const reopened = session.pullRequest?.state === 'closed' && (status.state === 'open' || status.state === 'draft');
	if (reopened && session.resolvedAt) await updateSession(session.id, { resolvedAt: null });
	// A project's thread tells its coordinator.
	await threadChanged(session.id).catch((error: unknown) => logProblem('warn', 'Could not report the thread', error, session.id));
}

export async function readPullRequest(session: SessionRecord & { prUrl: string }): Promise<PullRequestActivity> {
	const activity = await getProviders().git.pullRequestActivity(session.prUrl);
	readAt.set(session.id, Date.now());
	const revision = JSON.stringify([session.prUrl, activity.headSha, activity.baseSha, activity.headBranch, activity.baseBranch, activity.state]);
	if (heads.get(session.id) !== revision) {
		heads.set(session.id, revision);
		announce({ kind: 'task', id: session.id, what: 'pr-metadata' });
	}
	// A pull request opened before Anton kept what it pushed: its head is what the host has, so Changes can leave it out.
	if (!session.pushedSha && !session.review && activity.headSha) await updateSession(session.id, { pushedSha: activity.headSha });
	const open = activity.state === 'open' || activity.state === 'draft';
	const runs = activity.checks.flatMap(({ name, status, url }) => (status === 'skipped' ? [] : [{ name, status, url }]));
	await savePullRequestStatus(session, {
		state: activity.state,
		checks: open ? checksOf(activity.checks) : null,
		...(open && activity.approved ? { approved: true } : {}),
		...(open && activity.conflicts ? { conflicts: true } : {}),
		runs: open ? runs : [],
	});
	return activity;
}

export const finished = (session: SessionRecord) => session.pullRequest?.state === 'merged' || session.pullRequest?.state === 'closed';

/** A closed pull request can be reopened, so one closed lately is still read now and then; a merged one is final. */
const CLOSED_EVERY_MS = 60 * 60_000;
const CLOSED_FOR_MS = 14 * 24 * 60 * 60_000;

function due(session: SessionRecord, now: number): boolean {
	if (!session.prUrl || session.pullRequest?.state === 'merged') return false;
	const since = now - (readAt.get(session.id) ?? 0);
	if (session.pullRequest?.state !== 'closed') return since > FRESH_MS;
	const last = Math.max(...[session.lastInputAt, session.checkpointAt, session.createdAt].map((at) => (at ? Date.parse(at) : 0)));
	return since > CLOSED_EVERY_MS && now - last < CLOSED_FOR_MS;
}

export async function refreshPullRequests(now = Date.now()): Promise<void> {
	const due_ = (await listSessionRecords()).filter((session) => due(session, now));
	for (const session of due_) {
		await readPullRequest(session as SessionRecord & { prUrl: string }).catch((error: unknown) =>
			logProblem('warn', 'Could not read the pull request', error, session.id),
		);
	}
}
