import { unrouted } from './model-route.ts';
import type { AgentModel } from './types.ts';

/**
 * Auto: the person picks three roles once and Anton chooses among them per task. One writer edits the code at a time
 * (the everyday writer, or the strong one for a risky request and after an escalation); the advisor answers `consult`
 * from a copy of the writer's conversation and never opens a file. Research and measurements: docs/architecture/auto-models.md.
 */

/** What the composer sends, and a saved default model, to mean Auto; a task never runs on it. */
export const AUTO_MODEL = 'anton/auto';
export const isAutoModel = (model: string | null | undefined): boolean => model === AUTO_MODEL;

export const AUTO_ROLES = ['everyday', 'strong', 'advisor'] as const;
export type AutoRole = (typeof AUTO_ROLES)[number];

export type AutoModels = {
	/** Writes easy and contained tasks. */
	everyday: AgentModel | null;
	/** Writes risky tasks and takes over a task that escalates. */
	strong: AgentModel | null;
	/** Answers `consult`; null uses the strong writer. */
	advisor: AgentModel | null;
	/** Consults a reply may make; 0 leaves the tool out. */
	advisorCalls: number;
	/** Send-backs for a failing check or unfinished work, in one task, before the strong writer takes over. */
	escalateAfter: number;
};

export const DEFAULT_ADVISOR_CALLS = 3;
export const MAX_ADVISOR_CALLS = 5;
export const DEFAULT_ESCALATE_AFTER = 2;
export const MAX_ESCALATE_AFTER = 4;

export const NO_AUTO_MODELS: AutoModels = { everyday: null, strong: null, advisor: null, advisorCalls: DEFAULT_ADVISOR_CALLS, escalateAfter: DEFAULT_ESCALATE_AFTER };

/** A project's own choices: a role left null follows Settings › General. */
export type AutoOverride = Partial<Record<AutoRole, AgentModel | null>> & { advisorCalls?: number | null; escalateAfter?: number | null };

/** The class the decision model gives the request when the task starts. */
export type AutoClass = 'easy' | 'contained' | 'risky';

/** `by`: a message routed risky, the check or completion gate's send-backs, or the advisor's HAND OVER. Missing on older tasks. */
export type AutoEscalation = { at: string; from: string; to: string; reason: string; by?: 'route' | 'gate' | 'advisor' };

/** Kept on the task: whether it routes, how its request was classed, and what happened since. */
export type AutoState = {
	/** Null until the first request has been classed. */
	class: AutoClass | null;
	/** How the class was set: the decision model, or the default when it could not answer. */
	by: 'model' | 'default' | null;
	writer: 'everyday' | 'strong';
	escalation: AutoEscalation | null;
	/** Send-backs counted toward `escalateAfter`. */
	strikes: number;
	/** The task's first request, which each later message is classed against. */
	request: string | null;
	/** Messages classed so far: the first request, then each message after it. */
	routes: number;
	/** Times a message classed clearly easy moved the task back to the everyday writer. */
	stepDowns: number;
};

export const freshAutoState = (): AutoState => ({ class: null, by: null, writer: 'everyday', escalation: null, strikes: 0, request: null, routes: 0, stepDowns: 0 });

const whole = (value: unknown, min: number, max: number, fallback: number) =>
	typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value))) : fallback;

const choiceOf = (value: unknown): AgentModel | null => {
	if (!value || typeof value !== 'object') return null;
	const model = (value as AgentModel).model;
	if (typeof model !== 'string' || !model) return null;
	const reasoning = (value as AgentModel).reasoning;
	return { model, reasoning: typeof reasoning === 'string' ? reasoning : null };
};

/** Stored settings, read leniently: an unknown value falls back to the default. */
export function autoModelsOf(value: unknown): AutoModels {
	const stored = value && typeof value === 'object' ? (value as Partial<Record<keyof AutoModels, unknown>>) : {};
	return {
		everyday: choiceOf(stored.everyday),
		strong: choiceOf(stored.strong),
		advisor: choiceOf(stored.advisor),
		advisorCalls: whole(stored.advisorCalls, 0, MAX_ADVISOR_CALLS, DEFAULT_ADVISOR_CALLS),
		escalateAfter: whole(stored.escalateAfter, 1, MAX_ESCALATE_AFTER, DEFAULT_ESCALATE_AFTER),
	};
}

export function autoOverrideOf(value: unknown): AutoOverride {
	const stored = value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
	const out: AutoOverride = {};
	for (const role of AUTO_ROLES) {
		const choice = choiceOf(stored[role]);
		if (choice) out[role] = choice;
	}
	if (typeof stored.advisorCalls === 'number') out.advisorCalls = whole(stored.advisorCalls, 0, MAX_ADVISOR_CALLS, DEFAULT_ADVISOR_CALLS);
	if (typeof stored.escalateAfter === 'number') out.escalateAfter = whole(stored.escalateAfter, 1, MAX_ESCALATE_AFTER, DEFAULT_ESCALATE_AFTER);
	return out;
}

/** A project's choices over Settings › General's. */
export function mergeAuto(general: AutoModels, own: AutoOverride | null | undefined): AutoModels {
	if (!own) return general;
	return {
		everyday: own.everyday ?? general.everyday,
		strong: own.strong ?? general.strong,
		advisor: own.advisor ?? general.advisor,
		advisorCalls: own.advisorCalls ?? general.advisorCalls,
		escalateAfter: own.escalateAfter ?? general.escalateAfter,
	};
}

/** Auto needs both writers; the advisor falls back to the strong writer. */
export const autoReady = (models: AutoModels): boolean => Boolean(models.everyday && models.strong);
export const advisorOf = (models: AutoModels): AgentModel | null => models.advisor ?? models.strong;
/** A writer asks the advisor only when it is another model: on the advisor's own model, a consult would ask the writer itself. */
export const advisesWriter = (advisor: AgentModel | null, writer: string): advisor is AgentModel => advisor !== null && unrouted(advisor.model) !== unrouted(writer);

export function autoStateOf(value: unknown): AutoState | null {
	if (!value || typeof value !== 'object') return null;
	const stored = value as Partial<AutoState>;
	const klass = stored.class === 'easy' || stored.class === 'contained' || stored.class === 'risky' ? stored.class : null;
	const escalation = stored.escalation && typeof stored.escalation === 'object' && typeof stored.escalation.to === 'string' ? stored.escalation : null;
	return {
		class: klass,
		by: stored.by === 'model' || stored.by === 'default' ? stored.by : null,
		writer: stored.writer === 'strong' ? 'strong' : 'everyday',
		escalation,
		strikes: whole(stored.strikes, 0, 100, 0),
		request: typeof stored.request === 'string' ? stored.request : null,
		// A task classed before routes were counted was classed once.
		routes: whole(stored.routes, 0, 100_000, klass ? 1 : 0),
		stepDowns: whole(stored.stepDowns, 0, 100_000, 0),
	};
}
