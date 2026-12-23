import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { Hono } from 'hono';
import type { Providers } from '../src/providers/index.ts';

const dir = mkdtempSync(join(tmpdir(), 'anton-settings-origin-'));
process.env.ANTON_DATA_DIR = dir;
after(() => rmSync(dir, { recursive: true, force: true }));
const { setProviders } = await import('../src/providers/index.ts');
const { connectorRoutes } = await import('../src/routes/connectors.ts');
const { miscRoutes } = await import('../src/routes/misc.ts');
const { modelRoutes } = await import('../src/routes/models.ts');
const { notifyRoutes } = await import('../src/routes/notify.ts');
const { pluginRoutes } = await import('../src/routes/plugins.ts');
const { settingsRoutes } = await import('../src/routes/settings.ts');

const app = new Hono();
for (const routes of [miscRoutes, settingsRoutes, modelRoutes, pluginRoutes, notifyRoutes, connectorRoutes]) app.route('/', routes);

test('bodyless API actions work without browser headers, but cross-origin and untyped payloads are rejected', async () => {
	setProviders({ sandbox: { name: 'test', running: async () => new Set() } } as unknown as Providers);
	const post = (init: RequestInit = {}) => app.request('/api/compute/stop-all', { method: 'POST', ...init });
	assert.equal((await post({ headers: { Origin: 'https://preview.example.test' } })).status, 403);
	assert.equal((await post({ body: new TextEncoder().encode('{}') })).status, 403);
	const result = await post();
	assert.equal(result.status, 200);
	assert.deepEqual(await result.json(), { stopped: 0 });
	assert.equal((await post({ headers: { 'Content-Length': '0' }, body: new Uint8Array() })).status, 200);
});

test('mounted settings routers reject cross-origin writes before parsing input', async () => {
	for (const [method, path] of [
		['POST', '/api/subscriptions/chatgpt/login'],
		['PUT', '/api/models/pinned'],
		['PUT', '/api/settings/guardrails'],
		['PUT', '/api/settings/advanced'],
		['POST', '/api/setup/github/test'],
		['PUT', '/api/secrets/shared'],
		['POST', '/api/compute/stop-all'],
		['POST', '/api/storage/cleanup'],
		['PUT', '/api/reviews/rules'],
		['POST', '/api/plugins'],
		['POST', '/api/push/devices'],
		['POST', '/api/connectors/mailboxes/example/connect'],
		['POST', '/api/mcp-servers'],
		['PATCH', '/api/composio/accounts/example'],
	]) {
		const response = await app.request(`https://anton.example.test${path}`, {
			method, headers: { Origin: 'https://preview.example.test', 'Sec-Fetch-Site': 'same-site' },
		});
		assert.equal(response.status, 403, path);
	}
});

test('the settings guard leaves reads and GitHub webhook validation alone', async () => {
	const headers = { Origin: 'https://example.test', 'Sec-Fetch-Site': 'cross-site' };
	const read = await app.request('/api/settings/background-models', { headers });
	assert.equal(read.status, 200);
	const delivery = await app.request('/api/github/webhook', { method: 'POST', headers, body: 'payload={}' });
	assert.ok(delivery.status === 404 || delivery.status === 401);
});
