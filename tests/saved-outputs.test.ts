import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

const dir = mkdtempSync(path.join(os.tmpdir(), 'anton-saved-'));
process.env.ANTON_DATA_DIR = dir;
after(() => rmSync(dir, { recursive: true, force: true }));

const { saveOutput, savedOutputs, readOutput } = await import('../src/services/git/checkpoints.ts');
const { MAX_UPLOAD_BYTES, outputsView, readOutputFile, removeOutput, storedOutputsOf, uploadOutput } = await import('../src/services/artifacts/files.ts');
const { setProviders } = await import('../src/providers/index.ts');
const { diskStore } = await import('../src/providers/disk/store.ts');
const { upsertProject } = await import('../src/db/projects.ts');
const { insertSession } = await import('../src/db/sessions.ts');

setProviders({ sandbox: { name: 'none', find: async () => null } as never, store: diskStore(path.join(dir, 'objects')), git: {} as never, models: { name: 'x', list: async () => [] } });
const project = await upsertProject('acme/demo', 'main');
await insertSession({ id: 'ro', projectId: project.id, title: 'Read-only', model: 'x', reasoning: null, branch: 'main', baseBranch: 'main', baseSha: 'abc', planMode: false });

test('a task without a sandbox keeps outputs saved straight to storage, listed in its Library and readable', async () => {
	const png = new Uint8Array([137, 80, 78, 71]);
	// Saved at once, as parallel steps would: neither entry is lost.
	await Promise.all([saveOutput('ro', 'screenshots/home-1.png', png, 'image/png'), saveOutput('ro', 'screenshots/blog-2.png', png, 'image/png')]);
	assert.deepEqual((await savedOutputs('ro')).map((output) => output.path).sort(), ['screenshots/blog-2.png', 'screenshots/home-1.png']);
	const view = await outputsView('ro');
	assert.equal(view.source, 'base');
	assert.deepEqual(view.outputs.map((output) => [output.path, output.size]).sort(), [['screenshots/blog-2.png', 4], ['screenshots/home-1.png', 4]]);
	assert.deepEqual(await readOutputFile('ro', 'screenshots/home-1.png'), png);
	// Saving the same path again replaces it.
	await saveOutput('ro', 'screenshots/home-1.png', new Uint8Array([1, 2]));
	assert.equal((await savedOutputs('ro')).length, 2);
	assert.deepEqual(await readOutput('ro', 'screenshots/home-1.png'), new Uint8Array([1, 2]));
});

test('a file you add goes under uploads with a safe name, and a deleted one leaves the Library', async () => {
	const path = await uploadOutput('ro', '../../notes?.txt', new TextEncoder().encode('hello'), 'text/plain');
	assert.equal(path, 'uploads/notes_.txt');
	assert.ok((await outputsView('ro')).outputs.some((output) => output.path === path));
	await assert.rejects(uploadOutput('ro', 'big.bin', new Uint8Array(MAX_UPLOAD_BYTES + 1)), /20 MB/);

	await removeOutput('ro', path);
	assert.equal(await readOutputFile('ro', path), null);
	assert.ok(!(await outputsView('ro')).outputs.some((output) => output.path === path));
	await assert.rejects(removeOutput('ro', '../escape'));
});

test('a deleted file is listed as deleted, so replies can say so, until the agent saves it again', async () => {
	await saveOutput('ro', 'renders/chart-1.html', new TextEncoder().encode('<p>hi</p>'), 'text/html');
	assert.deepEqual((await outputsView('ro')).deleted.filter((path) => path.startsWith('renders/')), []);
	await removeOutput('ro', 'renders/chart-1.html');
	const view = await outputsView('ro');
	assert.ok(!view.outputs.some((output) => output.path === 'renders/chart-1.html'));
	assert.ok(view.deleted.includes('renders/chart-1.html'));
	// Drawn again under the same path, it is back and no longer deleted.
	await saveOutput('ro', 'renders/chart-1.html', new TextEncoder().encode('<p>again</p>'), 'text/html');
	assert.ok(!(await outputsView('ro')).deleted.includes('renders/chart-1.html'));
});

