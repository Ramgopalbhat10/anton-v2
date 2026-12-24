import assert from 'node:assert/strict';
import { test } from 'node:test';

const { InvalidInputError } = await import('../src/core/errors.ts');
const { aspectRatioToOpenAiSize, readBoundedJson } = await import('../src/providers/image-bytes.ts');
const { isVercelImageModel, toVercelImageModelInfo, vercelImages } = await import('../src/providers/vercel/images.ts');

const API = 'https://vercel.test';
const realFetch = globalThis.fetch;

test.afterEach(() => {
	globalThis.fetch = realFetch;
});

function stubFetch(answer: (request: Request, body?: Record<string, unknown>) => Response) {
	const seen: Array<{ request: Request; body?: Record<string, unknown> }> = [];
	globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
		const request = new Request(input, init);
		const body = request.method === 'POST' ? (JSON.parse(await request.text()) as Record<string, unknown>) : undefined;
		seen.push({ request: new Request(request.url, { method: request.method, headers: request.headers }), body });
		return answer(request, body);
	}) as typeof fetch;
	return seen;
}

const catalogModels = [
	{
		id: 'openai/gpt-image-2',
		name: 'GPT Image 2',
		owned_by: 'openai',
		type: 'image',
		description: 'OpenAI image generator. Second sentence.',
		modalities: { input: ['text', 'image'], output: ['image'] },
		pricing: { image: '0.04' },
	},
	{
		id: 'bfl/flux-2-pro',
		name: 'FLUX.2 Pro',
		owned_by: 'bfl',
		type: 'image',
		description: 'Flux model.',
		modalities: { input: ['text'], output: ['image'] },
		pricing: { image: '0.05' },
	},
	{
		id: 'google/gemini-3.1-flash-image-preview',
		name: 'Gemini 3.1 Flash Image',
		owned_by: 'google',
		type: 'language',
		modalities: { input: ['text', 'image'], output: ['text', 'image'] },
		pricing: { input: '0.000001', output: '0.000004' },
	},
	{
		id: 'acme/vision-gen',
		name: 'Acme Vision Gen',
		owned_by: 'acme',
		type: 'language',
		modalities: { input: ['text'], output: ['text', 'image'] },
		pricing: { input: '0.000001', output: '0.000004' },
	},
	{ id: 'openai/gpt-image-2-batch', type: 'image', modalities: { input: ['text'], output: ['image'] } },
	{ id: 'openai/text-embedding-3-large', type: 'embedding', modalities: { input: ['text'], output: ['text'] } },
	{ id: 'anthropic/claude-sonnet-5', type: 'language', modalities: { input: ['text'], output: ['text'] } },
];

test('Vercel image models include image-only and multimodal output models with source attribution', async () => {
	assert.equal(isVercelImageModel(catalogModels[0]), true);
	assert.equal(isVercelImageModel(catalogModels[2]), true);
	assert.equal(isVercelImageModel(catalogModels[4]), false);
	assert.equal(isVercelImageModel(catalogModels[5]), false);
	assert.equal(isVercelImageModel(catalogModels[6]), false);

	assert.deepEqual(toVercelImageModelInfo(catalogModels[0]), {
		id: 'vercel/openai/gpt-image-2',
		vendor: 'OpenAI',
		source: 'Vercel AI Gateway',
		name: 'GPT Image 2',
		description: 'OpenAI image generator.',
		references: 4,
		aspectRatios: ['1:1', '3:2', '2:3'],
		transparent: true,
	});
	assert.equal(toVercelImageModelInfo(catalogModels[1]).vendor, 'Black Forest Labs');
	assert.equal(toVercelImageModelInfo(catalogModels[1]).transparent, false);
	assert.deepEqual(toVercelImageModelInfo(catalogModels[1]).aspectRatios, ['1:1', '3:2', '2:3', '4:3', '3:4', '16:9', '9:16', '21:9']);
	assert.deepEqual(toVercelImageModelInfo(catalogModels[2]).aspectRatios, ['1:1', '3:2', '2:3', '4:3', '3:4', '16:9', '9:16', '21:9']);
	assert.deepEqual(toVercelImageModelInfo(catalogModels[3]).aspectRatios, []);

	let calls = 0;
	stubFetch(() => {
		calls++;
		return Response.json({ data: catalogModels });
	});
	const images = vercelImages({ apiUrl: API, apiKey: () => 'vck_test', ttlMs: 60_000 });
	assert.deepEqual(
		(await images.list()).map((model) => model.id),
		['vercel/openai/gpt-image-2', 'vercel/bfl/flux-2-pro', 'vercel/google/gemini-3.1-flash-image-preview', 'vercel/acme/vision-gen'],
	);
	await images.list();
	assert.equal(calls, 1);
	await images.list(true);
	assert.equal(calls, 2);
});

