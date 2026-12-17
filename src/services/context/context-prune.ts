import { AsyncLocalStorage } from 'node:async_hooks';
import { getCurrentSystemPrompt, getCurrentTools, type Context, type Message, type Model, type Api, type TranscriptContext } from '@earendil-works/pi-ai';
import { isIncognitoId } from '../../core/incognito.ts';
import { logProblem } from '../../core/log.ts';
import { ANTHROPIC_LONG_CACHE_MS, CACHE_LIFETIMES, type CacheRetentionMode, DEFAULT_CACHE_MS } from '../../core/prompt-cache.ts';
import { listPruneStateRows, type PruneStateRow, savePruneStateRow, trimPruneStateRows } from '../../db/prune-state.ts';
import { compactionReserve } from './context-usage.ts';
import { compactionCeiling } from '../models/general.ts';
import { keepCleared, MORE_TOOL } from './tool-results.ts';

/*
 * Clears old tool results from what a call sends (the runtime keeps the conversation whole), so compaction comes later.
 * Clearing misses the prompt cache once, so it goes in batches and stays cleared. With a warm cache it waits for 85% of
 * the compaction point, or for `warmShare` where prices pay a batch back within `PAYBACK_CALLS` (at 90% cache discounts a
 * replay spent 11-13% less on input; at DeepSeek's 98% it spent 9% more). Past the cache lifetime it clears at 50%.
 * A conversation idle 3 h is cleared at any size: in 18 days of tasks OpenAI's cache held on 1 call in 3 up to three hours
 * later, never past. Size is the provider's count of the last call plus 4 chars a token since. Reasoning before the newest
 * cleared result is dropped too where the API allows (not the Responses API).
 *
 * A rewrite misses the cache from its earliest change on every provider, and OpenAI's falls back further, to an older
 * checkpoint (10K of a 208K conversation, in one task). So on a warm cache a batch must free `WARM_BATCH` of the
 * compaction point, and pay back by what it really leaves, not by the 30% it aims for: a conversation made mostly of
 * file writes and short results never reaches that, and cleared each result as it aged out of the newest 20K, sending
 * 200K uncached to save 0.5-3K, five times in nine minutes. What a batch cannot free is left for compaction.
 */

/** Clearing starts past this share of where the agent compacts, */
const START = 0.5;
/** and while the provider's cache is warm, only past this share, in place of compacting soon, */
const URGENT = 0.85;
/** and stops at this share. */
const TARGET = 0.3;
/** The newest results, which the agent is likely still working from, are never cleared. */
const PROTECT_TOKENS = 20_000;
const PAYBACK_CALLS = 25;
/** With a warm cache, a batch is sent only if it frees this share of the compaction point. */
const WARM_BATCH = 0.2;
const MIN_CHARS = 2_000;
/** Picked up with no cache and for something new, so its results are cleared at any size. */
const STALE_MS = 3 * 60 * 60_000;
const KEEP_CONVERSATIONS = 200;
const KEEP_CLEARED_PERSISTED = 500;
const WRITE_DELAY_MS = 250;
/** About what providers charge for a screenshot. */
const IMAGE_TOKENS = 1_600;
/** Below this token size, paying 2x for 1h Anthropic cache writes rarely amortizes a missed 5m prefix. */
export const LONG_CACHE_MIN_TOKENS = 20_000;

/** `mark` is the last message, `fixed` the system prompt and tools' size, `tokens` what the provider counted. */
type Sent = { call: number; messages: number; mark: string; fixed: number; tokens: number | null };
type State = {
	cleared: Set<string>;
	lastAt: number | null;
	calls: number;
	sent: Sent | null;
	longCache: boolean;
	sessionId?: string | null;
	persisted?: boolean;
	timer?: ReturnType<typeof setTimeout>;
};
type PersistedPruneState = { cleared: string[]; longCache: boolean; lastAt: number | null };
export type PruneStore = {
	list: (limit: number) => Promise<PruneStateRow[]>;
	save: (sessionKey: string, sessionId: string | null, json: string) => Promise<void>;
	trim?: (keep: number) => Promise<void>;
};
const defaultStore: PruneStore = { list: listPruneStateRows, save: savePruneStateRow, trim: trimPruneStateRows };
let activeStore: PruneStore | null = null;
const writes = new Map<string, Promise<void>>();
const conversations = new Map<string, State>();

