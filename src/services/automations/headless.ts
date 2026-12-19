import { runDueAutomations } from './automations.ts';
import { runFollowUps } from '../git/follow-ups.ts';
import { logProblem } from '../../core/log.ts';
import { refreshPullRequests } from '../git/pr-status.ts';
import { scheduleWatchedPullRequests, watchRunningChecks } from '../git/pr-watch.ts';
import { releaseClaimsWhenIdle } from '../git/findings.ts';
import { runAutomaticReviews } from '../git/review-tasks.ts';
import { resolveIdleThreads } from '../projects/thread-reports.ts';
import { runDueDigests } from '../projects/digests.ts';
import { advanceSkillEvals } from '../insights/skill-evals.ts';

/** The safety net under `pr-watch.ts` and a GitHub webhook, which read a pull request sooner. */
const POLL_MS = 5 * 60_000;
const SCHEDULE_MS = 60_000;

export function scheduleHeadlessWork(): void {
	// A slow round (many pull requests, a slow GitHub) is never overlapped by the next one.
	let busy = false;
	const tick = async () => {
		if (busy) return;
		busy = true;
		await runDueAutomations(undefined, 'issues').catch((error: unknown) => logProblem('warn', 'Automations failed', error));
		await runFollowUps().catch((error: unknown) => logProblem('warn', 'Follow-ups failed', error));
		await runAutomaticReviews().catch((error: unknown) => logProblem('warn', 'Automatic reviews failed', error));
		// After follow-ups, which read most of the same pull requests already.
		await refreshPullRequests().catch((error: unknown) => logProblem('warn', 'Reading pull requests failed', error));
		// Checks someone else's push started, which the round just found, are then followed closely.
		await watchRunningChecks().catch((error: unknown) => logProblem('warn', 'Could not find running checks', error));
		await resolveIdleThreads().catch((error: unknown) => logProblem('warn', 'Resolving idle threads failed', error));
		busy = false;
	};
	setTimeout(() => void tick(), 30_000).unref();
	setInterval(() => void tick(), POLL_MS).unref();
	scheduleWatchedPullRequests();
	releaseClaimsWhenIdle();

	// Schedules only read the database until one is due, so they are looked at every minute, apart from the slow round.
	let checking = false;
	const due = async () => {
		if (checking) return;
		checking = true;
		await runDueAutomations(undefined, 'schedule').catch((error: unknown) => logProblem('warn', 'Routines failed', error));
		checking = false;
	};
	setTimeout(() => void due(), 30_000).unref();
	setInterval(() => void due(), SCHEDULE_MS).unref();
	// A slow digest writer must not delay scheduled routines.
	let digesting = false;
	const digests = async () => {
		if (digesting) return;
		digesting = true;
		await runDueDigests().catch((error: unknown) => logProblem('warn', 'Checking project digests failed', error));
		digesting = false;
	};
	setTimeout(() => void digests(), 30_000).unref();
	setInterval(() => void digests(), SCHEDULE_MS).unref();
	// A skill's with-and-without replays: start the next pair, or judge one whose two runs settled. One round at a time.
	setInterval(() => void advanceSkillEvals().catch((error: unknown) => logProblem('warn', 'Skill replays could not move on', error)), SCHEDULE_MS).unref();
}
