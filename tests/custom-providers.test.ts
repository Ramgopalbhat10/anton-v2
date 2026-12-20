import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { createModels, normalizeContext } from '@earendil-works/pi-ai';
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy';
import { compatibleInference, normalizeBaseUrl } from '../src/providers/compatible/inference.ts';
import { directoryEntries, modelsDevDirectory } from '../src/providers/models-dev/directory.ts';
import type { Providers } from '../src/providers/index.ts';

const dir = mkdtempSync(path.join(os.tmpdir(), 'anton-compatible-'));
process.env.ANTON_DATA_DIR = dir;
after(() => rmSync(dir, { recursive: true, force: true }));
const { setProviders } = await import('../src/providers/index.ts');
const { customProvider } = await import('../src/flue/custom-models.ts');
const { listModels, loadedModels } = await import('../src/services/models/models.ts');
const { saveCustomProvider, subscriptionsView, enabledPickerModels, disconnect, setSubscriptionModelEnabled, plansSignedIn, refreshSubscriptionModels } = await import('../src/services/models/subscriptions.ts');
const { updateCustom, customRequest } = await import('../src/services/models/custom-providers.ts');
const { NO_MODELS_LISTED } = await import('../src/core/custom-provider.ts');
const { modelRoutes } = await import('../src/routes/models.ts');

const catalog = {
	acme: {
		name: 'Acme', npm: '@ai-sdk/openai-compatible', api: 'https://example.com/v1/', doc: 'javascript:alert(1)',
		models: {
			'org/model': { name: 'Model', tool_call: true, limit: { context: 120000, output: 9000 }, cost: { input: 1, output: 5 }, modalities: { input: ['image', 'text'] } },
			old: { tool_call: true, status: 'deprecated' }, noTools: { tool_call: false }, pictures: { tool_call: true, modalities: { output: ['image'] } },
		},
	},
	other: { name: 'Other', npm: '@ai-sdk/other', models: {} },
};
const input = { name: 'My API', auth: 'bearer', protocol: 'chat', baseUrl: 'http://127.0.0.1:9000/v1', key: 'my-secret', modelIds: ['org/model'] } as const;

test('models.dev discovery is shared, cached, filtered to agent models and never treats native adapters as compatible', async (t) => {
	const stub = t.mock.method(globalThis, 'fetch', async () => Response.json(catalog));
	const source = modelsDevDirectory();
	const [entries] = await Promise.all([source.list(), source.list()]);
	assert.equal(stub.mock.callCount(), 1);
	assert.equal(await source.list(), entries);
	assert.equal(entries[0].compatible, true);
	assert.equal(entries[0].doc, undefined);
	assert.equal(entries[0].baseUrl, 'https://example.com/v1');
	assert.deepEqual(entries[0].models.map((model) => model.id), ['org/model']);
	assert.equal(entries[1].compatible, false);
});

test('invalid, insecure and private bases are rejected before credentials are sent', async () => {
	for (const url of ['ftp://a.com', 'https://user:key@a.com', 'https://a.com/v1?x=1', 'https://a.com/${ACCOUNT}', 'https://a.com/v1/chat/completions/']) {
		assert.throws(() => normalizeBaseUrl(url));
	}
	for (const baseUrl of ['https://127.1', 'https://[::ffff:7f00:1]', 'http://example.com', 'https://169.254.169.254', 'https://localhost']) {
		await assert.rejects(compatibleInference([]).check({ ...input, modelIds: ['test'], baseUrl }), /ANTON_CUSTOM_MODEL_ORIGINS/);
	}
});

const chatDelta = (finish_reason: string | null) => `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: 'OK' }, finish_reason }] })}\n\n`;
const delta = chatDelta('stop');
const done = 'data: [DONE]\n\n';
const responsesDelta = 'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"OK"}\n\n';
const publicInput = { ...input, baseUrl: 'https://example.test/v1', modelIds: ['org/model'] };

