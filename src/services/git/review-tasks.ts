import { InvalidInputError } from '../../core/errors.ts';
import type { Session } from '../../core/types.ts';
import { listProjects } from '../../db/projects.ts';
import { listSessionRecords } from '../../db/sessions.ts';
import { getProviders } from '../../providers/index.ts';
import { isWorking } from '../tasks/activity.ts';
import { budget } from '../models/budget.ts';
import { requestReview } from './code-review.ts';
import { generalSettings } from '../models/general.ts';
import { ruleFor, ruleSkips } from '../../core/review-rules.ts';
import { repoRule, reviewRules } from './review-rules.ts';
import { logProblem } from '../../core/log.ts';
import { addProject } from '../projects/projects.ts';
import { createSession, getSession } from '../tasks/sessions.ts';

const PULL_URL = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)(?:[/?#].*)?$/;

/** So turning reviews on for a busy repo eases in. */
const NEW_AT_ONCE = 2;

export function pullRequestUrl(input: string): string {
	const match = PULL_URL.exec(input.trim());
	if (!match) throw new InvalidInputError('Paste a GitHub pull request link, such as https://github.com/owner/repo/pull/12');
	return `https://github.com/${match[1]}/pull/${match[2]}`;
}

/** Anton's own from the task that opened it; anyone else's in a task of its own, created on the merge base with the head put on top. */
export async function reviewPullRequest(link: string, { automatic = false }: { automatic?: boolean } = {}): Promise<Session> {
	const url = pullRequestUrl(link);
	const existing = (await listSessionRecords()).find((session) => session.prUrl === url);
	if (existing) {
		if (!(await requestReview(existing.id, { automatic })) && !automatic) throw new InvalidInputError('The review did not start.');
		return getSession(existing.id);
	}
	const { git } = getProviders();
	const info = await git.pullRequest(url);
	if (info.state === 'merged' || info.state === 'closed') throw new InvalidInputError(`That pull request is ${info.state}.`);
	const project = (await listProjects()).find((repo) => repo.repoFullName.toLowerCase() === info.repo.toLowerCase()) ?? (await addProject(info.repo));
	const base = await git.mergeBase(info.repo, info.baseBranch, info.headSha);
	const reviewer = (await generalSettings()).agentModels.reviewer;
	const effort = (await repoRule(info.repo)).effort;
	const session = await createSession({
		projectId: project.id,
		branch: info.baseBranch,
		baseSha: base,
		title: `Review #${info.number} ${info.title}`.slice(0, 200),
		...(reviewer ? { model: reviewer.model, reasoning: effort ?? reviewer.reasoning ?? undefined } : effort ? { reasoning: effort } : {}),
		planMode: false,
		prUrl: url,
		review: { number: info.number, author: info.author, trusted: info.trusted, reviewedHead: null, automatic },
	});
	await requestReview(session.id, { automatic: false });
	return getSession(session.id);
}

/**
 * Others' pull requests in each repository whose review rule takes them, updated since it was turned on. Anton's own (its
 * Reviewer reads those) and authors who cannot push to the repo are left alone; the rule decides the rest.
 */
export async function runAutomaticReviews(): Promise<void> {
	if ((await budget()).blocked) return;
	const tasks = new Map((await listSessionRecords()).flatMap((session) => (session.prUrl ? [[session.prUrl, session] as const] : [])));
	const rules = await reviewRules();
	for (const project of await listProjects()) {
		const rule = ruleFor(rules, project.repoFullName);
		const since = rule.othersSince;
		if (!rule.others || !since) continue;
		const pulls = await getProviders()
			.git.listPullRequests(project.repoFullName)
			.catch((error: unknown) => {
				logProblem('warn', 'Could not list pull requests to review', error);
				return [];
			});
		let started = 0;
		for (const pull of pulls) {
			if (!pull.trusted || pull.updatedAt < since || pull.headBranch.startsWith('anton/')) continue;
			const task = tasks.get(pull.url);
			if (task && !task.review) continue;
			if (task) {
				if (task.review?.reviewedHead !== pull.headSha && !isWorking(task.id)) {
					await requestReview(task.id, { automatic: true }).catch((error: unknown) => logProblem('warn', 'Could not start the pull request review', error, task.id));
				}
				continue;
			}
			if (started >= NEW_AT_ONCE) continue;
			// A task is made only for one the rule takes; later reviews weigh it again in requestReview.
			const facts = { own: false, author: pull.author, draft: pull.draft, labels: pull.labels ?? [], paths: null, reviews: 0, spent: 0 };
			if (ruleSkips(rule, facts)) continue;
			if (rule.paths.length) {
				const paths = await getProviders()
					.git.changedFiles(pull.url)
					.then((files) => files.map((file) => file.path))
					.catch(() => null);
				if (!paths || ruleSkips(rule, { ...facts, paths })) continue;
			}
			started += 1;
			await reviewPullRequest(pull.url, { automatic: true }).catch((error: unknown) => logProblem('warn', `Could not review ${pull.url}`, error));
		}
	}
}
