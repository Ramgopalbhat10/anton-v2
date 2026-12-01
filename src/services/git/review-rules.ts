import { announce } from '../../core/changes.ts';
import { DEFAULT_RULE, normalizeRule, repoKey, type ReviewRule, type ReviewRules, ruleFor } from '../../core/review-rules.ts';
import { reviewedRepos } from '../../db/projects.ts';
import { getSetting, setSetting } from '../../db/settings.ts';
import { generalSettings } from '../models/general.ts';

const KEY = 'reviewRules';

type Stored = { default?: Partial<ReviewRule>; repos?: Record<string, Partial<ReviewRule>> };

/**
 * The rules as saved, or, before any were, the ones the old settings meant: Settings › General's switch and review
 * count for Anton's own pull requests, and each repository's Review others' pull requests since it was turned on.
 */
export async function reviewRules(): Promise<ReviewRules> {
	const stored = await getSetting<Stored | null>(KEY, null);
	if (stored) {
		const base = normalizeRule(stored.default);
		const repos = Object.fromEntries(Object.entries(stored.repos ?? {}).map(([repo, rule]) => [repoKey(repo), normalizeRule(rule, base)]));
		return { default: base, repos };
	}
	const general = await generalSettings();
	const base = normalizeRule({ own: general.reviewPullRequests, maxReviews: general.maxReviews });
	const repos: Record<string, ReviewRule> = {};
	for (const { project, since } of await reviewedRepos().catch(() => [])) repos[repoKey(project.repoFullName)] = { ...base, others: true, othersSince: since };
	return { default: base, repos };
}

export async function repoRule(repo: string): Promise<ReviewRule> {
	return ruleFor(await reviewRules(), repo);
}

/** Turning others' reviews on starts its clock now; leaving it on keeps the clock it had, so nothing older is picked up. */
function withClock(next: ReviewRule, before: ReviewRule | undefined, now: string): ReviewRule {
	if (!next.others) return { ...next, othersSince: null };
	return { ...next, othersSince: before?.others && before.othersSince ? before.othersSince : now };
}

/** Saves them whole: a repository left out goes back to the default. */
export async function setReviewRules(input: { default: Partial<ReviewRule>; repos: Record<string, Partial<ReviewRule>> }, now = new Date()): Promise<ReviewRules> {
	const current = await reviewRules();
	const at = now.toISOString();
	const base = withClock(normalizeRule(input.default, DEFAULT_RULE), current.default, at);
	const repos: Record<string, ReviewRule> = {};
	for (const [repo, rule] of Object.entries(input.repos ?? {})) {
		const key = repoKey(repo);
		if (!/^[\w.-]+\/[\w.-]+$/.test(key)) continue;
		repos[key] = withClock(normalizeRule(rule, base), current.repos[key] ?? current.default, at);
	}
	const next = { default: base, repos };
	await setSetting(KEY, next);
	announce({ kind: 'general' });
	return next;
}