const activeSession = new AsyncLocalStorage<string>();
export const withModelSession = <T>(instanceId: string, fn: () => T): T => activeSession.run(instanceId, fn);
export const activeModelSession = (): string | undefined => activeSession.getStore();

/** The runtime's rule of thumb for a size it does not measure. */
const tokensOf = (chars: number) => Math.ceil(chars / 4);

type Part = { type: string; text?: string; thinking?: string; arguments?: unknown };

export type Price = { input: number; cacheRead: number; cacheWrite: number };
/** `cacheMs`: how long the provider's cache lasts after its last use (`cacheLifetime` in src/core/prompt-cache.ts; five minutes when not given). */
export type PruneModel = { price?: Price; dropThinking?: boolean; cacheMs?: number; longCache?: CacheRetentionMode };

const missPrice = (price: Price) => Math.max(price.input, price.cacheWrite || 0) - price.cacheRead;
const priced = (price: Price | undefined): price is Price => Boolean(price && price.cacheRead > 0 && price.input > price.cacheRead);

/** Between half and 85%: where clearing down to 30% pays back its miss within `PAYBACK_CALLS`. Without prices (a plan), 85%. */
export function warmShare(price?: Price): number {
	if (!priced(price)) return URGENT;
	return Math.min(URGENT, Math.max(START, TARGET * (1 + missPrice(price) / (price.cacheRead * PAYBACK_CALLS))));
}

/** `freed` saved on each of `calls` more calls against one miss on the `after` the batch leaves. */
function paysBack(calls: number, freed: number, after: number, price: Price): boolean {
	return freed > 0 && calls * freed * price.cacheRead >= after * missPrice(price);
}

function messageTokens(message: Message): number {
	if (typeof message.content === 'string') return tokensOf(message.content.length);
	let tokens = 0;
	for (const part of message.content as Part[]) {
		if (part.type === 'image') tokens += IMAGE_TOKENS;
		else if (part.type === 'text') tokens += tokensOf(part.text?.length ?? 0);
		else if (part.type === 'thinking') tokens += tokensOf(part.thinking?.length ?? 0);
		else if (part.type === 'toolCall') tokens += tokensOf(JSON.stringify(part.arguments ?? {}).length);
	}
	return tokens;
}

const textOf = (message: Message) =>
	typeof message.content === 'string'
		? message.content
		: (message.content as Part[])
				.filter((part) => part.type === 'text')
				.map((part) => part.text ?? '')
				.join('\n\n');

const hasImage = (message: Message): boolean => Array.isArray(message.content) && (message.content as Part[]).some((part) => part.type === 'image');

function stub(toolName: string, toolCallId: string, chars: number, canRead: boolean, image = false): string {
	if (image && chars < MIN_CHARS) {
		return `[Cleared to keep the conversation small: this ${toolName} result included an image. Call the tool again if you need to see it again.]`;
	}
	const size = `this ${toolName} result ran to ${chars.toLocaleString('en-US')} characters${image ? ' (and included an image, which was dropped)' : ''}.`;
	return canRead
		? `[Cleared to keep the conversation small: ${size} Call ${MORE_TOOL} with id "${toolCallId}" and offset 0 if you need ${image ? 'the text' : 'it'} again.]`
		: `[Cleared to keep the conversation small: ${size} Call the tool again if you need it.]`;
}

/** Settings › General's Compact at, or where the runtime would. */
export function compactionPoint(model: Pick<Model<Api>, 'contextWindow' | 'maxTokens'>, ceiling = compactionCeiling()): number {
	const window = model.contextWindow;
	return window > 0 ? window - compactionReserve(window, model.maxTokens || null, ceiling) : 0;
}

const markOf = (message: Message | undefined) => (message ? `${message.role}:${message.timestamp}:${message.role === 'toolResult' ? message.toolCallId : ''}` : '');

/** Latest assistant or tool timestamp (0 when untimed or absent). */
function lastActivityAt(messages: Message[]): number {
	for (let index = messages.length - 1; index >= 0; index--) {
		const message = messages[index];
		if (message.role === 'user') continue;
		return message.timestamp > 0 ? message.timestamp : 0;
	}
	return 0;
}

/** Read off its messages, since what this file remembers is lost in a restart. */
function pickedUpStale(messages: Message[], now: number): boolean {
	const last = lastActivityAt(messages);
	return last > 0 && now - last >= STALE_MS;
}

