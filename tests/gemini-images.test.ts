import assert from 'node:assert/strict';
import { test } from 'node:test';

const { combinedImages } = await import('../src/providers/combined-images.ts');
const { geminiImages, isGeminiImageModel, toGeminiImageModelInfo } = await import('../src/providers/gemini/images.ts');

const API = 'https://gemini.test/v1beta';
const realFetch = globalThis.fetch;

test.afterEach(() => {
	globalThis.fetch = realFetch;
});

const listed = (id: string, methods = ['generateContent']) => ({
	name: `models/${id}`,
	displayName: `Gemini ${id}`,
	description: `About ${id}`,
	supportedGenerationMethods: methods,
});

function stubFetch(answer: (request: Request, body?: any) => Response) {
	const seen: Array<{ request: Request; body?: any }> = [];
	globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
		const request = new Request(input, init);
		const body = request.method === 'POST' ? JSON.parse(await request.text()) : undefined;
		seen.push({ request: new Request(request.url, { method: request.method, headers: request.headers }), body });
		return answer(request, body);
	}) as typeof fetch;
	return seen;
}

test('Gemini image models are live-listed with their capabilities', async () => {
	stubFetch(() =>
		Response.json({
			models: [
				listed('gemini-3.1-flash-lite-image'),
				listed('gemini-nano-banana-3'),
				listed('gemini-3-pro-image-preview'),
				listed('nano-banana-pro-preview'),
				listed('gemini-3-pro-image'),
				listed('gemini-2.5-flash-image'),
				listed('gemini-4-neon'),
				listed('gemini-embedding-2', ['embedContent']),
			],
		}),
	);
	const images = geminiImages({ apiUrl: API, apiKey: () => 'key', ttlMs: 60_000 });
	const models = await images.list();
	assert.deepEqual(
		models.map((model) => model.id),
		['google/gemini-3.1-flash-lite-image', 'google/gemini-nano-banana-3', 'google/gemini-3-pro-image'],
	);
	assert.equal(models[0].references, 4);
	assert.equal(models[0].source, 'Gemini API');
	assert.equal(models[0].transparent, false);
	assert.equal(models[1].transparent, true);
	assert.ok(models[0].aspectRatios.includes('1:8'));
	assert.ok(!models[2].aspectRatios.includes('1:8'));
	assert.equal(isGeminiImageModel(listed('gemini-3.1-flash-image')), true);
	assert.equal(isGeminiImageModel(listed('gemini-embedding-2', ['embedContent'])), false);
	assert.equal(toGeminiImageModelInfo(listed('gemini-nano-banana-2.1')).vendor, 'Google');
	assert.equal(toGeminiImageModelInfo(listed('gemini-nano-banana-2.1')).source, 'Gemini API');
});

test('Gemini image list(true) bypasses cache and keeps last-good models across failed refresh', async () => {
	let calls = 0;
	let down = false;
	stubFetch(() => {
		calls++;
		if (down) return new Response('down', { status: 503 });
		return Response.json({ models: [listed('gemini-3.1-flash-lite-image')] });
	});
	const images = geminiImages({ apiUrl: API, apiKey: () => 'key', ttlMs: 60_000 });
	await images.list();
	await images.list();
	assert.equal(calls, 1);
	await images.list(true);
	assert.equal(calls, 2);
	down = true;
	await assert.rejects(images.list(true), /503/);
	assert.deepEqual(
		(await images.list()).map((model) => model.id),
		['google/gemini-3.1-flash-lite-image'],
	);
	assert.equal(calls, 3);
});

