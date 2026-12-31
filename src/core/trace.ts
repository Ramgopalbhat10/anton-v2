export type TracePart = 'systemPrompt' | 'skills' | 'tools' | 'mcpTools' | 'messages';
export const TRACE_PARTS: TracePart[] = ['systemPrompt', 'skills', 'tools', 'mcpTools', 'messages'];

export type TraceUsage = { input: number; output: number; cacheRead: number; cacheWrite: number; cost: number };

export type TraceMessage = { role: 'user' | 'assistant' | 'toolResult' | 'system'; text: string; tool?: string; chars: number };

type SpanBase = {
	id: string;
	/** `main` for the agent, else the subagent run's id. */
	lane: string;
	/** Milliseconds from the reply's start. */
	start: number;
	durationMs: number;
	error: string | null;
};

export type ModelSpan = SpanBase & {
	kind: 'model';
	/** `agent` for a conversation's own calls; `route` and `advisor` for Auto's calls beside it (`isSideCall`); else a compaction's summary. */
	purpose: string;
	model: string;
	served: string | null;
	usage: TraceUsage | null;
	/** Estimated tokens, scaled to what the provider counted. */
	parts: Record<TracePart, number>;
	messages: number;
	/** New since this conversation's previous call. */
	added: TraceMessage[];
	addedMore: number;
	/** Keys into the trace's `prompts` and `toolsets`. */
	prompt: string;
	toolset: string;
	output: { text: string; thinking: string; toolCalls: Array<{ id: string; name: string }> };
	finish: string | null;
};

export type ToolSpan = SpanBase & {
	kind: 'tool';
	tool: string;
	input: string;
	output: string;
	/** Before it was cut. */
	outputChars: number;
};

export type AgentSpan = SpanBase & {
	kind: 'agent';
	agent: string;
	parent: string;
	call: string | null;
	description: string | null;
	prompt: string;
	result: string;
};

export type CompactionSpan = SpanBase & {
	kind: 'compaction';
	reason: string | null;
	tokensBefore: number | null;
	messagesBefore: number | null;
	messagesAfter: number | null;
};

export type TraceSpan = ModelSpan | ToolSpan | AgentSpan | CompactionSpan;

/** Auto's calls outside the conversation: the decision model classing the request, and the advisor answering `consult`. */
export const SIDE_PURPOSES = ['route', 'advisor'] as const;
export const isSideCall = (span: Pick<ModelSpan, 'purpose'>): boolean => (SIDE_PURPOSES as readonly string[]).includes(span.purpose);

/** Where a reply on Auto stood when it finished. Models are ids without a route. */
export type TraceAuto = {
	class: 'easy' | 'contained' | 'risky' | null;
	by: 'model' | 'default' | null;
	writer: 'everyday' | 'strong';
	everyday: string | null;
	strong: string | null;
	/** The model that answers `consult`. */
	advisor: string | null;
	escalation: { from: string; to: string; reason: string } | null;
};

export type Trace = {
	id: string;
	sessionId: string;
	startedAt: string;
	durationMs: number;
	model: string | null;
	spans: TraceSpan[];
	prompts: Record<string, string>;
	toolsets: Record<string, Array<{ name: string; tokens: number }>>;
	dropped: number;
	/** A reply the runtime resumed after a restart: what came before is not in it. */
	resumed?: boolean;
	/** A reply on Auto: which writer ran it and why. */
	auto?: TraceAuto;
	/** A reply that failed or was stopped: its finish hook never ran, so what it would have put on the reply's message is kept here, found by the submissions it settled. */
	settled?: SettledReply;
	/** The submissions the reply served, noted as its calls come in, so a copy saved mid-reply is found by them. */
	submissions?: string[];
	/** A copy saved while the reply ran (`src/services/replies/trace-checkpoint.ts`), so a server that stops mid-reply leaves its trace behind. */
	live?: boolean;
};

export type SettledReply = { submissions: string[]; outcome: 'failed' | 'aborted'; metadata: Record<string, unknown> };

export function cacheShare(usage: TraceUsage): { total: number; read: number; write: number; fresh: number; hit: number } {
	const total = usage.input + usage.cacheRead + usage.cacheWrite;
	return { total, read: usage.cacheRead, write: usage.cacheWrite, fresh: usage.input, hit: total ? usage.cacheRead / total : 0 };
}

export type CacheVerdict = { tone: 'success' | 'warning' | 'danger' | 'neutral'; label: string; why: string };

