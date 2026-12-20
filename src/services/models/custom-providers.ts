import { randomUUID } from 'node:crypto';
import { announce } from '../../core/changes.ts';
import { type CustomEndpoint, type CustomProviderInput, validCustomModelId } from '../../core/custom-provider.ts';
import { ConflictError, InvalidInputError, NotFoundError } from '../../core/errors.ts';
import type { ModelInfo } from '../../core/ports.ts';
import { getSetting, setSetting } from '../../db/settings.ts';
import { normalizeBaseUrl } from '../../providers/compatible/inference.ts';
import { getProviders } from '../../providers/index.ts';

type Account = {
	id: string;
	name: string;
	endpoint: CustomEndpoint;
	key?: string;
	/** Persisted flag for sending stream_options, independent of whether the probe reported counts. */
	streamingUsage: boolean;
	connectedAt: string | null;
	models: ModelInfo[];
	enabled: boolean;
	enabledModels: string[];
};

const SETTING = 'custom-providers';
let pending = Promise.resolve();

export const customAccounts = () => getSetting<Account[]>(SETTING, []);

function change<T>(update: (entries: Account[]) => T): Promise<T> {
	const run = pending.then(async () => {
		const entries = await customAccounts();
		const result = update(entries);
		await setSetting(SETTING, entries);
		announce({ kind: 'subscriptions' });
		announce({ kind: 'models' });
		return result;
	});
	pending = run.then(() => undefined, () => undefined);
	return run;
}

function account(entries: Account[], id: string) {
	const found = entries.find((entry) => entry.id === id);
	if (!found) throw new NotFoundError('Unknown custom provider.');
	return found;
}

export const customModels = async () => (await customAccounts()).flatMap((entry) => entry.connectedAt && entry.enabled ? entry.models : []);

export async function providerDirectory() {
	const entries = await getProviders().directory?.list();
	if (!entries?.length) throw new ConflictError('models.dev is unavailable. Retry or add a custom provider manually.');
	return entries;
}

function inference() {
	const port = getProviders().compatible;
	if (!port) throw new ConflictError('Custom providers are unavailable.');
	return port;
}

export async function connectCustom(input: CustomProviderInput, existingId?: string): Promise<Account> {
	const original = existingId ? account(await customAccounts(), existingId) : undefined;
	const id = existingId ?? `custom-${randomUUID()}`;
	const { name, auth, protocol, preset } = input;
	const baseUrl = normalizeBaseUrl(input.baseUrl);
	const modelIds = [...new Set(input.modelIds)];
	if (!modelIds.length || !modelIds.every(validCustomModelId)) throw new InvalidInputError('Enter valid model IDs without spaces or #.');
	// Never move an existing credential to a different endpoint, even within the same host.
	const reuse = original?.endpoint.baseUrl === baseUrl && original.endpoint.auth === auth;
	const key = auth === 'none' ? undefined : input.key || (reuse ? original?.key : undefined);
	if (auth !== 'none' && (!key || !/^[\x21-\x7e]+$/.test(key))) throw new InvalidInputError('Enter the API key for this endpoint.');
	const endpoint = { auth, protocol, preset, baseUrl, modelIds };
	const source = preset ? (await getProviders().directory?.list().catch(() => []))?.find((entry) => entry.id === preset && entry.compatible) : undefined;
	const { streamingUsage, supportsUsageOption } = await inference().check({ ...endpoint, name, key });
	const models = modelIds.map((model): ModelInfo => {
		const info = source?.models.find((entry) => entry.id === model);
		const prior = original?.endpoint.preset === preset ? original?.models.find((item) => item.id === `custom/${id.slice(7)}/${model}`) : undefined;
		return {
			id: `custom/${id.slice(7)}/${model}`, vendor: name, name: info?.name ?? prior?.name ?? model,
			description: model, createdAt: prior?.createdAt ?? Date.now(), customProtocol: protocol,
			contextLength: info?.contextLength ?? prior?.contextLength ?? 32_768,
			maxOutput: info?.maxOutput ?? prior?.maxOutput ?? 4_096, vision: info?.vision ?? prior?.vision ?? false,
			price: info?.price ?? prior?.price ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			unpriced: !streamingUsage || (!info?.price && (!prior || prior.unpriced)), reasoning: [], defaultReasoning: 'off',
		};
	});
	return change((entries) => {
		const current = existingId ? account(entries, existingId) : undefined;
		if (current && current.connectedAt !== original?.connectedAt) throw new ConflictError('This provider changed. Reopen it before saving.');
		if (entries.some((entry) => entry.id !== id && entry.name.toLowerCase() === name.toLowerCase())) throw new ConflictError('Choose a different provider name.');
		const enabledModels = models.filter((model) => !current?.models.some((old) => old.id === model.id) || current.enabledModels.includes(model.id)).map((model) => model.id);
		const next = { id, name, endpoint, key, streamingUsage: supportsUsageOption, connectedAt: new Date().toISOString(), models, enabled: current?.enabled ?? true, enabledModels };
		if (current) Object.assign(current, next);
		else entries.push(next);
		return next;
	});
}

export function updateCustom(id: string, action: 'disconnect' | 'remove' | { enabled: boolean; model?: string }) {
	return change((entries) => {
		const entry = account(entries, id);
		if (action === 'remove') entries.splice(entries.indexOf(entry), 1);
		else if (action === 'disconnect') {
			delete entry.key;
			entry.connectedAt = null;
		} else if (action.model !== undefined) {
			if (!entry.models.some((model) => model.id === action.model)) throw new InvalidInputError('Unknown model for this provider.');
			const enabled = new Set(entry.enabledModels);
			if (action.enabled) enabled.add(action.model);
			else enabled.delete(action.model);
			entry.enabledModels = [...enabled];
		} else entry.enabled = action.enabled;
		return entry;
	});
}

/** Resolve again at dispatch, so stale model lists can neither bypass disconnect nor send the wrong key. */
export async function customRequest(id: string, protocol: CustomEndpoint['protocol'], body: string, signal?: AbortSignal | null) {
	const split = id.indexOf('/');
	const entry = account(await customAccounts(), `custom-${id.slice(0, split)}`);
	const model = id.slice(split + 1);
	if (!entry.connectedAt || !entry.enabled || entry.endpoint.protocol !== protocol || !entry.endpoint.modelIds.includes(model)) {
		throw new ConflictError('Reconnect this custom model under Settings › Subscriptions.');
	}
	const payload = { ...JSON.parse(body), model };
	if (!entry.streamingUsage) delete payload.stream_options;
	return inference().request({ ...entry.endpoint, name: entry.name, key: entry.key }, JSON.stringify(payload), signal);
}
