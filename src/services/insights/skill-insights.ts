import type { PullRequestRecord } from '../../db/pull-requests.ts';
import { decidedPullRequests } from '../../db/pull-requests.ts';
import {
	listSkillPrLinks,
	modelCallsSince,
	skillTaskUsageSince,
	type UsageTick,
	listSkillVersions,
	sessionReposSince,
	severeFindingsByPr,
	skillEventsSince,
	type SkillEvent,
	type SkillPrLink,
	type SkillVersion,
} from '../../db/skill-events.ts';
import { evalArmSessions } from '../../db/skill-evals.ts';
import { windowSpend } from './skill-spend.ts';
import { settleSkillEvents } from './skill-usage.ts';

/*
 * Settings › Skills › Usage. Skills are ranked by build credit: across merged pull requests, the share of each one's
 * surviving lines written while the skill was active, so 2.5 is two and a half whole pull requests' worth. Activation
 * counts explain the ranking but never make it: `SKILL_HINT` keeps the agent off skills it does not need.
 */

export const SKILL_INSIGHT_DAYS = [7, 30, 90] as const;
/** Merge lift compares two groups of tasks; below this many in either, it is noise. */
export const LIFT_MIN_TASKS = 10;
/** Offered in this many tasks without one activation, a skill is listed as dormant. */
export const DORMANT_MIN_TASKS = 3;
const DAY_MS = 86_400_000;

type Ratio = { hits: number; of: number };

export type SkillRow = {
	skill: string;
	source: 'repo' | 'installed' | null;
	versions: number;
	tasksOffered: number;
	tasksUsing: number;
	/** Tasks where it read its files, ran its scripts or was active while files changed. */
	tasksPutToWork: number;
	activations: number;
	named: number;
	subagent: number;
	requests: Ratio;
	repos: number;
	/** The repositories of the tasks that loaded it, most used first. */
	repoNames: string[];
weeksActive: number;
	weeks: number;
	coUsed: string[];
	credit: number;
	mergedShaped: number;
	closedShaped: number;
	linesMerged: number;
	byFile: boolean;
	mergeRate: Ratio;
	/** Merge rate when offered and used, against offered and not used; null below `LIFT_MIN_TASKS` in either group. */
	lift: { used: Ratio; unused: Ratio; value: number | null };
	severeFindings: number;
	scriptRuns: number;
	failedScripts: number;
	problems: number;
	/** Dollars spent on model calls while it was active, split with the skills active beside it. */
	spend: number;
	/** Spend per pull request equivalent; null before it has credit. */
	costPerCredit: number | null;
	/** Average time a window stayed open. */
	windowMinutes: number;
	/** Its latest version's instructions, added to the context at each activation. */
	loadTokens: number;
	/** Its line in the skill list, times the model calls of tasks that were offered it and never used it. */
	idleListingTokens: number;
};

export type DormantSkill = { skill: string; source: 'repo' | 'installed' | null; tasksOffered: number; listingTokens: number; idleListingTokens: number };

export type SkillInsights = {
	days: number;
	totals: { tasks: number; tasksWithSkills: number; mergedPrs: number; mergedWithSkills: number; credit: number; spend: number; idleListingTokens: number };
	skills: SkillRow[];
	dormant: DormantSkill[];
};

/** `sharedWith`: other skills credited with lines of the same pull request; a line written while several were loaded is split between them. */
export type SkillPull = { url: string; title: string; repo: string; outcome: 'merged' | 'closed'; share: number; lines: number; byFile: boolean; decidedAt: string; sharedWith: string[] };

export type SkillDetail = {
	skill: string;
	days: number;
	row: SkillRow | null;
	funnel: { offered: number; requested: number; invoked: number; used: number; shaped: number };
	weekly: Array<{ week: string; activations: number; credit: number }>;
	versions: Array<{ version: string; firstSeen: string | null; tasks: number; activations: number; credit: number; mergedShaped: number }>;
	pulls: SkillPull[];
	problems: Array<{ text: string; at: string; sessionId: string }>;
};

export type InsightInputs = {
	events: SkillEvent[];
	links: SkillPrLink[];
	pulls: PullRequestRecord[];
	findings: Map<string, number>;
	repos: Map<string, string>;
	versions: Array<SkillVersion & { firstSeen: string }>;
	usage: UsageTick[];
	/** Model calls per task offered a skill. */
	calls: Map<string, number>;
	now: Date;
	days: number;
};

/** Monday of the week, as a date key. */
export function weekOf(iso: string): string {
	const day = new Date(iso);
	day.setUTCHours(0, 0, 0, 0);
	day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));
	return day.toISOString().slice(0, 10);
}

