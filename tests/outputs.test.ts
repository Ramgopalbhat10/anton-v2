import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

const dir = mkdtempSync(path.join(os.tmpdir(), 'anton-outputs-'));
process.env.ANTON_DATA_DIR = dir;
after(() => rmSync(dir, { recursive: true, force: true }));

const { outputLinkPath, outputLinksIn } = await import('../src/core/outputs.ts');

test('a link into the outputs folder names the Library file, however the agent wrote the path', () => {
	assert.equal(outputLinkPath('../outputs/stream-architecture.png'), 'stream-architecture.png');
	assert.equal(outputLinkPath('outputs/screenshots/home 1.png'), 'screenshots/home 1.png');
	assert.equal(outputLinkPath('/workspace/outputs/reports/q3%20summary.md'), 'reports/q3 summary.md');
	assert.equal(outputLinkPath('./outputs/data.csv?raw=1#top'), 'data.csv');
});

test('anything else is left as written: other sites, anchors, the repo, and paths that climb out', () => {
	for (const href of ['https://example.com/outputs/x.png', '//cdn.example.com/outputs/x.png', '#thread-abc', 'src/app.ts', '../outputs/', '../outputs/../secret', 'mailto:me@example.com', '']) {
		assert.equal(outputLinkPath(href), null, href);
	}
});

test('a reply\'s links and images into the outputs folder, in order and each once', () => {
	const text = 'Made [the SVG](../outputs/a.svg) and ![preview](../outputs/a.png "PNG"), see [docs](https://x.dev) and [again](../outputs/a.svg).';
	assert.deepEqual(outputLinksIn(text), ['a.svg', 'a.png']);
});

test('truncateUtf8Prefix trims cleanly without splitting multi-byte UTF-8 characters', async () => {
	const { truncateUtf8Prefix } = await import('../src/routes/sessions.ts');
	const enc = new TextEncoder();
	const dec = new TextDecoder('utf-8', { fatal: true });

	const twoByte = enc.encode('aé'); // 1 + 2 = 3 bytes
	assert.equal(dec.decode(truncateUtf8Prefix(twoByte, 0)), '');
	assert.equal(dec.decode(truncateUtf8Prefix(twoByte, 1)), 'a');
	assert.equal(dec.decode(truncateUtf8Prefix(twoByte, 2)), 'a');
	assert.equal(dec.decode(truncateUtf8Prefix(twoByte, 3)), 'aé');

	const threeByte = enc.encode('a€b'); // 1 + 3 + 1 = 5 bytes
	assert.equal(dec.decode(truncateUtf8Prefix(threeByte, 2)), 'a');
	assert.equal(dec.decode(truncateUtf8Prefix(threeByte, 3)), 'a');
	assert.equal(dec.decode(truncateUtf8Prefix(threeByte, 4)), 'a€');
	assert.equal(dec.decode(truncateUtf8Prefix(threeByte, 10)), 'a€b');

	const fourByte = enc.encode('a🚀z'); // 1 + 4 + 1 = 6 bytes
	assert.equal(dec.decode(truncateUtf8Prefix(fourByte, 1)), 'a');
	assert.equal(dec.decode(truncateUtf8Prefix(fourByte, 2)), 'a');
	assert.equal(dec.decode(truncateUtf8Prefix(fourByte, 3)), 'a');
	assert.equal(dec.decode(truncateUtf8Prefix(fourByte, 4)), 'a');
	assert.equal(dec.decode(truncateUtf8Prefix(fourByte, 5)), 'a🚀');
	assert.equal(dec.decode(truncateUtf8Prefix(fourByte, 6)), 'a🚀z');
});

