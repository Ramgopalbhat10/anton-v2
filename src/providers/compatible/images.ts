import { type CustomEndpoint, type CustomProviderInput, isLikelyImageModel } from '../../core/custom-provider.ts';
import type { CompatibleInference, ImageModel, ImageModelInfo, ModelInfo } from '../../core/ports.ts';
import { getSetting } from '../../db/settings.ts';
import {
	MAX_IMAGE_BYTES,
	MAX_IMAGE_JSON_BYTES,
	OPENAI_STANDARD_ASPECT_RATIOS,
	aspectRatioToOpenAiSize,
	decodeBoundedBase64,
	extensionForMime,
	mimeFromOutputFormat,
	parseDataImageUrl,
	readBoundedJson,
} from '../image-bytes.ts';

export type StoredCustomAccount = {
	id: string;
	name: string;
	endpoint: CustomEndpoint;
	key?: string;
	connectedAt: string | null;
	models: ModelInfo[];
	enabled: boolean;
};

const SETTING = 'custom-providers';
const PREFIX = 'custom/';
const TIMEOUT_MS = 180_000;
const CUSTOM_RATIOS = [...OPENAI_STANDARD_ASPECT_RATIOS];

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;

let available = false;

export function hasCustomImageModels(): boolean {
	return available;
}

export function syncCustomImageState(entries: readonly StoredCustomAccount[]): void {
	available = entries.some((entry) => Boolean(entry.connectedAt) && entry.enabled && entry.endpoint.modelIds.some(isLikelyImageModel));
}

export function resetCustomImagesForTests(): void {
	available = false;
}

async function readAccounts(): Promise<StoredCustomAccount[]> {
	const entries = await getSetting<StoredCustomAccount[]>(SETTING, []);
	syncCustomImageState(entries);
	return entries;
}

function supportsCustomEdits(modelId: string): boolean {
	return /gpt-image|flux-kontext|flux-2|flux-3|grok-imagine|gemini.*image|nano-banana|dall-e-2/i.test(modelId);
}

export function isGptImageModel(modelId: string): boolean {
	return /(?:^|\/)gpt-image\b/i.test(modelId);
}

type ImagesResponse = {
	data?: Array<{ b64_json?: string; url?: string; media_type?: string }>;
	output_format?: string;
	usage?: { prompt_tokens?: number; completion_tokens?: number; input_tokens?: number; output_tokens?: number; cost?: number };
};

export function customImages({ inference }: { inference: CompatibleInference }): ImageModel {
	return {
		runs: (model) => model.startsWith(PREFIX),
		async list(): Promise<ImageModelInfo[]> {
			const entries = await readAccounts();
			return entries.flatMap((entry) => {
				if (!entry.connectedAt || !entry.enabled) return [];
				const accountPrefix = `${entry.id.slice(7)}/`;
				return entry.endpoint.modelIds.filter(isLikelyImageModel).map((modelId) => {
					const id = `${PREFIX}${accountPrefix}${modelId}`;
					return {
						id,
						name: entry.models.find((model) => model.id === id)?.name ?? modelId,
						vendor: entry.name,
						source: entry.name,
						description: modelId,
						references: supportsCustomEdits(modelId) ? 4 : 0,
						aspectRatios: CUSTOM_RATIOS,
						transparent: isGptImageModel(modelId),
					};
				});
			});
		},
		async generate({ model, prompt, references, aspectRatio, transparent }, signal) {
			const rest = model.slice(PREFIX.length);
			const split = rest.indexOf('/');
			const entries = await readAccounts();
			const accountId = split > 0 ? `custom-${rest.slice(0, split)}` : '';
			const modelId = split > 0 ? rest.slice(split + 1) : '';
			const entry = entries.find((candidate) => candidate.id === accountId);
			if (!entry || !entry.connectedAt || !entry.enabled || !entry.endpoint.modelIds.includes(modelId)) {
				throw new Error('Reconnect this custom image provider under Settings › Subscriptions.');
			}
			if (!inference.image) throw new Error('Custom image providers are unavailable.');
			const input: CustomProviderInput = { ...entry.endpoint, name: entry.name, key: entry.key };
			const timeout = AbortSignal.timeout(TIMEOUT_MS);
			const combinedSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
			const gptImage = isGptImageModel(modelId);
			const size = aspectRatioToOpenAiSize(aspectRatio);

			let response: Response;
			if (references.length === 0) {
				response = await inference.image(
					input,
					'images/generations',
					JSON.stringify({
						model: modelId,
						prompt,
						n: 1,
						...(!gptImage ? { response_format: 'b64_json' } : {}),
						...(size ? { size } : {}),
						...(transparent && gptImage ? { background: 'transparent', output_format: 'png' } : {}),
					}),
					combinedSignal,
				);
			} else {
				const form = new FormData();
				form.set('model', modelId);
				form.set('prompt', prompt);
				form.set('n', '1');
				if (!gptImage) form.set('response_format', 'b64_json');
				if (size) form.set('size', size);
				if (transparent && gptImage) {
					form.set('background', 'transparent');
					form.set('output_format', 'png');
				}
				const field = references.length === 1 ? 'image' : 'image[]';
				for (const [index, ref] of references.entries()) {
					form.append(field, new Blob([new Uint8Array(ref.bytes)], { type: ref.mimeType }), `ref-${index}.${extensionForMime(ref.mimeType)}`);
				}
				response = await inference.image(input, 'images/edits', form, combinedSignal);
			}

			const body = await readBoundedJson<ImagesResponse>(response, MAX_IMAGE_JSON_BYTES, 'Image provider response exceeds the size limit.');
			const item = body.data?.find((candidate) => candidate.b64_json || candidate.url);
			if (!item) throw new Error(`${model} returned no image`);

			let bytes: Uint8Array;
			let mimeType: string;
			if (item.b64_json) {
				bytes = decodeBoundedBase64(item.b64_json, MAX_IMAGE_BYTES);
				mimeType = mimeFromOutputFormat(item.media_type ?? body.output_format, bytes);
			} else if (item.url?.startsWith('data:')) {
				const decoded = parseDataImageUrl(item.url, MAX_IMAGE_BYTES);
				if (!decoded) throw new Error(`${model} returned no image`);
				bytes = decoded.bytes;
				mimeType = decoded.mimeType;
			} else if (item.url && inference.fetchImage) {
				const downloaded = await inference.fetchImage(input, item.url, combinedSignal);
				bytes = downloaded.bytes;
				mimeType = downloaded.mimeType;
			} else {
				throw new Error(`${model} returned no image`);
			}

			return {
				image: bytes,
				mimeType,
				inputTokens: body.usage?.input_tokens ?? body.usage?.prompt_tokens ?? 0,
				outputTokens: body.usage?.output_tokens ?? body.usage?.completion_tokens ?? 0,
				cost: finite(body.usage?.cost) ? body.usage.cost : 0,
			};
		},
	};
}
