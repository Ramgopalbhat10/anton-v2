import { announce } from '../../core/changes.ts';
import { logProblem } from '../../core/log.ts';
import { getPullRequestByUrl } from '../../db/pull-requests.ts';
import { listSkillEvents, replaceSkillPrLinks, type SkillEvent, type SkillPrLink, taskUsage } from '../../db/skill-events.ts';
import { getProviders } from '../../providers/index.ts';
import { taskWindowSpend } from './skill-spend.ts';
import { lineHash, MAX_HASHES, settleSkillEvents } from './skill-usage.ts';

/*
 * When a pull request merges or closes, each added line of its final diff is credited to the skills active when an agent
 * last wrote that line, matched by the line's hash (as Agent Trace's content_hash does), so rebases, base merges and code
 * moved between commits still match. A line no window wrote goes to skill '': the agent outside any skill, or a person.
 */

/** Added lines by file, from a unified diff. A deleted file adds nothing. */
export function diffAdditions(patch: string): Map<string, string[]> {
	const files = new Map<string, string[]>();
	let current: string[] | null = null;
	for (const line of patch.split('\n')) {
		if (line.startsWith('diff --git ')) {
			current = null;
			continue;
		}
		if (line.startsWith('+++ ')) {
			const target = line.slice(4).trim();
			if (target === '/dev/null') current = null;
			else {
				const path = target.replace(/^b\//, '');
				current = files.get(path) ?? [];
				files.set(path, current);
			}
			continue;
		}
		if (current && line.startsWith('+')) current.push(line.slice(1));
	}
	return files;
}

const normal = (path: string) => path.replace(/^\.\//, '');

/** A sandbox path can be absolute or relative; the diff's is relative to the repository. */
const samePath = (written: string, inDiff: string) => written === inDiff || written.endsWith(`/${inDiff}`);

export type LineCredit = { skill: string; lines: number; files: number; byFile: boolean };

/**
 * Lines too short to tell apart (`lineHash` gives none) count for no one. A change kept without its line hashes (a
 * backfilled one, or one past `MAX_HASHES`) credits the rest of its file's lines by file.
 */
export function attributeLines(events: SkillEvent[], additions: Map<string, string[]>): { total: number; credits: LineCredit[] } {
	const exact = new Map<string, Map<string, string[]>>();
	const byFile = new Map<string, string[]>();
	for (const event of events) {
		if (event.kind !== 'file_change' || !event.path || !event.detail?.skills?.length) continue;
		const path = normal(event.path);
		const skills = event.detail.skills;
		const hashes = event.detail.hashes;
		if (!hashes || hashes.length >= MAX_HASHES) byFile.set(path, skills);
		if (!hashes) continue;
		const index = exact.get(path) ?? new Map<string, string[]>();
		for (const hash of hashes) index.set(hash, skills);
		exact.set(path, index);
	}
	const credit = new Map<string, { lines: number; files: Set<string>; byFile: boolean }>();
	const give = (skill: string, share: number, path: string, loose: boolean) => {
		const entry = credit.get(skill) ?? { lines: 0, files: new Set<string>(), byFile: false };
		entry.lines += share;
		entry.files.add(path);
		entry.byFile ||= loose;
		credit.set(skill, entry);
	};
	let total = 0;
	for (const [path, lines] of additions) {
		const indexes = [...exact].filter(([written]) => samePath(written, path)).map(([, index]) => index);
		const loose = [...byFile].find(([written]) => samePath(written, path))?.[1];
		for (const line of lines) {
			const hash = lineHash(line);
			if (!hash) continue;
			total++;
			let skills: string[] | undefined;
			for (const index of indexes) skills = index.get(hash) ?? skills;
			const viaFile = !skills && Boolean(loose);
			skills ??= loose;
			if (!skills?.length) give('', 1, path, false);
			else for (const skill of skills) give(skill, 1 / skills.length, path, viaFile);
		}
	}
	const credits = [...credit].map(([skill, entry]) => ({ skill, lines: entry.lines, files: entry.files.size, byFile: entry.byFile })).sort((a, b) => b.lines - a.lines);
	return { total, credits };
}

/** The version a skill was last activated at in the task. */
function versions(events: SkillEvent[]): Map<string, string | null> {
	const out = new Map<string, string | null>();
	for (const event of events) if (event.kind === 'activated' && event.skill) out.set(event.skill, event.version);
	return out;
}

/** Writes the pull request's credits, or clears them if it is open again. A task from before skills were recorded gets none. */
export async function attributeSkills(url: string, now = new Date()): Promise<SkillPrLink[]> {
	const record = await getPullRequestByUrl(url);
	if (!record) return [];
	if (record.state !== 'merged' && record.state !== 'closed') {
		await replaceSkillPrLinks(url, []);
		return [];
	}
	await settleSkillEvents();
	const events = await listSkillEvents(record.sessionId);
	if (!events.length) return [];
	const patch = await getProviders().git.pullRequestDiff(url);
	const { total, credits } = attributeLines(events, diffAdditions(patch));
	const version = versions(events);
	const decidedAt = record.mergedAt ?? now.toISOString();
	const spend = taskWindowSpend(events, (await taskUsage(record.sessionId)).filter((tick) => tick.at <= decidedAt));
	const credited = new Set(credits.map((item) => item.skill));
	// A skill that was active and wrote nothing that survived still cost what its windows cost.
	const idle = [...spend.keys()].filter((skill) => !credited.has(skill)).map((skill) => ({ skill, lines: 0, files: 0, byFile: false }));
	const links: SkillPrLink[] = [...credits, ...idle].map((item) => ({
		prUrl: url,
		skill: item.skill,
		version: item.skill ? (version.get(item.skill) ?? null) : null,
		sessionId: record.sessionId,
		repo: record.repo,
		outcome: record.state === 'merged' ? 'merged' : 'closed',
		lines: Math.round(item.lines),
		share: total ? item.lines / total : 0,
		files: item.files,
		byFile: item.byFile,
		spend: spend.get(item.skill)?.spend ?? 0,
		decidedAt,
	}));
	await replaceSkillPrLinks(url, links);
	announce({ kind: 'task', id: record.sessionId, what: 'skills' });
	announce({ kind: 'skill-insights' });
	return links;
}

const running = new Map<string, Promise<unknown>>();

/** After a pull request's state is saved; one at a time per pull request, and a failure only logs. */
export function attributeSkillsSoon(url: string): void {
	const next = (running.get(url) ?? Promise.resolve())
		.then(() => attributeSkills(url))
		.catch((error: unknown) => logProblem('warn', 'Could not credit skills for a pull request', error));
	running.set(url, next);
	void next.then(() => {
		if (running.get(url) === next) running.delete(url);
	});
}
