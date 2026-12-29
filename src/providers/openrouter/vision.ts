import { openRouterRouting, parseRouted } from '../../core/model-route.ts';
import type { OpenRouterEffort, VisionMessage, VisionModel } from '../../core/ports.ts';

/** `apiKey` is read on each call, so a key pasted in Settings › Subscriptions needs no restart. */
export type VisionOptions = { apiUrl: string; apiKey: string | (() => string | null) };

/** A look at a screen is one step of the agent's; one that hangs must not hold it up for long. */
const TIMEOUT_MS = 60_000;

type WireResponse = {
	choices?: Array<{ message?: { content?: string | null } }>;
	usage?: { prompt_tokens?: number; completion_tokens?: number; cost?: number };
};

function toWireMessages(messages: VisionMessage[]) {
	return messages.map((message) => {
		if (message.role === 'assistant' || !message.image) {
			return { role: message.role, content: message.text ?? '' };
		}
		const content: Array<{ type: 'image_url'; image_url: { url: string } } | { type: 'text'; text: string }> = [
			{ type: 'image_url', image_url: { url: `data:${message.mimeType ?? 'image/png'};base64,${Buffer.from(message.image).toString('base64')}` } },
		];
		if (message.text) content.push({ type: 'text', text: message.text });
		return { role: 'user' as const, content };
	});
}

export function openRouterVision({ apiUrl, apiKey }: VisionOptions): VisionModel {
	async function send(
		model: string,
		messages: VisionMessage[],
		options: { maxTokens?: number; reasoning?: OpenRouterEffort },
		signal?: AbortSignal,
	) {
		const key = typeof apiKey === 'function' ? apiKey() : apiKey;
		if (!key) throw new Error('Seeing the screen needs an OpenRouter key. Add one under Settings › Subscriptions.');
		const timeout = AbortSignal.timeout(TIMEOUT_MS);
		const parsed = parseRouted(model);
		const response = await fetch(`${apiUrl}/chat/completions`, {
			method: 'POST',
			signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
			headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
			body: JSON.stringify({
				model: parsed.model.slice('openrouter/'.length),
				...(parsed.route ? { provider: openRouterRouting(parsed.route) } : {}),
				messages: toWireMessages(messages),
				max_tokens: options.maxTokens ?? 800,
				...(options.reasoning ? { reasoning: options.reasoning === 'off' ? { enabled: false } : { effort: options.reasoning } } : {}),
				usage: { include: true },
			}),
		});
		if (!response.ok) throw new Error(`OpenRouter ${model}: ${response.status} ${(await response.text()).slice(0, 300)}`);
		const body = (await response.json()) as WireResponse;
		const text = body.choices?.[0]?.message?.content?.trim();
		if (!text) throw new Error(`${model} said nothing about the image`);
		return { text, inputTokens: body.usage?.prompt_tokens ?? 0, outputTokens: body.usage?.completion_tokens ?? 0, cost: body.usage?.cost ?? 0 };
	}

	return {
		runs: (model) => model.startsWith('openrouter/'),
		look: ({ model, prompt, image, mimeType, reasoning }, signal) =>
			send(model, [{ role: 'user', image, mimeType, text: prompt }], { reasoning }, signal),
		lookSession: ({ model, messages, maxTokens, reasoning }, signal) =>
			send(model, messages, { maxTokens, reasoning }, signal),
	};
}
