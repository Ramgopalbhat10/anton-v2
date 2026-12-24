import assert from 'node:assert/strict';
import { test } from 'node:test';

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
	{ id: 'openai/gpt-image-2-batch', type: 'image', modalities: { input: ['text'], output: ['image'] } },
	{ id: 'openai/text-embedding-3-large', type: 'embedding', modalities: { input: ['text'], output: ['text'] } },
	{ id: 'anthropic/claude-sonnet-5', type: 'language', modalities: { input: ['text'], output: ['text'] } },
];

test('Vercel image models include image-only and multimodal output models with source attribution', async () => {
	assert.equal(isVercelImageModel(catalogModels[0]), true);
	assert.equal(isVercelImageModel(catalogModels[2]), true);
	assert.equal(isVercelImageModel(catalogModels[3]), false);
	assert.equal(isVercelImageModel(catalogModels[4]), false);
	assert.equal(isVercelImageModel(catalogModels[5]), false);

	assert.deepEqual(toVercelImageModelInfo(catalogModels[0]), {
		id: 'vercel/openai/gpt-image-2',
		vendor: 'OpenAI',
		source: 'Vercel AI Gateway',
		name: 'GPT Image 2',
		description: 'OpenAI image generator.',
		references: 4,
		aspectRatios: ['1:1', '3:2', '2:3', '4:3', '3:4', '16:9', '9:16', '21:9'],
		transparent: true,
	});
	assert.equal(toVercelImageModelInfo(catalogModels[1]).vendor, 'Black Forest Labs');
	assert.equal(toVercelImageModelInfo(catalogModels[1]).transparent, false);

	let calls = 0;
	stubFetch(() => {
		calls++;
		return Response.json({ data: catalogModels });
	});
	const images = vercelImages({ apiUrl: API, apiKey: () => 'vck_test', ttlMs: 60_000 });
	assert.deepEqual(
		(await images.list()).map((model) => model.id),
		['vercel/openai/gpt-image-2', 'vercel/bfl/flux-2-pro', 'vercel/google/gemini-3.1-flash-image-preview'],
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
		aspectRatio: '16:9',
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
		model: 'vercel/bfl/flux-2-pro',
		prompt: 'A valley',
		references: [],
		aspectRatio: '4:3',
		transparent: true,
	});
	assert.deepEqual(seen[2].body, {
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
	assert.equal(new URL(seen[3].request.url).pathname, '/v1/images/edits');
	assert.deepEqual(seen[3].body, {
		model: 'openai/gpt-image-2',
		prompt: 'Make it watercolor',
		n: 1,
		images: [{ image_url: `data:image/jpeg;base64,${Buffer.from([1, 2, 3]).toString('base64')}` }],
	});

	const chat = await images.generate({
		model: 'vercel/google/gemini-3.1-flash-image-preview',
		prompt: 'Restyle this',
		references: [{ bytes: new Uint8Array([9]), mimeType: 'image/png' }],
	});
	assert.equal(chat.inputTokens, 100);
	assert.equal(chat.outputTokens, 50);
	assert.ok(Math.abs(chat.cost - (100 * 0.000001 + 50 * 0.000004)) < 1e-12);
	assert.equal(new URL(seen[4].request.url).pathname, '/v1/chat/completions');
	assert.deepEqual(seen[4].body?.modalities, ['text', 'image']);
	assert.equal(Array.isArray((seen[4].body?.messages as Array<{ content: unknown }>)[0].content), true);

	const keyless = vercelImages({ apiUrl: API, apiKey: () => null, ttlMs: 60_000 });
	await assert.rejects(keyless.generate({ model: 'vercel/bfl/flux-2-pro', prompt: 'x', references: [] }), /needs a Vercel AI Gateway key/);
});
