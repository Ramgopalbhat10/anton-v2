import { randomUUID } from 'node:crypto';
import { announce } from '../../core/changes.ts';
import { type CustomEndpoint, type CustomProviderInput, isLikelyImageModel, NO_MODELS_LISTED, type ProviderPreset, unlikelyChatModel, validCustomModelId } from '../../core/custom-provider.ts';
import { ConflictError, InvalidInputError, NotFoundError } from '../../core/errors.ts';
import type { ModelInfo } from '../../core/ports.ts';
import { getSetting, setSetting } from '../../db/settings.ts';
import { isGptImageModel, syncCustomImageState } from '../../providers/compatible/images.ts';
import { normalizeBaseUrl, ProviderRejected } from '../../providers/compatible/inference.ts';
import { getProviders } from '../../providers/index.ts';

type Account = {
	id: string;
	name: string;
	endpoint: CustomEndpoint;
	key?: string;
	/** Persisted flag for sending stream_options, independent of whether the probe reported counts. */
	streamingUsage: boolean;
	/** Whether the connection test saw usable token counts, so priced models can count toward caps. */
	usageReported?: boolean;
	connectedAt: string | null;
	/** When the endpoint last listed its models; older saves only have connectedAt. */
	modelsAt?: string;
	models: ModelInfo[];
	enabled: boolean;
	enabledModels: string[];
};

const SETTING = 'custom-providers';
let pending = Promise.resolve();

export const customAccounts = async () => {
	const entries = await getSetting<Account[]>(SETTING, []);
	syncCustomImageState(entries);
	return entries;
};

