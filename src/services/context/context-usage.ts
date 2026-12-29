import type { Reasoning } from '../../core/ports.ts';
import { callContext } from '../../core/call-context.ts';
import { announce } from '../../core/changes.ts';
import { unrouted } from '../../core/model-route.ts';
import { sessionCalls } from '../../db/sessions.ts';
import { getSetting, setSetting } from '../../db/settings.ts';
import { backgroundModel, backgroundReasoning, compactionCeilingFor, generalSettings } from '../models/general.ts';
import { logProblem } from '../../core/log.ts';
import { findModel, loadedModels } from '../models/models.ts';

/** The request is measured by size per part and scaled so the parts add up to the provider's own count, which the runtime compacts on. */

export type ContextPart = 'messages' | 'tools' | 'systemPrompt' | 'skills' | 'mcpTools';

type Snapshot = {
	model: string;
	/** The last call's whole input plus its reply: the runtime's measure of the context. */
	used: number;
	estimates: Record<ContextPart, number>;
	/** Missing from snapshots saved before the fixed parts were held. */
	held?: HeldParts;
	at: string;
};

export type ContextView = {
	model: string | null;
	window: number;
	used: number;
	/** The window less room kept for the next reply, or the ceiling from Settings › General. */
	autocompactAt: number;
	parts: Array<{ key: ContextPart; tokens: number }>;
	at: string | null;
	/** Each call re-reads the conversation, so this grows much faster than `used`. */
	task: { calls: number; tokens: number };
};

/** The runtime's rule of thumb, which Anton follows for sizes it measures itself. */
const estimate = (text: string) => Math.ceil(text.length / 4);

type ModelRequestInput = { systemPrompt?: string; messages?: unknown[]; tools?: Array<{ name?: string }> };
type ContextEvent = {
	type: string;
	instanceId?: string;
	session?: string;
	agentName?: string;
	taskId?: string;
	turnId?: string;
	purpose?: string;
	request?: { providerId?: string; requestedModel?: string; input?: ModelRequestInput };
	response?: { responseId?: string; usage?: { input?: number; output?: number; cacheRead?: number; cacheWrite?: number; totalTokens?: number } };
};

function splitSkills(prompt: string): { skills: string; rest: string } {
	let skills = '';
	let rest = prompt;
	const alwaysStart = rest.indexOf('<always_on_skills>');
	const alwaysEnd = alwaysStart === -1 ? -1 : rest.lastIndexOf('</always_on_skills>');
	if (alwaysStart !== -1 && alwaysEnd > alwaysStart) {
		const end = alwaysEnd + '</always_on_skills>'.length;
		skills += rest.slice(alwaysStart, end);
		rest = rest.slice(0, alwaysStart) + rest.slice(end);
	}
	const start = rest.indexOf('## Available Skills');
	if (start !== -1) {
		const next = rest.indexOf('\n## ', start + 1);
		const end = next === -1 ? rest.length : next;
		skills += (skills ? '\n' : '') + rest.slice(start, end);
		rest = rest.slice(0, start) + rest.slice(end);
	}
	return { skills, rest };
}

/** About what providers charge for a screenshot (`IMAGE_TOKENS` in context-prune.ts). */
const IMAGE_TOKENS = 1_600;

function estimateMessages(messages: unknown[]): number {
	let tokens = 0;
	for (const message of messages) {
		if (!message || typeof message !== 'object' || !('content' in message)) {
			tokens += estimate(JSON.stringify(message) ?? '');
			continue;
		}
		const content = (message as { content: unknown }).content;
		if (typeof content === 'string') {
			tokens += estimate(content);
		} else if (Array.isArray(content)) {
			for (const part of content as Array<{ type?: string; text?: string; thinking?: string; name?: string; arguments?: unknown }>) {
				if (part?.type === 'image') tokens += IMAGE_TOKENS;
				else if (part?.type === 'text') tokens += estimate(part.text ?? '');
				else if (part?.type === 'thinking') tokens += estimate(part.thinking ?? '');
				else if (part?.type === 'toolCall') tokens += estimate(part.name ?? '') + estimate(JSON.stringify(part.arguments ?? {}));
				else tokens += estimate(JSON.stringify(part) ?? '');
			}
		} else {
			tokens += estimate(JSON.stringify(message) ?? '');
		}
	}
	return tokens;
}

const measuredRequests = new WeakMap<ModelRequestInput, Record<ContextPart, number>>();