type AnyContext = Context | TranscriptContext;
export type Pruned<T extends AnyContext = Context> = { context: T; cleared: number; tokens: number; call: number; cacheRetention?: 'long' };

const promptOf = (context: AnyContext): string => ('systemPrompt' in context ? (context.systemPrompt ?? '') : getCurrentSystemPrompt(context.messages));
const toolsOf = (context: AnyContext) => ('tools' in context ? (context.tools ?? []) : getCurrentTools(context.messages));

const toolLengths = new WeakMap<readonly unknown[], number>();
function toolsChars(tools: readonly unknown[] | undefined): number {
	if (!tools?.length) return 2;
	let length = toolLengths.get(tools);
	if (length === undefined) {
		length = JSON.stringify(tools).length;
		toolLengths.set(tools, length);
	}
	return length;
}

function serializeState(state: State): string {
	const cleared = state.cleared.size > KEEP_CLEARED_PERSISTED ? [...state.cleared].slice(-KEEP_CLEARED_PERSISTED) : [...state.cleared];
	return JSON.stringify({ cleared, longCache: state.longCache, lastAt: state.lastAt } satisfies PersistedPruneState);
}

function writeState(key: string, state: State, store: PruneStore): void {
	state.timer = undefined;
	if (isIncognitoId(state.sessionId ?? '')) return;
	state.persisted = true;
	const json = serializeState(state);
	const sessionId = state.sessionId ?? null;
	const next = (writes.get(key) ?? Promise.resolve())
		.then(() => store.save(key, sessionId, json))
		.catch((error: unknown) => logProblem('warn', 'Context pruning state was not saved', error, sessionId ?? undefined));
	writes.set(key, next);
	void next.then(() => {
		if (writes.get(key) === next) writes.delete(key);
	});
}

function scheduleWrite(key: string, state: State): void {
	const store = activeStore;
	if (!store || isIncognitoId(state.sessionId ?? '') || state.timer) return;
	state.timer = setTimeout(() => {
		if (conversations.get(key) === state && activeStore === store) writeState(key, state, store);
	}, WRITE_DELAY_MS);
	state.timer.unref?.();
}

