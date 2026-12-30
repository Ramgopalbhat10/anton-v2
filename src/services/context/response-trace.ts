import { createHash, randomUUID } from 'node:crypto';
import { isIncognitoId } from '../../core/incognito.ts';
import { unrouted } from '../../core/model-route.ts';
import type { AgentSpan, CompactionSpan, ModelSpan, ToolSpan, Trace, TraceAuto, TraceMessage, TracePart, TraceSpan } from '../../core/trace.ts';
import { type HeldParts, measureRequest, scaleParts, steadyParts } from './context-usage.ts';
import { innerCall } from '../../core/deferred-calls.ts';

/** Kept per reply, cut to sizes that stay readable, and saved when the reply finishes (`src/db/traces.ts`). */

const MAX_SPANS = 600;
const MAX_ADDED = 8;
const MESSAGE_CHARS = 2500;
const INPUT_CHARS = 4000;
const OUTPUT_CHARS = 8000;
const PROMPT_CHARS = 60_000;

type LlmContent = { type: string; text?: string; thinking?: string; name?: string; id?: string; arguments?: unknown; mimeType?: string };
type LlmMessage = { role?: string; content?: string | LlmContent[]; toolName?: string };
type Usage = { input?: number; output?: number; cacheRead?: number; cacheWrite?: number; cost?: { total?: number } };

type TraceEvent = {
	type: string;
	instanceId?: string;
	agentName?: string;
	submissionId?: string;
	taskId?: string;
	turnId?: string;
	timestamp?: string;
	purpose?: string;
	toolName?: string;
	toolCallId?: string;
	args?: unknown;
	result?: unknown;
	isError?: boolean;
	durationMs?: number;
	prompt?: string;
	agent?: string;
	reason?: string;
	estimatedTokens?: number;
	messagesBefore?: number;
	messagesAfter?: number;
	error?: unknown;
	request?: { providerId?: string; requestedModel?: string; input?: { systemPrompt?: string; messages?: LlmMessage[]; tools?: Array<{ name?: string }> } };
	response?: { usage?: Usage; output?: { content?: LlmContent[] }; finishReason?: string; responseModel?: string; error?: { message?: string } };
};

type Request = { parts: Record<TracePart, number>; messages: number; added: TraceMessage[]; addedMore: number; prompt: string; toolset: string };

type Open = {
	trace: Trace;
	started: number;
	requests: Map<string, Request>;
	tools: Map<string, ToolSpan>;
	agents: Map<string, AgentSpan>;
	compactions: Map<string, CompactionSpan>;
	sent: Map<string, number>;
	/** By lane: the tokens the prompt, skills and tools were given (`steadyParts`). */
	held: Map<string, HeldParts>;
	/** The runtime's start event names neither the call nor its lane, so they are matched by brief. */
	delegating: Map<string, { call: string; lane: string; description: string | null }>;
};

// On globalThis so a vite reload mid-reply cannot split start from finish across module generations.
const openKey = Symbol.for('anton.response-trace-open');
const openState = globalThis as typeof globalThis & { [openKey]?: Map<string, Open> };
const open = (openState[openKey] ??= new Map<string, Open>());

/** A task's main conversation's, kept across its replies so the next reply splits the same prompt and tools as the last. */
const heldKey = Symbol.for('anton.response-trace-held');
const heldState = globalThis as typeof globalThis & { [heldKey]?: Map<string, HeldParts> };
const mainHeld = (heldState[heldKey] ??= new Map<string, HeldParts>());
const MAX_HELD = 500;

/**
 * A model call Anton makes beside the conversation, which the runtime never sees: Auto's decision model classing the
 * request, and the advisor answering `consult`.
 */
export type SideCall = {
	purpose: 'route' | 'advisor';
	model: string;
	/** Epoch milliseconds. */
	startedAt: number;
	durationMs: number;
	usage: { input: number; output: number; cost: number } | null;
	asked: string;
	answer: string;
	error?: string | null;
};

