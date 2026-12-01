import type { Reasoning } from './ports.ts';
import type { Severity } from './findings.ts';

/**
 * Which pull requests Anton reviews on its own, how often, how hard and for how much. One rule is the default; a
 * repository can have its own. Asking for a review by hand ignores them all.
 */
export type ReviewRule = {
	/** Pull requests Anton's own tasks open. */
	own: boolean;
	/** Pull requests by people who can push to the repository. */
	others: boolean;
	/** When `others` was turned on: older pull requests are left alone, so turning it on for a busy repository eases in. */
	othersSince: string | null;
	/** Only these authors' pull requests (others' only); empty is anyone who can push. */
	authors: string[];
	/** Only when the change touches a path matching one of these globs; empty is any change. */
	paths: string[];
	/** Only pull requests with one of these labels; empty is any. */
	labels: string[];
	/** Never pull requests with one of these labels. */
	skipLabels: string[];
	drafts: boolean;
	/** 1 reviews once, when the pull request opens; more reviews again after pushes, up to this many. */
	maxReviews: number;
	/** The reviewer's reasoning; null keeps the reviewer model's own. */
	effort: Reasoning | null;
	/** Dollars one pull request's reviews may spend before automatic ones stop; null has no cap. */
	spendCap: number | null;
	/** Posts an "Anton Review" status on the head, failing while a finding at `gateAt` or worse is open. */
	gate: boolean;
	gateAt: Severity;
	/** Records whether Anton would approve the pull request after each review. It never approves or merges. */
	shadowApprove: boolean;
};

export type ReviewRules = { default: ReviewRule; repos: Record<string, ReviewRule> };

export const MAX_REVIEW_RUNS = 10;
export const MAX_SPEND_CAP = 100;
export const GATE_LEVELS: Severity[] = ['critical', 'high', 'medium', 'low'];
export const STATUS_CONTEXT = 'Anton Review';

export const DEFAULT_RULE: ReviewRule = {
	own: true,
	others: false,
	othersSince: null,
	authors: [],
	paths: [],
	labels: [],
	skipLabels: [],
	drafts: false,
	maxReviews: 3,
	effort: null,
	spendCap: null,
	gate: false,
	gateAt: 'high',
	shadowApprove: true,
};

export const repoKey = (repo: string) => repo.trim().toLowerCase();

/** The repository's own rule, else the default. */
export const ruleFor = (rules: ReviewRules, repo: string): ReviewRule => rules.repos[repoKey(repo)] ?? rules.default;

const words = (list: unknown, max = 40): string[] =>
	Array.isArray(list)
		? [...new Set(list.filter((entry): entry is string => typeof entry === 'string').map((entry) => entry.trim()).filter(Boolean))].slice(0, max).map((entry) => entry.slice(0, 200))
		: [];

/** A stored or sent rule held to the shape, with what is missing taken from `base`. */
export function normalizeRule(raw: Partial<ReviewRule> | null | undefined, base: ReviewRule = DEFAULT_RULE): ReviewRule {
	const value = raw ?? {};
	const flag = (key: keyof ReviewRule) => (typeof value[key] === 'boolean' ? (value[key] as boolean) : (base[key] as boolean));
	const most = Number(value.maxReviews);
	const cap = value.spendCap === null ? null : Number(value.spendCap ?? base.spendCap);
	return {
		own: flag('own'),
		others: flag('others'),
		othersSince: typeof value.othersSince === 'string' ? value.othersSince : value.othersSince === null ? null : base.othersSince,
		authors: value.authors ? words(value.authors).map((login) => login.replace(/^@/, '')) : base.authors,
		paths: value.paths ? words(value.paths) : base.paths,
		labels: value.labels ? words(value.labels) : base.labels,
		skipLabels: value.skipLabels ? words(value.skipLabels) : base.skipLabels,
		drafts: flag('drafts'),
		maxReviews: Number.isInteger(most) && most >= 1 ? Math.min(MAX_REVIEW_RUNS, most) : base.maxReviews,
		effort: value.effort === undefined ? base.effort : value.effort,
		spendCap: cap === null || !Number.isFinite(cap) || cap <= 0 ? null : Math.min(MAX_SPEND_CAP, Math.round(cap * 100) / 100),
		gate: flag('gate'),
		gateAt: GATE_LEVELS.includes(value.gateAt as Severity) ? (value.gateAt as Severity) : base.gateAt,
		shadowApprove: flag('shadowApprove'),
	};
}

