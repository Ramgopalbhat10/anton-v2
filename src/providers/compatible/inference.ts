import { isIP } from 'node:net';
import { Agent } from 'undici';
import { type CustomProviderInput, validCustomModelId } from '../../core/custom-provider.ts';
import { InvalidInputError } from '../../core/errors.ts';
import type { CompatibleInference } from '../../core/ports.ts';
import { guardedLookup, isPublicAddress } from '../../core/public-address.ts';
import { mimeFromOutputFormat } from '../image-bytes.ts';

const publicOnly = new Agent({ connect: { lookup: guardedLookup(isPublicAddress) as never } });
const MAX_IMAGE_BYTES = 25 * 1024 * 1024;

export class ProviderRejected extends InvalidInputError {
	readonly statusCode: number;
	constructor(code: number) {
		super(`Provider returned HTTP ${code}. Check the endpoint, model and credentials.`);
		this.statusCode = code;
	}
}

export function normalizeBaseUrl(input: string): string {
	const url = URL.parse(input);
	if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || /[?#{}\\\s]/.test(input)) {
		throw new InvalidInputError('Enter a complete HTTP or HTTPS base URL without credentials, placeholders, query or fragment.');
	}
	const base = url.href.replace(/\/+$/, '');
	if (/\/(chat\/completions|responses)$/i.test(base)) throw new InvalidInputError('Remove the API format suffix. Anton adds it to the base URL.');
	return base;
}

function usableCounts(input: number, output: number): boolean {
	return Number.isSafeInteger(input) && Number.isSafeInteger(output) && input >= 0 && output >= 0 && input + output > 0;
}

// Pi accepts these finish reasons at either [DONE] or clean EOF. Neither terminator alone means success.
const chatFinishes = new Set(['stop', 'end', 'length', 'function_call', 'tool_calls']);

/** A streamed OpenAI reply can fail inside an HTTP 200. Usage often arrives after the last text delta. */
async function probeStream(response: Response, chat: boolean): Promise<{ streamingUsage: boolean } | null> {
	if (!response.body) return null;
	let pending = '';
	let length = 0;
	let chatFinished = false;
	let streamingUsage = false;
	let data: string[] = [];
	stream: for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
		length += chunk.length;
		if (length > 256_000) return null;
		const lines = (pending + chunk).split('\n');
		pending = lines.pop()!;
		for (const raw of lines) {
			const line = raw.replace(/\r$/, '');
			if (/^event:\s*(error|response.failed|response.cancelled)\s*$/.test(line)) return null;
			if (line.startsWith('data:')) data.push(line.slice(5).trimStart());
			if (line || !data.length) continue;
			const payload = data.join('\n').trim();
			data = [];
			if (payload === '[DONE]') break stream;
			const event = JSON.parse(payload);
			if (event.error || event.type === 'error' || event.type === 'response.failed' || event.type === 'response.cancelled') return null;
			if (chat) {
				const choice = event.choices?.[0];
				if (choice?.finish_reason) {
					if (!chatFinishes.has(choice.finish_reason)) return null;
					chatFinished = true;
				}
				const usage = event.usage ?? choice?.usage;
				if (usage) streamingUsage = usableCounts(usage.prompt_tokens, usage.completion_tokens);
			} else if (event.type === 'response.completed' || event.type === 'response.incomplete') {
				const result = event.response;
				if (!result || result.error || (result.status && event.type !== `response.${result.status}`)) return null;
				// The short probe may hit its own token limit on a reasoning model.
				if (event.type === 'response.incomplete' && result.incomplete_details?.reason !== 'max_output_tokens') return null;
				return { streamingUsage: usableCounts(result.usage?.input_tokens, result.usage?.output_tokens) };
			}
		}
	}
	return chatFinished ? { streamingUsage } : null;
}