test('files you add on the Artifacts page are listed there, from no task, and read and deleted like any Library file', async () => {
	const { ADDED_FILES, addFile } = await import('../src/services/artifacts/added-files.ts');
	const { listArtifacts } = await import('../src/services/artifacts/artifacts.ts');
	const skill = new TextEncoder().encode('---\nname: broker\n---\n# Broker\n');
	assert.equal(await addFile('SKILL.md', skill, 'text/markdown'), 'SKILL.md');
	assert.equal(await addFile('SKILL.md', skill, 'text/markdown'), 'SKILL-2.md', 'a name already taken gets a number');
	const listed = (await listArtifacts()).filter((artifact) => artifact.added);
	assert.deepEqual(listed.map((artifact) => [artifact.sessionId, artifact.path, artifact.task.title]).sort(), [
		[ADDED_FILES, 'SKILL-2.md', 'Added by you'],
		[ADDED_FILES, 'SKILL.md', 'Added by you'],
	]);
	assert.deepEqual(await readOutputFile(ADDED_FILES, 'SKILL.md'), skill);
	await removeOutput(ADDED_FILES, 'SKILL-2.md');
	assert.deepEqual((await listArtifacts()).filter((artifact) => artifact.added).map((artifact) => artifact.path), ['SKILL.md']);
});

test('a file you added installs as the skill its front matter names, whatever the file is called', async () => {
	const { addFile } = await import('../src/services/artifacts/added-files.ts');
	const { installAddedSkill, installPlugin, pluginsView } = await import('../src/services/settings/plugins.ts');
	const first = new TextEncoder().encode('---\nname: indstocks\ndescription: Read an INDstocks account.\n---\n# INDstocks\nUse http_request.\n');
	const path = await addFile('IndMoney-API.md', first, 'text/markdown');
	const plugin = await installAddedSkill(path);
	assert.deepEqual([plugin.name, plugin.source, plugin.skills.map((skill) => [skill.name, skill.description, skill.instructions])], [
		'indstocks',
		{ repo: 'added-files', path: 'IndMoney-API.md', ref: null },
		[['indstocks', 'Read an INDstocks account.', '# INDstocks\nUse http_request.']],
	]);
	// Two files can share a name: each installs as its own skill.
	const other = await addFile('IndMoney-API.md', new TextEncoder().encode('---\nname: indstocks-intraday\ndescription: Day trade.\n---\nRules.\n'), 'text/markdown');
	assert.equal(other, 'IndMoney-API-2.md');
	await installAddedSkill(other);
	assert.deepEqual((await pluginsView()).map((item) => item.name).sort(), ['indstocks', 'indstocks-intraday']);
	// Installing it again, from the Skills page too, updates it in place.
	const again = await installPlugin({ plugin: plugin.id });
	assert.equal(again.id, plugin.id);
	assert.equal((await pluginsView()).length, 2);
	// A file with no front matter is not a skill.
	const plain = await addFile('notes.md', new TextEncoder().encode('# Just notes\n'), 'text/markdown');
	await assert.rejects(installAddedSkill(plain), /no name: line in its front matter/);
	await assert.rejects(installAddedSkill('missing.md'), /not among the files you added/);
});

