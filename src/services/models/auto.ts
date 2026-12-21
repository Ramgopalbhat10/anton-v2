import {
	advisorOf,
	type AutoClass,
	type AutoModels,
	type AutoState,
	autoReady,
	freshAutoState,
	isAutoModel,
	mergeAuto,
} from '../../core/auto-models.ts';
import { InvalidInputError } from '../../core/errors.ts';
import { logProblem } from '../../core/log.ts';
import { parseRouted } from '../../core/model-route.ts';
import type { Reasoning } from '../../core/ports.ts';
import type { AgentModel, SessionRecord } from '../../core/types.ts';
import { getProject } from '../../db/projects.ts';
import { getSessionRecord, largestTurnSince, updateSession } from '../../db/sessions.ts';
import { primeSkills, repoSummaryFor } from '../settings/plugins.ts';
import { getSpace } from '../../db/spaces.ts';
import { choiceOf, consult } from './decisions.ts';
import { generalSettings } from './general.ts';
import { loadedModels } from './models.ts';
import { getProviders } from '../../providers/index.ts';
import { forgetFork, keepForksFor } from '../context/conversation-fork.ts';
import { recordSideCall, traceAutoWith } from '../context/response-trace.ts';

/** What the agent's render reads synchronously: the task's roles and state, filled when it is primed. */
type AutoTask = { models: AutoModels; state: AutoState };
const tasks = new Map<string, AutoTask>();

keepForksFor((id) => tasks.has(id));

const bare = (model: string | null | undefined) => (model ? parseRouted(model).model : null);

// Each reply's trace says which writer ran it and why, so a reply the everyday writer never touched reads as routed, not lost.
traceAutoWith((id) => {
	const task = tasks.get(id);
	if (!task) return null;
	const { state, models } = task;
	return {
		class: state.class,
		by: state.by,
		writer: state.writer,
		everyday: bare(models.everyday?.model),
		strong: bare(models.strong?.model),
		advisor: bare(advisorOf(models)?.model),
		escalation: state.escalation ? { from: state.escalation.from, to: state.escalation.to, reason: state.escalation.reason } : null,
	};
});

export const autoTaskFor = (id: string): AutoTask | null => tasks.get(id) ?? null;
export const isAutoTask = (id: string): boolean => tasks.has(id);
export const advisorFor = (id: string): AgentModel | null => {
	const task = tasks.get(id);
	return task ? advisorOf(task.models) : null;
};

export function forgetAutoTask(id: string): void {
	tasks.delete(id);
	forgetFork(id);
}

export async function autoModelsFor(spaceId: string | null | undefined): Promise<AutoModels> {
	const [general, space] = await Promise.all([generalSettings(), spaceId ? getSpace(spaceId) : null]);
	return mergeAuto(general.autoModels, space?.autoModels);
}

/** Read with the rest of the task before each message; a task that is not on Auto leaves nothing here. */
export async function primeAutoTask(id: string, session: { auto?: AutoState | null; spaceId: string | null } | null): Promise<void> {
	if (!session?.auto) {
		tasks.delete(id);
		return;
	}
	tasks.set(id, { models: await autoModelsFor(session.spaceId), state: session.auto });
}

export type AutoStart = { model: string; route: ReturnType<typeof parseRouted>['route']; reasoning: Reasoning | null; auto: AutoState };

/** A new task on Auto starts on the everyday writer until its request is classed. */
export async function startAuto(spaceId: string | null | undefined): Promise<AutoStart> {
	const models = await autoModelsFor(spaceId);
	if (!autoReady(models)) throw new InvalidInputError('Auto needs an everyday and a strong writer: pick them in Settings › General › Models for Auto.');
	const { model, route } = parseRouted(models.everyday!.model);
	return { model, route, reasoning: models.everyday!.reasoning, auto: freshAutoState() };
}

export { isAutoModel };

/**
 * The class is about risk to the product's code, not the size of the topic: an open-ended request for mockups, a plan or an
 * answer changes no code, so the everyday writer takes it. Worded "a design to choose" as risky, Jev put a request for three
 * prototypes at 95% risky.
 */
