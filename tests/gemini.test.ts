import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, beforeEach, test } from 'node:test';

const dir = mkdtempSync(path.join(os.tmpdir(), 'anton-gemini-'));
process.env.ANTON_DATA_DIR = dir;

const { config } = await import('../src/config.ts');
const { createModels } = await import('@earendil-works/pi-ai');
const { geminiAccount } = await import('../src/providers/gemini/account.ts');
const { geminiCatalog, isAgentModel, toModelInfo } = await import('../src/providers/gemini/catalog.ts');
const { geminiKeySlot } = await import('../src/providers/gemini/key.ts');
const { liveGoogleProvider } = await import('../src/flue/google-models.ts');
const { setProviders } = await import('../src/providers/index.ts');
const subscriptions = await import('../src/services/models/subscriptions.ts');

const API = 'https://gemini.test/v1beta';
const realFetch = globalThis.fetch;
const serverKey = config.gemini.apiKey;

after(() => {
	globalThis.fetch = realFetch;
	config.gemini.apiKey = serverKey;
	rmSync(dir, { recursive: true, force: true });
});

beforeEach(async () => {
	globalThis.fetch = realFetch;
	config.gemini.apiKey = '';
	subscriptions.resetSubscriptionsForTests();
	const { appDb } = await import('../src/db/client.ts');
	await (await appDb()).execute("DELETE FROM settings WHERE key LIKE 'subscription%'");
});

const listed = (id: string, methods = ['generateContent'], input = 111_000, output = 222) => ({
	name: `models/${id}`,
	displayName: `Gemini ${id}`,
	description: `About ${id}`,
	inputTokenLimit: input,
	outputTokenLimit: output,
	supportedGenerationMethods: methods,
	thinking: true,
});

function stubFetch(answer: (request: Request) => Response | Promise<Response>) {
	const seen: Request[] = [];
	globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
		const request = new Request(input, init);
		seen.push(request.clone());
		return answer(request.clone());
	}) as typeof fetch;
	return seen;
}

test('Gemini checks a key through GET /models with x-goog-api-key', async () => {
	const seen = stubFetch((request) => (request.headers.get('x-goog-api-key') === 'good-key' ? Response.json({ models: [] }) : new Response('no', { status: 403 })));
	const account = geminiAccount({ apiUrl: API });
	assert.deepEqual(await account.check('good-key'), { email: null });
	await assert.rejects(account.check('bad-key'), /Copy it again from Google AI Studio/);
	assert.equal(seen[0].method, 'GET');
	assert.equal(new URL(seen[0].url).pathname, '/v1beta/models');
});

test('the Gemini catalog follows pages and merges live limits with pi metadata', async () => {
	let page = 0;
	const seen = stubFetch(() => {
		page++;
		return Response.json(
			page === 1
				? { models: [listed('gemini-4-neon'), listed('gemini-robotics-er-2-preview'), listed('gemini-unknown-future'), { ...listed('gemini-4-carbon'), supportedGenerationMethods: ['countTokens'] }], nextPageToken: 'two' }
				: { models: [listed('gemini-4-hydrogen', ['generateContent'], 999_000, 44_000), listed('gemma-4-31b-it')] },
		);
	});
	const catalog = geminiCatalog({ apiUrl: API, ttlMs: 60_000, apiKey: () => 'key-1' });
	const models = await catalog.list();
	assert.deepEqual(models.map((model) => model.id), ['google/gemini-4-neon', 'google/gemini-4-hydrogen', 'google/gemma-4-31b-it']);
	assert.equal(seen.length, 2, 'both pages are read once');
	await catalog.list();
	assert.equal(seen.length, 2, 'the list is cached');

	const neon = models[0];
	assert.deepEqual([neon.contextLength, neon.maxOutput], [111_000, 222], 'live token limits win');
	assert.deepEqual(neon.price, { input: 3, output: 15, cacheRead: 0.15, cacheWrite: 0 }, 'pi keeps the prices');
	assert.deepEqual(neon.reasoning, ['low', 'medium', 'high', 'xhigh']);
	assert.equal(neon.defaultReasoning, 'medium');
	assert.equal(neon.vision, true);
});

test('Gemini model filtering keeps only pi-known direct generateContent chat models', () => {
	assert.equal(isAgentModel(listed('gemini-4-neon')), true);
	assert.equal(isAgentModel(listed('gemma-4-31b-it')), true, 'Gemma chat models use the same generateContent and tool-calling path');
	assert.equal(isAgentModel(listed('gemini-robotics-er-2-preview')), false);
	assert.equal(isAgentModel(listed('gemini-unknown-future')), false);
	assert.equal(isAgentModel(listed('gemini-2.5-flash')), false, 'Google retires it for new keys while still listing it');
	assert.equal(isAgentModel({ ...listed('gemini-4-neon'), supportedGenerationMethods: ['countTokens'] }), false);
	assert.equal(isAgentModel(listed('antigravity-preview-latest')), false);
	assert.equal(isAgentModel(listed('deep-research-preview-04-2026')), false);
});