test('a skill folder added as a zip installs with its scripts beside its SKILL.md', async () => {
	const { zipSync } = await import('fflate');
	const { addFile } = await import('../src/services/artifacts/added-files.ts');
	const { installAddedSkill } = await import('../src/services/settings/plugins.ts');
	const enc = (value: string) => new TextEncoder().encode(value);
	const zip = zipSync({
		'day-trading/SKILL.md': enc('---\nname: day-trading\ndescription: Trade within the day on paper.\n---\nRun `scripts/kit.py levels`.\n'),
		'day-trading/scripts/kit.py': enc('print("levels")\n'),
		'day-trading/universe.json': enc('{"ITC":"NSE_1660"}'),
		'__MACOSX/day-trading/._SKILL.md': enc('junk'),
	});
	const path = await addFile('day-trading.zip', zip, 'application/zip');
	const plugin = await installAddedSkill(path);
	assert.equal(plugin.name, 'day-trading');
	assert.deepEqual(plugin.skills[0].instructions, 'Run `scripts/kit.py levels`.');
	assert.deepEqual(Object.keys(plugin.skills[0].files).sort(), ['scripts/kit.py', 'universe.json']);
	assert.deepEqual(plugin.skills[0].files['scripts/kit.py'], { text: 'print("levels")\n' });
	// Settings › Skills shows it as installed: its SKILL.md and scripts, read back without the zip.
	const { previewPlugin, pluginFile } = await import('../src/services/settings/plugins.ts');
	const preview = await previewPlugin({ plugin: plugin.id });
	assert.equal(preview.added, 'day-trading.zip');
	assert.deepEqual(preview.files, ['SKILL.md', 'scripts/kit.py', 'universe.json']);
	assert.equal(preview.readme, 'SKILL.md');
	const dec = (bytes: Uint8Array | null) => (bytes ? new TextDecoder().decode(bytes) : null);
	assert.equal(dec(await pluginFile(preview.source.repo, preview.sha, 'scripts/kit.py')), 'print("levels")\n');
	assert.match(dec(await pluginFile(preview.source.repo, preview.sha, 'SKILL.md')) ?? '', /^---\nname: day-trading\ndescription: "Trade within the day on paper\."\n---\n\nRun `scripts\/kit\.py levels`\./);
	assert.equal(await pluginFile(preview.source.repo, preview.sha, 'missing.txt'), null);
	const empty = await addFile('notes.zip', zipSync({ 'notes.txt': enc('hi') }), 'application/zip');
	await assert.rejects(installAddedSkill(empty), /has no SKILL\.md/);
	const broken = await addFile('broken.zip', enc('not a zip'), 'application/zip');
	await assert.rejects(installAddedSkill(broken), /could not be opened as a zip/);
});

test('a project reads its threads’ saved Libraries in one go, the same lists each task’s own read gives', async () => {
	await saveOutput('ro', 'report.md', new TextEncoder().encode('# hi'), 'text/markdown');
	const all = await storedOutputsOf(['ro', 'nobody', 'ro']);
	assert.deepEqual(Object.keys(all).sort(), ['nobody', 'ro']);
	assert.deepEqual(all.ro, (await outputsView('ro')).outputs);
	assert.deepEqual(all.nobody, []);
	assert.equal(Object.keys(await storedOutputsOf(Array.from({ length: 80 }, (_, index) => `t${index}`))).length, 50);
});

