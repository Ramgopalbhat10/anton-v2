import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

const dir = mkdtempSync(path.join(os.tmpdir(), 'anton-custom-images-'));
process.env.ANTON_DATA_DIR = dir;
after(() => rmSync(dir, { recursive: true, force: true }));

const { isLikelyImageModel } = await import('../src/core/custom-provider.ts');
const { InvalidInputError, statusOf } = await import('../src/core/errors.ts');
const { recentProblems } = await import('../src/core/log.ts');
const { setSetting } = await import('../src/db/settings.ts');
const { compatibleInference, ProviderRejected } = await import('../src/providers/compatible/inference.ts');
const { customImages, hasCustomImageModels, resetCustomImagesForTests } = await import('../src/providers/compatible/images.ts');
const { aspectRatioToOpenAiSize, readBoundedJson } = await import('../src/providers/image-bytes.ts');

const PNG_BYTES = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

test('isLikelyImageModel picks image generators and excludes chat, embedding, audio and video models', () => {
	for (const id of ['gpt-image-2', 'openai/gpt-image-2.5-flare', 'dall-e-3', 'flux-2-pro', 'grok-imagine-image', 'gemini-3.1-flash-image', 'recraft-v3', 'qwen-image']) {
		assert.equal(isLikelyImageModel(id), true, id);
	}
	for (const id of ['gpt-5', 'text-embedding-3-large', 'whisper-1', 'tts-1', 'grok-imagine-video', 'claude-sonnet-5']) {
		assert.equal(isLikelyImageModel(id), false, id);
	}
});

