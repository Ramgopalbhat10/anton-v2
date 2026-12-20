import { GOOGLE_MODELS } from '@earendil-works/pi-ai/providers/google.models';
import { type ModelCatalog, type ModelInfo, REASONING_LEVELS, type Reasoning } from '../../core/ports.ts';
import { cachedList } from '../cached-list.ts';
import { type GeminiListedModel, listGeminiModels } from './api.ts';

export type GeminiOptions = { apiUrl: string; ttlMs: number; apiKey?: () => string | null };

type PiGoogleModel = (typeof GOOGLE_MODELS)[keyof typeof GOOGLE_MODELS];

const piModels = new Map<string, PiGoogleModel>(Object.values(GOOGLE_MODELS).map((model) => [model.id, model]));

/**
 * Models the Gemini API serves before pi's catalog lists them, each from the sibling pi knows with the same wire
 * protocol, and Google's own figures. One is dropped here once pi lists it, since pi's entry wins.
 */
const AHEAD_OF_PI: Array<{ from: string; model: Omit<Partial<PiGoogleModel>, 'id' | 'name'> & { id: string; name: string } }> = [
	{
		// ai.google.dev "What's new in Gemini Helium", GA 18 Dec 2026: $1.50/$7.50, $0.075 cached; minimal to xhigh, high by default.
		from: 'gemini-4-hydrogen',
		model: {
			id: 'gemini-helium',
			name: 'Gemini Helium',
			cost: { input: 1.5, output: 7.5, cacheRead: 0.075, cacheWrite: 0 },
			contextWindow: 1_048_576,
			maxTokens: 65_536,
			thinkingLevelMap: { off: null, minimal: 'minimal', low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: null },
		},
	},
];
for (const { from, model } of AHEAD_OF_PI) {
	const sibling = piModels.get(from);
	if (sibling && !piModels.has(model.id)) piModels.set(model.id, { ...sibling, ...model } as unknown as PiGoogleModel);
}

export function piGeminiModel(id: string): PiGoogleModel | undefined {
	return piModels.get(id);
}

const modelId = (model: GeminiListedModel): string => (model.name ?? '').replace(/^models\//, '');

/** Anton's agent loop needs the direct chat models. pi's catalog is the tool-capable set; robotics, managed agents and retired Gemini 2.5 models stay out. */
export function isAgentModel(model: GeminiListedModel): boolean {
	const id = modelId(model);
	return (
		(id.startsWith('gemini-') || id.startsWith('gemma-')) &&
		!id.startsWith('gemini-2.') &&
		!id.includes('robotics') &&
		Boolean(model.supportedGenerationMethods?.includes('generateContent')) &&
		piModels.has(id)
	);
}

function reasoningLevels(pi: PiGoogleModel): Reasoning[] {
	if (!pi.reasoning) return [];
	return REASONING_LEVELS.filter((level) => pi.thinkingLevelMap?.[level] != null);
}

function defaultLevel(levels: Reasoning[]): Reasoning {
	if (!levels.length) return 'off';
	if (levels.includes('medium')) return 'medium';
	return levels.find((level) => level !== 'off') ?? 'off';
}

/** Live token limits win; prices, wire quirks, vision and reasoning metadata are pi's maintained catalog. */
export function toModelInfo(model: GeminiListedModel): ModelInfo {
	const id = modelId(model);
	const pi = piModels.get(id);
	if (!pi) throw new Error(`No pi metadata for ${id}`);
	const reasoning = reasoningLevels(pi);
	return {
		id: `google/${id}`,
		name: model.displayName || pi.name,
		vendor: 'Google',
		description: model.description ?? '',
		createdAt: 0,
		contextLength: model.inputTokenLimit || pi.contextWindow,
		maxOutput: model.outputTokenLimit ?? pi.maxTokens,
		price: {
			input: pi.cost.input,
			output: pi.cost.output,
			cacheRead: pi.cost.cacheRead,
			cacheWrite: pi.cost.cacheWrite,
		},
		vision: pi.input.includes('image'),
		reasoning,
		defaultReasoning: defaultLevel(reasoning),
	};
}

/** Gemini has no public model list: without a key the gateway offers nothing. */
export function geminiCatalog({ apiUrl, ttlMs, apiKey = () => null }: GeminiOptions): ModelCatalog {
	async function fetchModels(key: string | null): Promise<ModelInfo[]> {
		if (!key) return [];
		return (await listGeminiModels(apiUrl, key)).filter(isAgentModel).map(toModelInfo);
	}
	return { name: 'google', list: cachedList({ ttlMs, apiKey, fetchModels }) };
}