/** Auto classes a task's first request before its reply starts: the call waits here for that reply's trace. */
const pendingKey = Symbol.for('anton.response-trace-pending');
const pendingState = globalThis as typeof globalThis & { [pendingKey]?: Map<string, SideCall[]> };
const pending = (pendingState[pendingKey] ??= new Map<string, SideCall[]>());
const PENDING_MS = 5 * 60_000;

/** What a reply on Auto ran on, read as its trace finishes; set by src/services/models/auto.ts, which imports this file. */
let autoOf: (id: string) => TraceAuto | null = () => null;
export function traceAutoWith(describe: (id: string) => TraceAuto | null): void {
	autoOf = describe;
}

/** `resumed` marks one begun mid-reply, after a restart. */
export function startTrace(id: string, resumed = false): void {
	const now = Date.now();
	const before = (pending.get(id) ?? []).filter((call) => now - call.startedAt <= PENDING_MS);
	pending.delete(id);
	// The reply's clock starts at the first call made for it, so the routing that held it up shows on the timeline.
	const started = Math.min(now, ...before.map((call) => call.startedAt));
	const state: Open = {
		trace: { id: randomUUID(), sessionId: id, startedAt: new Date(started).toISOString(), durationMs: 0, model: null, spans: [], prompts: {}, toolsets: {}, dropped: 0, ...(resumed ? { resumed } : {}) },
		started,
		requests: new Map(),
		tools: new Map(),
		agents: new Map(),
		compactions: new Map(),
		sent: new Map(),
		held: new Map(),
		delegating: new Map(),
	};
	open.set(id, state);
	for (const call of before) push(state, sideSpan(state, call));
}

/** Into the open reply's trace, or kept for the reply about to start. Incognito tasks keep no trace. */
export function recordSideCall(id: string, call: SideCall): void {
	if (isIncognitoId(id)) return;
	const state = open.get(id);
	if (state) {
		push(state, sideSpan(state, call));
		return;
	}
	const now = Date.now();
	for (const [key, calls] of pending) if (calls.every((kept) => now - kept.startedAt > PENDING_MS)) pending.delete(key);
	pending.set(id, [...(pending.get(id) ?? []).filter((kept) => now - kept.startedAt <= PENDING_MS), call]);
}

function sideSpan(state: Open, call: SideCall): ModelSpan {
	const usage = call.usage ? { input: call.usage.input, output: call.usage.output, cacheRead: 0, cacheWrite: 0, cost: call.usage.cost } : null;
	return {
		kind: 'model',
		id: `${call.purpose}-${randomUUID().slice(0, 8)}`,
		lane: 'main',
		start: Math.max(0, call.startedAt - state.started),
		durationMs: Math.max(0, call.durationMs),
		error: call.error ?? null,
		purpose: call.purpose,
		model: call.model,
		served: null,
		usage,
		parts: { systemPrompt: 0, skills: 0, tools: 0, mcpTools: 0, messages: usage?.input || estimate(call.asked) },
		messages: 1,
		added: [{ role: 'user', text: cut(call.asked, MESSAGE_CHARS), chars: call.asked.length }],
		addedMore: 0,
		prompt: '',
		toolset: '',
		output: { text: cut(call.answer, OUTPUT_CHARS), thinking: '', toolCalls: [] },
		finish: null,
	};
}

const cut = (text: string, chars: number) => (text.length > chars ? `${text.slice(0, chars)}…` : text);
const keyOf = (text: string) => createHash('sha1').update(text).digest('hex').slice(0, 12);
const estimate = (text: string) => Math.ceil(text.length / 4);
const json = (value: unknown) => {
	if (value === undefined) return '';
	if (typeof value === 'string') return value;
	try {
		return JSON.stringify(value, null, 2) ?? '';
	} catch {
		return String(value);
	}
};

function contentText(content: LlmMessage['content']): string {
	if (typeof content === 'string') return content;
	if (!Array.isArray(content)) return '';
	return content
		.map((part) => {
			if (part.type === 'text') return part.text ?? '';
			if (part.type === 'thinking') return part.thinking ? `[thinking] ${part.thinking}` : '';
			if (part.type === 'image') return `[image ${part.mimeType ?? ''}]`.replace(' ]', ']');
			if (part.type === 'toolCall') return `→ ${part.name}(${json(part.arguments).replace(/\s+/g, ' ')})`;
			return '';
		})
		.filter(Boolean)
		.join('\n');
}