test('customImages lists connected image models, generates, edits with multipart FormData, downloads urls, and honors disconnect/disabled state', async () => {
	const received: Array<{ url: string; contentType: string; auth: string; json?: Record<string, unknown>; formFields?: string[] }> = [];
	const server = createServer(async (request, response) => {
		const url = request.url ?? '';
		const contentType = request.headers['content-type'] ?? '';
		const auth = request.headers.authorization ?? '';
		if (request.method === 'GET' && url === '/asset.png') {
			received.push({ url, contentType, auth });
			response.setHeader('content-type', 'image/png');
			response.end(PNG_BYTES);
			return;
		}
		const chunks: Buffer[] = [];
		for await (const chunk of request) chunks.push(chunk as Buffer);
		const raw = Buffer.concat(chunks);
		if (contentType.startsWith('application/json')) {
			const json = JSON.parse(raw.toString('utf8')) as Record<string, unknown>;
			received.push({ url, contentType, auth, json });
			response.setHeader('content-type', 'application/json');
			if (json.model === 'flux-2-pro') {
				response.end(JSON.stringify({ data: [{ url: `http://127.0.0.1:${port}/asset.png` }], usage: { prompt_tokens: 5, completion_tokens: 10 } }));
			} else {
				response.end(JSON.stringify({ data: [{ b64_json: PNG_BYTES.toString('base64') }], usage: { input_tokens: 8, output_tokens: 12, cost: 0.02 } }));
			}
			return;
		}
		const formText = raw.toString('utf8');
		const formFields = [...formText.matchAll(/name="([^"]+)"/g)].map((match) => match[1]);
		received.push({ url, contentType, auth, formFields });
		response.setHeader('content-type', 'application/json');
		response.end(JSON.stringify({ data: [{ b64_json: PNG_BYTES.toString('base64') }] }));
	});
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	const { port } = server.address() as { port: number };
	const origin = `http://127.0.0.1:${port}`;
	const accountUuid = '11111111-1111-4111-8111-111111111111';
	const account = {
		id: `custom-${accountUuid}`,
		name: 'My Lab',
		endpoint: {
			baseUrl: `${origin}/v1`,
			protocol: 'chat' as const,
			auth: 'bearer' as const,
			modelIds: ['gpt-5', 'gpt-image-2', 'flux-2-pro'],
		},
		key: 'secret-key',
		connectedAt: new Date().toISOString(),
		models: [],
		enabled: true,
	};

	try {
		resetCustomImagesForTests();
		await setSetting('custom-providers', [account]);
		const images = customImages({ inference: compatibleInference([origin]) });
		const listed = await images.list();
		assert.equal(hasCustomImageModels(), true);
		assert.deepEqual(
			listed.map((model) => ({ id: model.id, vendor: model.vendor, source: model.source, transparent: model.transparent, references: model.references, aspectRatios: model.aspectRatios })),
			[
				{ id: `custom/${accountUuid}/gpt-image-2`, vendor: 'My Lab', source: 'My Lab', transparent: true, references: 4, aspectRatios: ['1:1', '3:2', '2:3'] },
				{ id: `custom/${accountUuid}/flux-2-pro`, vendor: 'My Lab', source: 'My Lab', transparent: false, references: 4, aspectRatios: ['1:1', '3:2', '2:3'] },
			],
		);

		const gpt = await images.generate({
			model: `custom/${accountUuid}/gpt-image-2`,
			prompt: 'A badge',
			references: [],
			aspectRatio: '1:1',
			transparent: true,
		});
		assert.deepEqual([...gpt.image], [...PNG_BYTES]);
		assert.equal(gpt.cost, 0.02);
		assert.equal(received[0].url, '/v1/images/generations');
		assert.equal(received[0].auth, 'Bearer secret-key');
		assert.deepEqual(received[0].json, {
			model: 'gpt-image-2',
			prompt: 'A badge',
			n: 1,
			size: '1024x1024',
			background: 'transparent',
			output_format: 'png',
		});

		const flux = await images.generate({
			model: `custom/${accountUuid}/flux-2-pro`,
			prompt: 'A mountain',
			references: [],
			aspectRatio: '3:2',
		});
		assert.deepEqual([...flux.image], [...PNG_BYTES]);
		assert.equal(flux.mimeType, 'image/png');
		assert.equal(received[1].json?.response_format, 'b64_json');
		assert.equal(received[1].json?.size, '1536x1024');
		assert.equal(received[2].url, '/asset.png');
		assert.equal(received[2].auth, '');

		await images.generate({
			model: `custom/${accountUuid}/gpt-image-2`,
			prompt: 'Edit one',
			references: [{ bytes: new Uint8Array([1, 2]), mimeType: 'image/png' }],
		});
		assert.equal(received[3].url, '/v1/images/edits');
		assert.ok(received[3].contentType.startsWith('multipart/form-data'));
		assert.ok(received[3].formFields?.includes('image'));

		await images.generate({
			model: `custom/${accountUuid}/gpt-image-2`,
			prompt: 'Edit two',
			references: [
				{ bytes: new Uint8Array([1, 2]), mimeType: 'image/png' },
				{ bytes: new Uint8Array([3, 4]), mimeType: 'image/jpeg' },
			],
		});
		assert.equal(received[4].formFields?.filter((field) => field === 'image[]').length, 2);

		// SSRF guard rejects untrusted private/HTTP origins on both image generation and URL download.
		const untrusted = compatibleInference([]);
		await assert.rejects(
			untrusted.image!({ ...account.endpoint, name: account.name, key: account.key }, 'images/generations', JSON.stringify({ model: 'gpt-image-2', prompt: 'x' })),
			/ANTON_CUSTOM_MODEL_ORIGINS/,
		);
		await assert.rejects(
			untrusted.fetchImage!({ ...account.endpoint, name: account.name, key: account.key }, `${origin}/asset.png`),
			/public HTTPS|trusted origin/i,
		);

		// Disconnecting removes the model and rejects dispatch even for a previously known model id.
		await setSetting('custom-providers', [{ ...account, connectedAt: null, key: undefined }]);
		assert.deepEqual(await images.list(), []);
		assert.equal(hasCustomImageModels(), false);
		await assert.rejects(images.generate({ model: `custom/${accountUuid}/gpt-image-2`, prompt: 'x', references: [] }), /Reconnect this custom image provider/);
	} finally {
		server.close();
	}
});