function change<T>(update: (entries: Account[]) => T): Promise<T> {
	const run = pending.then(async () => {
		const entries = await customAccounts();
		const result = update(entries);
		await setSetting(SETTING, entries);
		syncCustomImageState(entries);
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

async function presetOf(preset?: string): Promise<ProviderPreset | undefined> {
	if (!preset) return undefined;
	return (await getProviders().directory?.list().catch(() => []))?.find((entry) => entry.id === preset && entry.compatible);
}

/** The endpoint's own list, or nothing when it has none, fails or refuses (some keys may call models but not list them). */
async function ownList(input: CustomProviderInput): Promise<string[] | undefined> {
	const listed = await inference().models(input).catch(() => []);
	return listed.length ? listed : undefined;
}

const presetIds = (source?: ProviderPreset) => source?.models.map((model) => model.id) ?? [];

function modelInfo(id: string, model: string, name: string, protocol: CustomEndpoint['protocol'], streamingUsage: boolean, source?: ProviderPreset, prior?: ModelInfo): ModelInfo {
	const info = source?.models.find((entry) => entry.id === model);
	return {
		id: `custom/${id.slice(7)}/${model}`, vendor: name, name: info?.name ?? prior?.name ?? model,
		description: model, createdAt: prior?.createdAt ?? Date.now(), customProtocol: protocol,
		contextLength: info?.contextLength ?? prior?.contextLength ?? 32_768,
		maxOutput: info?.maxOutput ?? prior?.maxOutput ?? 4_096, vision: info?.vision ?? prior?.vision ?? false,
		price: info?.price ?? prior?.price ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		unpriced: !streamingUsage || (!info?.price && (!prior || prior.unpriced)), reasoning: [], defaultReasoning: 'off',
	};
}

async function probeImage(input: CustomProviderInput, candidates: string[]) {
	const sendImage = inference().image;
	if (!sendImage) throw new InvalidInputError('Custom image providers are unavailable.');
	let failure: unknown;
	for (const model of candidates.slice(0, 2)) {
		try {
			const response = await sendImage(
				input,
				'images/generations',
				JSON.stringify({
					model,
					prompt: 'A single white dot.',
					n: 1,
					...(isGptImageModel(model) ? {} : { response_format: 'b64_json' }),
				}),
				AbortSignal.timeout(30_000),
			);
			const body = (await response.json()) as { data?: Array<{ b64_json?: string; url?: string }> };
			if (!Array.isArray(body.data) || !body.data.some((item) => item?.b64_json || item?.url)) {
				throw new InvalidInputError(`${input.name} returned no image for ${model}.`);
			}
			return { model, streamingUsage: false, supportsUsageOption: false, imageOnly: true };
		} catch (error) {
			failure = error;
			const message = error instanceof Error ? error.message : String(error);
			if (/:\s*(401|429)\b/.test(message)) break;
		}
	}
	throw failure;
}

/** Each try may cost a few tokens, so at most two: models.dev's chat models first, then the likeliest listed one. */
async function probe(input: CustomProviderInput, source?: ProviderPreset) {
	const imageCandidates = input.modelIds.filter(isLikelyImageModel);
	const hasChatCandidate = input.modelIds.some((id) => !unlikelyChatModel(id));
	if (!hasChatCandidate && imageCandidates.length && inference().image) return probeImage(input, imageCandidates);
	const known = new Set(source?.models.map((model) => model.id));
	const candidates = [...input.modelIds].sort((a, b) => Number(unlikelyChatModel(a)) - Number(unlikelyChatModel(b)) || Number(known.has(b)) - Number(known.has(a)));
	let failure: unknown;
	for (const model of candidates.slice(0, 2)) {
		try {
			return { model, ...(await inference().check({ ...input, modelIds: [model] })), imageOnly: false };
		} catch (error) {
			failure = error;
			// A 403 can be one model the key may not use; a 401 or 429 would fail the next try too.
			if (error instanceof ProviderRejected && [401, 429].includes(error.statusCode)) break;
		}
	}
	throw failure;
}

/** `modelIds` is only a fallback for endpoints that list no models; Settings lists the rest to switch on. */
export async function connectCustom(input: CustomProviderInput, existingId?: string): Promise<Account> {
	const original = existingId ? account(await customAccounts(), existingId) : undefined;
	const id = existingId ?? `custom-${randomUUID()}`;
	const { name, auth, protocol, preset } = input;
	const baseUrl = normalizeBaseUrl(input.baseUrl);
	if (!input.modelIds.every(validCustomModelId)) throw new InvalidInputError('Enter a valid model ID without spaces or #.');
	// Never move an existing credential to a different endpoint, even within the same host.
	const reuse = original?.endpoint.baseUrl === baseUrl && original.endpoint.auth === auth;
	const key = auth === 'none' ? undefined : input.key || (reuse ? original?.key : undefined);
	if (auth !== 'none' && (!key || !/^[\x21-\x7e]+$/.test(key))) throw new InvalidInputError('Enter the API key for this endpoint.');
	const source = await presetOf(preset);
	const target = { auth, protocol, preset, baseUrl, name, key, modelIds: [] };
	const listed = await ownList(target);
	// Editing the same endpoint without a fresh list keeps its models, so a failed request cannot drop them or their switches.
	const kept = !listed && original?.endpoint.baseUrl === baseUrl ? original.endpoint.modelIds : [];
	const modelIds = [...new Set([...input.modelIds, ...kept, ...(listed ?? presetIds(source))])];
	if (!modelIds.length) throw new InvalidInputError(NO_MODELS_LISTED);
	const endpoint = { auth, protocol, preset, baseUrl, modelIds };
	const tested = await probe({ ...endpoint, name, key }, source);
	const samePreset = original?.endpoint.preset === preset;
	const models = tested.imageOnly
		? []
		: modelIds.map((model) => modelInfo(id, model, name, protocol, tested.streamingUsage, source,
				samePreset ? original?.models.find((item) => item.id === `custom/${id.slice(7)}/${model}`) : undefined));
	return change((entries) => {
		const current = existingId ? account(entries, existingId) : undefined;
		if (current && current.connectedAt !== original?.connectedAt) throw new ConflictError('This provider changed. Reopen it before saving.');
		if (entries.some((entry) => entry.id !== id && entry.name.toLowerCase() === name.toLowerCase())) throw new ConflictError('Choose a different provider name.');
		// Like the built-in gateways, listed models start off; only the one that passed the test starts in the picker.
		const testedId = `custom/${id.slice(7)}/${tested.model}`;
		const enabledModels = tested.imageOnly
			? []
			: models.filter((model) => current ? current.enabledModels.includes(model.id) : model.id === testedId).map((model) => model.id);
		const now = new Date().toISOString();
		const next = { id, name, endpoint, key, streamingUsage: tested.supportsUsageOption, usageReported: tested.streamingUsage, connectedAt: now, modelsAt: now, models, enabled: current?.enabled ?? true, enabledModels };
		if (current) Object.assign(current, next);
		else entries.push(next);
		return next;
	});
}

/** Lists the endpoint's models again without another paid test call; toggles stay as they were. */
export async function refreshCustom(id: string): Promise<Account> {
	const original = account(await customAccounts(), id);
	if (!original.connectedAt) throw new ConflictError(`${original.name} is not connected.`);
	const { endpoint, name, key } = original;
	const source = await presetOf(endpoint.preset);
	const listed = await ownList({ ...endpoint, name, key, modelIds: [] });
	// Without a fresh list nothing is dropped, so a failed request cannot cost models or their switches.
	const modelIds = listed ? [...new Set(listed)] : [...new Set([...endpoint.modelIds, ...presetIds(source)])];
	const imageOnly = modelIds.length > 0 && !modelIds.some((model) => !unlikelyChatModel(model)) && modelIds.some(isLikelyImageModel);
	const usage = original.usageReported ?? !original.models.every((model) => model.unpriced);
	return change((entries) => {
		const current = account(entries, id);
		if (current.connectedAt !== original.connectedAt) throw new ConflictError('This provider changed. Check again.');
		const models = imageOnly
			? []
			: modelIds.map((model) => modelInfo(id, model, name, endpoint.protocol, usage, source,
					current.models.find((item) => item.id === `custom/${id.slice(7)}/${model}`)));
		const ids = new Set(models.map((model) => model.id));
		Object.assign(current, {
			endpoint: { ...current.endpoint, modelIds }, models, modelsAt: new Date().toISOString(),
			enabledModels: current.enabledModels.filter((model) => ids.has(model)),
		});
		return current;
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