export function compatibleInference(trustedOrigins: readonly string[]): CompatibleInference {
	async function send(
		input: CustomProviderInput,
		path: string,
		body: string | FormData | null,
		signal?: AbortSignal | null,
		accept = body === null ? 'application/json' : 'text/event-stream',
		readError = false,
	) {
		const base = normalizeBaseUrl(input.baseUrl);
		const url = new URL(`${base}/${path}`);
		const host = url.hostname.replace(/^\[|\]$/g, '');
		const trusted = trustedOrigins.includes(url.origin);
		if (!trusted && (url.protocol !== 'https:' || (isIP(host) && !isPublicAddress(host)))) {
			throw new InvalidInputError('Use a public HTTPS URL or allow this exact origin in ANTON_CUSTOM_MODEL_ORIGINS on the server.');
		}
		const headers = new Headers(typeof body === 'string' ? { 'Content-Type': 'application/json', Accept: accept } : { Accept: accept });
		if (input.auth === 'bearer') headers.set('Authorization', `Bearer ${input.key}`);
		if (input.auth === 'api-key') headers.set('api-key', input.key!);
		// Do not forward any SDK headers or follow redirects with a user's key. Check DNS on each new socket.
		// Node's bundled Undici types describe a different version of the same dispatcher interface.
		const dispatcher = trusted ? undefined : publicOnly as unknown as RequestInit['dispatcher'];
		const response = await fetch(url, { method: body === null ? 'GET' : 'POST', body, headers, redirect: 'error', signal, dispatcher });
		if (!response.ok) {
			if (readError) {
				const snippet = (await response.text().catch(() => '')).slice(0, 300);
				throw new Error(`${input.name} ${path}: ${response.status} ${snippet}`.trim());
			}
			await response.body?.cancel();
			throw new ProviderRejected(response.status);
		}
		return response;
	}
	const request = (input: CustomProviderInput, body: string, signal?: AbortSignal | null) =>
		send(input, input.protocol === 'chat' ? 'chat/completions' : 'responses', body, signal);
	return {
		request,
		image: (input, path, body, signal) => send(input, path, body, signal, 'application/json', true),
		async fetchImage(_input, urlString, signal) {
			const url = URL.parse(urlString);
			if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
				throw new InvalidInputError('Image provider returned an invalid image URL.');
			}
			const host = url.hostname.replace(/^\[|\]$/g, '');
			const trusted = trustedOrigins.includes(url.origin);
			if (!trusted && (url.protocol !== 'https:' || (isIP(host) && !isPublicAddress(host)))) {
				throw new InvalidInputError('Use a public HTTPS URL or allow this exact origin in ANTON_CUSTOM_MODEL_ORIGINS on the server.');
			}
			const dispatcher = trusted ? undefined : publicOnly as unknown as RequestInit['dispatcher'];
			const response = await fetch(url, { method: 'GET', redirect: 'error', signal, dispatcher });
			if (!response.ok) {
				await response.body?.cancel();
				throw new Error(`Could not download generated image: HTTP ${response.status}`);
			}
			const chunks: Uint8Array[] = [];
			let total = 0;
			for await (const chunk of response.body ?? []) {
				total += chunk.byteLength;
				if (total > MAX_IMAGE_BYTES) throw new Error('Generated image exceeds the 25 MB limit.');
				chunks.push(chunk);
			}
			const bytes = new Uint8Array(Buffer.concat(chunks));
			return { bytes, mimeType: mimeFromOutputFormat(response.headers.get('content-type') ?? undefined, bytes) };
		},
		async models(input) {
			const response = await send(input, 'models', null, AbortSignal.timeout(15_000));
			// Count decoded bytes as they arrive: the endpoint controls the size, and compression can multiply it.
			const chunks: Uint8Array[] = [];
			let bytes = 0;
			for await (const chunk of response.body ?? []) {
				bytes += chunk.byteLength;
				if (bytes > 4_000_000) throw new InvalidInputError('The model list from this endpoint is too large.');
				chunks.push(chunk);
			}
			const listed = (JSON.parse(Buffer.concat(chunks).toString()) as { data?: unknown }).data;
			if (!Array.isArray(listed)) return [];
			const ids = listed.map((entry) => (entry as { id?: unknown } | null)?.id).filter((id): id is string => typeof id === 'string' && validCustomModelId(id));
			return [...new Set(ids)].slice(0, 1000);
		},
		async check(input) {
			const chat = input.protocol === 'chat';
			const prompt = 'Reply OK.';
			const content = chat ? { messages: [{ role: 'user', content: prompt }], max_tokens: 16 } : { input: prompt, max_output_tokens: 16, store: false };
			const payload = { model: input.modelIds[0], stream: true, ...content };
			const signal = AbortSignal.timeout(20_000);
			let supportsUsageOption = chat;
			try {
				const probe = chat ? { ...payload, stream_options: { include_usage: true } } : payload;
				const response = await request(input, JSON.stringify(probe), signal).catch((error) => {
					// Some compatible servers reject Pi's optional streaming usage extension.
					if (!chat || !(error instanceof ProviderRejected) || ![400, 422].includes(error.statusCode)) throw error;
					supportsUsageOption = false;
					return request(input, JSON.stringify(payload), signal);
				});
				const result = await probeStream(response, chat);
				if (result) return { ...result, supportsUsageOption };
			} catch (error) {
				if (error instanceof InvalidInputError) throw error;
			}
			throw new InvalidInputError('No compatible stream from this endpoint. Check the base URL, API format and model. Private hosts need ANTON_CUSTOM_MODEL_ORIGINS.');
		},
	};
}