test('cross-origin settings writes cannot probe, save or remove a provider', async (t) => {
	const check = t.mock.fn(async () => ({ streamingUsage: true, supportsUsageOption: true }));
	setProviders({ models: { list: async () => [] }, compatible: { check, models: async () => [] } } as unknown as Providers);
	const origin = 'https://anton.example.test';
	const sibling = 'https://preview.example.test';
	const post = (headers: Record<string, string>, host = origin) => modelRoutes.request(`${host}/api/subscriptions/custom`, {
		method: 'POST', headers, body: JSON.stringify(publicInput),
	});
	const json = { 'Content-Type': 'application/json' };
	const blocked: Record<string, string>[] = [
		{ Origin: sibling, 'Content-Type': 'text/plain' },
		{ Origin: sibling, ...json },
		{ Origin: 'null', ...json },
		{ Origin: 'http://anton.example.test', ...json },
		{ Origin: `${origin}:9090`, ...json },
		{ 'Sec-Fetch-Site': 'same-site', ...json },
		{ Origin: sibling, 'Sec-Fetch-Site': 'same-site', 'Content-Type': 'text/plain;charset=UTF-8' },
		{ 'Sec-Fetch-Site': 'cross-site', ...json },
		{ 'Content-Type': 'text/plain' },
	];
	for (const headers of blocked) {
		assert.equal((await post(headers)).status, 403);
	}
	assert.equal(check.mock.callCount(), 0);
	assert.deepEqual(await subscriptionsView(), []);
	const saved = await post({ Origin: origin, ...json });
	assert.equal(saved.status, 200);
	assert.equal(check.mock.callCount(), 1);
	const { id } = await saved.json() as { id: string };
	const remove = `${origin}/api/subscriptions/custom/${id}`;
	assert.equal((await modelRoutes.request(remove, { method: 'DELETE', headers: { Origin: sibling } })).status, 403);
	assert.equal((await subscriptionsView()).length, 1);
	assert.equal((await modelRoutes.request(remove, { method: 'DELETE', headers: { Origin: origin } })).status, 200);
	// Same-origin browsers can reach Anton through a host-rewriting development or TLS proxy.
	const proxied = await post({ Origin: origin, 'Sec-Fetch-Site': 'same-origin', ...json }, 'http://127.0.0.1:43128');
	assert.equal(proxied.status, 200);
	await updateCustom((await proxied.json() as { id: string }).id, 'remove');
	const client = await post(json);
	assert.equal(client.status, 200);
	await updateCustom((await client.json() as { id: string }).id, 'remove');
});

test('an oversized model list is cancelled as it arrives, before the endpoint finishes sending it', async (t) => {
	let sent = 0;
	let cancelled = false;
	const body = new ReadableStream<Uint8Array>({
		pull(controller) {
			if (sent === 12) return controller.close();
			sent++;
			controller.enqueue(new Uint8Array(1024 * 1024).fill(32));
		},
		cancel() { cancelled = true; },
	}, { highWaterMark: 0 });
	t.mock.method(globalThis, 'fetch', async () => new Response(body, { headers: { 'Content-Type': 'application/json' } }));
	await assert.rejects(compatibleInference([]).models(publicInput), /too large/);
	assert.equal(cancelled, true);
	assert.ok(sent < 12, `read ${sent} chunks`);
});

