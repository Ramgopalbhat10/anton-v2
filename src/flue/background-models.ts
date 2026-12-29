import { type AssistantMessage, type Context, createModels, type Model, type Api, type Provider, type ThinkingLevel } from '@earendil-works/pi-ai';
import { setProvider } from '@flue/runtime';
import { isAgentProgram, runsInBackground } from '../core/background-gateways.ts';
import type { OpenRouterEffort, TextModel, VisionMessage, VisionModel } from '../core/ports.ts';

/*
 * The background tasks (web results, screen reading, reply check, pull request briefs, second opinion) make one call with
 * no tools. OpenRouter's go straight to its chat API (src/providers/openrouter); every other model goes through the same
 * pi-ai providers the agents use, so a plan or another gateway's model can do them too. Flue keeps its own registry
 * private, so the providers are registered twice: once with Flue for the agents, once here.
 */

const registry = createModels();

/** Registers a provider for the agents and for background calls alike. */
export function registerProvider(provider: Provider): void {
	setProvider(provider);
	registry.setProvider(provider);
}


const TIMEOUT_MS = 15_000;
const VISION_TIMEOUT_MS = 60_000;

function modelOf(spec: string): Model<Api> | undefined {
	const slash = spec.indexOf('/');
	if (slash < 0) return undefined;
	if (spec.startsWith('openrouter/') || !runsInBackground(spec)) return undefined;
	return registry.getModel(spec.slice(0, slash), spec.slice(slash + 1));
}

/** With no effort, pi uses the provider's off mapping when it has one. */
const levelOf = (effort: OpenRouterEffort | undefined): ThinkingLevel | undefined => (!effort || effort === 'off' ? undefined : effort);

function answerOf(spec: string, message: AssistantMessage): { text: string; inputTokens: number; outputTokens: number; cost: number } {
	if (message.stopReason === 'error' || message.stopReason === 'aborted') throw new Error(`${spec}: ${message.errorMessage ?? message.stopReason}`);
	const text = message.content
		.flatMap((part) => (part.type === 'text' ? [part.text] : []))
		.join('')
		.trim();
	if (!text) {
		if (message.stopReason === 'length') throw new Error(`${spec} reached its output token limit before writing an answer. Try a lower reasoning level or another model.`);
		throw new Error(`${spec} wrote nothing`);
	}
	const { usage } = message;
	return { text, inputTokens: usage.input + usage.cacheRead + usage.cacheWrite, outputTokens: usage.output, cost: usage.cost.total };
}

async function call(spec: string, context: Context, options: { maxTokens?: number; reasoning?: OpenRouterEffort; timeoutMs: number }, signal?: AbortSignal) {
	const model = modelOf(spec);
	if (!model) throw new Error(`${spec} cannot be called here. Connect its plan or gateway under Settings › Subscriptions.`);
	const timeout = AbortSignal.timeout(options.timeoutMs);
	const message = await registry.completeSimple(model, context, {
		signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
		...(options.maxTokens ? { maxTokens: options.maxTokens } : {}),
		...(levelOf(options.reasoning) && model.reasoning ? { reasoning: levelOf(options.reasoning) } : {}),
	});
	return answerOf(spec, message);
}

function toPiMessages(messages: VisionMessage[]): Context['messages'] {
	const now = Date.now();
	return messages.map((message) => {
		if (message.role === 'assistant') {
			return {
				role: 'assistant' as const,
				content: [{ type: 'text' as const, text: message.text ?? '' }],
				api: 'openai-completions' as Api,
				provider: 'anton',
				model: 'session',
				usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
				stopReason: 'stop' as const,
				timestamp: now,
			};
		}
		if (!message.image) {
			return { role: 'user' as const, content: message.text ?? '', timestamp: now };
		}
		const content: Array<{ type: 'image'; data: string; mimeType: string } | { type: 'text'; text: string }> = [
			{ type: 'image', data: Buffer.from(message.image).toString('base64'), mimeType: message.mimeType ?? 'image/png' },
		];
		if (message.text) content.push({ type: 'text', text: message.text });
		return { role: 'user' as const, content, timestamp: now };
	});
}

export const gatewayText: TextModel = {
	runs: (spec) => modelOf(spec) !== undefined,
	write: ({ model, prompt, maxTokens, reasoning, timeoutMs }, signal) =>
		call(model, { messages: [{ role: 'user', content: prompt, timestamp: Date.now() }] }, { maxTokens, reasoning, timeoutMs: timeoutMs ?? TIMEOUT_MS }, signal),
};

export const gatewayVision: VisionModel = {
	runs: (spec) => {
		const model = modelOf(spec);
		return Boolean(model && model.input.includes('image') && !isAgentProgram(spec));
	},
	look: ({ model, prompt, image, mimeType, reasoning }, signal) =>
		call(
			model,
			{
				messages: [
					{
						role: 'user',
						content: [
							{ type: 'image', data: Buffer.from(image).toString('base64'), mimeType },
							{ type: 'text', text: prompt },
						],
						timestamp: Date.now(),
					},
				],
			},
			{ reasoning, timeoutMs: VISION_TIMEOUT_MS },
			signal,
		),
	lookSession: ({ model, messages, maxTokens, reasoning }, signal) =>
		call(model, { messages: toPiMessages(messages) }, { maxTokens, reasoning, timeoutMs: VISION_TIMEOUT_MS }, signal),
};

/** OpenRouter's own port for its models, the gateways' for the rest. Either side may be missing: OpenRouter's without a key. */
export function eitherText(openRouter: TextModel | null): TextModel {
	return {
		runs: (model) => (model.startsWith('openrouter/') ? Boolean(openRouter?.runs(model)) : gatewayText.runs(model)),
		write: (input, signal) => (input.model.startsWith('openrouter/') && openRouter ? openRouter : gatewayText).write(input, signal),
	};
}

export function eitherVision(openRouter: VisionModel | null): VisionModel {
	return {
		runs: (model) => (model.startsWith('openrouter/') ? Boolean(openRouter?.runs(model)) : gatewayVision.runs(model)),
		look: (input, signal) => (input.model.startsWith('openrouter/') && openRouter ? openRouter : gatewayVision).look(input, signal),
		lookSession: (input, signal) => {
			const target = input.model.startsWith('openrouter/') && openRouter ? openRouter : gatewayVision;
			if (target.lookSession) return target.lookSession(input, signal);
			const last = [...input.messages].reverse().find((m) => m.role === 'user' && m.image);
			if (!last?.image) throw new Error('No image supplied for vision call');
			return target.look({ model: input.model, prompt: last.text ?? '', image: last.image, mimeType: last.mimeType ?? 'image/png', reasoning: input.reasoning }, signal);
		},
	};
}