test('bytes() sets ETag and returns 304 on matching If-None-Match while preserving SVG CSP and video passthrough', async () => {
	const { Hono } = await import('hono');
	const { bytes } = await import('../src/routes/shared.ts');
	const app = new Hono();
	const png = new Uint8Array([137, 80, 78, 71, 1, 2, 3]);
	const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><rect width="1" height="1"/></svg>');
	const mp4 = new Uint8Array([0, 1, 2, 3, 4, 5]);
	app.get('/img.png', (c) => bytes(c, png, 'image/png'));
	app.get('/icon.svg', (c) => bytes(c, svg, 'image/svg+xml'));
	app.get('/clip.mp4', (c) => bytes(c, mp4, 'video/mp4'));
	app.get('/missing', (c) => bytes(c, null, 'text/plain'));

	assert.equal((await app.request('/missing')).status, 404);

	const firstPng = await app.request('/img.png');
	assert.equal(firstPng.status, 200);
	const etag = firstPng.headers.get('ETag');
	assert.ok(etag && /^"[A-Za-z0-9_-]{27}"$/.test(etag), `unexpected ETag: ${etag}`);
	assert.equal(firstPng.headers.get('Cache-Control'), 'private, no-cache');
	assert.equal(firstPng.headers.get('X-Content-Type-Options'), 'nosniff');
	assert.equal(firstPng.headers.get('Content-Security-Policy'), null);
	assert.deepEqual(new Uint8Array(await firstPng.arrayBuffer()), png);

	for (const header of [etag, `W/${etag}`, `"other", ${etag}`, '*']) {
		const cached = await app.request('/img.png', { headers: { 'If-None-Match': header } });
		assert.equal(cached.status, 304);
		assert.equal(cached.headers.get('ETag'), etag);
		assert.equal(cached.headers.get('Cache-Control'), 'private, no-cache');
		assert.equal((await cached.arrayBuffer()).byteLength, 0);
	}

	const stale = await app.request('/img.png', { headers: { 'If-None-Match': '"different"' } });
	assert.equal(stale.status, 200);
	assert.deepEqual(new Uint8Array(await stale.arrayBuffer()), png);

	const svgRes = await app.request('/icon.svg');
	assert.equal(svgRes.status, 200);
	const svgEtag = svgRes.headers.get('ETag')!;
	assert.ok(svgRes.headers.get('Content-Security-Policy'));
	const svg304 = await app.request('/icon.svg', { headers: { 'If-None-Match': svgEtag } });
	assert.equal(svg304.status, 304);
	assert.ok(svg304.headers.get('Content-Security-Policy'));

	const videoRange = await app.request('/clip.mp4', { headers: { range: 'bytes=1-3' } });
	assert.equal(videoRange.status, 206);
	assert.equal(videoRange.headers.get('Content-Type'), 'video/mp4');
	assert.deepEqual(new Uint8Array(await videoRange.arrayBuffer()), mp4.subarray(1, 4));
});

test('GET /api/sessions/:id/output honors maxBytes and ETag and GET /api/sessions/:id/changes/summary returns summary JSON', async () => {
	const { Hono } = await import('hono');
	const { statusOf } = await import('../src/core/errors.ts');
	const { sessionRoutes } = await import('../src/routes/sessions.ts');
	const { site } = await import('../src/core/site.ts');
	const { setProviders } = await import('../src/providers/index.ts');
	const { diskStore } = await import('../src/providers/disk/store.ts');
	const { upsertProject } = await import('../src/db/projects.ts');
	const { insertSession } = await import('../src/db/sessions.ts');
	const { saveOutput } = await import('../src/services/git/checkpoints.ts');

	setProviders({
		sandbox: { name: 'none', find: async () => null } as never,
		store: diskStore(path.join(dir, 'objects')),
		git: {} as never,
		models: { name: 'x', list: async () => [] },
	});
	const project = await upsertProject('acme/demo', 'main');
	await insertSession({
		id: 'ro_route',
		projectId: project.id,
		title: 'Route test',
		model: 'x',
		reasoning: null,
		branch: 'anton/ro',
		baseBranch: 'main',
		baseSha: 'abc',
		planMode: false,
	});
	const wrapped = new Hono();
	wrapped.onError((error, c) => c.json({ error: error.message }, statusOf(error) as 400));
	wrapped.route('/', sessionRoutes);
	const app = site(wrapped.fetch, dir);

	const content = `a🚀${'x'.repeat(200)}`;
	await saveOutput('ro_route', 'reports/long.md', new TextEncoder().encode(content), 'text/markdown');

	const preview = await app.request('/api/sessions/ro_route/output?path=reports%2Flong.md&maxBytes=4');
	assert.equal(preview.status, 200);
	assert.equal(await preview.text(), 'a');
	const previewEtag = preview.headers.get('ETag')!;
	assert.ok(previewEtag);
	const preview304 = await app.request('/api/sessions/ro_route/output?path=reports%2Flong.md&maxBytes=4', {
		headers: { 'If-None-Match': previewEtag },
	});
	assert.equal(preview304.status, 304);

	const full = await app.request('/api/sessions/ro_route/output?path=reports%2Flong.md');
	assert.equal(full.status, 200);
	assert.equal(await full.text(), content);
	assert.notEqual(full.headers.get('ETag'), previewEtag);

	const summaryRes = await app.request('/api/sessions/ro_route/changes/summary?scope=branch');
	assert.equal(summaryRes.status, 200);
	const summaryJson = (await summaryRes.json()) as { source: string; scope: string; branch: string; baseBranch: string; files: unknown[] };
	assert.equal(summaryJson.scope, 'branch');
	assert.equal(summaryJson.branch, 'anton/ro');
	assert.equal(summaryJson.baseBranch, 'main');
	assert.deepEqual(summaryJson.files, []);

	assert.equal((await app.request('/api/sessions/missing/changes/summary')).status, 404);
});
