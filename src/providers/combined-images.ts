import { logProblem } from '../core/log.ts';
import type { ImageModel } from '../core/ports.ts';

/** Image providers are independent keys; one being absent or failing must not hide the other's models. */
export function combinedImages(providers: Array<ImageModel | null>): ImageModel | null {
	const active = providers.filter((provider): provider is ImageModel => Boolean(provider));
	if (!active.length) return null;
	return {
		runs: (model) => active.some((provider) => provider.runs(model)),
		async list(fresh) {
			const results = await Promise.allSettled(active.map((provider) => provider.list(fresh)));
			const models = results.flatMap((result) => (result.status === 'fulfilled' ? result.value : []));
			const failures = results.filter((result): result is PromiseRejectedResult => result.status === 'rejected');
			if (models.length) {
				for (const failure of failures) logProblem('warn', 'Could not list image models from a provider', failure.reason);
				return models;
			}
			if (failures.length) throw failures[0].reason;
			return [];
		},
		async generate(input, signal) {
			const provider = active.find((candidate) => candidate.runs(input.model));
			if (!provider) throw new Error(`${input.model} is not an image model Anton can run. Choose one in Settings › General.`);
			return provider.generate(input, signal);
		},
	};
}