/**
 * The most a call can read from the cache is what the call before it sent: the rest (that call's reply, the tool
 * results since) is new. Providers cache in blocks, OpenAI's of 128 tokens, so the last few can miss.
 */
export function reusable(span: Pick<ModelSpan, 'usage'>, previous: { usage?: TraceUsage | null } | null): number {
	if (!span.usage || !previous?.usage) return 0;
	return Math.min(cacheShare(previous.usage).total, cacheShare(span.usage).total);
}

const BLOCK_SLACK = 128;

/**
 * Whether a call read back all it could, short of a block. The slack never passes a tenth: OpenAI caches nothing under
 * 1,024 tokens, so a call that small reading back part of the last one read part, not all.
 */
export function readAll(span: Pick<ModelSpan, 'usage'>, previous: { usage?: TraceUsage | null } | null): boolean {
	const most = reusable(span, previous);
	const read = span.usage?.cacheRead ?? 0;
	return most > 0 && read > 0 && read >= most - Math.min(Math.max(BLOCK_SLACK, most * 0.02), most * 0.1);
}

/** A cache keys on the request's prefix (system prompt, tools, then messages), so a changed prompt or tool list undoes it. */
export function cacheVerdict(span: Pick<ModelSpan, 'usage' | 'prompt' | 'toolset'>, previous: (Pick<ModelSpan, 'prompt' | 'toolset'> & { usage?: TraceUsage | null }) | null): CacheVerdict {
	if (!span.usage) return { tone: 'neutral', label: 'No usage', why: 'The provider reported no tokens for this call.' };
	const { hit, total, read, write } = cacheShare(span.usage);
	const changed = previous ? [previous.prompt !== span.prompt && 'system prompt', previous.toolset !== span.toolset && 'tool list'].filter(Boolean) : [];
	const percent = `${Math.round(hit * 100)}%`;
	if (!total) return { tone: 'neutral', label: 'No input', why: 'Nothing was sent.' };
	if (changed.length) {
		return {
			tone: read ? 'warning' : 'danger',
			label: read ? `Partial · ${percent}` : 'Miss',
			why: `The ${changed.join(' and ')} changed since the previous call, so the cached prefix no longer matched${read ? ' past the part that stayed the same' : ''}.`,
		};
	}
	if (readAll(span, previous)) {
		const most = reusable(span, previous);
		const unread = Math.max(0, most - read);
		// What the previous call left unread was sent before; only what lies past it is new.
		const added = total - Math.max(read, most);
		const held = unread
			? `All but ${unread.toLocaleString('en-US')} of the ${most.toLocaleString('en-US')} tokens the previous call sent were read from the cache; providers cache in blocks.`
			: 'Everything the previous call sent was read from the cache.';
		return {
			tone: 'success',
			label: `Hit · ${percent}`,
			why: added > 0 ? `${held} The other ${added.toLocaleString('en-US')} tokens are new since (its reply and the tool results), so no cache could hold them yet.` : held,
		};
	}
	const most = reusable(span, previous);
	// With the previous call's count in hand, reading back less than all of it is partial however large the share.
	if (!most && hit >= 0.6) return { tone: 'success', label: `Hit · ${percent}`, why: `${percent} of the input was read from the provider's cache, at a lower price.` };
	if (!previous) {
		return write
			? { tone: 'neutral', label: 'Written', why: "The conversation's first call: its prefix was written to the cache for the calls after it." }
			: read
				? { tone: 'warning', label: `Partial · ${percent}`, why: `Part of the prefix was cached from an earlier reply; the rest was sent fresh.` }
				: { tone: 'neutral', label: 'Cold', why: "The conversation's first call in this reply: nothing of it was cached yet, or the provider reports no cache." };
	}
	if (read && most) {
		return {
			tone: 'warning',
			label: `Partial · ${percent}`,
			why: `Only ${read.toLocaleString('en-US')} of the ${most.toLocaleString('en-US')} tokens the previous call sent were read back: the provider kept part of the prefix, or an earlier message changed.`,
		};
	}
	if (read) return { tone: 'warning', label: `Partial · ${percent}`, why: 'The prefix held, but much of the input was new: long tool results or messages were added since the previous call.' };
	return {
		tone: 'danger',
		label: 'Miss',
		why: 'The prefix held but nothing was read from the cache: it expired between calls, or this provider or model does not cache.',
	};
}

export const PART_LABELS: Record<TracePart, string> = {
	systemPrompt: 'System prompt',
	skills: 'Skills',
	tools: 'Tools',
	mcpTools: 'MCP tools',
	messages: 'Messages',
};
