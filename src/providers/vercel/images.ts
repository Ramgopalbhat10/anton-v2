import { isIP } from 'node:net';
import { Agent } from 'undici';
import type { ImageModel, ImageModelInfo } from '../../core/ports.ts';
import { guardedLookup, isPublicAddress } from '../../core/public-address.ts';
import {
	MAX_CATALOG_JSON_BYTES,
	MAX_IMAGE_BYTES,
	MAX_IMAGE_JSON_BYTES,
	OPENAI_STANDARD_ASPECT_RATIOS,
	aspectRatioToOpenAiSize,
	decodeBoundedBase64,
	detectImageMime,
	mimeFromOutputFormat,
	parseDataImageUrl,
	readBoundedBytes,
	readBoundedErrorText,
	readBoundedJson,
	toDataUrl,
} from '../image-bytes.ts';
import { summary, vendorOf, type VercelModel } from './catalog.ts';

export type VercelImagesOptions = { apiUrl: string; apiKey: () => string | null; ttlMs: number };

const PREFIX = 'vercel/';
const TIMEOUT_MS = 180_000;
const RETRY_MS = 5 * 60_000;
const STANDARD_RATIOS = ['1:1', '3:2', '2:3', '4:3', '3:4', '16:9', '9:16', '21:9'];

const publicOnly = new Agent({ connect: { lookup: guardedLookup(isPublicAddress) as never } });

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;

export function isVercelImageModel(model: VercelModel): boolean {
	if (model.id.endsWith('-batch')) return false;
	return model.type === 'image' || (model.type === 'language' && Boolean(model.modalities?.output?.includes('image')));
}

function supportsVercelEdits(model: VercelModel): boolean {
	return (
		(model.modalities?.input ?? []).includes('image') ||
		Boolean(model.tags?.includes('vision')) ||
		/^(openai\/gpt-image|bfl\/flux-(kontext|2|3|pro-1\.0-fill)|google\/gemini|spacexai\/grok-imagine)/i.test(model.id)
	);
}

function supportsVercelTransparent(id: string): boolean {
	return /^(openai\/gpt-image|google\/gemini-nano-banana-3)/i.test(id);
}

export function toVercelImageModelInfo(model: VercelModel): ImageModelInfo {
	const isGptImage = /^openai\/gpt-image\b/i.test(model.id);
	const aspectRatios = isGptImage
		? [...OPENAI_STANDARD_ASPECT_RATIOS]
		: model.type === 'language'
			? (model.id.startsWith('google/') ? STANDARD_RATIOS : [])
			: STANDARD_RATIOS;
	return {
		id: `${PREFIX}${model.id}`,
		vendor: vendorOf(model),
		source: 'Vercel AI Gateway',
		name: model.name ?? model.id.split('/').slice(1).join('/'),
		description: summary(model.description ?? ''),
		references: supportsVercelEdits(model) ? 4 : 0,
		aspectRatios,
		transparent: supportsVercelTransparent(model.id),
	};
}

function tokenCostOf(pricing: VercelModel['pricing'], inputTokens: number, outputTokens: number): number | null {
	const input = pricing?.input !== undefined ? Number(pricing.input) : NaN;
	const output = pricing?.output !== undefined ? Number(pricing.output) : NaN;
	if (!Number.isFinite(input) && !Number.isFinite(output)) return null;
	return inputTokens * (Number.isFinite(input) ? Math.max(0, input) : 0) + outputTokens * (Number.isFinite(output) ? Math.max(0, output) : 0);
}

function perImageCostOf(pricing: VercelModel['pricing']): number | null {
	const price = pricing?.image !== undefined ? Number(pricing.image) : NaN;
	return Number.isFinite(price) && price >= 0 ? price : null;
}