const add = <K, V>(map: Map<K, Set<V>>, key: K, value: V) => {
	const set = map.get(key) ?? new Set<V>();
	set.add(value);
	map.set(key, set);
};

const rate = (ratio: Ratio) => (ratio.of ? ratio.hits / ratio.of : 0);

/** Each task's own outcome: merged if any of its pull requests merged, decided if any merged or closed. */
function outcomes(pulls: PullRequestRecord[]): Map<string, boolean> {
	const out = new Map<string, boolean>();
	for (const pull of pulls) out.set(pull.sessionId, (out.get(pull.sessionId) ?? false) || pull.state === 'merged');
	return out;
}

export function buildSkillInsights(input: InsightInputs): { insights: SkillInsights; detail: (skill: string) => SkillDetail } {
	const { events, links, pulls, findings, repos, versions, usage, calls, now, days } = input;
	const spent = windowSpend(events, usage);
	const latest = new Map<string, SkillVersion & { firstSeen: string }>();
	for (const version of versions) latest.set(version.name, version);
	const idleListing = (skill: string, offeredTo: Set<string>, used: Set<string>) =>
		(latest.get(skill)?.listingTokens ?? 0) * [...offeredTo].filter((session) => !used.has(session)).reduce((sum, session) => sum + (calls.get(session) ?? 0), 0);
	const offered = new Map<string, Set<string>>();
	const using = new Map<string, Set<string>>();
	const putToWork = new Map<string, Set<string>>();
	const requested = new Map<string, Set<string>>();
	const weeksActive = new Map<string, Set<string>>();
	const activations = new Map<string, SkillEvent[]>();
	const requests: SkillEvent[] = [];
	const sourceOf = new Map<string, 'repo' | 'installed'>();
	for (const version of versions) sourceOf.set(version.name, version.source);
	const scripts = new Map<string, { runs: number; failed: number }>();
	const problems = new Map<string, SkillEvent[]>();
	const firstActivation = new Map<string, string>();
	for (const event of events) {
		const skill = event.skill;
		if (event.kind === 'offered' && skill) add(offered, skill, event.sessionId);
		if (event.kind === 'requested' && skill) {
			add(requested, skill, event.sessionId);
			requests.push(event);
		}
		if (event.kind === 'activated' && skill) {
			add(using, skill, event.sessionId);
			add(offered, skill, event.sessionId);
			add(weeksActive, skill, weekOf(event.at));
			activations.set(skill, [...(activations.get(skill) ?? []), event]);
			if (!firstActivation.has(skill)) firstActivation.set(skill, event.at);
		}
		if ((event.kind === 'resource_read' || event.kind === 'script_run') && skill) add(putToWork, skill, event.sessionId);
		if (event.kind === 'script_run' && skill) {
			const entry = scripts.get(skill) ?? { runs: 0, failed: 0 };
			entry.runs++;
			if (event.ok === false) entry.failed++;
			scripts.set(skill, entry);
		}
		if (event.kind === 'file_change') for (const name of event.detail?.skills ?? []) add(putToWork, name, event.sessionId);
		if (event.kind === 'problem_reported') for (const name of event.detail?.skills ?? []) problems.set(name, [...(problems.get(name) ?? []), event]);
	}
	const taskOutcome = outcomes(pulls);
	const linksBySkill = new Map<string, SkillPrLink[]>();
	for (const link of links) if (link.skill) linksBySkill.set(link.skill, [...(linksBySkill.get(link.skill) ?? []), link]);
	const skillsOf = new Map<string, Set<string>>();
	for (const [skill, sessions] of using) for (const session of sessions) add(skillsOf, session, skill);

	const names = new Set([...offered.keys(), ...requested.keys()]);
	const rows: SkillRow[] = [];
	for (const skill of names) {
		const used = using.get(skill) ?? new Set<string>();
		const offeredTo = offered.get(skill) ?? new Set<string>();
		if (!used.size && !(requested.get(skill)?.size)) continue;
		const fired = activations.get(skill) ?? [];
		const mine = linksBySkill.get(skill) ?? [];
		const merged = mine.filter((link) => link.outcome === 'merged' && link.lines > 0);
		const asked = requests.filter((event) => event.skill === skill);
		const followed = asked.filter((request) => fired.some((activation) => activation.sessionId === request.sessionId && activation.at >= request.at)).length;
		const decidedUsing = [...used].filter((session) => taskOutcome.has(session));
		const unused = [...offeredTo].filter((session) => !used.has(session) && taskOutcome.has(session));
		const liftUsed = { hits: decidedUsing.filter((session) => taskOutcome.get(session)).length, of: decidedUsing.length };
		const liftUnused = { hits: unused.filter((session) => taskOutcome.get(session)).length, of: unused.length };
		const coUse = new Map<string, number>();
		for (const session of used) for (const other of skillsOf.get(session) ?? []) if (other !== skill) coUse.set(other, (coUse.get(other) ?? 0) + 1);
		const first = firstActivation.get(skill);
		const repoUse = new Map<string, number>();
		for (const session of used) {
			const repo = repos.get(session);
			if (repo) repoUse.set(repo, (repoUse.get(repo) ?? 0) + 1);
		}
		const repoNames = [...repoUse].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([repo]) => repo);
		const credit = merged.reduce((sum, link) => sum + link.share, 0);
		const cost = spent.get(skill);
		rows.push({
			skill,
			source: sourceOf.get(skill) ?? null,
			versions: new Set(fired.map((event) => event.version).filter(Boolean)).size,
			tasksOffered: offeredTo.size,
			tasksUsing: used.size,
			tasksPutToWork: [...(putToWork.get(skill) ?? [])].filter((session) => used.has(session)).length,
			activations: fired.length,
			named: fired.filter((event) => event.trigger === 'user_named').length,
			subagent: fired.filter((event) => event.trigger === 'subagent').length,
			requests: { hits: followed, of: asked.length },
			repos: repoNames.length,
			repoNames,
			weeksActive: weeksActive.get(skill)?.size ?? 0,
			weeks: first ? Math.max(1, Math.ceil((now.getTime() - Date.parse(weekOf(first))) / (7 * DAY_MS))) : 0,
			coUsed: [...coUse].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([name]) => name),
			credit,
			mergedShaped: merged.length,
			closedShaped: mine.filter((link) => link.outcome === 'closed' && link.lines > 0).length,
			linesMerged: merged.reduce((sum, link) => sum + link.lines, 0),
			byFile: mine.some((link) => link.byFile),
			mergeRate: liftUsed,
			lift: { used: liftUsed, unused: liftUnused, value: liftUsed.of >= LIFT_MIN_TASKS && liftUnused.of >= LIFT_MIN_TASKS ? rate(liftUsed) - rate(liftUnused) : null },
			severeFindings: merged.reduce((sum, link) => sum + (findings.get(link.prUrl) ?? 0), 0),
			scriptRuns: scripts.get(skill)?.runs ?? 0,
			failedScripts: scripts.get(skill)?.failed ?? 0,
			problems: problems.get(skill)?.length ?? 0,
			spend: cost?.spend ?? 0,
			costPerCredit: credit > 0 ? (cost?.spend ?? 0) / credit : null,
			windowMinutes: cost?.windows ? cost.ms / cost.windows / 60_000 : 0,
			loadTokens: latest.get(skill)?.bodyTokens ?? 0,
			idleListingTokens: idleListing(skill, offeredTo, used),
		});
	}
	rows.sort((a, b) => b.credit - a.credit || b.tasksUsing - a.tasksUsing || a.skill.localeCompare(b.skill));
	const dormant = [...offered]
		.filter(([skill, sessions]) => !using.has(skill) && sessions.size >= DORMANT_MIN_TASKS)
		.map(([skill, sessions]) => ({
			skill,
			source: sourceOf.get(skill) ?? null,
			tasksOffered: sessions.size,
			listingTokens: latest.get(skill)?.listingTokens ?? 0,
			idleListingTokens: idleListing(skill, sessions, new Set()),
		}))
		.sort((a, b) => b.idleListingTokens - a.idleListingTokens || b.tasksOffered - a.tasksOffered || a.skill.localeCompare(b.skill));
	const tasks = new Set(events.map((event) => event.sessionId));
	const mergedUrls = new Set(links.filter((link) => link.outcome === 'merged').map((link) => link.prUrl));
	const mergedWithSkills = new Set(links.filter((link) => link.outcome === 'merged' && link.skill && link.lines > 0).map((link) => link.prUrl));
	const insights: SkillInsights = {
		days,
		totals: {
			tasks: tasks.size,
			tasksWithSkills: new Set([...using.values()].flatMap((set) => [...set])).size,
			mergedPrs: mergedUrls.size,
			mergedWithSkills: mergedWithSkills.size,
			credit: rows.reduce((sum, row) => sum + row.credit, 0),
			spend: rows.reduce((sum, row) => sum + row.spend, 0),
			idleListingTokens: rows.reduce((sum, row) => sum + row.idleListingTokens, 0) + dormant.reduce((sum, row) => sum + row.idleListingTokens, 0),
		},
		skills: rows,
		dormant,
	};
	const pullByUrl = new Map(pulls.map((pull) => [pull.url, pull]));
	const detail = (skill: string): SkillDetail => {
		const row = rows.find((item) => item.skill === skill) ?? null;
		const mine = linksBySkill.get(skill) ?? [];
		const fired = activations.get(skill) ?? [];
		const weekly = new Map<string, { activations: number; credit: number }>();
		for (const event of fired) {
			const entry = weekly.get(weekOf(event.at)) ?? { activations: 0, credit: 0 };
			entry.activations++;
			weekly.set(weekOf(event.at), entry);
		}
		for (const link of mine) {
			if (link.outcome !== 'merged') continue;
			const entry = weekly.get(weekOf(link.decidedAt)) ?? { activations: 0, credit: 0 };
			entry.credit += link.share;
			weekly.set(weekOf(link.decidedAt), entry);
		}
		const byVersion = new Map<string, { tasks: Set<string>; activations: number; credit: number; mergedShaped: number }>();
		for (const event of fired) {
			const entry = byVersion.get(event.version ?? '') ?? { tasks: new Set<string>(), activations: 0, credit: 0, mergedShaped: 0 };
			entry.tasks.add(event.sessionId);
			entry.activations++;
			byVersion.set(event.version ?? '', entry);
		}
		for (const link of mine) {
			if (link.outcome !== 'merged' || link.lines <= 0) continue;
			const entry = byVersion.get(link.version ?? '') ?? { tasks: new Set<string>(), activations: 0, credit: 0, mergedShaped: 0 };
			entry.credit += link.share;
			entry.mergedShaped++;
			byVersion.set(link.version ?? '', entry);
		}
		const firstSeen = new Map(versions.map((version) => [version.hash, version.firstSeen]));
		return {
			skill,
			days,
			row,
			funnel: {
				offered: offered.get(skill)?.size ?? 0,
				requested: requested.get(skill)?.size ?? 0,
				invoked: row?.tasksUsing ?? 0,
				used: row?.tasksPutToWork ?? 0,
				shaped: row?.mergedShaped ?? 0,
			},
			weekly: [...weekly].sort((a, b) => a[0].localeCompare(b[0])).map(([week, entry]) => ({ week, ...entry })),
			versions: [...byVersion]
				.map(([version, entry]) => ({ version, firstSeen: firstSeen.get(version) ?? null, tasks: entry.tasks.size, activations: entry.activations, credit: entry.credit, mergedShaped: entry.mergedShaped }))
				.sort((a, b) => (b.firstSeen ?? '').localeCompare(a.firstSeen ?? '')),
			pulls: mine
				.filter((link) => link.lines > 0)
				.map((link) => ({
					url: link.prUrl,
					title: pullByUrl.get(link.prUrl)?.title ?? link.prUrl,
					repo: link.repo,
					outcome: link.outcome,
					share: link.share,
					lines: link.lines,
					byFile: link.byFile,
					decidedAt: link.decidedAt,
					sharedWith: links.filter((other) => other.prUrl === link.prUrl && other.skill && other.skill !== skill && other.lines > 0).map((other) => other.skill),
				})),
			problems: (problems.get(skill) ?? []).slice(-20).reverse().map((event) => ({ text: event.detail?.text ?? '', at: event.at, sessionId: event.sessionId })),
		};
	};
	return { insights, detail };
}

async function inputs(days: number, now: Date): Promise<InsightInputs> {
	await settleSkillEvents();
	const since = new Date(now.getTime() - days * DAY_MS).toISOString();
	const [events, links, pulls, findings, repos, versions, usage, calls, arms] = await Promise.all([
		skillEventsSince(since),
		listSkillPrLinks(since),
		decidedPullRequests(),
		severeFindingsByPr(),
		sessionReposSince(since),
		listSkillVersions(),
		skillTaskUsageSince(since),
		modelCallsSince(since),
		evalArmSessions(),
	]);
	// Replays (skill-evals.ts) are tests of a skill, not work it did.
	const real = <T extends { sessionId: string }>(list: T[]) => list.filter((item) => !arms.has(item.sessionId));
	for (const id of arms) calls.delete(id);
	return { events: real(events), links: real(links), pulls: real(pulls), findings, repos, versions, usage: real(usage), calls, now, days };
}

export async function skillInsights(days: number, now = new Date()): Promise<SkillInsights> {
	return buildSkillInsights(await inputs(days, now)).insights;
}

export async function skillDetail(skill: string, days: number, now = new Date()): Promise<SkillDetail> {
	return buildSkillInsights(await inputs(days, now)).detail(skill);
}