function messageOf(message: LlmMessage): TraceMessage {
	const text = contentText(message.content);
	const role = message.role === 'assistant' || message.role === 'toolResult' || message.role === 'user' ? message.role : 'system';
	return { role, text: cut(text, MESSAGE_CHARS), chars: text.length, ...(message.toolName ? { tool: message.toolName } : {}) };
}

function resultText(result: unknown): string {
	if (result && typeof result === 'object' && Array.isArray((result as { content?: unknown }).content)) return contentText((result as LlmMessage).content);
	return json(result);
}

/** For a conversation's first call in the reply, or one after a compaction shrank it, those after the model's last word. */
function addedMessages(messages: LlmMessage[], before: number | undefined): LlmMessage[] {
	if (before !== undefined && before <= messages.length) return messages.slice(before);
	let last = messages.length - 1;
	while (last >= 0 && messages[last].role !== 'assistant') last--;
	return messages.slice(last + 1);
}

const laneOf = (event: TraceEvent) => event.taskId ?? 'main';
const errorText = (error: unknown) => (error == null ? null : typeof error === 'string' ? error : ((error as { message?: string }).message ?? 'Failed'));

function push(state: Open, span: TraceSpan): boolean {
	if (state.trace.spans.length >= MAX_SPANS) {
		state.trace.dropped++;
		return false;
	}
	state.trace.spans.push(span);
	return true;
}