test('chat setup accepts the same finish reasons at EOF and [DONE] as Pi', async (t) => {
	let stream = '';
	const fetchStream = async () => new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } });
	t.mock.method(globalThis, 'fetch', fetchStream);
	const pi = openAICompletionsApi();
	const adapter = compatibleInference([]);
	for (const reason of ['stop', null, 'content_filter', 'network_error', 'unknown', 'end', 'length', 'function_call', 'tool_calls']) {
		for (const terminal of ['', done]) {
			await t.test(`${reason} followed by ${terminal ? '[DONE]' : 'EOF'}`, async () => {
				stream = chatDelta(reason) + terminal;
				const result = await pi.streamSimple({
					api: 'openai-completions', provider: 'custom', id: 'org/model', name: 'Test', baseUrl: publicInput.baseUrl,
					reasoning: false, input: ['text'], contextWindow: 32_768, maxTokens: 4096,
					cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
				}, normalizeContext({ messages: [{ role: 'user', content: 'Reply OK.', timestamp: Date.now() }] }), {
					apiKey: 'test', fetch: fetchStream, maxTokens: 16,
				}).result();
				if (result.stopReason === 'error') await assert.rejects(adapter.check(publicInput), /No compatible stream/);
				else assert.equal((await adapter.check(publicInput)).streamingUsage, false);
			});
		}
	}
});

test('a chat stream can finish successfully without reporting usable token counts', async (t) => {
	let stream = delta + done;
	t.mock.method(globalThis, 'fetch', async () => new Response(stream));
	const adapter = compatibleInference([]);
	assert.deepEqual(await adapter.check(publicInput), { streamingUsage: false, supportsUsageOption: true });
	for (const usage of [{ total_tokens: 5 }, { prompt_tokens: 0, completion_tokens: 0 }, { prompt_tokens: 1, completion_tokens: '2' }]) {
		stream = `${delta}data: ${JSON.stringify({ choices: [], usage })}\n\n${done}`;
		assert.equal((await adapter.check(publicInput)).streamingUsage, false);
	}
});

test('a delta does not make an errored, oversized or interrupted stream a successful probe', async (t) => {
	let stream = '';
	t.mock.method(globalThis, 'fetch', async () => new Response(stream));
	const adapter = compatibleInference([]);
	for (const suffix of ['data: {"error":{"message":"late failure"}}\n\n', 'event: error\ndata: {"message":"late failure"}\n\n' + done, '', ' '.repeat(256_000) + '\n' + done]) {
		stream = (suffix ? delta : chatDelta(null)) + suffix;
		await assert.rejects(adapter.check(publicInput), /No compatible stream/);
	}
});

test('Responses probes wait for the final response and read its usage, not the first text delta', async (t) => {
	let stream = responsesDelta + 'event: response.failed\ndata: {"type":"response.failed","response":{"status":"failed"}}\n\n';
	t.mock.method(globalThis, 'fetch', async () => new Response(stream));
	const check = () => compatibleInference([]).check({ ...publicInput, protocol: 'responses' });
	await assert.rejects(check(), /No compatible stream/);
	stream = responsesDelta + 'data: {"type":"response.completed","response":{"status":"completed"}}\n\n';
	assert.equal((await check()).streamingUsage, false);
	stream = responsesDelta + 'data: {"type":"response.completed","response":{"status":"completed","usage":{"input_tokens":4,"output_tokens":2}}}\n\n';
	assert.equal((await check()).streamingUsage, true);
	stream = responsesDelta + 'data: {"type":"response.incomplete","response":{"status":"incomplete","incomplete_details":{"reason":"max_output_tokens"}}}\n\n';
	assert.equal((await check()).streamingUsage, false);
	stream = stream.replace('max_output_tokens', 'content_filter');
	await assert.rejects(check(), /No compatible stream/);
});

test('the probe reads trailing usage and terminal events across chunk boundaries', async (t) => {
	const chunks = [chatDelta(null), 'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n',
		'data: {"choices":[],"usage":{"prompt_tokens":3,', '"completion_tokens":1}}\r\n\r', '\n'];
	t.mock.method(globalThis, 'fetch', async () => new Response(new ReadableStream({
		start(controller) {
			for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk));
			controller.close();
		},
	})));
	assert.deepEqual(await compatibleInference([]).check(publicInput), { streamingUsage: true, supportsUsageOption: true });
	chunks.push('data: [DO', 'NE]\r\n\r\n');
	assert.deepEqual(await compatibleInference([]).check(publicInput), { streamingUsage: true, supportsUsageOption: true });
});