const CLASS_QUESTION =
	"How risky is this request for a coding agent in the repository: how likely is a cheaper model to get it wrong or break something? Judge what the agent must change in the product's code, not how big or open the topic sounds. A prototype, mockup, sketch, plan, review or answer that leaves the product's code as it is counts as easy or contained, however open-ended. The project tells you what kind of codebase it is. When there is a latest message, judge the work that message asks for now; the first request and the last reply are only context.";
const CLASS_OPTIONS: Record<AutoClass, string> = {
	easy: "A small, exact change the request spells out (a value, copy, a style, a rename, one function or test), or a question, mockup, prototype or plan that changes no product code.",
	contained:
		"A clear change to a few files whose behaviour the request describes, or open-ended exploration, design options or prototypes that the person will review before any product code changes.",
	risky:
		"A change to the product's code that is wide or uncertain: many files or subsystems, a bug with no known cause, concurrency, security, data migrations or performance.",
};
/** Below this the everyday writer starts; escalation catches the rest. */
const RISKY_AT = 0.5;
/**
 * A task on the strong writer moves back only for a message this clearly easy: the everyday writer then reads the whole
 * conversation without a cache, so a switch has to be worth it (OpenRouter's Auto is restrained for the same reason).
 */
const STEP_DOWN_BELOW = 0.2;
/**
 * A move down also waits until it costs little: the everyday writer sends the whole conversation uncached on its first
 * call, which is nearly free when the strong writer's own cache has expired too (Anthropic's lasts 5 minutes unless
 * refreshed) or the conversation is still small.
 */
const CACHE_COLD_MS = 5 * 60_000;
const SMALL_CONVERSATION_TOKENS = 20_000;
const MAX_REQUEST_CHARS = 6_000;
/** What is kept of the first request, which every later message is classed against. */
const MAX_KEPT_REQUEST = 2_000;
const MAX_EARLIER_CHARS = 1_200;
/** Each of the README and the agent instructions: a few hundred characters say what kind of project it is; more dilutes a small model. */
const MAX_PROJECT_PART = 500;

/** The decision model's call, for the reply's trace. */
export type ClassCall = { model: string; startedAt: number; durationMs: number; inputTokens: number; cost: number; error: string | null };
export type Classed = { class: AutoClass; by: 'model' | 'default'; probabilities?: Partial<Record<AutoClass, number>>; call?: ClassCall };

/** What the decision model reads: the project, then the first request alone, or with the last reply and the latest message. */
export type ClassState = { project?: string; request: string; earlier?: string; latest?: string };

export async function classifyRequest(id: string, asked: ClassState, signal?: AbortSignal): Promise<Classed> {
	const decisions = getProviders().decisions;
	if (!decisions || signal?.aborted) return { class: 'contained', by: 'default' };
	const startedAt = Date.now();
	const call = (inputTokens: number, cost: number, error: string | null): ClassCall => ({ model: decisions.name, startedAt, durationMs: Date.now() - startedAt, inputTokens, cost, error });
	let decision: Awaited<ReturnType<typeof consult>>;
	try {
		decision = await consult(id, { ...asked }, { difficulty: { type: 'choice', instructions: CLASS_QUESTION, options: CLASS_OPTIONS } }, signal);
	} catch (error) {
		if (!signal?.aborted) logProblem('warn', 'The decision model could not answer', error, id);
		return { class: 'contained', by: 'default', call: call(0, 0, error instanceof Error ? error.message : 'The decision model did not answer') };
	}
	const raw = decision.answers.difficulty;
	const answer = choiceOf(raw);
	const done = call(decision.inputTokens, decision.cost, null);
	if (!raw || !answer || !('probabilities' in raw)) return { class: 'contained', by: 'default', call: done };
	const probabilities: Partial<Record<AutoClass, number>> = raw.probabilities;
	// The weight on risky, whichever choice is on top.
	if ((probabilities.risky ?? 0) >= RISKY_AT) return { class: 'risky', by: 'model', probabilities, call: done };
	return { class: answer.choice === 'easy' ? 'easy' : 'contained', by: 'model', probabilities, call: done };
}

