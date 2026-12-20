import { isIP } from 'node:net';
import { Agent } from 'undici';
import type { CustomProviderInput } from '../../core/custom-provider.ts';
import { InvalidInputError } from '../../core/errors.ts';
import type { CompatibleInference } from '../../core/ports.ts';
import { guardedLookup, isPublicAddress } from '../../core/public-address.ts';

const publicOnly = new Agent({ connect: { lookup: guardedLookup(isPublicAddress) as never } });

class ProviderRejected extends InvalidInputError {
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

/** A streamed OpenAI reply can fail inside an HTTP 200. Check actual events, not just the status. */
async function acceptsStream(response: Response, chat: boolean): Promise<boolean> {
	if (!response.body) return false;
	let pending = '';
	let length = 0;
	for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
		length += chunk.length;
		if (length > 256_000) return false;
		const lines = (pending + chunk).split('\n');
		pending = lines.pop()!;
		for (const line of lines) {
			if (!line.startsWith('data:')) continue;
			const data = line.slice(5).trim();
			if (data === '[DONE]') return false;
			const event = JSON.parse(data);
			if (event.error || event.type === 'response.failed') return false;
			if (chat ? event.choices?.[0]?.delta : ['response.output_text.delta', 'response.completed', 'response.incomplete'].includes(event.type)) return true;
		}
	}
	return false;
}

export function compatibleInference(trustedOrigins: readonly string[]): CompatibleInference {
	async function request(input: CustomProviderInput, body: string, signal?: AbortSignal | null) {
		const base = normalizeBaseUrl(input.baseUrl);
		const url = new URL(`${base}/${input.protocol === 'chat' ? 'chat/completions' : 'responses'}`);
		const host = url.hostname.replace(/^\[|\]$/g, '');
		const trusted = trustedOrigins.includes(url.origin);
		if (!trusted && (url.protocol !== 'https:' || (isIP(host) && !isPublicAddress(host)))) {
			throw new InvalidInputError('Use a public HTTPS URL or allow this exact origin in ANTON_CUSTOM_MODEL_ORIGINS on the server.');
		}
		const headers = new Headers({ 'Content-Type': 'application/json', Accept: 'text/event-stream' });
		if (input.auth === 'bearer') headers.set('Authorization', `Bearer ${input.key}`);
		if (input.auth === 'api-key') headers.set('api-key', input.key!);
		// Do not forward any SDK headers or follow redirects with a user's key. Check DNS on each new socket.
		// Node's bundled Undici types describe a different version of the same dispatcher interface.
		const dispatcher = trusted ? undefined : publicOnly as unknown as RequestInit['dispatcher'];
		const response = await fetch(url, { method: 'POST', body, headers, redirect: 'error', signal, dispatcher });
		if (!response.ok) {
			await response.body?.cancel();
			throw new ProviderRejected(response.status);
		}
		return response;
	}
	return {
		request,
		async check(input) {
			const chat = input.protocol === 'chat';
			const prompt = 'Reply OK.';
			const content = chat ? { messages: [{ role: 'user', content: prompt }], max_tokens: 16 } : { input: prompt, max_output_tokens: 16, store: false };
			const payload = { model: input.modelIds[0], stream: true, ...content };
			const signal = AbortSignal.timeout(20_000);
			let streamingUsage = true;
			try {
				const probe = chat ? { ...payload, stream_options: { include_usage: true } } : payload;
				const response = await request(input, JSON.stringify(probe), signal).catch((error) => {
					// Some compatible servers reject Pi's optional streaming usage extension.
					if (!chat || !(error instanceof ProviderRejected) || ![400, 422].includes(error.statusCode)) throw error;
					streamingUsage = false;
					return request(input, JSON.stringify(payload), signal);
				});
				if (await acceptsStream(response, chat)) return { streamingUsage };
			} catch (error) {
				if (error instanceof InvalidInputError) throw error;
			}
			throw new InvalidInputError('No compatible stream from this endpoint. Check the base URL, API format and model. Private hosts need ANTON_CUSTOM_MODEL_ORIGINS.');
		},
	};
}