test('connectCustom connects an image-only endpoint whose chat/completions returns 404', async () => {
	const { setProviders } = await import('../src/providers/index.ts');
	const { connectCustom } = await import('../src/services/models/custom-providers.ts');
	const server = createServer(async (request, response) => {
		const url = request.url ?? '';
		if (request.method === 'GET' && url === '/v1/models') {
			response.setHeader('content-type', 'application/json');
			response.end(JSON.stringify({ data: [{ id: 'gpt-image-1' }] }));
			return;
		}
		if (request.method === 'POST' && url === '/v1/chat/completions') {
			response.statusCode = 404;
			response.end('Not found');
			return;
		}
		if (request.method === 'POST' && url === '/v1/images/generations') {
			const chunks: Buffer[] = [];
			for await (const chunk of request) chunks.push(chunk as Buffer);
			const json = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
			assert.equal(json.model, 'gpt-image-1');
			assert.equal('response_format' in json, false);
			response.setHeader('content-type', 'application/json');
			response.end(JSON.stringify({ data: [{ b64_json: PNG_BYTES.toString('base64') }] }));
			return;
		}
		response.statusCode = 404;
		response.end();
	});
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	const { port } = server.address() as { port: number };
	const origin = `http://127.0.0.1:${port}`;
	const inference = compatibleInference([origin]);
	const images = customImages({ inference });
	setProviders({
		sandbox: { name: 'none', find: async () => null } as never,
		store: {} as never,
		git: {} as never,
		models: { name: 'x', list: async () => [] },
		compatible: inference,
		images,
	});
	try {
		resetCustomImagesForTests();
		await setSetting('custom-providers', []);
		const account = await connectCustom({
			name: 'Images Only',
			baseUrl: `${origin}/v1`,
			protocol: 'chat',
			auth: 'bearer',
			key: 'img-secret',
			modelIds: [],
		});
		assert.ok(account.connectedAt);
		assert.deepEqual(account.models, []);
		assert.deepEqual(account.enabledModels, []);
		assert.equal(hasCustomImageModels(), true);
		const listed = await images.list();
		assert.deepEqual(
			listed.map((model) => ({ id: model.id, source: model.source })),
			[{ id: `custom/${account.id.slice(7)}/gpt-image-1`, source: 'Images Only' }],
		);
	} finally {
		server.close();
	}
});

test('fetchImage scopes trusted origins to the requesting provider and rejects non-image bytes', async () => {
	const server = createServer((request, response) => {
		response.setHeader('content-type', 'image/png');
		response.end(request.url === '/secret' ? Buffer.from('hello secret') : PNG_BYTES);
	});
	const otherServer = createServer((_request, response) => {
		response.setHeader('content-type', 'image/png');
		response.end(PNG_BYTES);
	});
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	await new Promise<void>((resolve) => otherServer.listen(0, '127.0.0.1', resolve));
	const { port } = server.address() as { port: number };
	const { port: otherPort } = otherServer.address() as { port: number };
	const origin = `http://127.0.0.1:${port}`;
	const otherOrigin = `http://127.0.0.1:${otherPort}`;
	try {
		const inference = compatibleInference([origin, otherOrigin]);
		const publicProvider = { name: 'Public', baseUrl: 'https://public.example/v1', protocol: 'chat' as const, auth: 'bearer' as const, key: 'k', modelIds: ['gpt-image-2'] };
		const privateProvider = { ...publicProvider, name: 'Private', baseUrl: `${origin}/v1` };

		await assert.rejects(inference.fetchImage!(publicProvider, `${origin}/asset.png`), /public HTTPS|trusted origin/i);
		await assert.rejects(inference.fetchImage!(privateProvider, `${otherOrigin}/asset.png`), /public HTTPS|trusted origin/i);
		await assert.rejects(inference.fetchImage!(privateProvider, `${origin}/secret`), /not a valid PNG, JPEG, WebP, or GIF/i);
		const ok = await inference.fetchImage!(privateProvider, `${origin}/asset.png`);
		assert.equal(ok.mimeType, 'image/png');
	} finally {
		server.close();
		otherServer.close();
	}
});

test('custom image responses cancel oversized streams and HTTP errors without buffering', async (t) => {
	const accountUuid = '22222222-2222-4222-8222-222222222222';
	const origin = 'https://custom-stream.example';
	await setSetting('custom-providers', [
		{
			id: `custom-${accountUuid}`,
			name: 'Stream Lab',
			endpoint: { baseUrl: `${origin}/v1`, protocol: 'chat' as const, auth: 'bearer' as const, modelIds: ['flux-2-pro'] },
			key: 'secret-key',
			connectedAt: new Date().toISOString(),
			models: [],
			enabled: true,
		},
	]);
	const images = customImages({ inference: compatibleInference([origin]) });

	let responder: () => Response;
	t.mock.method(globalThis, 'fetch', async () => responder());

	let okSent = 0;
	let okCancelled = false;
	const okStream = new ReadableStream<Uint8Array>({
		pull(controller) {
			if (okSent === 40) return controller.close();
			okSent++;
			controller.enqueue(new Uint8Array(1024 * 1024).fill(97));
		},
		cancel() {
			okCancelled = true;
		},
	}, { highWaterMark: 0 });
	responder = () => new Response(okStream, { status: 200, headers: { 'content-type': 'application/json' } });
	await assert.rejects(images.generate({ model: `custom/${accountUuid}/flux-2-pro`, prompt: 'x', references: [] }), /size limit/i);
	assert.equal(okCancelled, true);
	assert.ok(okSent < 40, `read ${okSent} chunks`);

	let errSent = 0;
	let errCancelled = false;
	const errStream = new ReadableStream<Uint8Array>({
		pull(controller) {
			if (errSent === 10) return controller.close();
			errSent++;
			controller.enqueue(new Uint8Array(1024 * 1024).fill(101));
		},
		cancel() {
			errCancelled = true;
		},
	}, { highWaterMark: 0 });
	responder = () => new Response(errStream, { status: 500, headers: { 'content-type': 'text/plain' } });
	await assert.rejects(
		images.generate({ model: `custom/${accountUuid}/flux-2-pro`, prompt: 'x', references: [] }),
		(error: unknown) => error instanceof ProviderRejected && error.statusCode === 500,
	);
	assert.equal(errCancelled, true);
	assert.equal(errSent, 0);
});

