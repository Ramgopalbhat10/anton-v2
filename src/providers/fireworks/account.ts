import type { GatewayAccount } from '../../core/ports.ts';

export type FireworksAccountOptions = { apiUrl: string };

const TIMEOUT_MS = 15_000;

/** Listing the coding catalog is the lightest authenticated Fireworks call; it proves the key without spending tokens. */
export function fireworksAccount({ apiUrl }: FireworksAccountOptions): GatewayAccount {
	return {
		id: 'fireworks',
		name: 'Fireworks Nexus',
		gateway: 'fireworks',
		keyPage: 'https://nexus.fireworks.ai/settings/api-keys',
		envVar: 'FIREWORKS_API_KEY',
		check: async (key) => {
			const response = await fetch(`${apiUrl.replace(/\/$/, '')}/v1/serverless/models?use_cases=coding`, {
				headers: { Authorization: `Bearer ${key}` },
				signal: AbortSignal.timeout(TIMEOUT_MS),
			});
			if (response.status === 401 || response.status === 403) throw new Error('Fireworks did not accept that key. Make one in Nexus Settings › API keys.');
			if (!response.ok) throw new Error(`Fireworks answered ${response.status} for /v1/serverless/models`);
			return { email: null };
		},
	};
}
