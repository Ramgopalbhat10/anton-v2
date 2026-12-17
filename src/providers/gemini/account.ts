import type { GatewayAccount } from '../../core/ports.ts';
import { geminiModelsPage } from './api.ts';

export type GeminiAccountOptions = { apiUrl: string };

/** Listing the models is the lightest authenticated call the Gemini API has; it proves the key without spending tokens. */
export function geminiAccount({ apiUrl }: GeminiAccountOptions): GatewayAccount {
	return {
		id: 'gemini',
		name: 'Gemini API',
		gateway: 'google',
		keyPage: 'https://aistudio.google.com/app/apikey',
		envVar: 'GEMINI_API_KEY',
		check: async (key) => {
			await geminiModelsPage(apiUrl, key).catch((error: unknown) => {
				const message = error instanceof Error ? error.message : String(error);
				if (/answered (400|401|403)/.test(message)) throw new Error('Gemini did not accept that key. Copy it again from Google AI Studio.');
				throw error;
			});
			return { email: null };
		},
	};
}