/** Markdown to a few hundred characters of plain prose: code blocks, tables, images, HTML and link targets go. */
export function condense(markdown: string, max: number): string {
	const text = markdown
		.replace(/```[\s\S]*?```/g, ' ')
		.replace(/<[^>]+>/g, ' ')
		.replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
		.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
		.split('\n')
		.filter((line) => !/^\s*\|/.test(line))
		.map((line) => line.replace(/^\s*#+\s*/, ''))
		.join('\n')
		.replace(/\s+/g, ' ')
		.trim();
	if (text.length <= max) return text;
	const cut = text.lastIndexOf(' ', max);
	return `${text.slice(0, cut > max / 2 ? cut : max)}…`;
}

/**
 * What kind of project the task is in, in a few lines: the same request is risky in a payments API with 50M rows and
 * contained in a weekend app. The repository's README and agent instructions are read once per base commit and shared with the agent.
 */
export async function projectContextFor(id: string, record: SessionRecord): Promise<string> {
	const [project, space] = await Promise.all([record.projectId ? getProject(record.projectId) : null, record.spaceId ? getSpace(record.spaceId) : null, primeSkills(id, record)]);
	const { readme, instructions } = repoSummaryFor(id);
	return [
		project ? `Repository: ${project.repoFullName}` : '',
		space ? `Project: ${space.name}${space.goal ? `. Goal: ${condense(space.goal, MAX_PROJECT_PART)}` : ''}` : '',
		readme ? `README: ${condense(readme, MAX_PROJECT_PART)}` : '',
		instructions ? `Agent instructions (AGENTS.md, CLAUDE.md): ${condense(instructions, MAX_PROJECT_PART)}` : '',
	]
		.filter(Boolean)
		.join('\n');
}

const nameOf = (model: string) => {
	const id = parseRouted(model).model;
	return loadedModels().find((info) => info.id === id)?.name ?? id;
};
const percent = (p: number | undefined) => `${Math.round((p ?? 0) * 100)}%`;

/** `hold`: clearly easy, but the strong writer's cache of a large conversation is still warm, so the task stays on it. */
export type RouteMove = 'start' | 'up' | 'down' | 'stay' | 'hold';

/** Null when a move down costs little now; else the tokens the strong writer's warm cache holds. */
export async function warmCache(id: string, model: string, now = Date.now()): Promise<number | null> {
	const most = await largestTurnSince(id, model, new Date(now - CACHE_COLD_MS));
	return most !== null && most >= SMALL_CONVERSATION_TOKENS ? most : null;
}

/** What the trace's routing step answers: the class, its weights, and which writer that puts on the task. */
export function routeNote(classed: Classed, models: AutoModels, move: RouteMove = 'start', writer: AutoState['writer'] = classed.class === 'risky' ? 'strong' : 'everyday', held = 0): string {
	const weights = classed.probabilities ? ` (${(['risky', 'contained', 'easy'] as const).map((key) => `${key} ${percent(classed.probabilities?.[key])}`).join(', ')})` : '';
	const what = move === 'start' ? 'the request' : 'the new message';
	const why = classed.by === 'default' ? `The decision model gave no class, so ${what} counts as ${classed.class}.` : `${move === 'start' ? 'Classed' : 'The new message was classed'} ${classed.class}${weights}.`;
	const everyday = models.everyday ? nameOf(models.everyday.model) : 'the everyday writer';
	const strong = models.strong ? nameOf(models.strong.model) : 'the strong writer';
	const after = `${models.escalateAfter} send-back${models.escalateAfter === 1 ? '' : 's'}`;
	switch (move) {
		case 'up':
			return `${why}\nThe strong writer, ${strong}, takes over from ${everyday} in the same conversation.`;
		case 'down':
			return `${why}\nIt is clearly easy, so the everyday writer, ${everyday}, takes the task back from ${strong} in the same conversation.`;
		case 'hold':
			return `${why}\nIt is clearly easy, but ${strong} still holds this ${Math.round(held / 1000)}K-token conversation in its cache, and ${everyday} would send it all uncached, so the task stays on ${strong}. It moves back once the cache has expired (${CACHE_COLD_MS / 60_000} minutes idle).`;
		case 'stay':
			return writer === 'strong'
				? `${why}\nThe task stays on the strong writer, ${strong}: it moves back to ${everyday} only for a message classed clearly easy (risky under ${percent(STEP_DOWN_BELOW)}).`
				: `${why}\nThe task stays on the everyday writer, ${everyday}. The strong writer, ${strong}, takes over for a message classed risky, after ${after}, or when the advisor hands over.`;
		default:
			return classed.class === 'risky'
				? `${why}\nA risky request starts on the strong writer, ${strong}. The everyday writer, ${everyday}, takes over only if a later message is classed clearly easy.`
				: `${why}\nThe everyday writer, ${everyday}, writes this task. The strong writer, ${strong}, takes over for a message classed risky, after ${after}, or when the advisor hands over.`;
	}
}

/** The agent renders from the model choices in src/services/tasks/sessions.ts, which re-reads the task here; set there, as it imports this file. */
let refreshModel: (id: string) => Promise<void> = async () => undefined;
export function onWriterChange(refresh: (id: string) => Promise<void>): void {
	refreshModel = refresh;
}

async function saveState(id: string, state: AutoState, writer?: AgentModel): Promise<void> {
	const parsed = writer ? parseRouted(writer.model) : null;
	await updateSession(id, {
		autoJson: JSON.stringify(state),
		...(writer && parsed ? { model: parsed.model, reasoning: writer.reasoning, routeJson: parsed.route ? JSON.stringify(parsed.route) : null } : {}),
	});
	const task = tasks.get(id);
	if (task) tasks.set(id, { ...task, state });
	if (writer) await refreshModel(id);
}

/**
 * Before each message of a task on Auto reaches the agent, the decision model classes the work it asks for, with the
 * project and, after the first, the first request and the last reply as context. The first message picks the writer. A
 * later one classed risky moves the everyday writer's task to the strong writer; one classed clearly easy moves a task
 * the strong writer took by routing back. A task the gates or the advisor escalated stays on the strong writer.
 */
export async function routeAutoTask(id: string, text: string, signal?: AbortSignal): Promise<AutoState | null> {
	const record = await getSessionRecord(id);
	if (!record?.auto) return null;
	const auto = record.auto;
	const models = await autoModelsFor(record.spaceId);
	const first = !auto.class;
	const latest = text.slice(0, MAX_REQUEST_CHARS);
	const project = await projectContextFor(id, record).catch((error: unknown) => {
		logProblem('warn', 'The project was not read for Auto', error, id);
		return '';
	});
	const asked: ClassState = first
		? { ...(project ? { project } : {}), request: latest }
		: {
				...(project ? { project } : {}),
				request: auto.request ?? '',
				...(record.lastReply ? { earlier: condense(record.lastReply, MAX_EARLIER_CHARS) } : {}),
				latest,
			};
	const classed = await classifyRequest(id, asked, signal).catch((error: unknown): Classed => {
		logProblem('warn', 'The request was not classed for Auto', error, id);
		return { class: 'contained', by: 'default' };
	});
	let state: AutoState = { ...auto, class: classed.class, by: classed.by, routes: auto.routes + 1, ...(first ? { request: latest.slice(0, MAX_KEPT_REQUEST) } : {}) };
	let writer: AgentModel | undefined;
	let move: RouteMove = first ? 'start' : 'stay';
	let held: number | null = null;
	const runs = (choice: AgentModel | null): choice is AgentModel => Boolean(choice) && parseRouted(choice!.model).model !== record.model;
	if (first) {
		if (classed.class === 'risky' && models.strong) {
			state = { ...state, writer: 'strong' };
			writer = models.strong;
		}
	} else if (auto.writer === 'everyday' && classed.class === 'risky' && runs(models.strong)) {
		const to = parseRouted(models.strong.model).model;
		state = { ...state, writer: 'strong', escalation: { at: new Date().toISOString(), from: record.model, to, reason: 'a new message was classed risky', by: 'route' } };
		writer = models.strong;
		move = 'up';
	} else if (
		auto.writer === 'strong' &&
		classed.by === 'model' &&
		(classed.probabilities?.risky ?? 1) < STEP_DOWN_BELOW &&
		(!auto.escalation || auto.escalation.by === 'route') &&
		runs(models.everyday)
	) {
		held = await warmCache(id, record.model).catch(() => null);
		if (held) move = 'hold';
		else {
			state = { ...state, writer: 'everyday', escalation: null, strikes: 0, stepDowns: auto.stepDowns + 1 };
			writer = models.everyday;
			move = 'down';
		}
	}
	if (classed.call) {
		const { call } = classed;
		recordSideCall(id, {
			purpose: 'route',
			model: call.model,
			startedAt: call.startedAt,
			durationMs: call.durationMs,
			usage: call.error ? null : { input: call.inputTokens, output: 0, cost: call.cost },
			asked: latest,
			answer: routeNote(classed, models, move, state.writer, held ?? 0),
			error: call.error,
		});
	}
	await saveState(id, state, writer);
	return state;
}

/** The SDK posts the message itself (`{ kind, body }`, or `parts`); older clients wrapped it in `message`. */
export function requestText(sent: unknown): string {
	if (!sent || typeof sent !== 'object') return '';
	const value = sent as { body?: unknown; message?: unknown; parts?: unknown };
	if (typeof value.body === 'string') return value.body;
	if (typeof value.message === 'string') return value.message;
	if (value.message && typeof value.message === 'object') return requestText(value.message);
	if (!Array.isArray(value.parts)) return '';
	return value.parts.map((part) => (part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string' ? (part as { text: string }).text : '')).join('\n');
}

/** Why the strong writer took over, said to the agent on its next step. */
export const escalationNote = (to: string, reason: string) =>
	`[anton] This task now runs on ${to}: ${reason}. You keep this conversation; continue from where it stands.`;

/** The strong writer takes over the same conversation for the rest of the task. Null when there is nothing to change. */
export async function escalate(id: string, reason: string, by: 'gate' | 'advisor' = 'gate'): Promise<{ from: string; to: string } | null> {
	const record = await getSessionRecord(id);
	if (!record?.auto || record.auto.writer === 'strong') return null;
	const models = await autoModelsFor(record.spaceId);
	if (!models.strong) return null;
	const to = parseRouted(models.strong.model).model;
	if (to === record.model) return null;
	const state: AutoState = { ...record.auto, writer: 'strong', escalation: { at: new Date().toISOString(), from: record.model, to, reason, by } };
	await saveState(id, state, models.strong);
	return { from: record.model, to };
}

/**
 * A send-back for a failing check or unfinished work counts against the writer; at `escalateAfter` the strong writer
 * takes over. Returns the note for the agent when it did.
 */
export async function noteStrike(id: string, gate: string): Promise<string | null> {
	const task = tasks.get(id);
	if (!task || task.state.writer === 'strong') return null;
	const state = { ...task.state, strikes: task.state.strikes + 1 };
	if (state.strikes < task.models.escalateAfter) {
		await saveState(id, state).catch((error: unknown) => logProblem('warn', 'Auto state not saved', error, id));
		return null;
	}
	tasks.set(id, { ...task, state });
	await saveState(id, state).catch(() => undefined);
	const reason = gate === 'check' ? `the repository's check failed ${state.strikes} times` : `the work was sent back as unfinished ${state.strikes} times`;
	const moved = await escalate(id, reason).catch((error: unknown) => {
		logProblem('warn', 'Auto could not escalate', error, id);
		return null;
	});
	return moved ? escalationNote(moved.to, reason) : null;
}
