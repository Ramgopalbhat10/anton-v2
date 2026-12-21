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
import type { AgentModel } from '../../core/types.ts';
import { getSessionRecord, updateSession } from '../../db/sessions.ts';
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
	"How risky is this request for a coding agent in the repository: how likely is a cheaper model to get it wrong or break something? Judge what the agent must change in the product's code, not how big or open the topic sounds. A prototype, mockup, sketch, plan, review or answer that leaves the product's code as it is counts as easy or contained, however open-ended.";
const CLASS_OPTIONS: Record<AutoClass, string> = {
	easy: "A small, exact change the request spells out (a value, copy, a style, a rename, one function or test), or a question, mockup, prototype or plan that changes no product code.",
	contained:
		"A clear change to a few files whose behaviour the request describes, or open-ended exploration, design options or prototypes that the person will review before any product code changes.",
	risky:
		"A change to the product's code that is wide or uncertain: many files or subsystems, a bug with no known cause, concurrency, security, data migrations or performance.",
};
/** Below this the everyday writer starts; escalation catches the rest. */
const RISKY_AT = 0.5;
const MAX_REQUEST_CHARS = 6_000;

/** The decision model's call, for the reply's trace. */
export type ClassCall = { model: string; startedAt: number; durationMs: number; inputTokens: number; cost: number; error: string | null };
export type Classed = { class: AutoClass; by: 'model' | 'default'; probabilities?: Partial<Record<AutoClass, number>>; call?: ClassCall };

export async function classifyRequest(id: string, request: string, signal?: AbortSignal): Promise<Classed> {
	const decisions = getProviders().decisions;
	if (!decisions || signal?.aborted) return { class: 'contained', by: 'default' };
	const startedAt = Date.now();
	const call = (inputTokens: number, cost: number, error: string | null): ClassCall => ({ model: decisions.name, startedAt, durationMs: Date.now() - startedAt, inputTokens, cost, error });
	let decision: Awaited<ReturnType<typeof consult>>;
	try {
		decision = await consult(id, { request: request.slice(0, MAX_REQUEST_CHARS) }, { difficulty: { type: 'choice', instructions: CLASS_QUESTION, options: CLASS_OPTIONS } }, signal);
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

const nameOf = (model: string) => {
	const id = parseRouted(model).model;
	return loadedModels().find((info) => info.id === id)?.name ?? id;
};
const percent = (p: number | undefined) => `${Math.round((p ?? 0) * 100)}%`;

/** What the trace's routing step answers: the class, its weights, and which writer that puts on the task. */
export function routeNote(classed: Classed, models: AutoModels): string {
	const weights = classed.probabilities ? ` (${(['risky', 'contained', 'easy'] as const).map((key) => `${key} ${percent(classed.probabilities?.[key])}`).join(', ')})` : '';
	const why = classed.by === 'default' ? `The decision model gave no class, so the request counts as ${classed.class}.` : `Classed ${classed.class}${weights}.`;
	const everyday = models.everyday ? nameOf(models.everyday.model) : 'the everyday writer';
	const strong = models.strong ? nameOf(models.strong.model) : 'the strong writer';
	const after = `${models.escalateAfter} send-back${models.escalateAfter === 1 ? '' : 's'}`;
	return classed.class === 'risky'
		? `${why}\nA risky request starts on the strong writer, ${strong}, and stays on it, so the everyday writer, ${everyday}, does not run on this task.`
		: `${why}\nThe everyday writer, ${everyday}, writes this task. The strong writer, ${strong}, takes over after ${after}, or when the advisor hands over.`;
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
 * Before the first message of a task on Auto reaches the agent: a risky request starts on the strong writer. Only once per
 * task, so a later message never moves a conversation that is under way.
 */
export async function routeAutoTask(id: string, request: string, signal?: AbortSignal): Promise<AutoState | null> {
	const record = await getSessionRecord(id);
	if (!record?.auto || record.auto.class) return record?.auto ?? null;
	const models = await autoModelsFor(record.spaceId);
	const classed = await classifyRequest(id, request, signal).catch((error: unknown): Classed => {
		logProblem('warn', 'The request was not classed for Auto', error, id);
		return { class: 'contained', by: 'default' };
	});
	const strong = classed.class === 'risky' && models.strong ? models.strong : null;
	const state: AutoState = { ...record.auto, class: classed.class, by: classed.by, writer: strong ? 'strong' : record.auto.writer };
	if (classed.call) {
		const { call } = classed;
		recordSideCall(id, {
			purpose: 'route',
			model: call.model,
			startedAt: call.startedAt,
			durationMs: call.durationMs,
			usage: call.error ? null : { input: call.inputTokens, output: 0, cost: call.cost },
			asked: request.slice(0, MAX_REQUEST_CHARS),
			answer: routeNote(classed, models),
			error: call.error,
		});
	}
	await saveState(id, state, strong ?? undefined);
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
export async function escalate(id: string, reason: string): Promise<{ from: string; to: string } | null> {
	const record = await getSessionRecord(id);
	if (!record?.auto || record.auto.writer === 'strong') return null;
	const models = await autoModelsFor(record.spaceId);
	if (!models.strong) return null;
	const to = parseRouted(models.strong.model).model;
	if (to === record.model) return null;
	const state: AutoState = { ...record.auto, writer: 'strong', escalation: { at: new Date().toISOString(), from: record.model, to, reason } };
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
