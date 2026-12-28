import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

const dir = mkdtempSync(path.join(os.tmpdir(), 'anton-apps-'));
process.env.ANTON_DATA_DIR = dir;
after(() => rmSync(dir, { recursive: true, force: true }));

const { Hono } = await import('hono');
const { statusOf } = await import('../src/core/errors.ts');
const { appRoutes } = await import('../src/routes/apps.ts');
const { savePage } = await import('../src/services/artifacts/renders.ts');
const { removeOutput } = await import('../src/services/artifacts/files.ts');
const { saveOutput } = await import('../src/services/git/checkpoints.ts');
const { setProviders } = await import('../src/providers/index.ts');
const { diskStore } = await import('../src/providers/disk/store.ts');
const { upsertProject } = await import('../src/db/projects.ts');
const { insertSession, listSessionRecords } = await import('../src/db/sessions.ts');

setProviders({
	sandbox: { name: 'none', find: async () => null } as never,
	store: diskStore(path.join(dir, 'objects')),
	git: {} as never,
	models: { name: 'x', list: async () => [] },
});

const project = await upsertProject('acme/apps-demo', 'main');
await insertSession({
	id: 's-apps-1',
	projectId: project.id,
	title: 'App builder',
	model: 'x',
	reasoning: null,
	branch: 'main',
	baseBranch: 'main',
	baseSha: 'abc',
	planMode: false,
});

const server = new Hono();
server.onError((error, c) => c.json({ error: error.message }, statusOf(error) as 400));
server.route('/', appRoutes);

const sameOrigin = {
	'content-type': 'application/json',
	'sec-fetch-site': 'same-origin',
};

test('apps E2E: save_page mints slug, /api/apps lists/resolves/pins/renames, deletes hide app, and guards writes', async () => {
	const created = await savePage('s-apps-1', {
		title: 'NSE Chart Board',
		html: '<!doctype html><html><body><h1>NSE Chart Board</h1></body></html>',
	});
	// Also save a raw HTML file without calling save_page.
	await saveOutput('s-apps-1', 'dashboards/raw-board.html', new TextEncoder().encode('<html><body><h1>Raw</h1></body></html>'));

	const listRes = await server.request('/api/apps');
	assert.equal(listRes.status, 200);
	const { apps } = (await listRes.json()) as { apps: Array<{ slug: string; path: string; title: string; pinned: boolean; revision: number }> };
	assert.equal(apps.length, 2);

	const chart = apps.find((item) => item.path === created.path)!;
	assert.ok(chart.slug.startsWith('nse-chart-board-'));
	assert.equal(chart.title, 'NSE Chart Board');
	assert.equal(chart.revision, 1);
	assert.equal(chart.pinned, false);

	const raw = apps.find((item) => item.path === 'dashboards/raw-board.html')!;
	assert.equal(raw.slug, 'raw-board');

	// Resolve returns the exact same slug idempotently.
	const resolveRes = await server.request('/api/apps/resolve', {
		method: 'POST',
		headers: sameOrigin,
		body: JSON.stringify({ sessionId: 's-apps-1', path: created.path }),
	});
	assert.equal(resolveRes.status, 200);
	assert.deepEqual(await resolveRes.json(), { slug: chart.slug });

	// Cross-site writes are rejected.
	const blocked = await server.request(`/api/apps/${encodeURIComponent(chart.slug)}`, {
		method: 'PATCH',
		headers: { 'content-type': 'application/json', 'sec-fetch-site': 'cross-site' },
		body: JSON.stringify({ pinned: true }),
	});
	assert.equal(blocked.status, 403);

	// Pin and rename the raw app so it floats to the top of /api/apps.
	const patchRes = await server.request(`/api/apps/${encodeURIComponent(raw.slug)}`, {
		method: 'PATCH',
		headers: sameOrigin,
		body: JSON.stringify({ title: 'Pinned Raw Board', pinned: true }),
	});
	assert.equal(patchRes.status, 200);
	const patched = (await patchRes.json()) as { slug: string; title: string; pinned: boolean };
	assert.equal(patched.title, 'Pinned Raw Board');
	assert.equal(patched.pinned, true);

	const afterPin = (await (await server.request('/api/apps')).json()) as { apps: Array<{ slug: string; pinned: boolean }> };
	assert.equal(afterPin.apps[0].slug, raw.slug);
	assert.equal(afterPin.apps[0].pinned, true);

	// Saving a new revision keeps the same slug and bumps revision.
	await savePage('s-apps-1', { path: created.path, edits: [{ oldText: 'NSE Chart Board', newText: 'NSE Chart Board v2' }] });
	const detail = (await (await server.request(`/api/apps/${encodeURIComponent(chart.slug)}`)).json()) as { slug: string; revision: number };
	assert.equal(detail.slug, chart.slug);
	assert.equal(detail.revision, 2);

	// Deleting the output hides it from /api/apps and /api/apps/:slug.
	await removeOutput('s-apps-1', raw.path);
	const missingRes = await server.request(`/api/apps/${encodeURIComponent(raw.slug)}`);
	assert.equal(missingRes.status, 404);
	const afterDelete = (await (await server.request('/api/apps')).json()) as { apps: Array<{ slug: string }> };
	assert.deepEqual(afterDelete.apps.map((item) => item.slug), [chart.slug]);

	// No extra sessions created by app browsing.
	assert.equal((await listSessionRecords()).length, 1);
});
