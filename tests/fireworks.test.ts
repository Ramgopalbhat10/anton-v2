import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, beforeEach, test } from 'node:test';

const dir = mkdtempSync(path.join(os.tmpdir(), 'anton-fireworks-'));
process.env.ANTON_DATA_DIR = dir;

const { createModels } = await import('@earendil-works/pi-ai');
const { config } = await import('../src/config.ts');
const { liveFireworksProvider } = await import('../src/flue/fireworks-models.ts');
const { fireworksAccount } = await import('../src/providers/fireworks/account.ts');
type FireworksServerlessModel = import('../src/providers/fireworks/catalog.ts').FireworksServerlessModel;

const { fireworksCatalog, toModelInfos } = await import('../src/providers/fireworks/catalog.ts');
const { fireworksKeySlot } = await import('../src/providers/fireworks/key.ts');
const { setProviders } = await import('../src/providers/index.ts');
const subscriptions = await import('../src/services/models/subscriptions.ts');

const API = 'https://fireworks.test';
const INFERENCE = `${API}/inference`;
const realFetch = globalThis.fetch;
const serverKey = config.fireworks.apiKey;

after(() => {
	globalThis.fetch = realFetch;
	config.fireworks.apiKey = serverKey;
	rmSync(dir, { recursive: true, force: true });
});

beforeEach(async () => {
	globalThis.fetch = realFetch;
	config.fireworks.apiKey = '';
	subscriptions.resetSubscriptionsForTests();
	const { appDb } = await import('../src/db/client.ts');
	await (await appDb()).execute("DELETE FROM settings WHERE key LIKE 'subscription%'");
});

const pricing = (input: number, cacheRead: number, output: number) => [
	{ sku: 'LLM input tokens (cached)', amount: String(cacheRead), unit: '1M tokens' },
	{ sku: 'LLM input tokens (uncached)', amount: String(input), unit: '1M tokens' },
	{ sku: 'LLM output tokens', amount: String(output), unit: '1M tokens' },
];

