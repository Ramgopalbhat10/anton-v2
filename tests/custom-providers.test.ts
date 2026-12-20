import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { createModels } from '@earendil-works/pi-ai';
import { compatibleInference, normalizeBaseUrl } from '../src/providers/compatible/inference.ts';
import { directoryEntries, modelsDevDirectory } from '../src/providers/models-dev/directory.ts';
import type { Providers } from '../src/providers/index.ts';

const dir = mkdtempSync(path.join(os.tmpdir(), 'anton-compatible-'));
process.env.ANTON_DATA_DIR = dir;
after(() => rmSync(dir, { recursive: true, force: true }));
const { setProviders } = await import('../src/providers/index.ts');
const { customProvider } = await import('../src/flue/custom-models.ts');
const { listModels, loadedModels } = await import('../src/services/models/models.ts');
const { saveCustomProvider, subscriptionsView, enabledPickerModels, disconnect, setSubscriptionModelEnabled, plansSignedIn } = await import('../src/services/models/subscriptions.ts');
const { updateCustom, customRequest } = await import('../src/services/models/custom-providers.ts');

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

test('custom connections stream through Pi with private per-endpoint keys, model IDs and picker toggles', async (t) => {
	const seen: Array<{ url?: string; model: string; auth?: string; key?: string | string[] }> = [];
	const server = createServer(async (req, res) => {
		let body = '';
		for await (const chunk of req) body += chunk;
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
			res.end(`data: ${JSON.stringify({ id: 'id', model, choices: [{ index: 0, delta: { role: 'assistant', content: 'OK' }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
		}
	});
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	t.after(() => { server.close(); server.closeAllConnections(); });
	const address = server.address();
	assert.ok(address && typeof address !== 'string');
	const origin = `http://127.0.0.1:${address.port}`;
	setProviders({ models: { name: 'test', list: async () => [] }, compatible: compatibleInference([origin]), directory: { list: async () => directoryEntries(catalog) } } as unknown as Providers);
	const config = { ...input, baseUrl: `${origin}/v1`, modelIds: ['org/model', 'other'], preset: 'acme' };
	await assert.rejects(saveCustomProvider({ ...config, baseUrl: `${origin}/redirect` }), /No compatible stream/);
	await assert.rejects(saveCustomProvider({ ...config, key: 'invalid' }), /401/);
	assert.equal((await subscriptionsView()).length, 0);
	const first = await saveCustomProvider(config);
	const second = await saveCustomProvider({ ...config, auth: 'api-key', protocol: 'responses', key: 'second-secret', name: 'Second' });
	assert.doesNotMatch(JSON.stringify(await subscriptionsView()), /secret/);
	assert.deepEqual(await plansSignedIn(), ['My API', 'Second']);
	const models = await listModels();
	assert.equal(models.length, 4);
	assert.equal(models[0].price.input, 1);
	assert.equal(models[0].contextLength, 120000);
	assert.equal(models[0].vision, true);
	assert.equal(models[1].unpriced, true);
	assert.notEqual(first.models[0].id, second.models[0].id);
	const pi = createModels();
	pi.setProvider(customProvider(loadedModels));
	for (const entry of [first, second]) {
		const id = entry.models[0].id.slice('custom/'.length);
		const model = pi.getModel('custom', id);
		assert.ok(model);
		const result = await pi.completeSimple(model, { messages: [{ role: 'user', content: 'Hi', timestamp: Date.now() }] });
		assert.equal(result.stopReason, 'stop', result.errorMessage);
		assert.equal(seen.at(-1)?.model, 'org/model');
		assert.equal(seen.at(-1)?.auth, entry === first ? 'Bearer my-secret' : undefined);
		assert.equal(seen.at(-1)?.key, entry === second ? 'second-secret' : undefined);
		assert.equal(seen.at(-1)?.url, entry === first ? '/v1/chat/completions' : '/v1/responses');
	}
	assert.equal(seen.length, 6);
	await assert.rejects(saveCustomProvider({ ...config, baseUrl: `${origin}/other`, key: '' }, first.id), /API key/);
	await Promise.all(first.models.map((model) => setSubscriptionModelEnabled(first.id, model.id, false)));
	assert.deepEqual(await enabledPickerModels(), second.models.map((model) => model.id));
	await disconnect(first.id);
	await assert.rejects(customRequest(first.models[0].id.slice(7), 'chat', '{}'), /Reconnect/);
	assert.equal((await listModels()).length, 2);
	await updateCustom(second.id, 'remove');
	assert.equal((await listModels()).length, 0);
	const legacy = await saveCustomProvider({ ...config, name: 'Legacy', baseUrl: `${origin}/legacy`, auth: 'none' });
	await listModels();
	assert.equal(legacy.models[0].price, undefined);
	const model = pi.getModel('custom', legacy.models[0].id.slice(7));
	assert.ok(model);
	const result = await pi.completeSimple(model, { messages: [{ role: 'user', content: 'Hi', timestamp: Date.now() }] });
	assert.equal(result.stopReason, 'stop', result.errorMessage);
	assert.equal(seen.at(-1)?.auth, undefined);
	assert.equal(seen.at(-1)?.key, undefined);
});