/** `key` is the runtime's session id for the conversation. */
export function pruneContext<T extends AnyContext>(key: string, context: T, point: number, now = Date.now(), model: PruneModel = {}): Pruned<T> {
	const state = conversations.get(key) ?? { cleared: new Set<string>(), lastAt: null, calls: 0, sent: null, longCache: false };
	state.calls += 1;
	conversations.delete(key);
	conversations.set(key, state);
	if (conversations.size > KEEP_CONVERSATIONS) {
		const [oldestKey, oldestState] = conversations.entries().next().value!;
		conversations.delete(oldestKey);
		if (oldestState.timer && activeStore) {
			clearTimeout(oldestState.timer);
			writeState(oldestKey, oldestState, activeStore);
		}
	}
	const sessionId = activeModelSession() ?? state.sessionId ?? null;
	const sessionChanged = state.sessionId !== sessionId;
	state.sessionId = sessionId;
	const clearedBefore = state.cleared.size;
	const longBefore = state.longCache;

	if (model.longCache === 'long') state.longCache = true;
	else if (!model.longCache || model.longCache === 'short') state.longCache = false;
	const baseCacheMs = model.cacheMs ?? DEFAULT_CACHE_MS;
	const cacheMs = state.longCache ? Math.max(baseCacheMs, ANTHROPIC_LONG_CACHE_MS) : baseCacheMs;
	const msgAt = lastActivityAt(context.messages);
	const priorAt = state.lastAt === null ? msgAt || null : state.persisted && state.calls === 1 ? Math.max(state.lastAt, msgAt) : state.lastAt;
	const cold = priorAt === null || now - priorAt >= cacheMs;
	state.lastAt = now;

	const tools = toolsOf(context);
	const canRead = Boolean(tools.some((tool) => tool.name === MORE_TOOL));
	/** Only what it would send: nothing is kept to read back until it is cleared. */
	const stubOf = (message: Message & { role: 'toolResult' }): Message => ({
		...message,
		content: [{ type: 'text', text: stub(message.toolName, message.toolCallId, textOf(message).length, canRead, hasImage(message)) }],
	});
	const stubs = new Map<string, Message>();
	const stubFor = (message: Message & { role: 'toolResult' }) => {
		let made = stubs.get(message.toolCallId);
		if (!made) {
			const text = textOf(message);
			if (!hasImage(message) || text.length >= MIN_CHARS) keepCleared(message.toolCallId, text);
			made = stubOf(message);
			stubs.set(message.toolCallId, made);
		}
		return made;
	};

	const fixed = tokensOf(promptOf(context).length + toolsChars(tools));
	const sizes = context.messages.map((message) =>
		message.role === 'system' ? 0 : message.role === 'toolResult' && state.cleared.has(message.toolCallId) ? messageTokens(stubFor(message)) : messageTokens(message),
	);
	const sum = (from: number) => sizes.slice(from).reduce((total, size) => total + size, 0);
	// What the provider counted of the previous call, where this one starts as it did, and the messages since estimated.
	const last = state.sent;
	const counted =
		last?.tokens && last.fixed === fixed && last.messages <= context.messages.length && markOf(context.messages[last.messages - 1]) === last.mark ? last.tokens + sum(last.messages) : null;
	let tokens = counted ?? fixed + sum(0);
	state.sent = { call: state.calls, messages: context.messages.length, mark: markOf(context.messages.at(-1)), fixed, tokens: null };
	// Reasoning before the newest result cleared by an earlier batch was left out of what the provider counted.
	let dropped = -1;
	if (counted !== null && model.dropThinking) context.messages.forEach((message, index) => message.role === 'toolResult' && state.cleared.has(message.toolCallId) && (dropped = index));

	const { price } = model;
	const effectivePrice = state.longCache && priced(price) ? { ...price, cacheWrite: Math.max(price.cacheWrite, price.input * 2) } : price;
	const stale = pickedUpStale(context.messages, now);
	const warm = !stale && !cold;
	const due = stale || tokens > point * (cold ? START : warmShare(effectivePrice));
	if (point > 0 && due) {
		// The newest results are kept, the one that crosses the line too.
		let recent = 0;
		const candidates: number[] = [];
		for (let index = context.messages.length - 1; index >= 0; index--) {
			const message = context.messages[index];
			if (message.role !== 'toolResult' || state.cleared.has(message.toolCallId)) continue;
			if (recent < PROTECT_TOKENS) recent += sizes[index];
			else if (textOf(message).length >= MIN_CHARS || sizes[index] >= tokensOf(MIN_CHARS)) candidates.unshift(index);
		}
		// Planned whole first: with a warm cache, what it would really free decides whether it is sent at all.
		const batch: number[] = [];
		let after = tokens;
		for (const index of candidates) {
			if (!stale && after <= point * TARGET) break;
			after -= sizes[index] - messageTokens(stubOf(context.messages[index] as Message & { role: 'toolResult' }));
			batch.push(index);
		}
		const freed = tokens - after;
		const worth =
			!warm ||
			(freed >= point * WARM_BATCH && (tokens > point * URGENT || (priced(effectivePrice) && paysBack(state.calls, freed, after, effectivePrice))));
		if (worth) {
			for (const index of batch) {
				const message = context.messages[index] as Message & { role: 'toolResult' };
				state.cleared.add(message.toolCallId);
				const size = messageTokens(stubFor(message));
				tokens -= sizes[index] - size;
				sizes[index] = size;
			}
		}
	}

	let outContext = context;
	let cleared = 0;
	if (state.cleared.size) {
		// Old reasoning goes up to the newest cleared result, which moves only with a batch, so the calls between send the same start.
		let edge = -1;
		if (model.dropThinking) context.messages.forEach((message, index) => message.role === 'toolResult' && state.cleared.has(message.toolCallId) && (edge = index));
		const messages = context.messages.map((message, index) => {
			if (message.role === 'toolResult' && state.cleared.has(message.toolCallId)) return stubFor(message);
			if (index < edge && message.role === 'assistant' && Array.isArray(message.content)) {
				const kept = (message.content as Part[]).filter((part) => part.type !== 'thinking');
				if (kept.length && kept.length < message.content.length) {
					const without = { ...message, content: kept } as Message;
					if (index >= dropped) tokens -= messageTokens(message) - messageTokens(without);
					return without;
				}
			}
			return message;
		});
		outContext = { ...context, messages } as T;
		cleared = stubs.size;
	}
	// Cold gaps past 5 minutes trigger promotion AFTER any cold-cache pruning has already shrunk the prefix.
	if (model.longCache === 'auto' && !state.longCache && priorAt !== null && now - priorAt >= CACHE_LIFETIMES.anthropic && tokens >= LONG_CACHE_MIN_TOKENS) {
		state.longCache = true;
	}
	if (
		activeStore &&
		!isIncognitoId(state.sessionId ?? '') &&
		(state.cleared.size !== clearedBefore || state.longCache !== longBefore || (state.persisted && sessionChanged)) &&
		(state.persisted || state.cleared.size > 0 || state.longCache)
	) {
		scheduleWrite(key, state);
	}
	return { context: outContext, cleared, tokens, call: state.calls, ...(state.longCache ? { cacheRetention: 'long' as const } : {}) };
}

