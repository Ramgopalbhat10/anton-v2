import type { Api, Model, Provider } from '@earendil-works/pi-ai';
import { googleProvider } from '@earendil-works/pi-ai/providers/google';
import type { ModelInfo } from '../core/ports.ts';
import { piGeminiModel } from '../providers/gemini/catalog.ts';

/** Direct Gemini API-key models. Anton owns the agent loop; unlike Antigravity this never goes through ACP. */
export function liveGoogleProvider(live: () => readonly ModelInfo[], key: () => Promise<string | null>, apiUrl?: string): Provider<Api> {
	const base = googleProvider();
	const baseUrl = apiUrl?.replace(/\/$/, '');
	let memo: { from: readonly ModelInfo[]; models: Model<'google-generative-ai'>[] } | undefined;
	function getModels(): Model<'google-generative-ai'>[] {
		const current = live();
		if (memo?.from !== current) {
			memo = {
				from: current,
				models: current.flatMap((info) => {
					if (!info.id.startsWith('google/')) return [];
					const id = info.id.slice('google/'.length);
					const pi = piGeminiModel(id);
					if (!pi) return [];
					return [
						{
							...pi,
							...(baseUrl ? { baseUrl } : {}),
							name: info.name,
							contextWindow: info.contextLength || pi.contextWindow,
							maxTokens: info.maxOutput ?? pi.maxTokens,
						} satisfies Model<'google-generative-ai'>,
					];
				}),
			};
		}
		return memo.models;
	}
	return {
		...base,
		auth: {
			apiKey: {
				name: 'Gemini API key',
				resolve: async ({ signal }) => {
					signal.throwIfAborted();
					const value = await key();
					return value ? { auth: { apiKey: value }, source: 'Gemini API key' } : undefined;
				},
			},
		},
		getModels,
		getAllModels: getModels,
	};
}