/** A glob as a path test: `**` crosses folders, `*` and `?` stay inside one, and a pattern with no slash matches a name in any folder. */
export function globTest(glob: string): RegExp {
	const pattern = glob.trim().replace(/^\.?\//, '');
	let source = '';
	for (let at = 0; at < pattern.length; at += 1) {
		const char = pattern[at];
		if (char === '*' && pattern[at + 1] === '*') {
			const slash = pattern[at + 2] === '/';
			source += slash ? '(?:.*/)?' : '.*';
			at += slash ? 2 : 1;
		} else if (char === '*') source += '[^/]*';
		else if (char === '?') source += '[^/]';
		else source += char.replace(/[.+^${}()|[\]\\]/g, '\\$&');
	}
	// A folder matches what is under it.
	const folder = pattern.endsWith('/') ? '.*' : '(?:/.*)?';
	return new RegExp(`${pattern.includes('/') && !pattern.startsWith('**') ? '^' : '(?:^|/)'}${source}${folder}$`, 'i');
}

export const matchesAny = (paths: string[], globs: string[]) => {
	const tests = globs.map(globTest);
	return paths.some((path) => tests.some((test) => test.test(path)));
};

/** What a rule weighs about one pull request before an automatic review. `paths` and `labels` are null when not read yet. */
export type PullFacts = {
	own: boolean;
	author: string;
	draft: boolean;
	labels: string[] | null;
	paths: string[] | null;
	/** Anton's reviews already posted on it. */
	reviews: number;
	/** What its reviews have cost so far, in dollars. */
	spent: number;
};

/** Why the rule leaves the pull request alone, or null when it reviews it. */
export function ruleSkips(rule: ReviewRule, facts: PullFacts): string | null {
	if (facts.own ? !rule.own : !rule.others) return facts.own ? "Reviews of Anton's own pull requests are off." : "Reviews of others' pull requests are off.";
	if (!facts.own && rule.authors.length && !rule.authors.some((login) => login.toLowerCase() === facts.author.toLowerCase())) return `${facts.author} is not one of the authors the rules name.`;
	if (facts.draft && !rule.drafts) return 'It is a draft.';
	const labels = (facts.labels ?? []).map((label) => label.toLowerCase());
	const skip = rule.skipLabels.find((label) => labels.includes(label.toLowerCase()));
	if (skip) return `It is labelled ${skip}.`;
	if (facts.labels && rule.labels.length && !rule.labels.some((label) => labels.includes(label.toLowerCase()))) return 'It has none of the labels the rules name.';
	if (facts.paths && rule.paths.length && !matchesAny(facts.paths, rule.paths)) return 'It touches none of the paths the rules name.';
	if (facts.reviews >= rule.maxReviews) return rule.maxReviews === 1 ? 'It was reviewed once already.' : `It was reviewed ${facts.reviews} times already.`;
	if (rule.spendCap !== null && facts.spent >= rule.spendCap) return `Its reviews have spent $${facts.spent.toFixed(2)}, past the $${rule.spendCap.toFixed(2)} cap.`;
	return null;
}

/** The status Anton Review shows: pending while a review runs, failing while a finding at the gate's level or worse is open. */
export function gateStatus(rule: Pick<ReviewRule, 'gateAt'>, { running, open }: { running: boolean; open: Severity[] }): { state: 'pending' | 'success' | 'failure'; description: string } {
	if (running) return { state: 'pending', description: 'Anton is reviewing this commit.' };
	const limit = GATE_LEVELS.indexOf(rule.gateAt);
	const blocking = open.filter((severity) => GATE_LEVELS.indexOf(severity) <= limit).length;
	if (blocking) return { state: 'failure', description: `${blocking} ${rule.gateAt === 'critical' ? 'critical' : `${rule.gateAt} or worse`} ${blocking === 1 ? 'finding is' : 'findings are'} open.` };
	return { state: 'success', description: open.length ? `No ${rule.gateAt} or worse findings open; ${open.length} lesser.` : 'No open findings.' };
}

/** What shadow approval weighs after a review: Anton never approves, it only records whether it would have. */
/** Checks still running do not count against it: a review usually finishes before CI does. */
export type ApprovalFacts = { open: Severity[]; checksFailed: number; conflicts: boolean; draft: boolean };

export type ShadowVerdict = { approve: boolean; reasons: string[] };

/** Would approve only a clean head: no open finding of medium or worse, no failing check, no conflicts, not a draft. */
export function shadowVerdict({ open, checksFailed, conflicts, draft }: ApprovalFacts): ShadowVerdict {
	const reasons: string[] = [];
	const serious = open.filter((severity) => severity !== 'low').length;
	if (serious) reasons.push(`${serious} open ${serious === 1 ? 'finding' : 'findings'} of medium or worse`);
	if (checksFailed) reasons.push(`${checksFailed} failing ${checksFailed === 1 ? 'check' : 'checks'}`);
	if (conflicts) reasons.push('merge conflicts');
	if (draft) reasons.push('still a draft');
	return { approve: reasons.length === 0, reasons };
}
