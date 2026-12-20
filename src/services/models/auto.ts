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
import { choiceOf, decide } from './decisions.ts';
import { generalSettings } from './general.ts';
import { forgetFork, keepForksFor } from '../context/conversation-fork.ts';

/** What the agent's render reads synchronously: the task's roles and state, filled when it is primed. */
type AutoTask = { models: AutoModels; state: AutoState };
const tasks = new Map<string, AutoTask>();

keepForksFor((id) => tasks.has(id));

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

const CLASS_QUESTION =
	'How hard is this request for a coding agent working in the repository? Judge the work it asks for, not how it is worded.';
const CLASS_OPTIONS: Record<AutoClass, string> = {
	easy: 'A small, exact change the request spells out: a value, copy, a style, a rename, one function or test.',
	contained: 'A clear change to a few files whose behaviour the request describes, or a question about the code.',
	risky:
		'Open-ended, ambiguous or wide: many files or subsystems, a design to choose, a bug with no known cause, concurrency, security, data migrations or performance.',
};
/** Below this the everyday writer starts; escalation catches the rest. */
const RISKY_AT = 0.5;
const MAX_REQUEST_CHARS = 6_000;

export async function classifyRequest(id: string, request: string, signal?: AbortSignal): Promise<{ class: AutoClass; by: 'model' | 'default' }> {
	const raw = (await decide(id, { request: request.slice(0, MAX_REQUEST_CHARS) }, { difficulty: { type: 'choice', instructions: CLASS_QUESTION, options: CLASS_OPTIONS } }, undefined, signal))
		?.difficulty;
	const answer = choiceOf(raw);
	if (!raw || !answer || !('probabilities' in raw)) return { class: 'contained', by: 'default' };
	// The weight on risky, whichever choice is on top.
	if ((raw.probabilities.risky ?? 0) >= RISKY_AT) return { class: 'risky', by: 'model' };
	return { class: answer.choice === 'easy' ? 'easy' : 'contained', by: 'model' };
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
	const classed = await classifyRequest(id, request, signal).catch((error: unknown) => {
		logProblem('warn', 'The request was not classed for Auto', error, id);
		return { class: 'contained' as const, by: 'default' as const };
	});
	const strong = classed.class === 'risky' && models.strong ? models.strong : null;
	const state: AutoState = { ...record.auto, class: classed.class, by: classed.by, writer: strong ? 'strong' : record.auto.writer };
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
