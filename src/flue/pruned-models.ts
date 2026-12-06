import type { Api, AssistantMessage, Context, Model, Provider, StreamOptions } from '@earendil-works/pi-ai';
import { config } from '../config.ts';
import { cacheLifetime, type CacheRetentionMode, supportsAnthropicLongCache } from '../core/prompt-cache.ts';
import { compactionPoint, latestStateOnly, noteSent, type PruneModel, pruneContext } from '../services/context/context-prune.ts';

/** Older assistant messages may leave their reasoning out here; the Responses API wants each tool call's reasoning item. */
const THINKING_OPTIONAL = new Set<string>(['openai-completions', 'anthropic-messages']);

export const pruneModel = (model: Model<Api>, retention: CacheRetentionMode = config.cacheRetention): PruneModel => ({
	price: model.cost,
	dropThinking: THINKING_OPTIONAL.has(model.api),
	cacheMs: cacheLifetime(`${model.provider}/${model.id}`),
	...(supportsAnthropicLongCache(model) && retention !== 'short' ? { longCache: retention } : {}),
});

/** Not for the plan runtimes (Claude Code, Cursor), which keep their own conversation and match what they are sent against it. */
export function withPruning(provider: Provider): Provider {
	const pruned = <T>(send: (model: Model<Api>, context: Context, options: StreamOptions | undefined) => T) =>
		(model: Model<Api>, context: Context, options: StreamOptions | undefined): T => {
			const key = options?.sessionId;
			if (!key) return send(model, context, options);
			const { context: sent, call, cacheRetention } = pruneContext(key, latestStateOnly(context), compactionPoint(model), Date.now(), pruneModel(model));
			let callOptions = options;
			if (cacheRetention === 'long' && options?.cacheRetention === undefined) {
				const stripOpenRouterRetention = model.api === 'openai-completions' && model.provider === 'openrouter';
				callOptions = {
					...options,
					cacheRetention: 'long',
					...(stripOpenRouterRetention
						? {
								onPayload: async (payload: unknown, target: Model<Api>) => {
									const modified = await options?.onPayload?.(payload, target);
									const body = (modified ?? payload) as Record<string, unknown> | undefined;
									if (!body || typeof body !== 'object' || !('prompt_cache_retention' in body)) return modified ?? payload;
									const next = { ...body };
									delete next.prompt_cache_retention;
									return next;
								},
							}
						: {}),
				};
			}
			const stream = send(model, sent, callOptions);
			// The provider's count of what this call sent sizes the conversation's next one; the same stream, so no lookup.
			const result = (stream as { result?: () => Promise<AssistantMessage> } | undefined)?.result;
			if (typeof result === 'function') result.call(stream).then((message) => noteSent(key, call, message?.usage), () => {});
			return stream;
		};
	return {
		...provider,
		stream: pruned(provider.stream.bind(provider)),
		streamSimple: pruned(provider.streamSimple.bind(provider)),
	} as Provider;
}