export function measureRequest(input: ModelRequestInput): Record<ContextPart, number> {
	const cached = measuredRequests.get(input);
	if (cached) return { ...cached };
	const { skills, rest } = splitSkills(input.systemPrompt ?? '');
	const tools = input.tools ?? [];
	const mcp = tools.filter((tool) => tool.name?.startsWith('mcp__'));
	const own = tools.filter((tool) => !tool.name?.startsWith('mcp__'));
	const result = {
		systemPrompt: estimate(rest),
		skills: estimate(skills),
		tools: estimate(JSON.stringify(own)),
		mcpTools: estimate(JSON.stringify(mcp)),
		messages: estimateMessages(input.messages ?? []),
	};
	measuredRequests.set(input, result);
	return { ...result };
}

/** The runtime's name for an agent's main conversation; a subagent's task gets a session of its own. */
export const MAIN_SESSION = 'default';

export const onMainCoder = (event: Pick<ContextEvent, 'instanceId' | 'taskId' | 'session' | 'agentName'>) =>
	Boolean(event.instanceId) && !event.taskId && (event.session === undefined || event.session === MAIN_SESSION) && (!event.agentName || /^coder$/i.test(event.agentName));

const isTaskCall = (event: ContextEvent) => onMainCoder(event) && event.purpose === 'agent';

const pending = new Map<string, Record<ContextPart, number>>();
const key = (id: string) => `context.${id}`;

export async function recordContext(event: ContextEvent): Promise<void> {
	if (!isTaskCall(event) || !event.turnId) return;
	const id = event.instanceId!;
	if (event.type === 'turn_request' && event.request?.input) {
		pending.set(`${id} ${event.turnId}`, measureRequest(event.request.input));
		return;
	}
	if (event.type !== 'turn') return;
	const estimates = pending.get(`${id} ${event.turnId}`);
	pending.delete(`${id} ${event.turnId}`);
	const usage = event.response?.usage;
	if (!estimates || !usage) return;
	const noted = callContext(event.response?.responseId);
	if (noted === 0) return;
	const used = noted || usage.totalTokens || (usage.input ?? 0) + (usage.output ?? 0) + (usage.cacheRead ?? 0) + (usage.cacheWrite ?? 0);
	if (!used) return;
	const model = unrouted(`${event.request?.providerId}/${event.request?.requestedModel}`);
	// The reply joins the conversation, so it counts with the messages.
	const measured = { ...estimates, messages: estimates.messages + (usage.output ?? 0) };
	const before = await getSetting<Snapshot | null>(key(id), null).catch(() => null);
	const snapshot: Snapshot = {
		model,
		used,
		estimates: measured,
		held: steadyParts(measured, used, fixedKey(model, measured), before?.held).held,
		at: new Date().toISOString(),
	};
	await setSetting(key(id), snapshot).catch((error: unknown) => logProblem('warn', 'Context usage not kept', error, id));
	announce({ kind: 'task', id, what: 'usage' });
}

/** As the runtime keeps it: up to 20K tokens, no more than the model can write, and a third of a small window. A ceiling that comes first keeps the rest too. */
export function compactionReserve(window: number, maxOutput: number | null, ceiling: number | null = null): number {
	let reserve = Math.min(20_000, maxOutput && maxOutput > 0 ? maxOutput : 20_000);
	if (window > 0 && reserve * 2 >= window) reserve = Math.max(1024, Math.floor(window / 3));
	if (ceiling && window - reserve > ceiling) reserve = window - ceiling;
	return reserve;
}

/** The runtime's 8K kept only the last few tool results, so an agent compacted mid-task re-read its files. The cache starts over anyway, so keeping more costs nothing. */
export function keptAfterCompaction(compactsAt: number): number {
	return Math.min(40_000, Math.max(8_000, Math.floor(compactsAt / 5)));
}

/** Flue writes at `high`; the summary shares no cache prefix and the reply waits for it, so a frontier model over 200K tokens stalled tasks for minutes. */
export const COMPACTION_SUMMARY_EFFORT: Reasoning = 'low';

/**
 * An ACP agent (Devin, Antigravity) keeps and compacts its own context; Anton's copy only mirrors it. Compacting
 * the mirror rewrites history the agent never sees, which forces a fresh agent session and a replay.
 */
export const agentKeepsContext = (model: string) => /^(devin|antigravity)\//.test(unrouted(model));