test('custom connections discover models, stream through Pi with private per-endpoint keys and keep picker toggles', async (t) => {
	const seen: Array<{ url?: string; model: string; auth?: string; key?: string | string[] }> = [];
	let listing = ['text-embedding-3', 'org/model', 'other'];
	let lists = 0;
	const server = createServer(async (req, res) => {
		let body = '';
		for await (const chunk of req) body += chunk;
		if (req.method === 'GET') {
			lists++;
			if (req.headers.authorization === 'Bearer invalid') return res.writeHead(401).end('invalid');
			if (!req.url?.endsWith('/models') || req.url.startsWith('/unlisted')) return res.writeHead(404).end();
			return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ object: 'list', data: listing.map((id) => ({ id, object: 'model' })) }));
		}
		const { model, stream_options } = JSON.parse(body);
		seen.push({ url: req.url, model, auth: req.headers.authorization, key: req.headers['api-key'] });
		if (req.url?.startsWith('/redirect')) return res.writeHead(307, { Location: '/wrong' }).end();
		if (req.url?.startsWith('/legacy') && stream_options) return res.writeHead(400).end();
		if (req.headers.authorization === 'Bearer invalid') return res.writeHead(401).end('invalid');
		res.writeHead(200, { 'Content-Type': 'text/event-stream' });
		if (req.url?.endsWith('/responses')) {
			const response = { id: 'resp_1', status: 'completed', output: [], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } };
			res.end(`event: response.completed\ndata: ${JSON.stringify({ type: 'response.completed', response })}\n\n`);
		} else {
			res.write(`data: ${JSON.stringify({ id: 'id', model, choices: [{ index: 0, delta: { role: 'assistant', content: 'OK' }, finish_reason: 'stop' }] })}\n\n`);
			if (req.url?.startsWith('/late')) return res.end('data: {"error":{"message":"failed"}}\n\n');
			if (!req.url?.startsWith('/silent')) res.write('data: {"choices":[],"usage":{"prompt_tokens":5,"completion_tokens":1,"total_tokens":6}}\n\n');
			res.end(done);
		}
	});
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	t.after(() => { server.close(); server.closeAllConnections(); });
	const address = server.address();
	assert.ok(address && typeof address !== 'string');
	const origin = `http://127.0.0.1:${address.port}`;
	setProviders({ models: { name: 'test', list: async () => [] }, compatible: compatibleInference([origin]), directory: { list: async () => directoryEntries(catalog) } } as unknown as Providers);
	const config = { ...input, baseUrl: `${origin}/v1`, modelIds: [], preset: 'acme' };
	const byId = <T extends { id: string }>(entry: { models: T[] }, model: string) => entry.models.find((item) => item.id.endsWith(`/${model}`))!;
	await assert.rejects(saveCustomProvider({ ...config, baseUrl: `${origin}/redirect` }), /No compatible stream/);
	await assert.rejects(saveCustomProvider({ ...config, key: 'invalid' }), /401/);
	assert.equal((await subscriptionsView()).length, 0);
	const first = await saveCustomProvider(config);
	const second = await saveCustomProvider({ ...config, auth: 'api-key', protocol: 'responses', key: 'second-secret', name: 'Second' });
	assert.doesNotMatch(JSON.stringify(await subscriptionsView()), /secret/);
	assert.deepEqual(await plansSignedIn(), ['My API', 'Second']);
	// Every listed model shows in Settings; only the one that passed the test starts in the picker.
	assert.deepEqual(first.models.map((model) => model.id.split('/').slice(2).join('/')), listing);
	assert.deepEqual(first.models.filter((model) => model.enabled).map((model) => model.id), [byId(first, 'org/model').id]);
	const models = await listModels();
	assert.equal(models.length, 6);
	const known = models.find((model) => model.id === byId(first, 'org/model').id)!;
	assert.equal(known.price.input, 1);
	assert.equal(known.contextLength, 120000);
	assert.equal(known.vision, true);
	assert.equal(models.find((model) => model.id === byId(first, 'other').id)?.unpriced, true);
	assert.notEqual(byId(first, 'org/model').id, byId(second, 'org/model').id);
	const pi = createModels();
	pi.setProvider(customProvider(loadedModels));
	for (const entry of [first, second]) {
		const id = byId(entry, 'org/model').id.slice('custom/'.length);
		const model = pi.getModel('custom', id);
		assert.ok(model);
		const result = await pi.completeSimple(model, { messages: [{ role: 'user', content: 'Hi', timestamp: Date.now() }] });
		assert.equal(result.stopReason, 'stop', result.errorMessage);
		assert.equal(seen.at(-1)?.model, 'org/model');
		assert.equal(seen.at(-1)?.auth, entry === first ? 'Bearer my-secret' : undefined);
		assert.equal(seen.at(-1)?.key, entry === second ? 'second-secret' : undefined);
		assert.equal(seen.at(-1)?.url, entry === first ? '/v1/chat/completions' : '/v1/responses');
	}
	// The invalid key's refused list falls through to one test call, which the 401 stops.
	assert.equal(seen.length, 7);
	await assert.rejects(saveCustomProvider({ ...config, baseUrl: `${origin}/other`, key: '' }, first.id), /API key/);
	// Checking again lists new models switched off, drops vanished ones and sends no paid test.
	await setSubscriptionModelEnabled(first.id, byId(first, 'other').id, true);
	listing = ['org/model', 'other', 'new-model'];
	const before = seen.length;
	const refreshed = await refreshSubscriptionModels(first.id);
	assert.equal(seen.length, before);
	assert.deepEqual(refreshed.models.map((model) => [model.id.split('/').slice(2).join('/'), model.enabled]), [['org/model', true], ['other', true], ['new-model', false]]);
	assert.equal(refreshed.models[0].price?.input, 1);
	listing = ['text-embedding-3', 'org/model', 'other'];
	await refreshSubscriptionModels(first.id);
	await Promise.all(['org/model', 'other'].map((model) => setSubscriptionModelEnabled(first.id, byId(first, model).id, false)));
	assert.deepEqual(await enabledPickerModels(), [byId(second, 'org/model').id]);
	await disconnect(first.id);
	await assert.rejects(customRequest(first.models[0].id.slice(7), 'chat', '{}'), /Reconnect/);
	assert.equal((await listModels()).length, 3);
	await updateCustom(second.id, 'remove');
	assert.equal((await listModels()).length, 0);
	const legacy = await saveCustomProvider({ ...config, name: 'Legacy', baseUrl: `${origin}/legacy`, auth: 'none' });
	await listModels();
	assert.equal(byId(legacy, 'org/model').price?.input, 1);
	const model = pi.getModel('custom', byId(legacy, 'org/model').id.slice(7));
	assert.ok(model);
	const result = await pi.completeSimple(model, { messages: [{ role: 'user', content: 'Hi', timestamp: Date.now() }] });
	assert.equal(result.stopReason, 'stop', result.errorMessage);
	assert.equal(seen.at(-1)?.auth, undefined);
	assert.equal(seen.at(-1)?.key, undefined);
	assert.equal(result.usage.input, 5);
	assert.equal(result.usage.output, 1);
	await assert.rejects(saveCustomProvider({ ...config, name: 'Legacy', baseUrl: `${origin}/late` }, legacy.id), /No compatible stream/);
	assert.equal((await subscriptionsView()).find((entry) => entry.id === legacy.id)?.custom?.baseUrl, `${origin}/legacy`);
	const silent = await saveCustomProvider({ ...config, name: 'Silent', baseUrl: `${origin}/silent` });
	assert.equal(byId(silent, 'org/model').price, undefined);
	assert.equal((await listModels()).find((entry) => entry.id === byId(silent, 'org/model').id)?.unpriced, true);
	// Without a preset the test skips models that cannot chat, such as embeddings listed first.
	const plain = await saveCustomProvider({ ...config, preset: undefined, name: 'Plain' });
	assert.equal(seen.at(-1)?.model, 'org/model');
	assert.deepEqual(plain.models.filter((model) => model.enabled).map((model) => model.id), [byId(plain, 'org/model').id]);
	// An endpoint without a model list and no models.dev preset asks for one ID, then keeps it on later edits.
	const unlisted = { ...config, preset: undefined, name: 'Unlisted', baseUrl: `${origin}/unlisted/v1` };
	await assert.rejects(saveCustomProvider(unlisted), (error: Error) => error.message === NO_MODELS_LISTED);
	const manual = await saveCustomProvider({ ...unlisted, modelIds: ['hand/typed'] });
	assert.deepEqual(manual.models.map((model) => [model.id.split('/').slice(2).join('/'), model.enabled]), [['hand/typed', true]]);
	assert.deepEqual((await saveCustomProvider({ ...unlisted, key: '' }, manual.id)).models.map((model) => model.enabled), [true]);
	assert.equal((await refreshSubscriptionModels(manual.id)).custom?.modelIds[0], 'hand/typed');
	assert.ok(lists > 0);
});