test('Vercel generates GPT Image, non-GPT image, edits, and multimodal chat images', async () => {
	const pngBytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
	const pngB64 = pngBytes.toString('base64');
	const seen = stubFetch((request) => {
		const pathname = new URL(request.url).pathname;
		if (pathname === '/v1/models') return Response.json({ data: catalogModels });
		if (pathname === '/v1/images/generations') {
			return Response.json({ data: [{ b64_json: pngB64 }], usage: { input_tokens: 10, output_tokens: 20 } });
		}
		if (pathname === '/v1/images/edits') {
			return Response.json({ data: [{ b64_json: pngB64 }], usage: { cost: 0.07 } });
		}
		return Response.json({
			choices: [
				{
					message: {
						content: 'Here it is.',
						images: [{ type: 'image_url', image_url: { url: `data:image/png;base64,${pngB64}` } }],
					},
				},
			],
			usage: { prompt_tokens: 100, completion_tokens: 50 },
		});
	});

	const images = vercelImages({ apiUrl: API, apiKey: () => 'vck_test', ttlMs: 60_000 });
	const gpt = await images.generate({
		model: 'vercel/openai/gpt-image-2',
		prompt: 'A rocket icon',
		references: [],
		aspectRatio: '3:2',
		transparent: true,
	});
	assert.deepEqual([...gpt.image], [...pngBytes]);
	assert.equal(gpt.mimeType, 'image/png');
	assert.equal(gpt.cost, 0.04);
	assert.equal(seen[1].request.headers.get('authorization'), 'Bearer vck_test');
	assert.equal(new URL(seen[1].request.url).pathname, '/v1/images/generations');
	assert.deepEqual(seen[1].body, {
		model: 'openai/gpt-image-2',
		prompt: 'A rocket icon',
		n: 1,
		size: '1536x1024',
		background: 'transparent',
		output_format: 'png',
	});

	await images.generate({
		model: 'vercel/openai/gpt-image-2',
		prompt: 'A wide banner',
		references: [],
		aspectRatio: '16:9',
	});
	assert.equal('size' in (seen[2].body ?? {}), false);

	await images.generate({
		model: 'vercel/bfl/flux-2-pro',
		prompt: 'A valley',
		references: [],
		aspectRatio: '4:3',
		transparent: true,
	});
	assert.deepEqual(seen[3].body, {
		model: 'bfl/flux-2-pro',
		prompt: 'A valley',
		n: 1,
		response_format: 'b64_json',
		aspect_ratio: '4:3',
	});

	const edited = await images.generate({
		model: 'vercel/openai/gpt-image-2',
		prompt: 'Make it watercolor',
		references: [{ bytes: new Uint8Array([1, 2, 3]), mimeType: 'image/jpeg' }],
	});
	assert.equal(edited.cost, 0.07);
	assert.equal(new URL(seen[4].request.url).pathname, '/v1/images/edits');
	assert.deepEqual(seen[4].body, {
		model: 'openai/gpt-image-2',
		prompt: 'Make it watercolor',
		n: 1,
		images: [{ image_url: `data:image/jpeg;base64,${Buffer.from([1, 2, 3]).toString('base64')}` }],
	});

	const chat = await images.generate({
		model: 'vercel/google/gemini-3.1-flash-image-preview',
		prompt: 'Restyle this',
		references: [{ bytes: new Uint8Array([9]), mimeType: 'image/png' }],
		aspectRatio: '16:9',
	});
	assert.equal(chat.inputTokens, 100);
	assert.equal(chat.outputTokens, 50);
	assert.ok(Math.abs(chat.cost - (100 * 0.000001 + 50 * 0.000004)) < 1e-12);
	assert.equal(new URL(seen[5].request.url).pathname, '/v1/chat/completions');
	assert.deepEqual(seen[5].body?.modalities, ['text', 'image']);
	assert.deepEqual(seen[5].body?.providerOptions, { google: { imageConfig: { aspectRatio: '16:9' } } });
	assert.equal(Array.isArray((seen[5].body?.messages as Array<{ content: unknown }>)[0].content), true);

	const keyless = vercelImages({ apiUrl: API, apiKey: () => null, ttlMs: 60_000 });
	await assert.rejects(keyless.generate({ model: 'vercel/bfl/flux-2-pro', prompt: 'x', references: [] }), /needs a Vercel AI Gateway key/);
});