/** For a model of unknown window the point is left to the runtime. Read while the agent renders, from the model list last fetched. */
export function compactionFor(
	model: string,
	ceiling = compactionCeilingFor(unrouted(model)),
	models = loadedModels(),
	summarizer = backgroundModel('compaction'),
	effort = backgroundReasoning('compaction'),
): { reserveTokens?: number; keepRecentTokens?: number; model?: string; reasoning?: Reasoning } {
	// `reasoning` is read by Anton's patch to Flue's summary call (scripts/patch-flue.ts), with a compaction model or
	// without one; a compaction model chosen with no effort beside it writes at the runtime's high, as it always has.
	const summary = summarizer ? { model: summarizer, ...(effort ? { reasoning: effort } : {}) } : { reasoning: COMPACTION_SUMMARY_EFFORT };
	const info = models.find((entry) => entry.id === unrouted(model));
	if (!info?.contextLength) return summary;
	const reserve = compactionReserve(info.contextLength, info.maxOutput, ceiling);
	const keepRecentTokens = keptAfterCompaction(info.contextLength - reserve);
	return reserve === compactionReserve(info.contextLength, info.maxOutput) ? { keepRecentTokens, ...summary } : { reserveTokens: reserve, keepRecentTokens, ...summary };
}

/** What an agent's `useModel` takes: no threshold compaction for an agent that keeps its own context. */
export const agentCompaction = (model: string): false | ReturnType<typeof compactionFor> => (agentKeepsContext(model) ? false : compactionFor(model));

const PART_ORDER: ContextPart[] = ['messages', 'tools', 'systemPrompt', 'skills', 'mcpTools'];
type FixedPart = Exclude<ContextPart, 'messages'>;
const FIXED_PARTS = PART_ORDER.filter((part): part is FixedPart => part !== 'messages');

/** The tokens the unchanging parts were given, and what they were given for. */
export type HeldParts = { key: string; tokens: Record<FixedPart, number> };

/** Equal sizes on one model: the same prompt, skills and tools, as near as an estimate can tell. */
export const fixedKey = (model: string, estimates: Record<ContextPart, number>) => [model, ...FIXED_PARTS.map((part) => estimates[part])].join(' ');

export function scaleParts(estimates: Record<ContextPart, number>, total: number): Array<{ key: ContextPart; tokens: number }> {
	const order = PART_ORDER;
	const sum = order.reduce((acc, part) => acc + estimates[part], 0);
	if (!sum) return order.map((part) => ({ key: part, tokens: part === 'messages' ? total : 0 }));
	const parts = order.map((part) => ({ key: part, tokens: Math.floor((estimates[part] / sum) * total) }));
	parts[0].tokens += total - parts.reduce((acc, part) => acc + part.tokens, 0);
	return parts;
}

/**
 * Code and tool output take more tokens per character than the prompt and tool schemas, so rescaling every call made
 * the unchanging parts grow as the conversation did. Scaled once, they keep their tokens while `key` holds, and the
 * messages take the rest of the provider's count.
 */
export function steadyParts(estimates: Record<ContextPart, number>, total: number, key: string, held: HeldParts | null | undefined): { parts: Array<{ key: ContextPart; tokens: number }>; held: HeldParts } {
	if (held?.key === key) {
		const fixed = FIXED_PARTS.reduce((sum, part) => sum + held.tokens[part], 0);
		if (fixed <= total) return { parts: PART_ORDER.map((part) => ({ key: part, tokens: part === 'messages' ? total - fixed : held.tokens[part] })), held };
	}
	const parts = scaleParts(estimates, total);
	const tokens = Object.fromEntries(FIXED_PARTS.map((part) => [part, parts.find((entry) => entry.key === part)!.tokens])) as Record<FixedPart, number>;
	return { parts, held: { key, tokens } };
}

export async function contextView(id: string): Promise<ContextView> {
	const [snapshot, task] = await Promise.all([getSetting<Snapshot | null>(key(id), null), sessionCalls(id)]);
	if (!snapshot) return { model: null, window: 0, used: 0, autocompactAt: 0, parts: [], at: null, task };
	const [info, settings] = await Promise.all([findModel(snapshot.model).catch(() => undefined), generalSettings()]);
	// Anton never compacts an agent that keeps its own context, so its ceiling says nothing of where that agent does.
	const compactAt = agentKeepsContext(snapshot.model) ? null : compactionCeilingFor(snapshot.model, settings);
	const window = info?.contextLength ?? 0;
	return {
		model: snapshot.model,
		window,
		used: snapshot.used,
		autocompactAt: window ? window - compactionReserve(window, info?.maxOutput ?? null, compactAt) : 0,
		parts: steadyParts(snapshot.estimates, snapshot.used, fixedKey(snapshot.model, snapshot.estimates), snapshot.held).parts,
		at: snapshot.at,
		task,
	};
}
