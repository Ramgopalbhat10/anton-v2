import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import type { Machine } from '../src/core/ports.ts';
import { selkiesDesktopDriver } from '../src/providers/selkies/desktop.ts';

const dummyMachine = { id: 'm1', root: '/workspace' } as Machine;

test('selkiesDesktopDriver talks to Pelorus and Computer Use endpoints with bearer tokens', async (t) => {
	const seen: Array<{ method: string; url: string; auth: string; body?: Record<string, unknown> }> = [];
	const server = createServer((req, res) => {
		let body = '';
		req.on('data', (chunk) => (body += chunk));
		req.on('end', () => {
			seen.push({
				method: req.method ?? '',
				url: req.url ?? '',
				auth: req.headers.authorization ?? '',
				...(body ? { body: JSON.parse(body) } : {}),
			});
			res.setHeader('content-type', 'application/json');
			if (req.url === '/api/pelorus/desktop') {
				res.end(JSON.stringify({ windows: [{ id: 'w1', title: 'Editor', active: true, x: 0, y: 0, width: 1280, height: 800 }] }));
				return;
			}
			if (req.url === '/api/pelorus/window/w1/outline') {
				res.setHeader('content-type', 'text/plain');
				res.end('Window: Editor\n- button "Save" [ref=c1] (100, 50)');
				return;
			}
			if (req.url === '/api/pelorus/window/w1/tree') {
				res.end(
					JSON.stringify({
						role: 'window',
						name: 'Editor',
						children: [{ ref: 'c1', role: 'button', name: 'Save', bounds: { x: 80, y: 35, width: 40, height: 30 } }],
					}),
				);
				return;
			}
			if (req.url === '/api/pelorus/tool') {
				res.end(JSON.stringify({ ok: true }));
				return;
			}
			if (req.url === '/api/computer-use') {
				const parsed = JSON.parse(body || '{}');
				if (parsed.action === 'screenshot') {
					res.end(JSON.stringify({ image: Buffer.from([0xff, 0xd8, 0xff]).toString('base64') }));
				} else {
					res.end(JSON.stringify({ ok: true }));
				}
				return;
			}
			res.statusCode = 404;
			res.end('not found');
		});
	});
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	t.after(() => server.close());
	const { port } = server.address() as { port: number };

	const driver = selkiesDesktopDriver({
		baseUrl: `http://127.0.0.1:${port}`,
		token: 'cu-secret',
		pelorusToken: 'pel-secret',
	});

	assert.equal(driver.name, 'selkies');
	assert.equal(await driver.available(dummyMachine), true);

	const state = await driver.act(
		dummyMachine,
		[
			{ action: 'click', ref: 'c1' },
			{ action: 'click', x: 10, y: 20 },
		],
		{ capture: 'jpeg', inspect: true },
	);

	assert.equal(state.window, 'Editor');
	assert.equal(state.controls.length, 1);
	assert.deepEqual(state.controls[0], { ref: 'c1', role: 'button', name: 'Save', x: 100, y: 50, width: 40, height: 30 });
	assert.match(state.outline, /button "Save"/);
	assert.deepEqual(state.jpeg, new Uint8Array([0xff, 0xd8, 0xff]));
	assert.equal(state.changed, true);

	const refCall = seen.find((s) => s.url === '/api/pelorus/tool');
	assert.equal(refCall?.auth, 'Bearer pel-secret');
	assert.equal(refCall?.body?.tool, 'click');

	const hidCall = seen.find((s) => s.url === '/api/computer-use' && s.body?.action === 'click');
	assert.equal(hidCall?.auth, 'Bearer cu-secret');
	assert.equal(hidCall?.body?.x, 10);
});

test('selkiesDesktopDriver redacts bearer token in errors and respects AbortSignal', async (t) => {
	const server = createServer((_req, res) => {
		res.statusCode = 403;
		res.end('Rejected token super-secret-tok');
	});
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	t.after(() => server.close());
	const { port } = server.address() as { port: number };
	const driver = selkiesDesktopDriver({ baseUrl: `http://127.0.0.1:${port}`, token: 'super-secret-tok' });

	await assert.rejects(driver.screenshot(dummyMachine, 'png'), (err: Error) => {
		assert.ok(!err.message.includes('super-secret-tok'), 'token must be redacted from error message');
		assert.match(err.message, /\[redacted\]/);
		return true;
	});

	const controller = new AbortController();
	controller.abort(new Error('cancelled'));
	await assert.rejects(driver.act(dummyMachine, [{ action: 'look' }], { signal: controller.signal }));
});