test('Gemini image generation sends references and image config, extracts inline data, and prices modalities', async () => {
	const png = Buffer.from([1, 2, 3]).toString('base64');
	const seen = stubFetch(() =>
		Response.json({
			candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: png } }] } }],
			usageMetadata: {
				promptTokenCount: 1000,
				candidatesTokenCount: 1320,
				thoughtsTokenCount: 100,
				candidatesTokensDetails: [
					{ modality: 'IMAGE', tokenCount: 1120 },
					{ modality: 'TEXT', tokenCount: 100 },
				],
			},
		}),
	);
	const images = geminiImages({ apiUrl: API, apiKey: () => 'key', ttlMs: 60_000 });
	assert.equal(images.runs('google/gemini-nano-banana-3'), true);
	const made = await images.generate({
		model: 'google/gemini-nano-banana-3',
		prompt: 'A cutout logo',
		references: [{ bytes: new Uint8Array([9]), mimeType: 'image/png' }],
		aspectRatio: '1:8',
		transparent: true,
	});
	assert.deepEqual([...made.image], [1, 2, 3]);
	assert.equal(made.mimeType, 'image/png');
	assert.equal(made.inputTokens, 1000);
	assert.equal(made.outputTokens, 1420);
	assert.ok(Math.abs(made.cost - (0.0015 + 0.0336 + 0.00225)) < 1e-12);
	assert.equal(seen[0].request.headers.get('x-goog-api-key'), 'key');
	assert.equal(new URL(seen[0].request.url).pathname, '/v1beta/models/gemini-nano-banana-3:generateContent');
	const imagePart = seen[0].body.contents[0].parts[1];
	assert.equal(imagePart.inlineData.mimeType, 'image/png');
	assert.equal(imagePart.inlineData.data, Buffer.from([9]).toString('base64'));
	assert.deepEqual(seen[0].body.generationConfig, {
		responseModalities: ['IMAGE'],
		imageConfig: { aspectRatio: '1:8', background: 'TRANSPARENT', imageOutputOptions: { mimeType: 'image/png' } },
	});
});

test('unsupported transparency and aspect ratios are omitted rather than failing the image', async () => {
	const seen = stubFetch(() =>
		Response.json({
			candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: Buffer.from([1]).toString('base64') } }] } }],
			usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1 },
		}),
	);
	const images = geminiImages({ apiUrl: API, apiKey: () => 'key', ttlMs: 60_000 });
	await images.generate({ model: 'google/gemini-3-pro-image', prompt: 'Tall', references: [], aspectRatio: '1:8', transparent: true });
	assert.deepEqual(seen[0].body.generationConfig, { responseModalities: ['IMAGE'], imageConfig: {} });
});

test('combined image providers merge lists and route generation by model prefix', async () => {
	const calls: string[] = [];
	const one = {
		runs: (model: string) => model.startsWith('one/'),
		list: async () => [{ id: 'one/image', name: 'One', vendor: 'One', description: '', references: 0, aspectRatios: [], transparent: false }],
		generate: async () => {
			calls.push('one');
			return { image: new Uint8Array([1]), mimeType: 'image/png', inputTokens: 1, outputTokens: 1, cost: 1 };
		},
	};
	const two = {
		runs: (model: string) => model.startsWith('two/'),
		list: async () => [{ id: 'two/image', name: 'Two', vendor: 'Two', description: '', references: 0, aspectRatios: [], transparent: false }],
		generate: async () => {
			calls.push('two');
			return { image: new Uint8Array([2]), mimeType: 'image/png', inputTokens: 1, outputTokens: 1, cost: 1 };
		},
	};
	const combined = combinedImages([one, two])!;
	assert.deepEqual((await combined.list()).map((model) => model.id), ['one/image', 'two/image']);
	await combined.generate({ model: 'two/image', prompt: 'x', references: [] });
	assert.deepEqual(calls, ['two']);
	await assert.rejects(combined.generate({ model: 'three/image', prompt: 'x', references: [] }), /not an image model/);
	assert.equal(combinedImages([null, null]), null);

	const empty = { runs: () => false, list: async () => [], generate: one.generate };
	assert.deepEqual(await combinedImages([empty])!.list(), []);

	const failing = { runs: () => false, list: async () => Promise.reject(new Error('down')), generate: one.generate };
	assert.deepEqual((await combinedImages([failing, two])!.list()).map((model) => model.id), ['two/image']);
});