test('readBoundedJson throws a fixed invalid-JSON error without echoing body text or attaching a cause', async () => {
	await assert.rejects(
		readBoundedJson(new Response('dummy-auth-marker'), 1024, 'too large'),
		(error: unknown) =>
			error instanceof InvalidInputError &&
			!error.message.includes('dummy-auth-marker') &&
			error.cause === undefined,
	);
});

test('image probe stops on 401 and keeps raw upstream error bodies out of routes and logs', async (t) => {
	const { Hono } = await import('hono');
	const { setProviders } = await import('../src/providers/index.ts');
	const { modelRoutes } = await import('../src/routes/models.ts');
	const { logProblem } = await import('../src/core/log.ts');

	const secret = 'sk-super-secret-leak';
	let imageCalls = 0;
	let mode: '401' | 'bad-json' = '401';
	const server = createServer((request, response) => {
		const url = request.url ?? '';
		if (request.method === 'GET' && url === '/v1/models') {
			response.setHeader('content-type', 'application/json');
			response.end(JSON.stringify({ data: [{ id: 'gpt-image-1' }, { id: 'flux-2-pro' }] }));
			return;
		}
		if (request.method === 'POST' && url === '/v1/images/generations') {
			imageCalls++;
			if (mode === 'bad-json') {
				response.statusCode = 200;
				response.setHeader('content-type', 'application/json');
				response.end(`bad-json: ${secret}`);
				return;
			}
			response.statusCode = 401;
			response.end(`bad key: ${secret}`);
			return;
		}
		response.statusCode = 404;
		response.end();
	});
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	const { port } = server.address() as { port: number };
	const origin = `http://127.0.0.1:${port}`;
	const inference = compatibleInference([origin]);
	setProviders({
		sandbox: { name: 'none', find: async () => null } as never,
		store: {} as never,
		git: {} as never,
		models: { name: 'x', list: async () => [] },
		compatible: inference,
		images: customImages({ inference }),
	});
	const logs: string[] = [];
	t.mock.method(console, 'error', (...args: unknown[]) => logs.push(args.map(String).join(' ')));
	t.mock.method(console, 'warn', (...args: unknown[]) => logs.push(args.map(String).join(' ')));
	const app = new Hono();
	app.onError((error, c) => {
		const status = statusOf(error);
		logProblem('error', `${c.req.method} ${c.req.path} failed`, error);
		return c.json({ error: error.message }, status as 400);
	});
	app.route('/', modelRoutes);

	try {
		await setSetting('custom-providers', []);
		const res = await app.request('http://anton.test/api/subscriptions/custom', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({
				name: 'Leaky Endpoint',
				baseUrl: `${origin}/v1`,
				protocol: 'chat',
				auth: 'bearer',
				key: 'caller-key',
				modelIds: [],
			}),
		});
		const bodyText = await res.text();
		assert.equal(res.status, 400);
		assert.equal(imageCalls, 1);
		assert.equal(bodyText.includes(secret), false);
		assert.equal(logs.join('\n').includes(secret), false);
		assert.equal(recentProblems().some((entry) => (entry.detail ?? '').includes(secret)), false);

		mode = 'bad-json';
		const malformedRes = await app.request('http://anton.test/api/subscriptions/custom', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({
				name: 'Malformed Endpoint',
				baseUrl: `${origin}/v1`,
				protocol: 'chat',
				auth: 'bearer',
				key: 'caller-key',
				modelIds: [],
			}),
		});
		const malformedBodyText = await malformedRes.text();
		assert.equal(malformedRes.status, 400);
		assert.equal(malformedBodyText.includes(secret), false);
		assert.equal(logs.join('\n').includes(secret), false);
		assert.equal(recentProblems().some((entry) => (entry.detail ?? '').includes(secret)), false);
	} finally {
		server.close();
	}
});