const entry = (id: string, mode = 'standard', extra: Partial<FireworksServerlessModel> = {}): FireworksServerlessModel => ({
	id: `accounts/fireworks/models/${id}`,
	serverless_mode: mode,
	display_name: id,
	description: `About ${id}. More detail.`,
	context_length: 1_048_576,
	created: 1_800_000_000,
	input_modalities: ['text', 'image'],
	output_modalities: ['text'],
	pricing: pricing(1.4, 0.26, 4.4),
	...extra,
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

test('Fireworks checks a key through the coding serverless catalog without spending tokens', async () => {
	const seen = stubFetch((request) => (request.headers.get('authorization') === 'Bearer good-key' ? Response.json({ data: [] }) : new Response('no', { status: 403 })));
	const account = fireworksAccount({ apiUrl: API });
	assert.deepEqual(await account.check('good-key'), { email: null });
	await assert.rejects(account.check('bad-key'), /Nexus Settings › API keys/);
	assert.equal(seen[0].method, 'GET');
	assert.equal(new URL(seen[0].url).pathname, '/v1/serverless/models');
});

test('the Fireworks catalog exposes Nexus Auto, canonical coding models and aliases with the right prices', () => {
	const entries = [
		entry('glm-5p3', 'standard', { aliases: ['accounts/fireworks/routers/glm-latest'] }),
		entry('glm-5p3', 'fast', { usage_identifier: 'accounts/fireworks/routers/glm-5p3-fast', aliases: ['accounts/fireworks/routers/glm-fast-latest'], pricing: pricing(2.1, 0.39, 6.6) }),
		entry('glm-5p3', 'spot', { usage_identifier: 'accounts/fireworks/routers/glm-5p3-spot', pricing: pricing(0.7, 0.13, 2.2) }),
		entry('minimax-m4', 'standard', { pricing: pricing(0.8, 0.05, 3.1) }),
	];
	const models = toModelInfos(entries);
	const ids = models.map((model) => model.id);
	assert.equal(ids[0], 'fireworks/auto');
	assert.ok(ids.includes('fireworks/glm-5p3'));
	assert.ok(ids.includes('fireworks/glm-latest'));
	assert.ok(ids.includes('fireworks/glm-fast-latest'));
	assert.ok(ids.includes('fireworks/minimax-m4'), 'a model newer than pi still lists');
	assert.ok(!ids.includes('fireworks/glm-5p3-fast'), 'mode routers stay out of the picker');
	assert.ok(!ids.includes('fireworks/glm-5p3-spot'));

	const auto = models[0];
	assert.equal(auto.name, 'Nexus Auto');
	assert.equal(auto.defaultReasoning, 'medium');
	assert.deepEqual(auto.price, { input: 1.4, output: 4.4, cacheRead: 0.26, cacheWrite: 0 });

	const glm = models.find((model) => model.id === 'fireworks/glm-5p3');
	assert.deepEqual(glm?.price, { input: 1.4, output: 4.4, cacheRead: 0.26, cacheWrite: 0 });
	assert.deepEqual(glm?.reasoning, ['low', 'high', 'max']);
	const fast = models.find((model) => model.id === 'fireworks/glm-fast-latest');
	assert.deepEqual(fast?.price, { input: 2.1, output: 6.6, cacheRead: 0.39, cacheWrite: 0 }, 'the fast alias keeps the fast row price');
	const future = models.find((model) => model.id === 'fireworks/minimax-m4');
	assert.equal(future?.vendor, 'MiniMax');
	assert.equal(future?.vision, true);
});

test('the catalog lists with the key and caches the result per key', async () => {
	const seen = stubFetch((request) => (request.headers.get('authorization') === 'Bearer key-1' ? Response.json({ data: [entry('glm-5p3')] }) : new Response('no', { status: 401 })));
	const catalog = fireworksCatalog({ apiUrl: API, ttlMs: 60_000, apiKey: () => 'key-1' });
	const models = await catalog.list();
	assert.deepEqual(models.map((model) => model.id), ['fireworks/auto', 'fireworks/glm-5p3']);
	await catalog.list();
	assert.equal(seen.length, 1, 'the second list is cached');
});

test('the live provider uses concise ids, the current key and Fireworks reported cost', async () => {
	const [info] = toModelInfos([entry('glm-5p3')]).filter((model) => model.id === 'fireworks/glm-5p3');
	let key: string | null = 'fw-first';
	const provider = liveFireworksProvider(() => [info], async () => key, INFERENCE);
	const registry = createModels();
	registry.setProvider(provider);
	const model = registry.getModel('fireworks', 'glm-5p3');
	assert.ok(model, 'the live catalog model resolves under fireworks/');
	assert.equal(model.api, 'openai-completions');
	assert.equal(model.baseUrl, `${INFERENCE}/v1`);

	const chunk = (body: object) => `data: ${JSON.stringify(body)}\n\n`;
	const seen = stubFetch((request) => {
		assert.equal(new URL(request.url).pathname, '/inference/v1/chat/completions');
		return new Response(
			[
				chunk({ id: 'c1', object: 'chat.completion.chunk', created: 0, model: 'glm-5p3', choices: [{ index: 0, delta: { role: 'assistant', content: 'Ready.' } }] }),
				chunk({
					id: 'c1',
					object: 'chat.completion.chunk',
					created: 0,
					model: 'glm-5p3',
					choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
					usage: {
						prompt_tokens: 10,
						completion_tokens: 2,
						total_tokens: 12,
						cost: 0.000012,
						cost_details: { uncached_input: 0.00001, cache_read: 0, cache_write: 0, output: 0.000002 },
					},
				}),
				'data: [DONE]\n\n',
			].join(''),
			{ headers: { 'Content-Type': 'text/event-stream' } },
		);
	});
	const context = { systemPrompt: 'Be brief.', messages: [{ role: 'user' as const, content: 'Say ready.', timestamp: 0 }] };
	let payload: Record<string, unknown> | undefined;
	const reply = await registry.completeSimple(model, context, {
		reasoning: 'high',
		maxRetries: 0,
		onPayload: (value) => {
			payload = value as Record<string, unknown>;
		},
	});
	assert.equal(reply.stopReason, 'stop', reply.errorMessage);
	assert.equal(seen[0].headers.get('authorization'), 'Bearer fw-first');
	assert.equal(payload?.model, 'glm-5p3');
	assert.equal(payload?.reasoning_effort, 'high');
	assert.equal(reply.usage.cost.total, 0.000012);
	assert.equal(reply.usage.cost.totalFromProvider, true);
	assert.equal(reply.usage.cost.input, 0.00001);
	assert.equal(reply.usage.cost.output, 0.000002);

	key = 'fw-second';
	await registry.completeSimple(model, context, { maxRetries: 0 });
	assert.equal(seen[1].headers.get('authorization'), 'Bearer fw-second', 'a key pasted later needs no restart');
});

test('a server FIREWORKS_API_KEY connects Fireworks without a pasted key', async () => {
	config.fireworks.apiKey = 'env-key';
	const account = fireworksAccount({ apiUrl: API });
	const catalog = fireworksCatalog({ apiUrl: API, ttlMs: 60_000, apiKey: fireworksKeySlot.get });
	setProviders({
		sandbox: {} as never,
		store: {} as never,
		git: {} as never,
		models: { name: 'openrouter', list: async () => [] },
		gateways: [{ account, models: catalog, key: fireworksKeySlot }],
	});
	stubFetch((request) => (request.headers.get('authorization') === 'Bearer env-key' ? Response.json({ data: [entry('glm-5p3')] }) : new Response('no', { status: 403 })));

	const view = await subscriptions.subscriptionsView();
	const fireworks = view.find((subscription) => subscription.id === 'fireworks');
	assert.equal(fireworks?.state, 'connected');
	assert.equal(fireworks?.keySource, 'environment');
	assert.equal(fireworks?.envVar, 'FIREWORKS_API_KEY');
	assert.deepEqual(fireworks?.models.map((model) => model.id), ['fireworks/auto', 'fireworks/glm-5p3']);
});