async function fetchPublicImage(urlString: string, signal: AbortSignal): Promise<{ bytes: Uint8Array; mimeType: string }> {
	const url = URL.parse(urlString);
	const host = url?.hostname.replace(/^\[|\]$/g, '') ?? '';
	if (!url || url.protocol !== 'https:' || url.username || url.password || (isIP(host) && !isPublicAddress(host))) {
		throw new Error('Image provider returned an unsupported image URL.');
	}
	const response = await fetch(url, {
		method: 'GET',
		redirect: 'error',
		signal,
		dispatcher: publicOnly as unknown as RequestInit['dispatcher'],
	});
	if (!response.ok) {
		await response.body?.cancel();
		throw new Error(`Could not download generated image: HTTP ${response.status}`);
	}
	const bytes = await readBoundedBytes(response, MAX_IMAGE_BYTES, 'Generated image exceeds the 25 MB limit.');
	const mimeType = detectImageMime(bytes);
	if (!mimeType) throw new Error('Downloaded response was not a valid PNG, JPEG, WebP, or GIF image.');
	return { bytes, mimeType };
}

type ChatResponse = {
	choices?: Array<{
		message?: {
			images?: Array<{ type?: string; image_url?: { url?: string } }>;
			content?: string | Array<{ type?: string; image_url?: { url?: string } }>;
		};
	}>;
	usage?: { prompt_tokens?: number; completion_tokens?: number; cost?: number };
};

type ImagesResponse = {
	data?: Array<{ b64_json?: string; url?: string; media_type?: string }>;
	output_format?: string;
	usage?: { input_tokens?: number; output_tokens?: number; prompt_tokens?: number; completion_tokens?: number; cost?: number };
};

