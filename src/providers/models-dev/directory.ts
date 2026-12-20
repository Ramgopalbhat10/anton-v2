import { type ProviderPreset, validCustomModelId } from '../../core/custom-provider.ts';
import type { ProviderDirectory } from '../../core/ports.ts';

const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const amount = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
const size = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined;

export function directoryEntries(data: unknown): ProviderPreset[] {
	if (!record(data)) return [];
	const result: ProviderPreset[] = [];
	for (const [id, entry] of Object.entries(data)) {
		if (!record(entry) || !record(entry.models) || typeof entry.name !== 'string' || !/^[\w.-]{1,100}$/.test(id)) continue;
		const models: ProviderPreset['models'] = [];
		for (const [key, model] of Object.entries(entry.models)) {
			if (!record(model) || !validCustomModelId(key) || model.tool_call !== true || model.status === 'deprecated') continue;
			const modes = record(model.modalities) ? model.modalities : {};
			if (Array.isArray(modes.output) && !modes.output.includes('text')) continue;
			const limits = record(model.limit) ? model.limit : {};
			const cost = record(model.cost) ? model.cost : {};
			const input = amount(cost.input);
			const output = amount(cost.output);
			models.push({
				id: key, name: typeof model.name === 'string' ? model.name : key,
				contextLength: size(limits.context), maxOutput: size(limits.output),
				vision: Array.isArray(modes.input) && modes.input.includes('image'),
				price: input !== undefined && output !== undefined ? { input, output, cacheRead: amount(cost.cache_read) ?? input, cacheWrite: amount(cost.cache_write) ?? input } : undefined,
			});
		}
		const baseUrl = typeof entry.api === 'string' ? entry.api.replace(/\/+$/, '') : undefined;
		result.push({
			id, name: entry.name, baseUrl, models,
			compatible: entry.npm === '@ai-sdk/openai-compatible' && !!baseUrl,
			doc: typeof entry.doc === 'string' && /^https:\/\//i.test(entry.doc) ? entry.doc : undefined,
		});
	}
	return result.sort((a, b) => a.name.localeCompare(b.name));
}

async function download() {
	const response = await fetch('https://models.dev/api.json', { signal: AbortSignal.timeout(15_000), redirect: 'error' });
	if (!response.ok || !response.body) throw new Error('Could not load models.dev');
	const chunks: Uint8Array[] = [];
	let bytes = 0;
	for await (const chunk of response.body) {
		bytes += chunk.byteLength;
		if (bytes > 24 * 1024 * 1024) throw new Error('Directory too large');
		chunks.push(chunk);
	}
	const entries = directoryEntries(JSON.parse(Buffer.concat(chunks).toString()));
	if (!entries.length) throw new Error('Empty directory');
	return entries;
}

/** Discovery only. Never block startup, the model picker or an existing connection on models.dev. */
export function modelsDevDirectory(): ProviderDirectory {
	let cached: ProviderPreset[] | undefined;
	let pending: Promise<ProviderPreset[]> | undefined;
	let next = 0;
	return {
		async list() {
			if (Date.now() >= next && !pending) {
				pending = download().then((entries) => {
					next = Date.now() + 3_600_000;
					return cached = entries;
				}).catch(() => {
					next = Date.now() + 30_000;
					return cached ?? [];
				}).finally(() => { pending = undefined; });
			}
			return cached ?? pending ?? [];
		},
	};
}