test('setup tests chat models before embeddings, survives a refused list or model, and refresh keeps models when listing fails', async () => {
	const { ProviderRejected } = await import('../src/providers/compatible/inference.ts');
	let listing: () => Promise<string[]> = async () => ['embed-a', 'chat-old', 'chat-new'];
	const tried: string[] = [];
	const check = async ({ modelIds: [model] }: { modelIds: string[] }) => {
		tried.push(model);
		if (model !== 'chat-new') throw new ProviderRejected(403);
		return { streamingUsage: true, supportsUsageOption: true };
	};
	const preset = { id: 'pre', name: 'Pre', compatible: true, baseUrl: 'https://pre.example.test/v1', models: [{ id: 'embed-a', name: 'Embed A' }, { id: 'embed-b', name: 'Embed B' }, { id: 'chat-old', name: 'Old' }] };
	setProviders({ models: { list: async () => [] }, compatible: { check, models: () => listing() }, directory: { list: async () => [preset] } } as unknown as Providers);
	const setup = { ...publicInput, name: 'Probe order', preset: 'pre', baseUrl: preset.baseUrl, modelIds: [] };
	// Chat models go first even when an embedding is a models.dev model, and a 403 for one model tries the next.
	const saved = await saveCustomProvider(setup);
	assert.deepEqual(tried, ['chat-old', 'chat-new']);
	const ids = (entry: { models: Array<{ id: string; enabled: boolean }> }) => entry.models.map((model) => [model.id.split('/').slice(2).join('/'), model.enabled]);
	assert.deepEqual(ids(saved), [['embed-a', false], ['chat-old', false], ['chat-new', true]]);
	// A failed listing on refresh keeps every model and switch instead of swapping in the preset.
	listing = async () => { throw new Error('timeout'); };
	assert.deepEqual(ids(await refreshSubscriptionModels(saved.id)), [['embed-a', false], ['chat-old', false], ['chat-new', true], ['embed-b', false]]);
	// So does an edit of the same endpoint, such as a rename, keeping the saved key.
	const renamed = await saveCustomProvider({ ...setup, name: 'Renamed', key: '' }, saved.id);
	assert.deepEqual(ids(renamed), [['embed-a', false], ['chat-old', false], ['chat-new', true], ['embed-b', false]]);
	// A key that may not list models still connects through the preset; the test call checks the key.
	listing = async () => { throw new ProviderRejected(403); };
	tried.length = 0;
	const refused = await saveCustomProvider({ ...setup, name: 'Refused list', modelIds: ['chat-new'] });
	assert.equal(tried.includes('chat-new'), true);
	assert.equal(refused.models.some((model) => model.id.endsWith('/chat-new') && model.enabled), true);
	await updateCustom(saved.id, 'remove');
	await updateCustom(refused.id, 'remove');
});
