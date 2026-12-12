import { isFlag, SEVERITIES, type Severity } from '../../core/findings.ts';
import { dayKey } from '../models/usage.ts';
import type { PullRequestTimes } from '../../core/ports.ts';
import { type FindingRecord, listPullFindingsSince } from '../../db/review-findings.ts';
import { listReviewRuns, type ReviewRun } from '../../db/review-runs.ts';
import { getProviders } from '../../providers/index.ts';

/*
 * How Anton's pull request reviews are doing: how often their findings turn out right (fixed against invalid), what a
 * review and a fixed bug cost, how long pull requests take to merge, and how shadow approval would have done.
 */

export type InsightRow = {
	key: string;
	reviews: number;
	cost: number;
	/** Bugs found, flags left out. */
	findings: number;
	fixed: number;
	invalid: number;
	open: number;
	/** Fixed over fixed and invalid; null until one is settled. */
	precision: number | null;
	costPerReview: number | null;
	costPerFixed: number | null;
	pulls: number;
	merged: number;
	/** Median hours from opening to merging, over the merged ones. */
	mergeHours: number | null;
};

/**
 * Shadow approval against what people did. `wouldApprove`: pull requests whose last review would have approved.
 * `mergedAsIs`: of those, merged at the head it would have approved. `changedAfter`: merged after more commits.
 * `heldBack`: merged at a head Anton would not have approved.
 */
export type ShadowInsight = { verdicts: number; wouldApprove: number; mergedAsIs: number; changedAfter: number; heldBack: number };

/** Posted reviews and their cost, by local day and repository. */
export type InsightDay = { day: string; repo: string; reviews: number; cost: number };
/** Bugs found each day, by what has become of them since. */
export type OutcomeDay = { day: string; status: 'fixed' | 'invalid' | 'open'; count: number };
export type SeverityOutcome = { severity: Severity; fixed: number; invalid: number; open: number };

export type ReviewInsights = {
	days: number;
	through: string;
	since: string;
	total: InsightRow;
	byRepo: InsightRow[];
	byReviewer: InsightRow[];
	shadow: ShadowInsight;
	daily: InsightDay[];
	outcomes: OutcomeDay[];
	bySeverity: SeverityOutcome[];
	/** Hours from opening to merging, one per merged pull request. */
	mergeHours: number[];
};

export const INSIGHT_DAYS = [7, 30, 90] as const;
/** Time to merge asks the host once per pull request; past this many, the oldest go uncounted. */
const MAX_PULLS = 80;
const OPEN_FRESH_MS = 10 * 60_000;