test('Vercel preserves last-good model metadata across failed refresh and refuses to guess endpoint without metadata', async () => {
	const pngB64 = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).toString('base64');
	let catalogDown = false;
	let catalogCalls = 0;
	const seen = stubFetch((request) => {
		const pathname = new URL(request.url).pathname;
		if (pathname === '/v1/models') {
			catalogCalls++;
			return catalogDown ? new Response('down', { status: 503 }) : Response.json({ data: catalogModels });
		}
		return Response.json({
			choices: [{ message: { images: [{ type: 'image_url', image_url: { url: `data:image/png;base64,${pngB64}` } }] } }],
		});
	});
	const images = vercelImages({ apiUrl: API, apiKey: () => 'vck_test', ttlMs: 60_000 });
	await images.list();
	assert.equal(catalogCalls, 1);
	catalogDown = true;
	await assert.rejects(images.list(true), /503/);
	assert.equal(catalogCalls, 2);
	const cachedAfterFailure = await images.list();
	assert.equal(cachedAfterFailure.length, 4);
	assert.ok(cachedAfterFailure.some((model) => model.id === 'vercel/google/gemini-3.1-flash-image-preview'));
	assert.equal(catalogCalls, 2);
	await images.generate({ model: 'vercel/google/gemini-3.1-flash-image-preview', prompt: 'A cat', references: [] });
	assert.equal(new URL(seen.at(-1)!.request.url).pathname, '/v1/chat/completions');

	const cold = vercelImages({ apiUrl: API, apiKey: () => 'vck_test', ttlMs: 60_000 });
	const before = seen.length;
	await assert.rejects(cold.generate({ model: 'vercel/google/gemini-3.1-flash-image-preview', prompt: 'A cat', references: [] }), /metadata/i);
	assert.deepEqual(
		seen.slice(before).map((entry) => new URL(entry.request.url).pathname),
		['/v1/models'],
	);
});

test('Vercel cancels oversized inline JSON and HTTP error streams and rejects non-image URL downloads', async () => {
	let mode: 'ok-big' | 'err-big' | 'bad-url' = 'ok-big';
	let okSent = 0;
	let okCancelled = false;
	let errSent = 0;
	let errCancelled = false;
	globalThis.fetch = (async (input: string | URL | Request) => {
		const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);
		if (url.pathname === '/v1/models') return Response.json({ data: catalogModels });
		if (url.hostname === 'images.example') return new Response('not-an-image', { status: 200, headers: { 'content-type': 'image/png' } });
		if (mode === 'bad-url') return Response.json({ data: [{ url: 'https://images.example/file.png' }] });
		if (mode === 'ok-big') {
			return new Response(
				new ReadableStream<Uint8Array>({
					pull(controller) {
						if (okSent === 40) return controller.close();
						okSent++;
						controller.enqueue(new Uint8Array(1024 * 1024).fill(97));
					},
					cancel() {
						okCancelled = true;
					},
				}, { highWaterMark: 0 }),
				{ status: 200, headers: { 'content-type': 'application/json' } },
			);
		}
		return new Response(
			new ReadableStream<Uint8Array>({
				pull(controller) {
					if (errSent === 10) return controller.close();
					errSent++;
					controller.enqueue(new Uint8Array(1024 * 1024).fill(101));
				},
				cancel() {
					errCancelled = true;
				},
			}, { highWaterMark: 0 }),
			{ status: 500, headers: { 'content-type': 'text/plain' } },
		);
	}) as typeof fetch;

	const images = vercelImages({ apiUrl: API, apiKey: () => 'vck_test', ttlMs: 60_000 });
	await assert.rejects(images.generate({ model: 'vercel/bfl/flux-2-pro', prompt: 'x', references: [] }), /size limit/i);
	assert.equal(okCancelled, true);
	assert.ok(okSent < 40, `read ${okSent} chunks`);

	mode = 'err-big';
	await assert.rejects(images.generate({ model: 'vercel/bfl/flux-2-pro', prompt: 'x', references: [] }), (error: unknown) => error instanceof Error && error.message.includes('500') && error.message.length < 400);
	assert.equal(errCancelled, true);
	assert.ok(errSent < 10, `read ${errSent} error chunks`);

	mode = 'bad-url';
	await assert.rejects(images.generate({ model: 'vercel/bfl/flux-2-pro', prompt: 'x', references: [] }), /not a valid PNG, JPEG, WebP, or GIF/i);
});

test('readBoundedJson throws a fixed invalid-JSON error and aspectRatioToOpenAiSize maps only exact OpenAI sizes', async () => {
	await assert.rejects(
		readBoundedJson(new Response('dummy-auth-marker'), 1024, 'too large'),
		(error: unknown) =>
			error instanceof InvalidInputError &&
			!error.message.includes('dummy-auth-marker') &&
			error.cause === undefined,
	);
	assert.equal(aspectRatioToOpenAiSize('1:1'), '1024x1024');
	assert.equal(aspectRatioToOpenAiSize('3:2'), '1536x1024');
	assert.equal(aspectRatioToOpenAiSize('2:3'), '1024x1536');
	assert.equal(aspectRatioToOpenAiSize('16:9'), undefined);
	assert.equal(aspectRatioToOpenAiSize('21:9'), undefined);
	assert.equal(aspectRatioToOpenAiSize('9:16'), undefined);
});
