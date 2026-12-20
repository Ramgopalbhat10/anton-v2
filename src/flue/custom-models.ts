import { createProvider, type Model, type Provider, type ProviderStreams } from '@earendil-works/pi-ai';
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy';
import { openAIResponsesApi } from '@earendil-works/pi-ai/api/openai-responses.lazy';
import type { ModelInfo } from '../core/ports.ts';
import { customRequest } from '../services/models/custom-providers.ts';

type Wire = 'openai-completions' | 'openai-responses';

/** Keep the namespaced id in Pi history. Only the final HTTP request uses the upstream model id and secret. */
function bound(streams: ProviderStreams): ProviderStreams {
	const transport = (model: Model<Wire>): typeof fetch => async (_url, init) => {
		if (typeof init?.body !== 'string') throw new Error('Expected a JSON model request.');
		return customRequest(model.id, model.api === 'openai-responses' ? 'responses' : 'chat', init.body, init.signal);
	};
	return {
		stream: (model, context, options) => streams.stream(model, context, { ...options, fetch: transport(model as Model<Wire>) }),
		streamSimple: (model, context, options) => streams.streamSimple(model, context, { ...options, fetch: transport(model as Model<Wire>) }),
	};
}

export function customProvider(live: () => readonly ModelInfo[]): Provider {
	const base = createProvider<Wire>({
		id: 'custom', name: 'Custom providers', models: [],
		auth: { apiKey: { name: 'Custom provider', resolve: async () => ({ auth: { apiKey: 'managed' }, source: 'Settings › Subscriptions' }) } },
		api: { 'openai-completions': bound(openAICompletionsApi()), 'openai-responses': bound(openAIResponsesApi()) },
	});
	function getModels(): Model<Wire>[] {
		return live().filter((info) => info.id.startsWith('custom/')).map((info) => ({
			id: info.id.slice('custom/'.length), api: info.customProtocol === 'responses' ? 'openai-responses' : 'openai-completions',
			provider: 'custom', name: info.name, baseUrl: 'https://custom.invalid', cost: info.price,
			reasoning: false, input: info.vision ? ['text', 'image'] : ['text'], contextWindow: info.contextLength,
			maxTokens: info.maxOutput ?? 4096,
			...(info.customProtocol === 'chat' ? { compat: { supportsStore: false, supportsDeveloperRole: false, maxTokensField: 'max_tokens' as const } } : {}),
		}));
	}
	return { ...base, getModels } as Provider;
}
