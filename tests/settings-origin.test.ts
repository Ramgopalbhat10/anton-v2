import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Hono } from 'hono';
import { connectorRoutes } from '../src/routes/connectors.ts';
import { miscRoutes } from '../src/routes/misc.ts';
import { modelRoutes } from '../src/routes/models.ts';
import { notifyRoutes } from '../src/routes/notify.ts';
import { pluginRoutes } from '../src/routes/plugins.ts';
import { settingsRoutes } from '../src/routes/settings.ts';

const app = new Hono();
for (const routes of [miscRoutes, settingsRoutes, modelRoutes, pluginRoutes, notifyRoutes, connectorRoutes]) app.route('/', routes);

test('mounted settings routers reject cross-origin writes before parsing input', async () => {
	for (const [method, path] of [
		['POST', '/api/subscriptions/chatgpt/login'],
		['PUT', '/api/models/pinned'],
		['PUT', '/api/settings/guardrails'],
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
