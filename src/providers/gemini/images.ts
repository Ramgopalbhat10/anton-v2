import type { ImageModel, ImageModelInfo } from '../../core/ports.ts';
import { type GeminiListedModel, listGeminiModels } from './api.ts';

export type GeminiImagesOptions = { apiUrl: string; apiKey: () => string | null; ttlMs: number };

/** An image takes a model tens of seconds, a large one longer; one that hangs must not hold the reply up for good. */
const TIMEOUT_MS = 180_000;
const RETRY_MS = 5 * 60_000;
const PREFIX = 'google/';

const TEN_RATIOS = ['1:1', '2:3', '3:2', '3:4', '4:3', '4:5', '5:4', '9:16', '16:9', '21:9'];
const FOURTEEN_RATIOS = ['1:1', '1:4', '4:1', '1:8', '8:1', '2:3', '3:2', '3:4', '4:3', '4:5', '5:4', '9:16', '16:9', '21:9'];

type Capability = {
	/** Dollars per million input, text/thinking output and image output tokens. */
	rates: { input: number; textOutput: number; imageOutput: number };
	aspectRatios: string[];
	transparent: boolean;
};

const CAPABILITIES: Record<string, Capability> = {
	'gemini-3.1-flash-lite-image': { rates: { input: 0.25, textOutput: 1.5, imageOutput: 30 }, aspectRatios: FOURTEEN_RATIOS, transparent: false },
	'gemini-3.1-flash-image': { rates: { input: 0.5, textOutput: 3, imageOutput: 60 }, aspectRatios: FOURTEEN_RATIOS, transparent: false },
	'gemini-nano-banana-2.1': { rates: { input: 1.5, textOutput: 7.5, imageOutput: 30 }, aspectRatios: FOURTEEN_RATIOS, transparent: false },
	'gemini-nano-banana-3': { rates: { input: 1.5, textOutput: 7.5, imageOutput: 30 }, aspectRatios: FOURTEEN_RATIOS, transparent: true },
	'gemini-3-pro-image': { rates: { input: 2, textOutput: 12, imageOutput: 120 }, aspectRatios: TEN_RATIOS, transparent: false },
};