/** The reviewer has replies of its own and is left out. Synchronous, so a reply's last call is in its trace by the time it finishes. */
export function recordTraceEvent(event: TraceEvent): void {
	if (!event.instanceId) return;
	if (event.agentName && /^reviewer$/i.test(event.agentName)) return;
	// A reply the runtime resumed after a restart runs no start hooks, so nothing began its trace: the main conversation's
	// next model call begins one, marked resumed, so the reply is still traced (and read by cache:misses) from there on.
	if (!open.has(event.instanceId) && event.type === 'turn_request' && !event.taskId && !isIncognitoId(event.instanceId) && (event.purpose === undefined || event.purpose === 'agent') && /^coder$/i.test(event.agentName ?? ''))
		startTrace(event.instanceId, true);
	const state = open.get(event.instanceId);
	if (!state) return;
	if (event.submissionId && !state.trace.submissions?.includes(event.submissionId)) (state.trace.submissions ??= []).push(event.submissionId);
	const now = event.timestamp ? Date.parse(event.timestamp) || Date.now() : Date.now();
	const at = Math.max(0, now - state.started);
	const lane = laneOf(event);
	switch (event.type) {
		case 'turn_request': {
			const input = event.request?.input;
			if (!event.turnId || !input) return;
			const messages = input.messages ?? [];
			const prompt = input.systemPrompt ?? '';
			const promptKey = keyOf(prompt);
			state.trace.prompts[promptKey] ??= cut(prompt, PROMPT_CHARS);
			const tools = (input.tools ?? []).map((tool) => ({ name: tool.name ?? 'tool', tokens: estimate(JSON.stringify(tool)) }));
			const toolsetKey = keyOf(tools.map((tool) => `${tool.name}:${tool.tokens}`).join('\n'));
			state.trace.toolsets[toolsetKey] ??= tools;
			// Compaction's summaries read the conversation without joining it.
			const own = event.purpose === undefined || event.purpose === 'agent';
			const added = addedMessages(messages, state.sent.get(lane));
			if (own) state.sent.set(lane, messages.length);
			state.requests.set(event.turnId, {
				parts: measureRequest(input),
				messages: messages.length,
				added: added.slice(-MAX_ADDED).map(messageOf),
				addedMore: Math.max(0, added.length - MAX_ADDED),
				prompt: promptKey,
				toolset: toolsetKey,
			});
			return;
		}
		case 'turn': {
			if (!event.turnId) return;
			const request = state.requests.get(event.turnId);
			state.requests.delete(event.turnId);
			const usage = event.response?.usage;
			const traced = usage
				? { input: usage.input ?? 0, output: usage.output ?? 0, cacheRead: usage.cacheRead ?? 0, cacheWrite: usage.cacheWrite ?? 0, cost: usage.cost?.total ?? 0 }
				: null;
			const model = unrouted(`${event.request?.providerId ?? ''}/${event.request?.requestedModel ?? ''}`);
			if (lane === 'main' && (event.purpose === undefined || event.purpose === 'agent') && event.request?.requestedModel) state.trace.model = model;
			const total = traced ? traced.input + traced.cacheRead + traced.cacheWrite : 0;
			const estimates = request?.parts ?? { systemPrompt: 0, skills: 0, tools: 0, mcpTools: 0, messages: 0 };
			const parts = Object.fromEntries(splitParts(state, event.instanceId, lane, event, model, request, estimates, total).map((part) => [part.key, part.tokens])) as Record<TracePart, number>;
			const content = event.response?.output?.content ?? [];
			const span: ModelSpan = {
				kind: 'model',
				id: event.turnId,
				lane,
				start: Math.max(0, at - (event.durationMs ?? 0)),
				durationMs: event.durationMs ?? 0,
				error: event.isError ? (event.response?.error?.message ?? 'The call failed') : null,
				purpose: event.purpose ?? 'agent',
				model,
				served: event.response?.responseModel || null,
				usage: traced,
				parts,
				messages: request?.messages ?? 0,
				added: request?.added ?? [],
				addedMore: request?.addedMore ?? 0,
				prompt: request?.prompt ?? '',
				toolset: request?.toolset ?? '',
				output: {
					text: cut(content.flatMap((part) => (part.type === 'text' && part.text ? [part.text] : [])).join('\n'), OUTPUT_CHARS),
					thinking: cut(content.flatMap((part) => (part.type === 'thinking' && part.thinking ? [part.thinking] : [])).join('\n'), OUTPUT_CHARS),
					toolCalls: content.flatMap((part) => (part.type === 'toolCall' ? [{ id: part.id ?? '', name: part.name ?? 'tool' }] : [])),
				},
				finish: event.response?.finishReason ?? null,
			};
			push(state, span);
			return;
		}
		case 'tool_start': {
			if (!event.toolCallId || state.tools.has(event.toolCallId)) return;
			const span: ToolSpan = { kind: 'tool', id: event.toolCallId, lane, start: at, durationMs: 0, error: null, tool: innerCall(event.toolName, event.args)?.toolName ?? event.toolName ?? 'tool', input: cut(json(event.args), INPUT_CHARS), output: '', outputChars: 0 };
			if (push(state, span)) state.tools.set(event.toolCallId, span);
			if (event.toolName === 'task') {
				const args = (event.args ?? {}) as { prompt?: unknown; description?: unknown };
				if (typeof args.prompt === 'string') state.delegating.set(args.prompt, { call: event.toolCallId, lane, description: typeof args.description === 'string' ? args.description : null });
			}
			return;
		}
		case 'tool': {
			const span = event.toolCallId ? state.tools.get(event.toolCallId) : undefined;
			if (!span) return;
			state.tools.delete(span.id);
			const output = resultText(event.result);
			span.durationMs = event.durationMs ?? at - span.start;
			span.output = cut(output, OUTPUT_CHARS);
			span.outputChars = output.length;
			span.error = event.isError ? cut(output, 300) || 'The tool failed' : null;
			return;
		}
		case 'task_start': {
			if (!event.taskId || state.agents.has(event.taskId)) return;
			const prompt = event.prompt ?? '';
			const delegated = state.delegating.get(prompt);
			state.delegating.delete(prompt);
			const span: AgentSpan = {
				kind: 'agent',
				id: event.taskId,
				lane: event.taskId,
				start: at,
				durationMs: 0,
				error: null,
				agent: event.agent ?? 'flue-general',
				parent: delegated?.lane ?? 'main',
				call: delegated?.call ?? null,
				description: delegated?.description ?? null,
				prompt: cut(prompt, INPUT_CHARS),
				result: '',
			};
			if (push(state, span)) state.agents.set(event.taskId, span);
			return;
		}
		case 'task': {
			const span = event.taskId ? state.agents.get(event.taskId) : undefined;
			if (!span) return;
			state.agents.delete(span.id);
			const result = resultText(event.result);
			span.durationMs = event.durationMs ?? at - span.start;
			span.result = cut(result, OUTPUT_CHARS);
			span.error = event.isError ? cut(result, 300) || 'The agent failed' : null;
			return;
		}
		case 'compaction_start': {
			const span: CompactionSpan = { kind: 'compaction', id: `compaction-${lane}-${at}`, lane, start: at, durationMs: 0, error: null, reason: event.reason ?? null, tokensBefore: event.estimatedTokens ?? null, messagesBefore: null, messagesAfter: null };
			if (push(state, span)) state.compactions.set(lane, span);
			return;
		}
		case 'compaction': {
			const span = state.compactions.get(lane);
			if (!span) return;
			state.compactions.delete(lane);
			span.durationMs = event.durationMs ?? at - span.start;
			span.messagesBefore = event.messagesBefore ?? null;
			span.messagesAfter = event.messagesAfter ?? null;
			span.error = event.isError ? (errorText(event.error) ?? 'Compaction failed') : null;
			// The conversation was rewritten: the next call's new messages are told afresh.
			state.sent.delete(lane);
			return;
		}
		default:
			return;
	}
}