export function vercelImages({ apiUrl, apiKey, ttlMs }: VercelImagesOptions): ImageModel {
	const base = apiUrl.replace(/\/$/, '');
	let lastGood: { at: number; models: ImageModelInfo[]; meta: Map<string, VercelModel> } | undefined;
	let inflight: Promise<ImageModelInfo[]> | undefined;

	function fetchCatalog(): Promise<ImageModelInfo[]> {
		if (inflight) return inflight;
		const request = (async () => {
			const response = await fetch(`${base}/v1/models`, { signal: AbortSignal.timeout(15_000) });
			if (!response.ok) {
				await response.body?.cancel();
				throw new Error(`Vercel AI Gateway /v1/models: ${response.status}`);
			}
			const payload = await readBoundedJson<{ data?: VercelModel[] }>(response, MAX_CATALOG_JSON_BYTES, 'Vercel AI Gateway model list exceeds the size limit.');
			const listed = payload.data ?? [];
			const meta = new Map<string, VercelModel>();
			const infoList = listed.filter(isVercelImageModel).map((model) => {
				meta.set(`${PREFIX}${model.id}`, model);
				return toVercelImageModelInfo(model);
			});
			lastGood = { at: Date.now(), models: infoList, meta };
			return infoList;
		})();
		inflight = request;
		const clear = () => {
			if (inflight === request) inflight = undefined;
		};
		request.then(clear, clear);
		return request;
	}

	function list(fresh = false): Promise<ImageModelInfo[]> {
		if (fresh) {
			return fetchCatalog().catch((error) => {
				if (lastGood) lastGood.at = Date.now() - ttlMs + RETRY_MS;
				throw error;
			});
		}
		if (lastGood) {
			if (Date.now() - lastGood.at >= ttlMs && !inflight) {
				void fetchCatalog().catch(() => {
					if (lastGood) lastGood.at = Date.now() - ttlMs + RETRY_MS;
				});
			}
			return Promise.resolve(lastGood.models);
		}
		return fetchCatalog();
	}

	return {
		runs: (model) => model.startsWith(PREFIX),
		list,
		async generate({ model, prompt, references, aspectRatio, transparent }, signal) {
			const key = apiKey();
			if (!key) throw new Error('Making images needs a Vercel AI Gateway key. Add one under Settings › Subscriptions.');
			await list().catch(() => lastGood?.models ?? []);
			const meta = lastGood?.meta.get(model);
			if (!meta) throw new Error(`Could not load Vercel AI Gateway metadata for ${model}. Try again in a moment.`);
			const bare = model.slice(PREFIX.length);
			const timeout = AbortSignal.timeout(TIMEOUT_MS);
			const combinedSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;

			if (meta.type === 'language') {
				const imageConfig = bare.startsWith('google/')
					? {
							...(aspectRatio && STANDARD_RATIOS.includes(aspectRatio) ? { aspectRatio } : {}),
							...(transparent && supportsVercelTransparent(bare) ? { background: 'TRANSPARENT', imageOutputOptions: { mimeType: 'image/png' } } : {}),
						}
					: null;
				const response = await fetch(`${base}/v1/chat/completions`, {
					method: 'POST',
					signal: combinedSignal,
					headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
					body: JSON.stringify({
						model: bare,
						stream: false,
						modalities: ['text', 'image'],
						messages: [
							{
								role: 'user',
								content: references.length
									? [{ type: 'text', text: prompt }, ...references.map((ref) => ({ type: 'image_url', image_url: { url: toDataUrl(ref) } }))]
									: prompt,
							},
						],
						...(imageConfig && Object.keys(imageConfig).length ? { providerOptions: { google: { imageConfig } } } : {}),
					}),
				});
				if (!response.ok) throw new Error(`Vercel ${bare}: ${response.status} ${await readBoundedErrorText(response)}`);
				const body = await readBoundedJson<ChatResponse>(response, MAX_IMAGE_JSON_BYTES, 'Vercel AI Gateway image response exceeds the size limit.');
				const message = body.choices?.[0]?.message;
				const imageUrl =
					message?.images?.find((item) => item.image_url?.url)?.image_url?.url ??
					(Array.isArray(message?.content) ? message.content.find((item) => item.image_url?.url)?.image_url?.url : undefined);
				const decoded = imageUrl ? parseDataImageUrl(imageUrl, MAX_IMAGE_BYTES) : null;
				if (!decoded) throw new Error(`${model} returned no image`);
				const inputTokens = body.usage?.prompt_tokens ?? 0;
				const outputTokens = body.usage?.completion_tokens ?? 0;
				const cost = finite(body.usage?.cost) ? body.usage.cost : (tokenCostOf(meta.pricing, inputTokens, outputTokens) ?? perImageCostOf(meta.pricing) ?? 0);
				return { image: decoded.bytes, mimeType: decoded.mimeType, inputTokens, outputTokens, cost };
			}

			const isGptImage = /^openai\/gpt-image\b/i.test(bare);
			const size = isGptImage ? aspectRatioToOpenAiSize(aspectRatio) : undefined;
			const useEdits = references.length > 0;
			const response = await fetch(`${base}/v1/images/${useEdits ? 'edits' : 'generations'}`, {
				method: 'POST',
				signal: combinedSignal,
				headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
				body: JSON.stringify({
					model: bare,
					prompt,
					n: 1,
					...(useEdits ? { images: references.map((ref) => ({ image_url: toDataUrl(ref) })) } : {}),
					// OpenAI GPT Image models reject response_format with HTTP 400 and always return base64.
					...(!isGptImage ? { response_format: 'b64_json' } : {}),
					...(isGptImage ? (size ? { size } : {}) : aspectRatio && STANDARD_RATIOS.includes(aspectRatio) ? { aspect_ratio: aspectRatio } : {}),
					...(transparent && supportsVercelTransparent(bare) ? { background: 'transparent', output_format: 'png' } : {}),
				}),
			});
			if (!response.ok) throw new Error(`Vercel ${bare}: ${response.status} ${await readBoundedErrorText(response)}`);
			const body = await readBoundedJson<ImagesResponse>(response, MAX_IMAGE_JSON_BYTES, 'Vercel AI Gateway image response exceeds the size limit.');
			const item = body.data?.find((entry) => entry.b64_json || entry.url);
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
			} else if (item.url) {
				const downloaded = await fetchPublicImage(item.url, combinedSignal);
				bytes = downloaded.bytes;
				mimeType = downloaded.mimeType;
			} else {
				throw new Error(`${model} returned no image`);
			}

			const inputTokens = body.usage?.input_tokens ?? body.usage?.prompt_tokens ?? 0;
			const outputTokens = body.usage?.output_tokens ?? body.usage?.completion_tokens ?? 0;
			const cost = finite(body.usage?.cost)
				? body.usage.cost
				: (perImageCostOf(meta.pricing) ?? tokenCostOf(meta.pricing, inputTokens, outputTokens) ?? 0);
			return { image: bytes, mimeType, inputTokens, outputTokens, cost };
		},
	};
}
