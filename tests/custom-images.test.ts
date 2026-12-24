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
const { setSetting } = await import('../src/db/settings.ts');
const { compatibleInference } = await import('../src/providers/compatible/inference.ts');
const { customImages, hasCustomImageModels, resetCustomImagesForTests } = await import('../src/providers/compatible/images.ts');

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
			listed.map((model) => ({ id: model.id, vendor: model.vendor, source: model.source, transparent: model.transparent, references: model.references })),
			[
				{ id: `custom/${accountUuid}/gpt-image-2`, vendor: 'My Lab', source: 'My Lab', transparent: true, references: 4 },
				{ id: `custom/${accountUuid}/flux-2-pro`, vendor: 'My Lab', source: 'My Lab', transparent: false, references: 4 },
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
			aspectRatio: '16:9',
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
			/ANTON_CUSTOM_MODEL_ORIGINS/,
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