/** Compaction's summaries send another prompt and conversation, so only a conversation's own calls hold its parts. */
function splitParts(state: Open, id: string, lane: string, event: TraceEvent, model: string, request: Request | undefined, estimates: Record<TracePart, number>, total: number) {
	const own = event.purpose === undefined || event.purpose === 'agent';
	if (!own || !total || !request) return scaleParts(estimates, total || Object.values(estimates).reduce((a, b) => a + b, 0));
	const before = state.held.get(lane) ?? (lane === 'main' ? mainHeld.get(id) : undefined);
	const { parts, held } = steadyParts(estimates, total, `${model} ${request.prompt} ${request.toolset}`, before);
	state.held.set(lane, held);
	if (lane === 'main') {
		mainHeld.delete(id);
		mainHeld.set(id, held);
		if (mainHeld.size > MAX_HELD) mainHeld.delete(mainHeld.keys().next().value!);
	}
	return parts;
}

/** Calls the runtime never closed (a stopped reply) end with it. */
function closed(state: Open, trace: Trace, end: number, why: string): Trace {
	const unfinished = new Set([...state.tools.keys(), ...state.agents.keys(), ...[...state.compactions.values()].map((span) => span.id)]);
	for (const span of trace.spans) {
		if (!unfinished.has(span.id) || span.kind === 'model') continue;
		span.durationMs = Math.max(0, end - span.start);
		span.error ??= why;
	}
	trace.durationMs = Math.max(end, ...trace.spans.map((span) => span.start + span.durationMs));
	const auto = autoOf(trace.sessionId);
	if (auto) trace.auto = auto;
	return trace;
}

/** Null when its start was not seen (a reply resumed after a restart) or it did nothing. */
export function finishTrace(id: string): Trace | null {
	const state = open.get(id);
	open.delete(id);
	if (!state || state.trace.spans.length === 0) return null;
	return closed(state, state.trace, Date.now() - state.started, 'Unfinished: the reply ended first');
}

/**
 * A copy of the reply's trace as it stands, closed as if the reply ended now, for saving while it runs: a server that
 * stops mid-reply loses what is in memory, and the copy is what the reply's settlement finds after the restart.
 */
export function snapshotTrace(id: string): Trace | null {
	const state = open.get(id);
	if (!state || state.trace.spans.length === 0) return null;
	// A copy: later events still fill in the open spans.
	const copy = structuredClone(state.trace);
	// Its length runs to this copy, the last moment the reply is known to have run, not to when it is found cut off.
	return { ...closed(state, copy, Date.now() - state.started, 'Unfinished: the reply was cut off'), live: true };
}

/** The tasks whose reply is running now. */
export function openTraceIds(): string[] {
	return [...open.keys()];
}