/** Each one replaces the one before (`useProjectState` in src/agents/coordinator.ts). */
export const STATE_SIGNAL = 'project-state';
const STATE_OPEN = `<signal type="${STATE_SIGNAL}">`;
const STATE_GONE = `${STATE_OPEN}\nAn earlier state of the project, left out: the latest one is the project now.\n</signal>`;

const isState = (message: Message) => message.role === 'user' && (typeof message.content === 'string' ? message.content : ((message.content as Part[]).find((part) => part.type === 'text')?.text ?? '')).startsWith(STATE_OPEN);

/** A coordinator is told the project's state after each change, and one project's conversation held 91 of them, 89K of its 161K tokens. Only the latest is kept whole. */
export function latestStateOnly<T extends AnyContext>(context: T): T {
	let latest = -1;
	let earlier = false;
	for (let index = context.messages.length - 1; index >= 0; index--) {
		if (!isState(context.messages[index])) continue;
		if (latest < 0) latest = index;
		else {
			earlier = true;
			break;
		}
	}
	if (!earlier) return context;
	const messages = context.messages.map((message, index) => (index < latest && isState(message) ? ({ ...message, content: [{ type: 'text', text: STATE_GONE }] } as Message) : message));
	return { ...context, messages } as T;
}

/** A count for any but its latest call, or of nothing (a call that failed), is not kept. */
export function noteSent(key: string, call: number, usage: { input?: number; cacheRead?: number; cacheWrite?: number } | undefined): void {
	const sent = conversations.get(key)?.sent;
	const tokens = (usage?.input ?? 0) + (usage?.cacheRead ?? 0) + (usage?.cacheWrite ?? 0);
	if (sent?.call === call && tokens > 0) sent.tokens = tokens;
}

export async function loadPruneStates(store: PruneStore = defaultStore): Promise<number> {
	activeStore = store;
	const rows = await store.list(KEEP_CONVERSATIONS);
	let loaded = 0;
	for (const row of [...rows].reverse()) {
		if (conversations.has(row.sessionKey) || isIncognitoId(row.sessionId ?? '')) continue;
		try {
			const parsed = JSON.parse(row.stateJson) as Partial<PersistedPruneState>;
			const cleared = Array.isArray(parsed.cleared) ? parsed.cleared.filter((entry): entry is string => typeof entry === 'string') : [];
			conversations.set(row.sessionKey, {
				cleared: new Set(cleared.slice(-KEEP_CLEARED_PERSISTED)),
				lastAt: typeof parsed.lastAt === 'number' && Number.isFinite(parsed.lastAt) ? parsed.lastAt : null,
				calls: 0,
				sent: null,
				longCache: Boolean(parsed.longCache),
				sessionId: row.sessionId,
				persisted: true,
			});
			loaded += 1;
		} catch (error) {
			logProblem('warn', 'Context pruning saved state could not be read', error, row.sessionId ?? undefined);
		}
	}
	while (conversations.size > KEEP_CONVERSATIONS) conversations.delete(conversations.keys().next().value!);
	void store.trim?.(KEEP_CONVERSATIONS * 2).catch(() => undefined);
	return loaded;
}

export async function flushPruneStates(): Promise<void> {
	const store = activeStore;
	if (store) {
		for (const [key, state] of conversations) {
			if (!state.timer) continue;
			clearTimeout(state.timer);
			writeState(key, state, store);
		}
	}
	await Promise.all([...writes.values()]);
}

export function resetPruning(): void {
	for (const state of conversations.values()) {
		if (state.timer) clearTimeout(state.timer);
	}
	conversations.clear();
	activeStore = null;
}
