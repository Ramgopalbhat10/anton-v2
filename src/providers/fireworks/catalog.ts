import { FIREWORKS_MODELS } from '@earendil-works/pi-ai/providers/fireworks.models';
import { type ModelCatalog, type ModelInfo, REASONING_LEVELS, type Reasoning } from '../../core/ports.ts';
import { cachedList } from '../cached-list.ts';

export type FireworksOptions = { apiUrl: string; ttlMs: number; apiKey?: () => string | null };

export type FireworksServerlessModel = {
	id: string;
	object?: string;
	serverless_mode?: string;
	usage_identifier?: string | null;
	aliases?: string[] | null;
	display_name?: string;
	description?: string;
	context_length?: number;
	created?: number;
	input_modalities?: string[];
	output_modalities?: string[];
	pricing?: Array<{ sku?: string; amount?: string; unit?: string }>;
};

/** The parts of pi's Fireworks rows Anton needs; pi owns the wire shape and exact thinking-level support. */
export type PiFireworksModel = {
	id: string;
	name: string;
	api: string;
	reasoning: boolean;
	input: string[];
	cost: { input: number; output: number; cacheRead: number; cacheWrite: number };
	contextWindow: number;
	maxTokens: number;
	thinkingLevelMap?: Partial<Record<Reasoning, string | null>>;
};

export const piFireworksModels = Object.values(FIREWORKS_MODELS) as PiFireworksModel[];

export function piFireworksModel(id: string): PiFireworksModel | undefined {
	return piFireworksModels.find((model) => model.id === `accounts/fireworks/models/${id}`) ?? piFireworksModels.find((model) => model.id === `accounts/fireworks/routers/${id}`);
}

/** A model newer than pi's catalog borrows the wire metadata of its family's latest canonical pi model. */
export function piFireworksFamilyModel(id: string): PiFireworksModel | undefined {
	const family = id.split('-')[0];
	return piFireworksModels.findLast((model) => model.id.startsWith(`accounts/fireworks/models/${family}-`));
}

const bareId = (id: string): string => id.split('/').at(-1) ?? id;

const VENDORS: Array<[string, string]> = [
	['deepseek', 'DeepSeek'],
	['glm', 'Z.ai'],
	['kimi', 'Moonshot AI'],
	['minimax', 'MiniMax'],
	['qwen', 'Alibaba'],
];

const vendorOf = (id: string): string => VENDORS.find(([prefix]) => id.startsWith(`${prefix}-`))?.[1] ?? 'Fireworks';

function priceOf(entry: FireworksServerlessModel): ModelInfo['price'] | null {
	const amount = (sku: string) => Number(entry.pricing?.find((price) => price.sku === sku)?.amount);
	const input = amount('LLM input tokens (uncached)');
	const output = amount('LLM output tokens');
	if (!Number.isFinite(input) || !Number.isFinite(output)) return null;
	const cacheRead = amount('LLM input tokens (cached)');
	return { input, output, cacheRead: Number.isFinite(cacheRead) ? cacheRead : input, cacheWrite: 0 };
}

function reasoningLevels(pi: PiFireworksModel | undefined): Reasoning[] {
	if (!pi?.reasoning) return [];
	return REASONING_LEVELS.filter((level) => pi.thinkingLevelMap?.[level] != null);
}

function defaultLevel(levels: Reasoning[]): Reasoning {
	if (!levels.length) return 'off';
	if (levels.includes('medium')) return 'medium';
	return levels.find((level) => level !== 'off') ?? 'off';
}

/** The first sentence, so the list stays small enough to send whole. */
const summary = (text: string) => (/^.*?[.!?](?=\s|$)/s.exec(text)?.[0] ?? text).slice(0, 200);

function toModelInfo(entry: FireworksServerlessModel, wireId: string): ModelInfo | null {
	const price = priceOf(entry);
	if (!price || !(entry.output_modalities ?? ['text']).includes('text')) return null;
	const pi = piFireworksModel(wireId) ?? piFireworksModel(bareId(entry.id)) ?? piFireworksFamilyModel(wireId);
	const reasoning = reasoningLevels(pi);
	return {
		id: `fireworks/${wireId}`,
		name: piFireworksModel(wireId)?.name ?? entry.display_name ?? wireId,
		vendor: vendorOf(wireId),
		description: summary(entry.description ?? ''),
		createdAt: (entry.created ?? 0) * 1000,
		contextLength: entry.context_length ?? pi?.contextWindow ?? 0,
		maxOutput: pi?.maxTokens ?? null,
		price,
		vision: (entry.input_modalities ?? []).includes('image'),
		reasoning,
		defaultReasoning: defaultLevel(reasoning),
	};
}

function autoModel(entries: FireworksServerlessModel[]): ModelInfo {
	const standardPrices = entries.filter((entry) => entry.serverless_mode === 'standard').map(priceOf).filter((price): price is ModelInfo['price'] => Boolean(price));
	const input = Math.max(0, ...standardPrices.map((price) => price.input));
	const output = Math.max(0, ...standardPrices.map((price) => price.output));
	const cacheRead = Math.max(0, ...standardPrices.map((price) => price.cacheRead));
	return {
		id: 'fireworks/auto',
		name: 'Nexus Auto',
		vendor: 'Fireworks',
		description: 'Nexus chooses the serving model for each turn. Usage is accounted at the cost Fireworks reports for that turn.',
		createdAt: Math.max(0, ...entries.map((entry) => (entry.created ?? 0) * 1000)),
		contextLength: Math.max(0, ...entries.map((entry) => entry.context_length ?? 0)),
		maxOutput: null,
		// Exact per-turn cost is reported by Fireworks; these are the highest open-model rates it may route to.
		price: { input, output, cacheRead, cacheWrite: 0 },
		vision: entries.some((entry) => (entry.input_modalities ?? []).includes('image')),
		reasoning: [...REASONING_LEVELS],
		defaultReasoning: 'medium',
	};
}

/** Canonical coding models plus their Nexus aliases; mode routers such as spot and ultrafast stay out of the picker. */
export function toModelInfos(entries: FireworksServerlessModel[]): ModelInfo[] {
	const models = new Map<string, ModelInfo>();
	for (const entry of entries.filter((candidate) => candidate.serverless_mode === 'standard')) {
		const info = toModelInfo(entry, bareId(entry.id));
		if (info) models.set(info.id, info);
	}
	for (const entry of entries) {
		for (const alias of entry.aliases ?? []) {
			const info = toModelInfo(entry, bareId(alias));
			if (info && !models.has(info.id)) models.set(info.id, info);
		}
	}
	return [autoModel(entries), ...models.values()];
}

/** Fireworks keys see different routers by plan, so the catalog is listed with the key rather than being public. */
export function fireworksCatalog({ apiUrl, ttlMs, apiKey = () => null }: FireworksOptions): ModelCatalog {
	async function fetchModels(key: string | null): Promise<ModelInfo[]> {
		if (!key) return [];
		const response = await fetch(`${apiUrl.replace(/\/$/, '')}/v1/serverless/models?use_cases=coding`, {
			headers: { Authorization: `Bearer ${key}` },
			signal: AbortSignal.timeout(15_000),
		});
		if (!response.ok) throw new Error(`Fireworks /v1/serverless/models: ${response.status}`);
		const body = (await response.json()) as { data?: FireworksServerlessModel[] };
		return toModelInfos(body.data ?? []);
	}
	return { name: 'fireworks', list: cachedList({ ttlMs, apiKey, fetchModels }) };
}
