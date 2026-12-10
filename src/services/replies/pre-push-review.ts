import { createHash } from 'node:crypto';
import { getSessionRecord } from '../../db/sessions.ts';
import { changesView } from '../artifacts/files.ts';
import { settleFetchedBase } from '../git/base-merge.ts';
import { generalSettings } from '../models/general.ts';
import { liveMachine } from '../sandbox/workspace.ts';
import { changeGate, gate, loadGate } from './gate-state.ts';
import { reviewerRan, startReviewerRuns } from './reviewer-runs.ts';
import { answersPrComments } from '../../core/review-follow-up.ts';
import { classifyChange, type Classified } from './small-change.ts';
import { DEFAULT_FIX_SEVERITIES, SEVERITIES, type Severity } from '../../core/findings.ts';

/*
 * Anton's pull request reviewer used to be the first to ask what a change breaks, after the push. Each finding then cost a
 * fix round, which resumes the agent's whole conversation: on five production pull requests (Nov 2026) a fix reply took
 * about 4M input tokens against about 0.4M for a review, and 9 of 19 findings were in the first push. So once a reply, when
 * it is about to push, the agent has its reviewer subagent read the change with fresh eyes. After a push it reads only the
 * commits since, so a fix is checked for what it breaks without the whole change read again.
 */

/** The task's whole change, where the review starts (the commit last pushed when the sandbox has it, else the task's base), and what this push adds. */
type Change = { patch: string; from: string; pushed: boolean; adds: string };

type Deps = {
	change: (id: string) => Promise<Change | null>;
	reviews: () => Promise<boolean>;
	/** Settings › General › Fix on its own: the severities the agent fixes in this reply; the rest stay open for the user. */
	fixing: () => Promise<Severity[]>;
	/** How much review what this push adds needs (`small-change.ts`); the pull request's review reads the answer. */
	classify: (id: string, patch: string, request?: string, signal?: AbortSignal) => Promise<Classified>;
};

/** Null without a running machine, which is never started for this. */
async function taskChange(id: string): Promise<Change | null> {
	const machine = await liveMachine(id);
	if (!machine) return null;
	await settleFetchedBase(id, machine);
	const session = await getSessionRecord(id);
	if (!session?.projectId) return null;
	const view = await changesView(id, 'branch');
	const adds = view.pushedSha ? (await changesView(id, 'unpushed')).patch : view.patch;
	return { patch: view.patch, from: view.pushedSha ?? session.baseSha, pushed: Boolean(view.pushedSha), adds };
}

const defaults: Deps = {
	change: taskChange,
	reviews: async () => (await generalSettings()).prePushReview,
	fixing: async () => (await generalSettings()).fixSeverities,
	classify: classifyChange,
};

export function startPrePushReview(id: string): void {
	startReviewerRuns(id);
	changeGate(id, (state) => {
		state.bugsAsked = false;
	});
}

const listed = (severities: Severity[]) => (severities.length > 1 ? `${severities.slice(0, -1).join(', ')} or ${severities.at(-1)}` : (severities[0] ?? ''));

/** What the agent does with the findings: fix those of the user's severities that hold, and leave the rest to the user. */
function fixRule(fix: Severity[]): string {
	const rest = SEVERITIES.filter((severity) => !fix.includes(severity));
	const fixes = fix.length
		? `Fix each ${listed(fix)} one that holds, with a test that covers it, and commit; for one that does not, or that rests on a risk the code already accepts elsewhere, say why in a line and leave it. `
		: 'Fix none of them in this reply: the user picks what to fix. Check each, and decline one that does not hold with why. ';
	// In prod (Nov 2026) "leave them out" still had the agent weighing a fix for a low one; the user picked who fixes it.
	const left =
		rest.length === 0
			? ''
			: fix.length
				? `${listed(rest).replace(/^./, (first) => first.toUpperCase())} ones are the user's to fix, not yours: change no code for them, even a line, and do not answer them; name them in one line at the end. `
				: '';
	return `${fixes}${left}`;
}

export const bugReviewMessage = (from: string, pushed: boolean, fix: Severity[] = DEFAULT_FIX_SEVERITIES) =>
	[
		'Before Anton pushes your change, have it reviewed with fresh eyes for what it could break.',
		`Start the reviewer subagent with a brief that says in two or three sentences what the change is for, and that it is \`git diff ${from.slice(0, 12)}\` in the repository${pushed ? ' (what changed since your last push)' : ''}.`,
		'It reports problems with a severity. Check each against the code and what the user asked for before you act: a reviewer can be wrong. ' +
			fixRule(fix) +
			'Answer each finding the reviewer gave an id (such as bug-3) with answer_review_comment, all in one step once you are done: fixed, declined with why, or question; ones you leave for the user need no answer, as they stay open for them. ' +
			'Do not build a new feature, data model, approval flow, or authorization check or guard to answer a finding, whatever its severity: once the rest is done, end your reply by asking the user with the ask tool, with options to pick from. It reviews once a reply, so do not start it again; end your reply: Anton pushes it then.',
		'If you cannot start the subagent, read that diff yourself the same way: callers and state it touches, ordering and timing, error and failure paths, input limits, and data in the shape the real system produces.',
	].join('\n');

/** Null unless the reply is about to push a change no such review has read; asked once a reply. */
export async function prePushReview(id: string, deps: Deps = defaults, signal?: AbortSignal): Promise<string | null> {
	if (signal?.aborted) return null;
	await loadGate(id);
	if (signal?.aborted) return null;
	const { pullRequest, bugsAsked, bugsReviewed, request } = gate(id);
	if (!pullRequest) return null;
	// Prod, Nov 2026: a fix for PR comments that is also reviewed here draws two sets of findings a round; the PR's re-review covers it.
	if (answersPrComments(request)) return null;
	if (!(await deps.reviews()) || signal?.aborted) return null;
	const change = await deps.change(id);
	if (signal?.aborted) return null;
	const patch = change?.patch.trim();
	if (!change || !patch) return null;
	const digest = createHash('sha256').update(patch).digest('hex');
	// The fixes made for the review asked in this reply count as reviewed, so a later reply that changes nothing is not held.
	// A reply whose agent already had the reviewer read its change is not asked again.
	if (bugsAsked || reviewerRan(id)) {
		changeGate(id, (state) => {
			state.bugsReviewed = digest;
		});
		return null;
	}
	if (bugsReviewed === digest) return null;
	// Styling, copy or docs: neither review reads it. The class is kept for the pull request's review, which runs only for Risky.
	const classified = await deps.classify(id, change.adds.trim() ? change.adds : patch, request, signal);
	if (signal?.aborted) return null;
	changeGate(id, (state) => {
		state.reviewClass = classified;
		if (classified.class === 'trivial') state.bugsReviewed = digest;
	});
	if (classified.class === 'trivial') return null;
	const fix = await deps.fixing();
	if (signal?.aborted) return null;
	changeGate(id, (state) => {
		state.bugsAsked = true;
		state.bugsReviewed = digest;
	});
	return bugReviewMessage(change.from, change.pushed, fix);
}
