import { type Api, createProvider, type Model, type Provider, type StreamOptions } from '@earendil-works/pi-ai';
import { anthropicMessagesApi } from '@earendil-works/pi-ai/api/anthropic-messages.lazy';
import { openrouterProvider } from '@earendil-works/pi-ai/providers/openrouter';
import { VERCEL_AI_GATEWAY_MODELS } from '@earendil-works/pi-ai/providers/vercel-ai-gateway.models';
import { type ModelRoute, openRouterRouting, parseRouted, vercelRouting } from '../core/model-route.ts';
import type { ModelInfo } from '../core/ports.ts';

type OpenRouterModel = Model<'openai-completions'>;

const DEFAULT_COMPAT: OpenRouterModel['compat'] = { supportsDeveloperRole: false, thinkingFormat: 'openrouter', sendSessionAffinityHeaders: true };

const clampCacheKey = (key: string) => Array.from(key).slice(0, 64).join('');

function withOpenAiCacheKey(provider: Provider<'openai-completions'>): Provider<'openai-completions'> {
	const wrap = <T>(send: (model: OpenRouterModel, context: Parameters<Provider<'openai-completions'>['stream']>[1], options: StreamOptions | undefined) => T) =>
		(model: OpenRouterModel, context: Parameters<Provider<'openai-completions'>['stream']>[1], options: StreamOptions | undefined): T => {
			const sessionId = options?.sessionId;
			if (!sessionId || options.cacheRetention === 'none' || !/^~?openai\//.test(parseRouted(model.id).model)) return send(model, context, options);
			const nextOptions: StreamOptions = {
				...options,
				onPayload: async (payload: unknown, sent: Model<Api>) => {
					const changed = await options.onPayload?.(payload, sent);
					const body = (changed ?? payload) as Payload | undefined;
					if (!body || typeof body !== 'object' || body.prompt_cache_key !== undefined) return changed ?? payload;
					return { ...body, prompt_cache_key: clampCacheKey(sessionId) };
				},
			};
			return send(model, context, nextOptions);
		};
	return { ...provider, stream: wrap(provider.stream.bind(provider)), streamSimple: wrap(provider.streamSimple.bind(provider)) };
}

function toPiModel(info: ModelInfo, catalog: readonly OpenRouterModel[]): OpenRouterModel {
	const id = info.id.slice('openrouter/'.length);
	const vendor = id.replace(/^~/, '').split('/')[0];
	// A model newer than pi's catalog borrows the wire quirks of its vendor's latest known model.
	const sibling = catalog.findLast((model) => model.id.startsWith(`${vendor}/`) && model.reasoning === info.reasoning.length > 0);
	return {
		id,
		name: `${info.vendor}: ${info.name}`,
		api: 'openai-completions',
		provider: 'openrouter',
		baseUrl: 'https://openrouter.ai/api/v1',
		reasoning: info.reasoning.length > 0,
		// Mandatory reasoning has no "off"; send nothing rather than `effort: none`.
		...(info.reasoning.length && !info.reasoning.includes('off') ? { thinkingLevelMap: { off: null } } : {}),
		input: info.vision ? ['text', 'image'] : ['text'],
		cost: info.price,
		contextWindow: info.contextLength,
		maxTokens: info.maxOutput ?? 32_768,
		compat: { ...(sibling?.compat ?? DEFAULT_COMPAT), sendSessionAffinityHeaders: true },
	};
}

/**
 * pi's own entries win where both exist, since they carry tuned wire settings, but take the live list's price. `live`
 * is read on every lookup and `key` on every call, so new models and a pasted key apply without a restart.
 */
export function liveOpenRouterProvider(live: () => readonly ModelInfo[], key: () => Promise<string | null>, routes: () => Iterable<string> = () => []): Provider {
	const piProvider = openrouterProvider() as Provider<'openai-completions'>;
	const base: Provider<'openai-completions'> = {
		...piProvider,
		auth: {
			...piProvider.auth,
			apiKey: {
				name: 'OpenRouter API key',
				resolve: async () => {
					const apiKey = await key();
					return apiKey ? { auth: { apiKey }, source: 'Settings › Subscriptions' } : undefined;
				},
			},
		},
	};
	const known = base.getModels();
	const knownIds = new Set(known.map((model) => model.id));
	let memo: { from: readonly ModelInfo[]; models: OpenRouterModel[] } | undefined;
	function getModels(): OpenRouterModel[] {
		const current = live();
		if (memo?.from !== current) {
			const listed = new Map(current.map((info) => [info.id.slice('openrouter/'.length), info]));
			const added = current.filter((info) => !knownIds.has(info.id.slice('openrouter/'.length)));
			// pi's prices are as of its release and OpenRouter's change, so a known model is priced from the live list.
			const priced = known.map((model) => {
				const info = listed.get(model.id);
				return { ...(info ? { ...model, cost: info.price } : model), compat: { ...model.compat, sendSessionAffinityHeaders: true } };
			});
			memo = { from: current, models: [...priced, ...added.map((info) => toPiModel(info, known))] };
		}
		return memo.models;
	}
	return withRoutes(withOpenAiCacheKey({ ...base, getModels }) as Provider, routes, (payload, route) => ({ ...payload, provider: { ...(payload.provider as object), ...openRouterRouting(route) } }));
}

type Payload = Record<string, unknown>;

/** `routes` names the routed specifiers in use; a call on one goes out as the model itself, with `addRoute` putting the route in the body. */
export function withRoutes(provider: Provider, routes: () => Iterable<string>, addRoute: (payload: Payload, route: ModelRoute) => Payload): Provider {
	const prefix = `${provider.id}/`;
	function getModels(): Model<Api>[] {
		const models = provider.getModels() as Model<Api>[];
		const routed: Model<Api>[] = [];
		for (const specifier of routes()) {
			if (!specifier.startsWith(prefix)) continue;
			const id = specifier.slice(prefix.length);
			const base = models.find((model) => model.id === parseRouted(id).model);
			if (base && !routed.some((model) => model.id === id)) routed.push({ ...base, id });
		}
		return routed.length ? [...models, ...routed] : models;
	}
	function unroute<M extends Model<Api>, O extends StreamOptions>(model: M, options: O | undefined): [M, O | undefined] {
		const { model: id, route } = parseRouted(model.id);
		if (!route) return [model, options];
		const onPayload = async (payload: unknown, sent: Model<Api>) => {
			const changed = await options?.onPayload?.(payload, sent);
			return addRoute((changed ?? payload) as Payload, route);
		};
		return [{ ...model, id }, { ...options, onPayload } as O];
	}
	return {
		...provider,
		getModels,
		stream: (model, context, options) => {
			const [sent, routed] = unroute(model, options);
			return provider.stream(sent, context, routed);
		},
		streamSimple: (model, context, options) => {
			const [sent, routed] = unroute(model, options);
			return provider.streamSimple(sent, context, routed);
		},
	} as Provider;
}

type VercelModel = Model<'anthropic-messages'>;

const VERCEL_BASE_URL = 'https://ai-gateway.vercel.sh';

function toVercelModel(info: ModelInfo, catalog: readonly VercelModel[]): VercelModel {
	const id = info.id.slice('vercel/'.length);
	const known = catalog.find((model) => model.id === id);
	const reasoning = info.reasoning.length > 0;
	if (known) {
		return {
			...known,
			cost: info.price,
			contextWindow: info.contextLength || known.contextWindow,
			compat: { ...known.compat, sendSessionAffinityHeaders: true },
		};
	}
	// A model newer than pi's catalog borrows the wire quirks of its vendor's latest known model.
	const sibling = catalog.findLast((model) => model.id.startsWith(`${id.split('/')[0]}/`) && model.reasoning === reasoning);
	return {
		id,
		name: info.name,
		api: 'anthropic-messages',
		provider: 'vercel',
		baseUrl: VERCEL_BASE_URL,
		reasoning,
		// Mandatory reasoning has no "off"; send nothing rather than turn it off.
		...(reasoning && !info.reasoning.includes('off') ? { thinkingLevelMap: { ...sibling?.thinkingLevelMap, off: null } } : sibling?.thinkingLevelMap ? { thinkingLevelMap: sibling.thinkingLevelMap } : {}),
		input: info.vision ? ['text', 'image'] : ['text'],
		cost: info.price,
		contextWindow: info.contextLength,
		maxTokens: info.maxOutput ?? 32_768,
		compat: { ...sibling?.compat, sendSessionAffinityHeaders: true },
	};
}

/** Over its Anthropic Messages endpoint, as pi's `vercel-ai-gateway` provider calls it; `key` is read on every call. */
export function liveVercelProvider(live: () => readonly ModelInfo[], key: () => Promise<string | null>, routes: () => Iterable<string> = () => []): Provider {
	const catalog = (Object.values(VERCEL_AI_GATEWAY_MODELS) as VercelModel[]).map((model) => ({ ...model, provider: 'vercel' }));
	const base = createProvider<'anthropic-messages'>({
		id: 'vercel',
		name: 'Vercel AI Gateway',
		baseUrl: VERCEL_BASE_URL,
		auth: {
			apiKey: {
				name: 'Vercel AI Gateway API key',
				resolve: async () => {
					const apiKey = await key();
					return apiKey ? { auth: { apiKey }, source: 'Settings › Subscriptions' } : undefined;
				},
			},
		},
		models: [],
		api: anthropicMessagesApi(),
	});
	let memo: { from: readonly ModelInfo[]; models: VercelModel[] } | undefined;
	function getModels(): VercelModel[] {
		const current = live();
		if (memo?.from !== current) memo = { from: current, models: current.filter((info) => info.id.startsWith('vercel/')).map((info) => toVercelModel(info, catalog)) };
		return memo.models;
	}
	return withRoutes({ ...base, getModels } as Provider, routes, (payload, route) => {
		const options = (payload.providerOptions ?? {}) as Payload;
		return { ...payload, providerOptions: { ...options, gateway: { ...(options.gateway as object), ...vercelRouting(route) } } };
	});
}
