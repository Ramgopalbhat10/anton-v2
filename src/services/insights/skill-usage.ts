import { createHash } from 'node:crypto';
import { parsePatch } from '../../core/apply-patch.ts';
import { announce } from '../../core/changes.ts';
import { innerCall } from '../../core/deferred-calls.ts';
import { isIncognitoId } from '../../core/incognito.ts';
import { logProblem } from '../../core/log.ts';
import { listSkillEvents, openMainSkills, saveSkillEvents, saveSkillVersions, type SkillEvent, type SkillEventDetail, type SkillPrLink, type SkillTrigger, type SkillVersion } from '../../db/skill-events.ts';
import { onMainCoder } from '../context/context-usage.ts';
import { type OfferedSkill, offeredSkills as primedOffered, pinnedEvalSkill, skillFolder as primedFolder, skillVersion } from '../settings/plugins.ts';

/*
 * Which skills a task is offered, asked for, activates and puts to work, read off the runtime's event stream (the same
 * one traces read), so nothing is added to a prompt or a tool. A skill stays active in its lane until the conversation is
 * compacted (the agent reactivates it then); a subagent's lane adds its own to the main conversation's.
 */

export type RuntimeSkillEvent = {
	type: string;
	instanceId?: string;
	submissionId?: string;
	taskId?: string;
	agentName?: string;
	session?: string;
	purpose?: string;
	request?: { input?: { systemPrompt?: string } };
	toolName?: string;
	toolCallId?: string;
	args?: unknown;
	result?: unknown;
	isError?: boolean;
	timestamp?: string;
};

type Active = Map<string, string | null>;

type TaskSkills = {
	main: Active;
	lanes: Map<string, Active>;
	/** Asked for with `/name` in this reply. */
	named: Set<string>;
	submission: string | null;
	offered: Set<string>;
	queue: Promise<void>;
};

const SKILL_TOOL = 'activate_skill';
const READ_SKILL_TOOL = 'read_skill_resource';
const CHANGE_TOOLS = new Set(['edit', 'write', 'apply_patch']);
/** Enough for a large change; a bigger one is credited by file. */
export const MAX_HASHES = 2_000;
const FLUSH_MS = 1_000;
const PROBLEM_CHARS = 200;

type Sources = { offered: (id: string) => OfferedSkill[]; folder: (id: string, name: string) => string | null };
let sources: Sources = { offered: primedOffered, folder: primedFolder };
const offeredSkills = (id: string) => sources.offered(id);
const skillFolder = (id: string, name: string) => sources.folder(id, name);

/** For tests: where the offered skills and their folders come from instead of the primed task. */
export function setSkillSources(given: Partial<Sources> | null): void {
	sources = given ? { ...sources, ...given } : { offered: primedOffered, folder: primedFolder };
}