const modelId = (model: GeminiListedModel): string => (model.name ?? '').replace(/^models\//, '');

function canonicalImageModel(id: string): string {
	if (id === 'nano-banana-pro-preview') return 'gemini-3-pro-image';
	return id.replace(/-preview$/, '');
}

export function isGeminiImageModel(model: GeminiListedModel): boolean {
	return Boolean(model.supportedGenerationMethods?.includes('generateContent')) && Boolean(CAPABILITIES[canonicalImageModel(modelId(model))]);
}

/** Preview aliases duplicate the stable model they point at; the stable endpoint wins when both are listed. */
function preferredImageModels(models: GeminiListedModel[]): GeminiListedModel[] {
	const byCanonical = new Map<string, GeminiListedModel>();
	for (const model of models.filter(isGeminiImageModel)) {
		const canonical = canonicalImageModel(modelId(model));
		if (!byCanonical.has(canonical) || modelId(model) === canonical) byCanonical.set(canonical, model);
	}
	return [...byCanonical.values()];
}

export function toGeminiImageModelInfo(model: GeminiListedModel): ImageModelInfo {
	const id = modelId(model);
	const capability = CAPABILITIES[canonicalImageModel(id)];
	if (!capability) throw new Error(`No Gemini image metadata for ${id}`);
	return {
		id: `${PREFIX}${id}`,
		vendor: 'Google',
		source: 'Gemini API',
		name: model.displayName || id,
		description: (model.description ?? '').slice(0, 200),
		// Anton itself accepts at most four references (MAX_REFERENCES), though these models take more.
		references: 4,
		aspectRatios: capability.aspectRatios,
		transparent: capability.transparent,
	};
}

type WireUsage = {
	promptTokenCount?: number;
	candidatesTokenCount?: number;
	thoughtsTokenCount?: number;
	candidatesTokensDetails?: Array<{ modality?: string; tokenCount?: number }>;
};

type WireResponse = {
	candidates?: Array<{ content?: { parts?: Array<{ inlineData?: { mimeType?: string; data?: string }; inline_data?: { mime_type?: string; data?: string } }> } }>;
	usageMetadata?: WireUsage;
};

const perMillion = (tokens: number, price: number) => (tokens / 1_000_000) * price;

function costOf(usage: WireUsage | undefined, rates: Capability['rates']): { inputTokens: number; outputTokens: number; cost: number } {
	const inputTokens = usage?.promptTokenCount ?? 0;
	const details = usage?.candidatesTokensDetails ?? [];
	const candidates = usage?.candidatesTokenCount ?? details.reduce((sum, detail) => sum + (detail.tokenCount ?? 0), 0);
	const imageTokens = details.length ? details.filter((detail) => detail.modality === 'IMAGE').reduce((sum, detail) => sum + (detail.tokenCount ?? 0), 0) : candidates;
	// Usage details can omit some candidate tokens; everything returned that is not the image is text/output thinking at the text rate.
	const textTokens = details.length ? Math.max(0, candidates - imageTokens) : 0;
	const thinkingTokens = usage?.thoughtsTokenCount ?? 0;
	const outputTokens = candidates + thinkingTokens;
	return {
		inputTokens,
		outputTokens,
		cost: perMillion(inputTokens, rates.input) + perMillion(imageTokens, rates.imageOutput) + perMillion(textTokens + thinkingTokens, rates.textOutput),
	};
}

export function geminiImages({ apiUrl, apiKey, ttlMs }: GeminiImagesOptions): ImageModel {
	let lastGood: { at: number; key: string; models: ImageModelInfo[] } | undefined;
	let inflight: { key: string; models: Promise<ImageModelInfo[]> } | undefined;

	function fetchCatalog(key: string): Promise<ImageModelInfo[]> {
		if (inflight?.key === key) return inflight.models;
		const models = (async () => {
			const result = preferredImageModels(await listGeminiModels(apiUrl, key)).map(toGeminiImageModelInfo);
			if (apiKey() === key) lastGood = { at: Date.now(), key, models: result };
			return result;
		})();
		const entry = { key, models };
		inflight = entry;
		const clear = () => {
			if (inflight === entry) inflight = undefined;
		};
		models.then(clear, clear);
		return models;
	}

	function list(fresh = false): Promise<ImageModelInfo[]> {
		const key = apiKey();
		if (!key) {
			lastGood = undefined;
			return Promise.resolve([]);
		}
		const sameKey = lastGood?.key === key ? lastGood : undefined;
		if (fresh) {
			return fetchCatalog(key).catch((error) => {
				if (lastGood?.key === key) lastGood.at = Date.now() - ttlMs + RETRY_MS;
				throw error;
			});
		}
		if (sameKey) {
			if (Date.now() - sameKey.at >= ttlMs && inflight?.key !== key) {
				void fetchCatalog(key).catch(() => {
					if (lastGood?.key === key) lastGood.at = Date.now() - ttlMs + RETRY_MS;
				});
			}
			return Promise.resolve(sameKey.models);
		}
		return fetchCatalog(key);
	}

	return {
		runs: (model) => model.startsWith(PREFIX) && Boolean(CAPABILITIES[canonicalImageModel(model.slice(PREFIX.length))]),
		list,
		async generate({ model, prompt, references, aspectRatio, transparent }, signal) {
			const key = apiKey();
			if (!key) throw new Error('Making images needs a Gemini API key. Add one under Settings › Subscriptions.');
			const bare = model.slice(PREFIX.length);
			const capability = CAPABILITIES[canonicalImageModel(bare)];
			if (!capability) throw new Error(`${model} is not a Gemini image model.`);
			const timeout = AbortSignal.timeout(TIMEOUT_MS);
			const response = await fetch(`${apiUrl.replace(/\/$/, '')}/models/${bare}:generateContent`, {
				method: 'POST',
				signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
				headers: { 'x-goog-api-key': key, 'Content-Type': 'application/json' },
				body: JSON.stringify({
					contents: [
						{
							role: 'user',
							parts: [
								{ text: prompt },
								...references.map((reference) => ({ inlineData: { mimeType: reference.mimeType, data: Buffer.from(reference.bytes).toString('base64') } })),
							],
						},
					],
					generationConfig: {
						responseModalities: ['IMAGE'],
						imageConfig: {
							...(aspectRatio && capability.aspectRatios.includes(aspectRatio) ? { aspectRatio } : {}),
							...(transparent && capability.transparent ? { background: 'TRANSPARENT', imageOutputOptions: { mimeType: 'image/png' } } : {}),
						},
					},
				}),
			});
			if (!response.ok) throw new Error(`Gemini ${bare}: ${response.status} ${(await response.text()).slice(0, 300)}`);
			const body = (await response.json()) as WireResponse;
			const part = body.candidates?.[0]?.content?.parts?.find((candidate) => candidate.inlineData?.data || candidate.inline_data?.data);
			const inline = part?.inlineData ?? part?.inline_data;
			const data = inline && 'data' in inline ? inline.data : undefined;
			if (!data) throw new Error(`${model} returned no image`);
			const mimeType = (inline && 'mimeType' in inline ? inline.mimeType : undefined) ?? (inline && 'mime_type' in inline ? inline.mime_type : undefined) ?? 'image/png';
			return { image: new Uint8Array(Buffer.from(data, 'base64')), mimeType, ...costOf(body.usageMetadata, capability.rates) };
		},
	};
}
