import { isFlag, type Severity } from '../../core/findings.ts';
import { logProblem } from '../../core/log.ts';
import { gateStatus, STATUS_CONTEXT } from '../../core/review-rules.ts';
import { listFindingRecords } from '../../db/review-findings.ts';
import { getSessionRecord } from '../../db/sessions.ts';
import { getProviders } from '../../providers/index.ts';
import { repoRule } from './review-rules.ts';

/*
 * The "Anton Review" commit status: pending while a review reads the head, failing while a finding at the rule's level
 * or worse is open, passing otherwise. It gates merging only where the repository's branch protection requires it.
 */

/** The task's open bugs on its pull request, flags left out: they are for a person to weigh. */
export async function openSeverities(sessionId: string, prUrl: string): Promise<Severity[]> {
	const records = await listFindingRecords(sessionId).catch(() => []);
	return records.filter((record) => record.status === 'open' && !isFlag(record.kind) && (record.prUrl === prUrl || record.prUrl === null)).map((record) => record.severity);
}

/** Sets the status on the pull request's head now, or on `head` while a review of it runs. Does nothing when the rule has no gate. */
export async function updateGate(sessionId: string, { running = false, head = null }: { running?: boolean; head?: string | null } = {}): Promise<void> {
	const { git } = getProviders();
	if (!git.setCommitStatus) return;
	const session = await getSessionRecord(sessionId);
	if (!session?.prUrl) return;
	const rule = await repoRule(session.repo);
	if (!rule.gate) return;
	let sha = head;
	if (!sha) {
		const times = git.pullRequestTimes ? await git.pullRequestTimes(session.prUrl) : null;
		if (times && (times.state === 'merged' || times.state === 'closed')) return;
		sha = times?.headSha ?? (await git.pullRequestActivity(session.prUrl)).headSha;
	}
	const status = gateStatus(rule, { running, open: running ? [] : await openSeverities(sessionId, session.prUrl) });
	// Automatic reviews are weighed on every poll; the host keeps every status it is sent, so an unchanged one is not sent again.
	const key = `${sha} ${status.state} ${status.description}`;
	if (lastSent.get(sessionId) === key) return;
	await git.setCommitStatus(session.repo, sha, { context: STATUS_CONTEXT, ...status, targetUrl: session.prUrl });
	lastSent.set(sessionId, key);
}

const lastSent = new Map<string, string>();

const waiting = new Map<string, ReturnType<typeof setTimeout>>();
const SETTLE_MS = 1_500;

/** After findings change: once they stop changing for a moment, so settling ten findings sets the status once. */
export function gateSoon(sessionId: string): void {
	clearTimeout(waiting.get(sessionId));
	const timer = setTimeout(() => {
		waiting.delete(sessionId);
		updateGate(sessionId).catch((error: unknown) => logProblem('warn', 'Could not set the Anton Review status', error, sessionId));
	}, SETTLE_MS);
	timer.unref?.();
	waiting.set(sessionId, timer);
}
