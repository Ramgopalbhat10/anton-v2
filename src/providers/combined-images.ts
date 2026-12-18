import type { ImageModel } from '../core/ports.ts';

/** Image providers are independent keys; one being absent or failing must not hide the other's models. */
export function combinedImages(providers: Array<ImageModel | null>): ImageModel | null {
	const active = providers.filter((provider): provider is ImageModel => Boolean(provider));
	if (!active.length) return null;
	return {
		runs: (model) => active.some((provider) => provider.runs(model)),
		async list() {
			const results = await Promise.allSettled(active.map((provider) => provider.list()));
			const models = results.flatMap((result) => (result.status === 'fulfilled' ? result.value : []));
			if (models.length) return models;
			const failure = results.find((result): result is PromiseRejectedResult => result.status === 'rejected');
			throw failure?.reason ?? new Error('No image models are available.');
		},
		async generate(input, signal) {
			const provider = active.find((candidate) => candidate.runs(input.model));
			if (!provider) throw new Error(`${input.model} is not an image model Anton can run. Choose one in Settings › General.`);
			return provider.generate(input, signal);
		},
	};
}