test('connectCustom and refreshCustom classify FLUX-only catalogs as image-only without calling chat/completions', async () => {
	const { setProviders } = await import('../src/providers/index.ts');
	const { connectCustom, refreshCustom } = await import('../src/services/models/custom-providers.ts');
	let chatCalled = false;
	const server = createServer((request, response) => {
		const url = request.url ?? '';
		if (request.method === 'GET' && url === '/v1/models') {
			response.setHeader('content-type', 'application/json');
			response.end(JSON.stringify({ data: [{ id: 'flux-2-pro' }] }));
			return;
		}
		if (request.method === 'POST' && url === '/v1/chat/completions') {
			chatCalled = true;
			response.statusCode = 404;
			response.end('Not found');
			return;
		}
		if (request.method === 'POST' && url === '/v1/images/generations') {
			response.setHeader('content-type', 'application/json');
			response.end(JSON.stringify({ data: [{ b64_json: PNG_BYTES.toString('base64') }] }));
			return;
		}
		response.statusCode = 404;
		response.end();
	});
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	const { port } = server.address() as { port: number };
	const origin = `http://127.0.0.1:${port}`;
	const inference = compatibleInference([origin]);
	const images = customImages({ inference });
	setProviders({
		sandbox: { name: 'none', find: async () => null } as never,
		store: {} as never,
		git: {} as never,
		models: { name: 'x', list: async () => [] },
		compatible: inference,
		images,
	});
	try {
		resetCustomImagesForTests();
		await setSetting('custom-providers', []);
		const account = await connectCustom({
			name: 'Flux Only',
			baseUrl: `${origin}/v1`,
			protocol: 'chat',
			auth: 'bearer',
			key: 'flux-secret',
			modelIds: [],
		});
		assert.equal(chatCalled, false);
		assert.ok(account.connectedAt);
		assert.deepEqual(account.models, []);
		assert.deepEqual((await images.list()).map((model) => model.id), [`custom/${account.id.slice(7)}/flux-2-pro`]);

		const refreshed = await refreshCustom(account.id);
		assert.deepEqual(refreshed.models, []);
		assert.deepEqual((await images.list()).map((model) => model.id), [`custom/${account.id.slice(7)}/flux-2-pro`]);
	} finally {
		server.close();
	}
});

test('aspectRatioToOpenAiSize refuses unsupported ratios and customImages omits size instead of substituting', async (t) => {
	assert.equal(aspectRatioToOpenAiSize('1:1'), '1024x1024');
	assert.equal(aspectRatioToOpenAiSize('3:2'), '1536x1024');
	assert.equal(aspectRatioToOpenAiSize('2:3'), '1024x1536');
	assert.equal(aspectRatioToOpenAiSize('16:9'), undefined);
	assert.equal(aspectRatioToOpenAiSize('21:9'), undefined);
	assert.equal(aspectRatioToOpenAiSize('9:16'), undefined);

	const accountUuid = '33333333-3333-4333-8333-333333333333';
	const origin = 'https://custom-ratio.example';
	await setSetting('custom-providers', [
		{
			id: `custom-${accountUuid}`,
			name: 'Ratio Lab',
			endpoint: { baseUrl: `${origin}/v1`, protocol: 'chat' as const, auth: 'bearer' as const, modelIds: ['gpt-image-2'] },
			key: 'secret-key',
			connectedAt: new Date().toISOString(),
			models: [],
			enabled: true,
		},
	]);
	let sentBody: Record<string, unknown> | undefined;
	t.mock.method(globalThis, 'fetch', async (_input: string | URL | Request, init?: RequestInit) => {
		sentBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
		return Response.json({ data: [{ b64_json: PNG_BYTES.toString('base64') }] });
	});
	const images = customImages({ inference: compatibleInference([origin]) });
	await images.generate({ model: `custom/${accountUuid}/gpt-image-2`, prompt: 'A banner', references: [], aspectRatio: '16:9' });
	assert.equal('size' in (sentBody ?? {}), false);
});
