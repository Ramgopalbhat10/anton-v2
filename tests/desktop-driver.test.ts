import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { desktopLayout } from '../src/core/desktop.ts';
import type { Machine } from '../src/core/ports.ts';
import { selkiesDesktopDriver } from '../src/providers/selkies/desktop.ts';

const dummyMachine = { id: 'm1', root: '/workspace' } as Machine;

test('selkiesDesktopDriver speaks exact Selkies 2.3.2 Pelorus and Computer Use wire schemas', async (t) => {
	const seen: Array<{ method: string; url: string; auth: string; body?: Record<string, unknown> }> = [];
	const server = createServer((req, res) => {
		let body = '';
		req.on('data', (chunk) => (body += chunk));
		req.on('end', () => {
			const parsed = body ? (JSON.parse(body) as Record<string, unknown>) : undefined;
			seen.push({
				method: req.method ?? '',
				url: req.url ?? '',
				auth: req.headers.authorization ?? '',
				...(parsed ? { body: parsed } : {}),
			});
			res.setHeader('content-type', 'application/json');
			if (req.url === '/api/pelorus/desktop') {
				res.end(
					JSON.stringify({
						wm: true,
						focus: 1,
						windows: [{ id: 1, title: 'Editor', app_id: 'l3afpad', rect: [0, 0, 1280, 800], focused: true }],
					}),
				);
				return;
			}
			if (req.url === '/api/pelorus/tool') {
				if (parsed?.name === 'look') {
					res.end(
						JSON.stringify({
							text: 'window 1 "Editor"\n  [e1] button "Save"\n  [e2] textbox "Path" focused',
							failed: false,
						}),
					);
					return;
				}
				res.end(JSON.stringify({ text: 'ok', failed: false }));
				return;
			}
			if (req.url === '/api/computer-use') {
				if (parsed?.action === 'screenshot') {
					res.end(JSON.stringify({ data: Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64'), change_counter: 7 }));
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
			{ action: 'click', ref: 'e1' },
			{ action: 'click', x: 10, y: 20 },
			{ action: 'key', keys: 'ctrl+s' },
			{ action: 'scroll', direction: 'down', amount: 3 },
		],
		{ capture: 'png', inspect: true },
	);

	assert.equal(state.window, 'Editor');
	assert.equal(state.controls.length, 2);
	assert.deepEqual(state.controls[0], { ref: 'e1', role: 'button', name: 'Save', x: 0, y: 0, width: 0, height: 0 });
	assert.deepEqual(state.controls[1], { ref: 'e2', role: 'textbox', name: 'Path', x: 0, y: 0, width: 0, height: 0, states: ['focused'] });
	assert.match(state.outline, /\[e1\] button "Save"/);
	assert.deepEqual(state.png, new Uint8Array([0x89, 0x50, 0x4e, 0x47]));
	assert.equal(state.frameHash, '7');
	assert.equal(state.changed, true);

	const refClick = seen.find((s) => s.url === '/api/pelorus/tool' && s.body?.name === 'click');
	assert.equal(refClick?.auth, 'Bearer pel-secret');
	assert.deepEqual(refClick?.body?.arguments, { ref: 'e1', button: 'left', count: 1 });

	const lookCall = seen.find((s) => s.url === '/api/pelorus/tool' && s.body?.name === 'look');
	assert.deepEqual(lookCall?.body?.arguments, { window: 1 });

	const hidClick = seen.find((s) => s.url === '/api/computer-use' && s.body?.action === 'left_click');
	assert.equal(hidClick?.auth, 'Bearer cu-secret');
	assert.deepEqual(hidClick?.body?.coordinate, [10, 20]);

	const hidKey = seen.find((s) => s.url === '/api/computer-use' && s.body?.action === 'key');
	assert.equal(hidKey?.body?.text, 'ctrl+s');

	const hidScroll = seen.find((s) => s.url === '/api/computer-use' && s.body?.action === 'scroll');
	assert.equal(hidScroll?.body?.scroll_direction, 'down');
	assert.equal(hidScroll?.body?.scroll_amount, 3);
});

test('selkiesDesktopDriver auto-discovers sandbox URL and token via socketUrl and clears cache on close', async (t) => {
	const seen: Array<{ url: string; auth: string }> = [];
	const server = createServer((req, res) => {
		let body = '';
		req.on('data', (chunk) => (body += chunk));
		req.on('end', () => {
			seen.push({ url: req.url ?? '', auth: req.headers.authorization ?? '' });
			res.setHeader('content-type', 'application/json');
			if ((req.url ?? '').startsWith('/api/pelorus/desktop')) {
				res.end(JSON.stringify({ wm: true, windows: [] }));
				return;
			}
			if ((req.url ?? '').startsWith('/api/computer-use')) {
				res.end(JSON.stringify({ data: Buffer.from([1, 2, 3]).toString('base64') }));
				return;
			}
			res.statusCode = 404;
			res.end('not found');
		});
	});
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	t.after(() => server.close());
	const { port } = server.address() as { port: number };

	let tokenReads = 0;
	let socketCalls = 0;
	const expectedPort = desktopLayout('/workspace').selkiesPort;
	const machine: Machine = {
		id: 'modal-m1',
		root: '/workspace',
		exec: async () => {
			tokenReads += 1;
			return { stdout: new TextEncoder().encode('cu-auto-secret\n'), stderr: '', exitCode: 0 };
		},
		openPty: async () => {
			throw new Error('unused');
		},
		previewUrl: async () => null,
		socketUrl: async (requestedPort) => {
			assert.equal(requestedPort, expectedPort);
			socketCalls += 1;
			return `ws://127.0.0.1:${port}/?_modal_connect_token=modal-tok`;
		},
	};

	const driver = selkiesDesktopDriver();
	assert.equal(await driver.available(machine), true);
	await driver.screenshot(machine, 'png');
	assert.equal(tokenReads, 1);
	assert.equal(socketCalls, 1);
	assert.ok(seen.some((s) => s.url === '/api/pelorus/desktop?_modal_connect_token=modal-tok'));
	assert.ok(seen.some((s) => s.url === '/api/computer-use?_modal_connect_token=modal-tok' && s.auth === 'Bearer cu-auto-secret'));

	await driver.close?.(machine);
	assert.equal(await driver.available(machine), true);
	assert.equal(tokenReads, 2);
	assert.equal(socketCalls, 2);
});

test('selkiesDesktopDriver redacts bearer and modal connect tokens in errors and respects AbortSignal', async (t) => {
	const server = createServer((_req, res) => {
		res.statusCode = 403;
		res.end('Rejected token super-secret-tok and _modal_connect_token=modal-secret-99');
	});
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	t.after(() => server.close());
	const { port } = server.address() as { port: number };
	const driver = selkiesDesktopDriver({ baseUrl: `http://127.0.0.1:${port}`, token: 'super-secret-tok' });

	await assert.rejects(driver.screenshot(dummyMachine, 'png'), (err: Error) => {
		assert.ok(!err.message.includes('super-secret-tok'), 'token must be redacted from error message');
		assert.ok(!err.message.includes('modal-secret-99'), 'modal connect token must be redacted from error message');
		assert.match(err.message, /\[redacted\]/);
		return true;
	});

	const controller = new AbortController();
	controller.abort(new Error('cancelled'));
	await assert.rejects(driver.act(dummyMachine, [{ action: 'look' }], { signal: controller.signal }));
});