const tasks = new Map<string, TaskSkills>();
const starts = new Map<string, { toolName: string; input: Record<string, unknown> }>();
let buffer: SkillEvent[] = [];
let versionBuffer: SkillVersion[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;
let sequence = 0;

/** Lines shorter than this (braces, `else`, a blank) match anywhere and would credit the wrong skill. */
export function lineHash(line: string): string | null {
	const trimmed = line.trim();
	if (trimmed.replace(/\s/g, '').length < 3) return null;
	return createHash('sha1').update(trimmed).digest('hex').slice(0, 12);
}

function hashes(lines: string[]): string[] {
	const out: string[] = [];
	for (const line of lines) {
		const hash = lineHash(line);
		if (hash) out.push(hash);
		if (out.length >= MAX_HASHES) break;
	}
	return out;
}

/** Lines in `after` that `before` does not have, counted as a multiset so a moved line is not new. */
function newLines(before: string[], after: string[]): { added: string[]; removed: number } {
	const left = new Map<string, number>();
	for (const line of before) left.set(line, (left.get(line) ?? 0) + 1);
	const added: string[] = [];
	for (const line of after) {
		const n = left.get(line) ?? 0;
		if (n > 0) left.set(line, n - 1);
		else added.push(line);
	}
	let removed = 0;
	for (const n of left.values()) removed += n;
	return { added, removed };
}

const linesOf = (value: unknown) => (typeof value === 'string' && value ? value.split(/\r?\n/) : []);

export type ChangedFile = { path: string; added: string[]; removed: number | null };

/** What an `edit`, `write` or `apply_patch` call added, by file. */
export function changedLines(toolName: string, input: Record<string, unknown>): ChangedFile[] {
	if (toolName === 'write') return typeof input.path === 'string' ? [{ path: input.path, added: linesOf(input.content), removed: null }] : [];
	if (toolName === 'edit') {
		if (typeof input.path !== 'string') return [];
		const changes = [...(input.oldText !== undefined || input.newText !== undefined ? [{ oldText: input.oldText, newText: input.newText }] : []), ...(Array.isArray(input.edits) ? (input.edits as Array<Record<string, unknown>>) : [])];
		const added: string[] = [];
		let removed = 0;
		for (const change of changes) {
			const lines = newLines(linesOf(change.oldText), linesOf(change.newText));
			added.push(...lines.added);
			removed += lines.removed;
		}
		return [{ path: input.path, added, removed }];
	}
	if (toolName === 'apply_patch') {
		let files;
		try {
			files = parsePatch(typeof input.input === 'string' ? input.input : '');
		} catch {
			return [];
		}
		return files.flatMap((file): ChangedFile[] => {
			if (file.kind === 'add') return [{ path: file.path, added: file.lines, removed: 0 }];
			if (file.kind !== 'update') return [];
			const added: string[] = [];
			let removed = 0;
			for (const hunk of file.hunks) {
				const lines = newLines(hunk.old, hunk.new);
				added.push(...lines.added);
				removed += lines.removed;
			}
			return [{ path: file.moveTo ?? file.path, added, removed }];
		});
	}
	return [];
}

/** The skill whose files a path is in: a packaged copy, a repository's own folder, or an installed one beside the repository. */
export function skillAt(id: string, path: string, offered: OfferedSkill[] = offeredSkills(id)): string | null {
	const packaged = /\/packaged-skills\/([^/]+)\//.exec(path)?.[1];
	if (packaged && offered.some((skill) => skill.name === packaged)) return packaged;
	for (const skill of offered) {
		const folder = skillFolder(id, skill.name)?.replace(/^\.\//, '');
		if (folder && (path.includes(`${folder}/`) || path.startsWith(`${folder.replace(/^\.\.\//, '')}/`))) return skill.name;
		if (path.includes(`/skills/${skill.name}/`) || path.startsWith(`skills/${skill.name}/`)) return skill.name;
	}
	return null;
}

function stateFor(id: string): TaskSkills {
	let state = tasks.get(id);
	if (!state) {
		state = { main: new Map(), lanes: new Map(), named: new Set(), submission: null, offered: new Set(), queue: Promise.resolve() };
		const fresh = state;
		// After a restart the main conversation may still hold skills it activated before it.
		fresh.queue = openMainSkills(id)
			.then((open) => {
				for (const { skill, version } of open) if (!fresh.main.has(skill)) fresh.main.set(skill, version);
			})
			.catch(() => undefined);
		tasks.set(id, state);
	}
	return state;
}

function enqueue(id: string, work: (state: TaskSkills) => void): void {
	const state = stateFor(id);
	state.queue = state.queue.then(() => work(state)).catch((error: unknown) => logProblem('warn', 'Could not record skill usage', error, id));
}

function activeIn(state: TaskSkills, lane: string): Active {
	if (lane === 'main') return state.main;
	return new Map([...state.main, ...(state.lanes.get(lane) ?? [])]);
}

function push(event: Omit<SkillEvent, 'id' | 'submissionId' | 'lane' | 'skill' | 'version' | 'trigger' | 'toolCallId' | 'path' | 'added' | 'removed' | 'ok' | 'detail'> & Partial<SkillEvent>, state: TaskSkills): void {
	buffer.push({
		id: event.id ?? `${event.sessionId}:${Date.now().toString(36)}:${(sequence++).toString(36)}`,
		submissionId: event.submissionId ?? state.submission,
		lane: 'main',
		skill: null,
		version: null,
		trigger: null,
		toolCallId: null,
		path: null,
		added: null,
		removed: null,
		ok: null,
		detail: null,
		...event,
	});
	timer ??= setTimeout(() => void flushSkillEvents(), FLUSH_MS);
}

let flushing = Promise.resolve();

/** Settlement must also wait for a batch already taken by the timer or the end of a submission. */
export function flushSkillEvents(): Promise<void> {
	if (!buffer.length) return flushing;
	if (timer) clearTimeout(timer);
	timer = null;
	const events = buffer;
	const versions = versionBuffer;
	buffer = [];
	versionBuffer = [];
	flushing = flushing.then(() => writeSkillEvents(events, versions));
	return flushing;
}

/** Written off the tool path; a failed write loses only those events. */
async function writeSkillEvents(events: SkillEvent[], versions: SkillVersion[]): Promise<void> {
	try {
		await saveSkillVersions(versions);
		await saveSkillEvents(events);
	} catch (error) {
		logProblem('warn', `Could not save ${events.length} skill events`, error);
		return;
	}
	for (const id of new Set(events.filter((event) => event.kind !== 'offered').map((event) => event.sessionId))) announce({ kind: 'task', id, what: 'skills' });
}

/** Waits for every task's queued events, then writes them. */
export async function settleSkillEvents(): Promise<void> {
	await Promise.all([...tasks.values()].map((state) => state.queue));
	await flushSkillEvents();
}

function noteOffered(id: string, state: TaskSkills, at: string): void {
	for (const skill of offeredSkills(id)) {
		if (state.offered.has(skill.version)) continue;
		state.offered.add(skill.version);
		versionBuffer.push({ hash: skill.version, name: skill.name, source: skill.source, origin: skill.origin, listingTokens: skill.listingTokens, bodyTokens: skill.bodyTokens });
		push({ id: `offered:${id}:${skill.version}`, sessionId: id, kind: 'offered', skill: skill.name, version: skill.version, at }, state);
	}
}

const NAMED = /(?:^|\s)\/([A-Za-z0-9][\w.:-]*)/g;

/** A `/name` in the user's message that names an offered skill; Anton's own messages start replies too and name none. */
export function noteSkillRequests(id: string, body: string, at = new Date()): void {
	if (isIncognitoId(id) || !body.includes('/')) return;
	const names = new Set([...body.matchAll(NAMED)].map((match) => match[1]!));
	if (!names.size) return;
	enqueue(id, (state) => {
		for (const skill of offeredSkills(id)) {
			if (!names.has(skill.name) || state.named.has(skill.name)) continue;
			state.named.add(skill.name);
			push({ sessionId: id, kind: 'requested', skill: skill.name, version: skill.version, trigger: 'user_named', at: at.toISOString() }, state);
		}
	});
}

const resultDetails = (result: unknown) => ((result && typeof result === 'object' ? (result as { details?: unknown }).details : null) ?? null) as Record<string, unknown> | null;

/** The Coder and its subagents; the reviewer and the coordinator build nothing a pull request keeps. */
function laneOf(event: RuntimeSkillEvent): string | null {
	if (event.taskId) return event.taskId;
	return onMainCoder(event) ? 'main' : null;
}

function onToolDone(id: string, state: TaskSkills, event: RuntimeSkillEvent, lane: string, at: string): void {
	const started = event.toolCallId ? starts.get(`${id}:${event.toolCallId}`) : undefined;
	if (event.toolCallId) starts.delete(`${id}:${event.toolCallId}`);
	const given = started ?? { toolName: event.toolName ?? '', input: event.args && typeof event.args === 'object' ? (event.args as Record<string, unknown>) : {} };
	const call = innerCall(given.toolName, given.input) ?? given;
	const { toolName, input } = call;
	const ok = !event.isError;
	const base = { sessionId: id, lane, toolCallId: event.toolCallId ?? null, at };
	if (toolName === SKILL_TOOL) {
		if (!ok) return;
		const named = resultDetails(event.result)?.skill ?? input.name;
		const skill = typeof named === 'string' ? offeredSkills(id).find((item) => item.name === named) : undefined;
		// An unknown name gets a list of the skills back, not an error.
		if (!skill) return;
		const trigger: SkillTrigger = lane !== 'main' ? 'subagent' : state.named.has(skill.name) ? 'user_named' : 'agent_chose';
		if (lane === 'main') state.main.set(skill.name, skill.version);
		else state.lanes.set(lane, (state.lanes.get(lane) ?? new Map()).set(skill.name, skill.version));
		push({ ...base, kind: 'activated', skill: skill.name, version: skill.version, trigger }, state);
		return;
	}
	if (toolName === READ_SKILL_TOOL || toolName === 'run_script') {
		const path = toolName === READ_SKILL_TOOL ? input.path : input.file;
		const skill = typeof path === 'string' ? skillAt(id, path) : null;
		if (!skill) return;
		push({ ...base, kind: toolName === READ_SKILL_TOOL ? 'resource_read' : 'script_run', skill, version: activeIn(state, lane).get(skill) ?? null, path: path as string, ok }, state);
		return;
	}
	if (toolName === 'bash' && typeof input.command === 'string') {
		const command = input.command;
		const offered = offeredSkills(id);
		const skill = offered.find((item) => {
			const folder = skillFolder(id, item.name);
			return (folder && command.includes(`${folder}/`)) || command.includes(`/skills/${item.name}/`);
		});
		if (!skill) return;
		const exit = resultDetails(event.result)?.exitCode;
		push({ ...base, kind: 'script_run', skill: skill.name, version: skill.version, ok: ok && (exit === undefined || exit === 0), detail: { script: command.slice(0, 200) } }, state);
		return;
	}
	const active = activeIn(state, lane);
	if (!active.size || !ok) return;
	const skills = [...active.keys()];
	if (CHANGE_TOOLS.has(toolName)) {
		for (const file of changedLines(toolName, input)) {
			const detail: SkillEventDetail = { skills, hashes: hashes(file.added) };
			push({ ...base, kind: 'file_change', path: file.path, added: file.added.length, removed: file.removed, ok, detail }, state);
		}
		return;
	}
	if (toolName === 'report_problem' && typeof input.problem === 'string') {
		push({ ...base, kind: 'problem_reported', ok, detail: { skills, text: input.problem.split('\n')[0]!.slice(0, PROBLEM_CHARS) } }, state);
	}
}

/** Fed every runtime event; does nothing for incognito tasks, which keep no trace. */
export function recordSkillEvent(event: RuntimeSkillEvent): void {
	const id = event.instanceId;
	if (!id || isIncognitoId(id)) return;
	const lane = laneOf(event);
	if (event.type === 'submission_running') {
		const submission = event.submissionId ?? null;
		const at = event.timestamp ?? new Date().toISOString();
		enqueue(id, (state) => {
			state.submission = submission;
			noteOffered(id, state, at);
		});
		return;
	}
	if (event.type === 'submission_settled') {
		if (!tasks.has(id)) return;
		const at = event.timestamp ?? new Date().toISOString();
		enqueue(id, (state) => {
			// A subagent's skills end with the reply; the window marks where its spend stops.
			for (const [lane, skills] of state.lanes) if (skills.size) push({ sessionId: id, lane, kind: 'window_closed', at, detail: { skills: [...skills.keys()] } }, state);
			state.lanes.clear();
			state.named.clear();
			state.submission = null;
		});
		void tasks.get(id)!.queue.then(() => flushSkillEvents());
		return;
	}
	if (!lane) return;
	const at = event.timestamp ?? new Date().toISOString();
	if (event.type === 'turn_request' && lane === 'main' && event.purpose === 'agent') {
		// A pinned replay skill loads without a tool call. Priming alone isn't evidence a request was sent.
		const skill = pinnedEvalSkill(id);
		const prompt = event.request?.input?.systemPrompt;
		if (!skill || !prompt?.includes('<always_on_skills>') || !prompt.includes(`<skill name="${skill.name}">`)) return;
		enqueue(id, (state) => {
			if (state.main.has(skill.name)) return;
			const version = skillVersion(skill);
			state.main.set(skill.name, version);
			push({ id: `pinned:${id}:${version}`, sessionId: id, lane, kind: 'activated', skill: skill.name, version, at }, state);
		});
		return;
	}
	if (event.type === 'tool_start' && event.toolCallId) {
		starts.set(`${id}:${event.toolCallId}`, { toolName: event.toolName ?? '', input: event.args && typeof event.args === 'object' ? (event.args as Record<string, unknown>) : {} });
		return;
	}
	if (event.type === 'tool') {
		enqueue(id, (state) => onToolDone(id, state, event, lane, at));
		return;
	}
	if (event.type === 'compaction' && !event.isError) {
		enqueue(id, (state) => {
			const closing = lane === 'main' ? state.main : state.lanes.get(lane);
			if (!closing?.size) return;
			push({ sessionId: id, lane, kind: 'window_closed', at, detail: { skills: [...closing.keys()] } }, state);
			closing.clear();
		});
	}
}

/** For tests. */
export function resetSkillUsage(): void {
	tasks.clear();
	starts.clear();
	buffer = [];
	versionBuffer = [];
	if (timer) clearTimeout(timer);
	timer = null;
}

/** One skill's part in a task, for the pull request card. Lines are split equally between the skills active when written. */
export type TaskSkillUsage = {
	skill: string;
	named: boolean;
	activated: boolean;
	trigger: SkillTrigger | null;
	activations: number;
	resourceReads: number;
	scriptRuns: number;
	failedScripts: number;
	files: number;
	linesAdded: number;
	problems: number;
	/** Its share of the task's latest merged pull request's added lines, once that merged. */
	mergedShare: number | null;
};

export function summarizeSkillUsage(events: SkillEvent[], links: Array<Pick<SkillPrLink, 'skill' | 'share' | 'outcome' | 'decidedAt'>> = []): TaskSkillUsage[] {
	const latest = links.filter((link) => link.outcome === 'merged').sort((a, b) => b.decidedAt.localeCompare(a.decidedAt))[0]?.decidedAt;
	const shares = new Map(links.filter((link) => link.outcome === 'merged' && link.decidedAt === latest && link.skill).map((link) => [link.skill, link.share]));
	const bySkill = new Map<string, TaskSkillUsage & { paths: Set<string> }>();
	const entry = (skill: string) => {
		let item = bySkill.get(skill);
		if (!item) {
			item = { skill, named: false, activated: false, trigger: null, activations: 0, resourceReads: 0, scriptRuns: 0, failedScripts: 0, files: 0, linesAdded: 0, problems: 0, mergedShare: latest ? (shares.get(skill) ?? 0) : null, paths: new Set() };
			bySkill.set(skill, item);
		}
		return item;
	};
	for (const event of events) {
		if (event.kind === 'requested' && event.skill) entry(event.skill).named = true;
		if (event.kind === 'activated' && event.skill) {
			const item = entry(event.skill);
			item.activated = true;
			item.activations++;
			// What first brought it in: the user's ask outranks the agent's or a subagent's own pick.
			if (item.trigger === null || event.trigger === 'user_named') item.trigger = event.trigger;
		}
		if (event.kind === 'resource_read' && event.skill) entry(event.skill).resourceReads++;
		if (event.kind === 'script_run' && event.skill) {
			const item = entry(event.skill);
			item.scriptRuns++;
			if (event.ok === false) item.failedScripts++;
		}
		const skills = event.detail?.skills ?? [];
		if (event.kind === 'file_change' && skills.length) {
			for (const skill of skills) {
				const item = entry(skill);
				if (event.path) item.paths.add(event.path);
				item.linesAdded += (event.added ?? 0) / skills.length;
			}
		}
		if (event.kind === 'problem_reported') for (const skill of skills) entry(skill).problems++;
	}
	return [...bySkill.values()]
		.map(({ paths, ...item }) => ({ ...item, files: paths.size, linesAdded: Math.round(item.linesAdded) }))
		.sort((a, b) => b.linesAdded - a.linesAdded || b.activations - a.activations || a.skill.localeCompare(b.skill));
}

/** The line Anton adds to a pull request it opens when Settings › General asks for it; empty when the task activated no skill. */
export async function skillsUsedLine(id: string): Promise<string> {
	await settleSkillEvents();
	const used = summarizeSkillUsage(await listSkillEvents(id)).filter((item) => item.activated);
	return used.length ? `Skills used: ${used.map((item) => item.skill).join(', ')}` : '';
}