test("Gemini Helium is offered before pi lists it, at Google's prices and thinking levels, and the provider runs it", () => {
	assert.equal(isAgentModel(listed('gemini-helium')), true);
	const helium = toModelInfo(listed('gemini-helium'));
	assert.deepEqual(helium.price, { input: 1.5, output: 7.5, cacheRead: 0.075, cacheWrite: 0 });
	assert.deepEqual(helium.reasoning, ['minimal', 'low', 'medium', 'high', 'xhigh']);
	const registry = createModels();
	registry.setProvider(liveGoogleProvider(() => [helium], async () => 'key'));
	assert.equal(registry.getModel('google', 'gemini-helium')?.id, 'gemini-helium');
});

test('the direct provider uses the settings key and Gemini 4 thinkingLevel, not a budget', async () => {
	const info = toModelInfo(listed('gemini-4-neon'));
	const provider = liveGoogleProvider(() => [info], async () => 'settings-key');
	const registry = createModels();
	registry.setProvider(provider);
	const model = registry.getModel('google', 'gemini-4-neon');
	assert.ok(model, 'the live catalog model resolves');

	let payload: Record<string, any> | undefined;
	let authorization: string | null = null;
	const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
		const request = new Request(input, init);
		authorization = request.headers.get('x-goog-api-key');
		return new Response('down', { status: 500 });
	}) as typeof globalThis.fetch;
	const result = await registry.completeSimple(
		model,
		{ systemPrompt: 'Be brief.', messages: [{ role: 'user', content: 'Say hi.', timestamp: Date.now() }] },
		{
			reasoning: 'high',
			fetch,
			maxRetries: 0,
			onPayload: (value) => {
				payload = value as Record<string, any>;
			},
		},
	);
	assert.equal(result.stopReason, 'error');
	assert.equal(authorization, 'settings-key');
	const thinking = payload?.config?.thinkingConfig;
	assert.equal(String(thinking?.thinkingLevel).toLowerCase(), 'high');
	assert.equal(thinking?.thinkingBudget, undefined);
});

test('a server GEMINI_API_KEY connects Gemini without a pasted key', async () => {
	config.gemini.apiKey = 'env-key';
	const account = geminiAccount({ apiUrl: API });
	const catalog = geminiCatalog({ apiUrl: API, ttlMs: 60_000, apiKey: geminiKeySlot.get });
	setProviders({
		sandbox: {} as never,
		store: {} as never,
		git: {} as never,
		models: { name: 'openrouter', list: async () => [] },
		gateways: [{ account, models: catalog, key: geminiKeySlot }],
	});
	stubFetch((request) => (request.headers.get('x-goog-api-key') === 'env-key' ? Response.json({ models: [listed('gemini-4-neon')] }) : new Response('no', { status: 403 })));

	const view = await subscriptions.subscriptionsView();
	const gemini = view.find((subscription) => subscription.id === 'gemini');
	assert.equal(gemini?.state, 'connected');
	assert.equal(gemini?.keySource, 'environment');
	assert.equal(gemini?.envVar, 'GEMINI_API_KEY');
	assert.deepEqual(gemini?.models.map((model) => model.id), ['google/gemini-4-neon']);
});

test('connecting a pasted Gemini key lists it in subscriptions and enables picker models', async () => {
	const account = geminiAccount({ apiUrl: API });
	const catalog = geminiCatalog({ apiUrl: API, ttlMs: 60_000, apiKey: geminiKeySlot.get });
	setProviders({
		sandbox: {} as never,
		store: {} as never,
		git: {} as never,
		models: { name: 'openrouter', list: async () => [] },
		gateways: [{ account, models: catalog, key: geminiKeySlot }],
	});
	stubFetch((request) => (request.headers.get('x-goog-api-key') === 'paste-key' ? Response.json({ models: [listed('gemini-4-neon')] }) : new Response('no', { status: 403 })));

	const connected = await subscriptions.connectKey('gemini', 'paste-key');
	assert.equal(connected.state, 'connected');
	assert.equal(connected.keySource, 'settings');
	assert.deepEqual(connected.models.map((model) => model.id), ['google/gemini-4-neon']);

	await subscriptions.setSubscriptionModelEnabled('gemini', 'google/gemini-4-neon', true);
	assert.deepEqual(await subscriptions.enabledPickerModels(), ['google/gemini-4-neon']);
	assert.equal(await subscriptions.gatewayKeyOf('gemini'), 'paste-key');
});