test('the output endpoint serves browser video types and gives a player the byte range it seeks to', async () => {
	const { sessionRoutes } = await import('../src/routes/sessions.ts');
	const { site } = await import('../src/core/site.ts');
	const app = site(sessionRoutes.fetch, dir);
	const data = new Uint8Array([0, 1, 2, 3, 4, 5]);
	const path = 'videos/run.WEBM';
	const url = `/api/sessions/ro/output?path=${encodeURIComponent(path)}`;
	await saveOutput('ro', path, data);
	await saveOutput('ro', 'run.mp4', data);
	await saveOutput('ro', 'run.OGG', data);
	await saveOutput('ro', 'run.mkv', data);
	await saveOutput('ro', 'run.m2ts', data);
	const source = 'export const run = 1;';
	await saveOutput('ro', 'scripts/build.mts', new TextEncoder().encode(source));
	await saveOutput('ro', 'unsafe.html', data, 'text/html');

	const full = await app.request(url);
	assert.equal(full.status, 200);
	assert.equal(full.headers.get('Content-Type'), 'video/webm');
	assert.equal(full.headers.get('X-Content-Type-Options'), 'nosniff');
	assert.equal(full.headers.get('Accept-Ranges'), 'bytes');
	assert.equal(full.headers.get('Content-Length'), '6');
	assert.deepEqual(new Uint8Array(await full.arrayBuffer()), data);
	for (const [range, start, end] of [['bytes=0-1', 0, 1], ['bytes=2-', 2, 5], ['bytes=-2', 4, 5], ['bytes=4-999', 4, 5]] as const) {
		const partial = await app.request(url, { headers: { range, 'Accept-Encoding': 'gzip' } });
		assert.equal(partial.status, 206);
		assert.equal(partial.headers.get('Content-Range'), `bytes ${start}-${end}/6`);
		assert.equal(partial.headers.get('Content-Length'), String(end - start + 1));
		assert.equal(partial.headers.get('Content-Encoding'), null);
		assert.deepEqual(new Uint8Array(await partial.arrayBuffer()), data.subarray(start, end + 1));
	}
	const unsatisfied = await app.request(url, { headers: { range: 'bytes=6-' } });
	assert.equal(unsatisfied.status, 416);
	assert.equal(unsatisfied.headers.get('Content-Range'), 'bytes */6');
	assert.equal((await app.request(url, { headers: { range: 'bytes=0-1,4-5' } })).status, 200);
	assert.equal((await app.request(url, { headers: { range: 'bytes=0-1', 'If-Range': '"old"' } })).status, 200);
	assert.equal((await app.request('/api/sessions/ro/output?path=run.mp4')).headers.get('Content-Type'), 'video/mp4');
	const ogg = await app.request('/api/sessions/ro/output?path=run.OGG', { headers: { range: 'bytes=1-' } });
	assert.equal(ogg.status, 206);
	assert.equal(ogg.headers.get('Content-Type'), 'video/ogg');
	assert.deepEqual(new Uint8Array(await ogg.arrayBuffer()), data.subarray(1));
	assert.equal((await app.request('/api/sessions/ro/output?path=run.mkv')).headers.get('Content-Type'), 'video/matroska');
	const transportStream = await app.request('/api/sessions/ro/output?path=run.m2ts', { headers: { range: 'bytes=1-' } });
	assert.equal(transportStream.status, 206);
	assert.equal(transportStream.headers.get('Content-Type'), 'video/mp2t');
	const script = await app.request('/api/sessions/ro/output?path=scripts%2Fbuild.mts', { headers: { range: 'bytes=1-' } });
	assert.equal(script.status, 200);
	assert.equal(script.headers.get('Content-Type'), 'application/octet-stream');
	assert.equal(await script.text(), source);
	assert.equal((await app.request('/api/sessions/ro/output?path=unsafe.html')).headers.get('Content-Type'), 'application/octet-stream');
	assert.equal((await app.request('/api/sessions/ro/output?path=missing.webm')).status, 404);
});

test('storedOutputsOf reads saved Libraries from output_index without storage reads on warm calls and refreshes after edits', async () => {
	const { deleteOutput } = await import('../src/services/git/checkpoints.ts');
	const { readOutputIndexFor } = await import('../src/db/pages.ts');
	const { getProviders, setProviders } = await import('../src/providers/index.ts');

	await insertSession({ id: 'idx_ro', projectId: project.id, title: 'Indexed', model: 'x', reasoning: null, branch: 'main', baseBranch: 'main', baseSha: 'abc', planMode: false });
	await saveOutput('idx_ro', 'first.md', new TextEncoder().encode('# 1\n'), 'text/markdown');

	const orig = getProviders();
	let gets = 0;
	setProviders({
		...orig,
		store: {
			...orig.store,
			get: async (key) => {
				gets++;
				return orig.store.get(key);
			},
		},
	});
	try {
		const first = await storedOutputsOf(['idx_ro', 'missing_task_id']);
		assert.equal(first.idx_ro.map((o) => o.path).join(','), 'first.md');
		assert.deepEqual(first.missing_task_id, []);
		assert.ok(gets > 0);
		assert.equal((await readOutputIndexFor(['idx_ro', 'missing_task_id'])).has('missing_task_id'), false);

		gets = 0;
		const second = await storedOutputsOf(['idx_ro']);
		assert.equal(gets, 0, 'warm output_index skips object storage entirely');
		assert.deepEqual(second.idx_ro, first.idx_ro);

		await saveOutput('idx_ro', 'second.md', new TextEncoder().encode('# 2\n'), 'text/markdown');
		gets = 0;
		const afterSave = await storedOutputsOf(['idx_ro']);
		assert.ok(gets > 0, 'saveOutput invalidates output_index');
		assert.deepEqual(afterSave.idx_ro.map((o) => o.path).sort(), ['first.md', 'second.md']);

		gets = 0;
		await storedOutputsOf(['idx_ro']);
		assert.equal(gets, 0);

		await deleteOutput('idx_ro', 'second.md');
		gets = 0;
		const afterDelete = await storedOutputsOf(['idx_ro']);
		assert.ok(gets > 0, 'deleteOutput invalidates output_index');
		assert.deepEqual(afterDelete.idx_ro.map((o) => o.path), ['first.md']);
	} finally {
		setProviders(orig);
	}
});