const repoOfUrl = (url: string | null) => (url ? (/github\.com\/([^/]+\/[^/]+)\/pull\//.exec(url)?.[1] ?? null) : null);

const times = new Map<string, { at: number; value: PullRequestTimes | null }>();

/** A merged or closed pull request's times are kept for good, an open one's briefly. */
async function timesOf(url: string): Promise<PullRequestTimes | null> {
	const { git } = getProviders();
	if (!git.pullRequestTimes) return null;
	const hit = times.get(url);
	const final = hit?.value && (hit.value.state === 'merged' || hit.value.state === 'closed');
	if (hit && (final || Date.now() - hit.at < OPEN_FRESH_MS)) return hit.value;
	const value = await git.pullRequestTimes(url).catch(() => hit?.value ?? null);
	times.set(url, { at: Date.now(), value });
	return value;
}

function median(values: number[]): number | null {
	if (!values.length) return null;
	const sorted = [...values].sort((a, b) => a - b);
	const middle = Math.floor(sorted.length / 2);
	return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

const round = (value: number, places = 4) => Math.round(value * 10 ** places) / 10 ** places;

export function insightRow(key: string, runs: ReviewRun[], findings: FindingRecord[], pulls: Map<string, PullRequestTimes | null>): InsightRow {
	const posted = runs.filter((run) => run.postedAt);
	const bugs = findings.filter((finding) => !isFlag(finding.kind));
	const fixed = bugs.filter((finding) => finding.status === 'fixed').length;
	const invalid = bugs.filter((finding) => finding.status === 'invalid').length;
	const cost = posted.reduce((sum, run) => sum + run.cost, 0);
	const urls = new Set([...runs.map((run) => run.prUrl), ...bugs.flatMap((finding) => (finding.prUrl ? [finding.prUrl] : []))]);
	const merged = [...urls].map((url) => pulls.get(url)).filter((pull): pull is PullRequestTimes => Boolean(pull?.mergedAt));
	const hours = merged.map((pull) => (Date.parse(pull.mergedAt!) - Date.parse(pull.createdAt)) / 3_600_000).filter((value) => Number.isFinite(value) && value >= 0);
	const mergeHours = median(hours);
	return {
		key,
		reviews: posted.length,
		cost: round(cost),
		findings: bugs.length,
		fixed,
		invalid,
		open: bugs.filter((finding) => finding.status === 'open').length,
		precision: fixed + invalid ? round(fixed / (fixed + invalid), 3) : null,
		costPerReview: posted.length ? round(cost / posted.length) : null,
		costPerFixed: fixed ? round(cost / fixed) : null,
		pulls: urls.size,
		merged: merged.length,
		mergeHours: mergeHours === null ? null : round(mergeHours, 1),
	};
}

/** Each pull request's last review with a verdict, held against the head it merged at. */
export function shadowInsight(runs: ReviewRun[], pulls: Map<string, PullRequestTimes | null>): ShadowInsight {
	const last = new Map<string, ReviewRun>();
	for (const run of runs) {
		if (!run.verdict || !run.postedAt) continue;
		const seen = last.get(run.prUrl);
		if (!seen || seen.postedAt! < run.postedAt) last.set(run.prUrl, run);
	}
	const shadow: ShadowInsight = { verdicts: last.size, wouldApprove: 0, mergedAsIs: 0, changedAfter: 0, heldBack: 0 };
	for (const [url, run] of last) {
		const pull = pulls.get(url);
		const approve = run.verdict!.approve;
		if (approve) shadow.wouldApprove += 1;
		if (!pull?.mergedAt) continue;
		const sameHead = Boolean(run.head && pull.headSha === run.head);
		if (approve && sameHead) shadow.mergedAsIs += 1;
		else if (approve) shadow.changedAfter += 1;
		else if (sameHead) shadow.heldBack += 1;
	}
	return shadow;
}

export async function reviewInsights(days: number, now = new Date()): Promise<ReviewInsights> {
	const since = new Date(now.getTime() - days * 86_400_000);
	const [runs, findings] = await Promise.all([listReviewRuns(since), listPullFindingsSince(since)]);
	const recent = [...new Set([...runs.map((run) => run.prUrl), ...findings.flatMap((finding) => (finding.prUrl ? [finding.prUrl] : []))])].slice(0, MAX_PULLS);
	const pulls = new Map(await Promise.all(recent.map(async (url) => [url, await timesOf(url)] as const)));
	const repoOf = (url: string | null, fallback: string | null) => repoOfUrl(url) ?? fallback ?? 'unknown';
	// A finding counts for the reviewer model whose review of that head found it.
	const modelOf = (finding: FindingRecord) => runs.find((run) => run.sessionId === finding.sessionId && run.head === finding.head && run.model)?.model ?? 'unknown';
	const group = <T>(items: T[], keyOf: (item: T) => string) => {
		const groups = new Map<string, T[]>();
		for (const item of items) groups.set(keyOf(item), [...(groups.get(keyOf(item)) ?? []), item]);
		return groups;
	};
	const rows = (runKey: (run: ReviewRun) => string, findingKey: (finding: FindingRecord & { repo: string | null }) => string) => {
		const byRun = group(runs, runKey);
		const byFinding = group(findings, findingKey);
		return [...new Set([...byRun.keys(), ...byFinding.keys()])]
			.map((key) => insightRow(key, byRun.get(key) ?? [], byFinding.get(key) ?? [], pulls))
			.sort((a, b) => b.reviews - a.reviews || b.findings - a.findings);
	};
	const bugs = findings.filter((finding) => !isFlag(finding.kind));
	const daily = new Map<string, InsightDay>();
	for (const run of runs) {
		if (!run.postedAt) continue;
		const day = dayKey(new Date(run.postedAt));
		const repo = run.repo.toLowerCase();
		const entry = daily.get(`${day} ${repo}`) ?? { day, repo, reviews: 0, cost: 0 };
		entry.reviews += 1;
		entry.cost = round(entry.cost + run.cost);
		daily.set(`${day} ${repo}`, entry);
	}
	const outcomes = new Map<string, OutcomeDay>();
	for (const finding of bugs) {
		const day = dayKey(new Date(finding.createdAt));
		const status = finding.status === 'fixed' || finding.status === 'invalid' ? finding.status : 'open';
		const entry = outcomes.get(`${day} ${status}`) ?? { day, status, count: 0 };
		entry.count += 1;
		outcomes.set(`${day} ${status}`, entry);
	}
	const bySeverity = SEVERITIES.map((severity) => {
		const of = bugs.filter((finding) => finding.severity === severity);
		return { severity, fixed: of.filter((finding) => finding.status === 'fixed').length, invalid: of.filter((finding) => finding.status === 'invalid').length, open: of.filter((finding) => finding.status !== 'fixed' && finding.status !== 'invalid').length };
	});
	const mergeHours = [...pulls.values()]
		.filter((pull): pull is PullRequestTimes => Boolean(pull?.mergedAt))
		.map((pull) => round((Date.parse(pull.mergedAt!) - Date.parse(pull.createdAt)) / 3_600_000, 2))
		.filter((hours) => Number.isFinite(hours) && hours >= 0);
	return {
		days,
		since: since.toISOString(),
		through: dayKey(now),
		daily: [...daily.values()].sort((a, b) => a.day.localeCompare(b.day)),
		outcomes: [...outcomes.values()].sort((a, b) => a.day.localeCompare(b.day)),
		bySeverity,
		mergeHours,
		total: insightRow('All', runs, findings, pulls),
		byRepo: rows(
			(run) => run.repo.toLowerCase(),
			(finding) => repoOf(finding.prUrl, finding.repo).toLowerCase(),
		),
		byReviewer: rows((run) => run.model ?? 'unknown', modelOf),
		shadow: shadowInsight(runs, pulls),
	};
}
