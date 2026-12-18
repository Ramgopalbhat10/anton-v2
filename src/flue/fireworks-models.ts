import type { Api, AssistantMessage, Model, Provider } from '@earendil-works/pi-ai';
import { fireworksProvider } from '@earendil-works/pi-ai/providers/fireworks';
import { FIREWORKS_MODELS } from '@earendil-works/pi-ai/providers/fireworks.models';
import { REASONING_LEVELS, type ModelInfo } from '../core/ports.ts';

type FireworksApi = 'anthropic-messages' | 'openai-completions';
type FireworksModel = Model<FireworksApi>;

const piCatalog = Object.values(FIREWORKS_MODELS) as FireworksModel[];

function piExact(id: string): FireworksModel | undefined {
	return piCatalog.find((model) => model.id === `accounts/fireworks/models/${id}`) ?? piCatalog.find((model) => model.id === `accounts/fireworks/routers/${id}`);
}

/** A model newer than pi's catalog borrows the wire quirks of its family's latest canonical pi model. */
function piFamily(id: string): FireworksModel | undefined {
	const family = id.split('-')[0];
	return piCatalog.findLast((model) => model.id.startsWith(`accounts/fireworks/models/${family}-`));
}

function autoModel(info: ModelInfo, openAiUrl: string): FireworksModel {
	const glm = piExact('glm-5p3');
	return {
		id: 'auto',
		name: info.name,
		api: 'openai-completions',
		provider: 'fireworks',
		baseUrl: openAiUrl,
		reasoning: true,
		thinkingLevelMap: Object.fromEntries(REASONING_LEVELS.map((level) => [level, level === 'off' ? 'none' : level])) as FireworksModel['thinkingLevelMap'],
		input: info.vision ? ['text', 'image'] : ['text'],
		cost: info.price,
		contextWindow: info.contextLength || 1_048_576,
		maxTokens: info.maxOutput ?? 262_144,
		compat: glm?.compat,
	} as FireworksModel;
}

function toFireworksModel(info: ModelInfo, inferenceUrl: string, openAiUrl: string): FireworksModel {
	const id = info.id.slice('fireworks/'.length);
	if (id === 'auto') return autoModel(info, openAiUrl);
	const pi = piExact(id) ?? piFamily(id);
	if (pi) {
		return {
			...pi,
			id,
			name: info.name,
			baseUrl: pi.api === 'openai-completions' ? openAiUrl : inferenceUrl,
			input: info.vision ? ['text', 'image'] : ['text'],
			cost: info.price,
			contextWindow: info.contextLength || pi.contextWindow,
			maxTokens: info.maxOutput ?? pi.maxTokens,
		} as FireworksModel;
	}
	return {
		id,
		name: info.name,
		api: 'openai-completions',
		provider: 'fireworks',
		baseUrl: openAiUrl,
		reasoning: info.reasoning.length > 0,
		input: info.vision ? ['text', 'image'] : ['text'],
		cost: info.price,
		contextWindow: info.contextLength,
		maxTokens: info.maxOutput ?? 32_768,
	} as FireworksModel;
}

type ReportedCost = {
	cost?: number;
	cost_details?: { uncached_input?: number; cache_read?: number; cache_write?: number; output?: number };
};

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;

function applyReportedCost(message: AssistantMessage, reported: ReportedCost): void {
	if (!finite(reported.cost)) return;
	const details = reported.cost_details ?? {};
	message.usage.cost = {
		...message.usage.cost,
		...(finite(details.uncached_input) ? { input: details.uncached_input } : {}),
		...(finite(details.output) ? { output: details.output } : {}),
		...(finite(details.cache_read) ? { cacheRead: details.cache_read } : {}),
		...(finite(details.cache_write) ? { cacheWrite: details.cache_write } : {}),
		total: reported.cost,
		totalFromProvider: true,
	};
}

/** Fireworks reports exact billed cost in usage; pi only applies provider-reported cost for OpenRouter, so copy it into the final message. */
function withFireworksReportedCost(provider: Provider<FireworksApi>): Provider<FireworksApi> {
	const wrap = (send: Provider<FireworksApi>['stream']): Provider<FireworksApi>['stream'] =>
		(model, context, options) => {
			let reported: ReportedCost | undefined;
			const nextOptions = {
				...options,
				onProviderStreamEvent: async (data: unknown, sent: Model<Api>) => {
					const usage = (data as { usage?: ReportedCost } | null)?.usage;
					if (finite(usage?.cost)) reported = usage;
					await options?.onProviderStreamEvent?.(data, sent);
				},
			};
			const events = send(model, context, nextOptions as typeof options);
			const push = events.push.bind(events);
			events.push = (event) => {
				if (reported) {
					if (event.type === 'done') applyReportedCost(event.message, reported);
					if (event.type === 'error') applyReportedCost(event.error, reported);
				}
				return push(event);
			};
			return events;
		};
	return {
		...provider,
		stream: wrap(provider.stream.bind(provider)),
		streamSimple: wrap(provider.streamSimple.bind(provider) as Provider<FireworksApi>['stream']) as Provider<FireworksApi>['streamSimple'],
	};
}

/** Direct Fireworks/Nexus models. Anton owns the agent loop; no Nexus CLI or ACP runtime is involved. */
export function liveFireworksProvider(live: () => readonly ModelInfo[], key: () => Promise<string | null>, inferenceUrl: string): Provider<Api> {
	const base = fireworksProvider();
	const baseUrl = inferenceUrl.replace(/\/$/, '').replace(/\/v1$/, '');
	const openAiUrl = `${baseUrl}/v1`;
	let memo: { from: readonly ModelInfo[]; models: FireworksModel[] } | undefined;
	function getModels(): FireworksModel[] {
		const current = live();
		if (memo?.from !== current) {
			memo = {
				from: current,
				models: current.flatMap((info) => (info.id.startsWith('fireworks/') ? [toFireworksModel(info, baseUrl, openAiUrl)] : [])),
			};
		}
		return memo.models;
	}
	return withFireworksReportedCost({
		...base,
		baseUrl,
		auth: {
			apiKey: {
				name: 'Fireworks API key',
				resolve: async ({ signal }) => {
					signal.throwIfAborted();
					const value = await key();
					return value ? { auth: { apiKey: value }, source: 'Fireworks API key' } : undefined;
				},
			},
		},
		getModels,
		getAllModels: getModels,
	}) as Provider<Api>;
}