test('video range requests stream partial bytes via store.getRange without calling store.get, including s3Store edge responses', async () => {
	const { sessionRoutes } = await import('../src/routes/sessions.ts');
	const { site } = await import('../src/core/site.ts');
	const { getProviders, setProviders } = await import('../src/providers/index.ts');
	const { s3Store } = await import('../src/providers/s3/store.ts');

	const videoBytes = new Uint8Array(4096);
	for (let i = 0; i < videoBytes.length; i += 1) videoBytes[i] = i & 0xff;
	await saveOutput('ro', 'clip.mp4', videoBytes, 'video/mp4');

	const orig = getProviders();
	let fullGetCalls = 0;
	let rangeGetCalls = 0;
	setProviders({
		...orig,
		store: {
			...orig.store,
			get: async (key) => {
				fullGetCalls += 1;
				return orig.store.get(key);
			},
			getRange: async (key, range) => {
				rangeGetCalls += 1;
				return orig.store.getRange!(key, range);
			},
		},
	});
	try {
		const app = site(sessionRoutes.fetch, dir);
		const partial = await app.request('/api/sessions/ro/output?path=clip.mp4', { headers: { range: 'bytes=100-199' } });
		assert.equal(partial.status, 206);
		assert.equal(partial.headers.get('Content-Range'), 'bytes 100-199/4096');
		assert.deepEqual(new Uint8Array(await partial.arrayBuffer()), videoBytes.subarray(100, 200));
		assert.equal(fullGetCalls, 0);
		assert.equal(rangeGetCalls, 1);

		const oob = await app.request('/api/sessions/ro/output?path=clip.mp4', { headers: { range: 'bytes=5000-' } });
		assert.equal(oob.status, 416);
		assert.equal(oob.headers.get('Content-Range'), 'bytes */4096');
		assert.equal(fullGetCalls, 0);
	} finally {
		setProviders(orig);
	}

	// Verify s3Store.getRange against mocked fetch responses (206, 416 with/without Content-Range, 404, 200 fallback).
	const origFetch = globalThis.fetch;
	let handler: (input: Parameters<typeof fetch>[0], init?: RequestInit) => Promise<Response> = async () => new Response(null, { status: 404 });
	globalThis.fetch = ((input: Parameters<typeof fetch>[0], init?: RequestInit) => handler(input, init)) as typeof fetch;
	try {
		const s3 = s3Store({ endpoint: 'https://s3.example.test', bucket: 'bkt', accessKeyId: 'ak', secretAccessKey: 'sk', region: 'us-east-1' });

		handler = async () => new Response(new Uint8Array([10, 11, 12]), { status: 206, headers: { 'Content-Range': 'bytes 10-12/100' } });
		const r206 = await s3.getRange!('k', 'bytes=10-12');
		assert.deepEqual(r206, { status: 206, bytes: new Uint8Array([10, 11, 12]), start: 10, end: 12, total: 100 });

		handler = async () => new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */100' } });
		assert.deepEqual(await s3.getRange!('k', 'bytes=200-'), { status: 416, total: 100 });

		let methodSeq: string[] = [];
		handler = async (input, init) => {
			const method = input instanceof Request ? input.method : (init?.method ?? 'GET');
			methodSeq.push(method);
			if (method === 'HEAD') return new Response(null, { status: 200, headers: { 'Content-Length': '100' } });
			return new Response(null, { status: 416 });
		};
		assert.deepEqual(await s3.getRange!('k', 'bytes=200-'), { status: 416, total: 100 });
		assert.deepEqual(methodSeq, ['GET', 'HEAD']);

		handler = async () => new Response(null, { status: 404 });
		assert.equal(await s3.getRange!('k', 'bytes=0-1'), null);

		handler = async () => new Response(new Uint8Array([0, 1, 2, 3, 4]), { status: 200 });
		assert.deepEqual(await s3.getRange!('k', 'bytes=1-2'), { status: 206, bytes: new Uint8Array([1, 2]), start: 1, end: 2, total: 5 });
	} finally {
		globalThis.fetch = origFetch;
	}
});
