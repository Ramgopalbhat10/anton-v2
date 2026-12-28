import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

const dir = mkdtempSync(path.join(os.tmpdir(), 'anton-renders-'));
process.env.ANTON_DATA_DIR = dir;
after(() => rmSync(dir, { recursive: true, force: true }));

const { injectBootstrap, isRenderPath, PAGE_CSP, pageFrame, pageState, pageTitle, renderFrame, renderPage, savePage, savePageState } = await import('../src/services/artifacts/renders.ts');
const { listArtifacts } = await import('../src/services/artifacts/artifacts.ts');
const { removeOutput, uploadOutput } = await import('../src/services/artifacts/files.ts');
const { copyLibrary, saveOutput } = await import('../src/services/git/checkpoints.ts');
const { localSandboxProvider } = await import('../src/providers/local/sandbox.ts');
const { onChange } = await import('../src/core/changes.ts');
const { outputsView } = await import('../src/services/artifacts/files.ts');
const { setProviders } = await import('../src/providers/index.ts');
const { diskStore } = await import('../src/providers/disk/store.ts');
const { upsertProject } = await import('../src/db/projects.ts');
const { insertSession } = await import('../src/db/sessions.ts');

const liveMachines = new Map<string, unknown>();
setProviders({ sandbox: { name: 'none', find: async (id: string) => liveMachines.get(id) ?? null } as never, store: diskStore(path.join(dir, 'objects')), git: {} as never, models: { name: 'x', list: async () => [] } });
const project = await upsertProject('acme/demo', 'main');
await insertSession({ id: 'r1', projectId: project.id, title: 'Pages', model: 'x', reasoning: null, branch: 'main', baseBranch: 'main', baseSha: 'abc', planMode: false });

test('a page is kept in the Library under renders/ and served with its bootstrap first', async () => {
	const page = await savePage('r1', { title: 'Loan calculator!', html: '<!doctype html><html><head><style>b{color:red}</style></head><body><b>Hi</b></body></html>' });
	assert.match(page.path, /^renders\/loan-calculator-[0-9a-f]{6}\.html$/);
	assert.equal(page.version, 1);
	assert.ok((await outputsView('r1')).outputs.some((output) => output.path === page.path));
	const html = await renderPage('r1', page.path);
	// The theme and bootstrap come before the page's own styles, so the page's win.
	assert.ok(html.indexOf('id="anton-theme"') < html.indexOf('b{color:red}'));
	assert.match(html, /ui\/notifications\/size-changed/);
	await assert.rejects(savePage('r1', { title: 'x', html: 'just text' }), /complete HTML document/);
	await assert.rejects(savePage('r1', { title: 'x', html: `<div>${'x'.repeat(600 * 1024)}</div>` }), /under 512 KB/);
	await assert.rejects(savePage('r1', { html: '<div>x</div>' }), /needs a title/);
	await assert.rejects(savePage('r1', {}), /html for a new page/);
});

test('a page is changed in place by edits, counting its versions and keeping its title and state', async () => {
	const page = await savePage('r1', { title: 'Budget', html: '<html><body><h1>Budget</h1><p class="a">1</p><p class="a">2</p></body></html>' });
	await savePageState('r1', page.path, { state: { month: 'May' } });
	const edited = await savePage('r1', { path: page.path, edits: [{ oldText: '<h1>Budget</h1>', newText: '<h1>Budget 2026</h1>' }, { oldText: 'class="a"', newText: 'class="b"', replaceAll: true }] });
	assert.deepEqual(edited, { path: page.path, title: 'Budget', version: 2 });
	const html = await renderPage('r1', page.path);
	assert.match(html, /<h1>Budget 2026<\/h1><p class="b">1<\/p><p class="b">2<\/p>/);
	assert.match(html, /"state":\{"month":"May"\}/);
	// A failed edit saves nothing.
	await assert.rejects(savePage('r1', { path: page.path, edits: [{ oldText: 'class="b"', newText: 'x' }] }), /2 times/);
	await assert.rejects(savePage('r1', { path: page.path, edits: [{ oldText: 'Budget 2026', newText: 'B' }, { oldText: 'missing', newText: 'x' }] }), /Edit 2: oldText is not in the page after the edits before it/);
	assert.match(await renderPage('r1', page.path), /Budget 2026/);
	await assert.rejects(savePage('r1', { path: page.path, html: '<p>x</p>', edits: [{ oldText: 'a', newText: 'b' }] }), /not both/);
	// Whole html under its path replaces it, and a new title renames it.
	assert.equal((await savePage('r1', { path: `../outputs/${page.path}`, title: 'Budget v3', html: '<main>new</main>' })).version, 3);
	assert.match(await renderPage('r1', page.path), /<main>new<\/main>/);
	assert.match((await pageFrame('r1', page.path)).html, /<title>Budget v3<\/title>/);
});

test('an HTML file the agent wrote in the Library is shown by its path alone, named for its file', async () => {
	await saveOutput('r1', 'apps/habit_tracker.html', new TextEncoder().encode('<html><body><div id="app"></div></body></html>'));
	assert.deepEqual(await savePage('r1', { path: 'apps/habit_tracker.html' }), { path: 'apps/habit_tracker.html', title: 'Habit tracker', version: 1 });
	await assert.rejects(savePage('r1', { path: 'apps/missing.html' }), /no page at \.\.\/outputs\/apps\/missing\.html/);
	await assert.rejects(savePage('r1', { path: 'notes.md' }), /not an HTML file/);
	await assert.rejects(savePage('r1', { path: '../secrets.html' }), /not an HTML file/);
});

test('edits of one page at the same time both land, and an edit that would grow it too big is refused before it is built', async () => {
	const files = new Map<string, Uint8Array>();
	const writes: string[] = [];
	const library = {
		// Each read waits, so two saves at once would both start from the same page if they were not taken in turn.
		read: async (_id: string, at: string) => (await new Promise((resolve) => setTimeout(resolve, 20)), files.get(at) ?? null),
		write: async (_id: string, at: string, bytes: Uint8Array) => (writes.push(at), files.set(at, bytes)),
	};
	files.set('outputs/dashboard.html', new TextEncoder().encode('<html><body><p>one</p><p>two</p></body></html>'));
	const versions = await Promise.all([
		savePage('r1', { path: 'outputs/dashboard.html', edits: [{ oldText: '<p>one</p>', newText: '<p>ONE</p>' }] }, { library }),
		savePage('r1', { path: 'outputs/dashboard.html', edits: [{ oldText: '<p>two</p>', newText: '<p>TWO</p>' }] }, { library }),
	]);
	assert.deepEqual(versions.map((saved) => saved.version), [1, 2]);
	assert.match(new TextDecoder().decode(files.get('outputs/dashboard.html')), /<p>ONE<\/p><p>TWO<\/p>/);
	// A Library folder named outputs is kept; only ../outputs/ is the Library itself.
	assert.deepEqual([...new Set(writes)], ['outputs/dashboard.html']);
	await savePage('r1', { path: '../outputs/outputs/dashboard.html', edits: [{ oldText: 'ONE', newText: 'One' }] }, { library });
	assert.deepEqual([...new Set(writes)], ['outputs/dashboard.html']);
	const grow = { oldText: '<p>One</p>', newText: `<p>${'x'.repeat(600 * 1024)}</p>` };
	await assert.rejects(savePage('r1', { path: 'outputs/dashboard.html', edits: [grow, { oldText: grow.newText, newText: '<p>small</p>' }] }, { library }), /Edit 1: the page would be over 512 KB/);
	await assert.rejects(savePage('r1', { path: 'outputs/dashboard.html', edits: [{ oldText: 'p>', newText: 'x'.repeat(200 * 1024), replaceAll: true }] }, { library }), /would be over 512 KB/);
});

test('in plan mode a new page can be drawn, but no page already there changed', async () => {
	const page = await savePage('r1', { title: 'Plan sketch', html: '<p>a</p>' }, { planning: true });
	await assert.rejects(savePage('r1', { path: page.path, edits: [{ oldText: 'a', newText: 'b' }] }, { planning: true }), /Plan mode is on/);
	await assert.rejects(savePage('r1', { path: page.path, html: '<p>b</p>' }, { planning: true }), /Plan mode is on/);
	assert.match(await renderPage('r1', page.path), /<p>a<\/p>/);
});

test('a page the sandbox has but cannot read is not edited from the older saved copy', async () => {
	await insertSession({ id: 'live1', projectId: project.id, title: 'Live', model: 'x', reasoning: null, branch: 'main', baseBranch: 'main', baseSha: 'abc', planMode: false });
	await saveOutput('live1', 'app.html', new TextEncoder().encode('<p>old</p><p>one</p>'));
	const written: string[] = [];
	liveMachines.set('live1', {
		root: '/m',
		exec: async (command: string) => ({ exitCode: 0, stdout: new TextEncoder().encode(command.startsWith('stat') ? '30' : ''), stderr: '' }),
		readFile: async () => {
			throw new Error('read failed');
		},
		writeFile: async (at: string) => void written.push(at),
	});
	try {
		await assert.rejects(savePage('live1', { path: 'app.html', edits: [{ oldText: 'old', newText: 'new' }] }), /Could not read \.\.\/outputs\/app\.html in the sandbox/);
		assert.deepEqual(written, []);
	} finally {
		liveMachines.delete('live1');
	}
});

test('pages saved with no sandbox running come back to a fresh one, over an older copy from the checkpoint', async () => {
	const { getProviders } = await import('../src/providers/index.ts');
	await insertSession({ id: 'restore1', projectId: project.id, title: 'Restore', model: 'x', reasoning: null, branch: 'main', baseBranch: 'main', baseSha: 'abc', planMode: false });
	await getProviders().store.put('sessions/restore1/outputs/apps/board.html', new TextEncoder().encode('<p>checkpoint</p>'));
	const checkpoint = { at: new Date().toISOString(), baseSha: 'abc', branch: 'main', files: [], log: [], outputs: [{ path: 'apps/board.html', size: 17, mtimeMs: 1, key: 'sessions/restore1/outputs/apps/board.html' }] };
	await getProviders().store.put('sessions/restore1/checkpoint.json', JSON.stringify(checkpoint));
	await savePage('restore1', { path: 'apps/board.html', edits: [{ oldText: 'checkpoint', newText: 'edited' }] });
	const fresh = await savePage('restore1', { title: 'Fresh', html: '<p>fresh</p>' });
	const { machine } = await localSandboxProvider(path.join(dir, 'machines')).acquire({
		key: 'restore1',
		state: null,
		image: null,
		baseImage: null,
		ports: [],
		resources: { runtime: 'container', cpu: 1, memoryMiB: 1024, idleTimeoutMs: 60_000, lifetimeMs: 60_000, regions: [], allowedDomains: [] },
	});
	await copyLibrary(machine, 'restore1');
	assert.equal(readFileSync(path.join(machine.root, 'outputs/apps/board.html'), 'utf8'), '<p>edited</p>');
	assert.equal(readFileSync(path.join(machine.root, 'outputs', fresh.path), 'utf8'), '<p>fresh</p>');
});

test('any HTML file in the Library is served as a page, never another output or a path out of it', async () => {
	for (const good of ['renders/chart-ab12cd.html', 'report.html', 'site/index.htm']) assert.equal(isRenderPath(good), true, good);
	for (const bad of ['report.md', 'renders/../secrets.html', 'renders/x.svg', '/renders/x.html', 'a//b.html', './x.html']) assert.equal(isRenderPath(bad), false, bad);
	await assert.rejects(renderPage('r1', 'report.md'), /Not a page/);
	assert.throws(() => renderFrame('r1', 'renders/../x.html'), /Not a page/);
});

test('a page without a kept title is named for its file', () => {
	assert.equal(pageTitle('renders/loan-calculator-a1b2c3.html'), 'Loan calculator');
	assert.equal(pageTitle('reports/q3_summary.html'), 'Q3 summary');
});

test('every copy of a page shares its state: saved, announced to the others, and served with the page', async () => {
	const page = await savePage('r1', { title: 'Habit tracker', html: '<html><body><div id="app"></div></body></html>' });
	assert.deepEqual(await pageState('r1', page.path), { state: null, fields: {}, storage: {}, version: 0 });
	const heard: unknown[] = [];
	const stop = onChange((change) => heard.push(change));
	const first = await savePageState('r1', page.path, { state: { done: ['read'] }, from: 'tab-a' });
	const second = await savePageState('r1', page.path, { fields: { '#name': 'Ada', '#late': true }, from: 'tab-b' });
	const third = await savePageState('r1', page.path, { storage: { meals: '[{"kcal":420}]' }, from: 'tab-a' });
	stop();
	assert.deepEqual([first.version, second.version, third.version], [1, 2, 3]);
	assert.deepEqual(heard, [
		{ kind: 'page', id: 'r1', path: page.path, version: 1, from: 'tab-a' },
		{ kind: 'page', id: 'r1', path: page.path, version: 2, from: 'tab-b' },
		{ kind: 'page', id: 'r1', path: page.path, version: 3, from: 'tab-a' },
	]);
	// The page's own value, its fields and its localStorage are kept apart, so saving one keeps the others.
	assert.deepEqual(await pageState('r1', page.path), { state: { done: ['read'] }, fields: { '#name': 'Ada', '#late': true }, storage: { meals: '[{"kcal":420}]' }, version: 3 });
	const html = await renderPage('r1', page.path);
	assert.match(html, /window\.__antonPage=\{"state":\{"done":\["read"\]\},"fields":\{"#name":"Ada","#late":true\},"storage":\{"meals":"\[\{\\"kcal\\":420\}\]"\},"version":3\}/);
	// The new tab is named for the page.
	assert.match((await pageFrame('r1', page.path)).html, /<title>Habit tracker<\/title>/);
});

test("a page's state can't end its script, grow without bound, or hold anything but field values", async () => {
	const page = await savePage('r1', { title: 'Notes', html: '<html><body><p>x</p></body></html>' });
	await savePageState('r1', page.path, { state: { note: '</script><script>alert(1)</script>' } });
	assert.doesNotMatch(await renderPage('r1', page.path), /<\/script><script>alert/);
	await assert.rejects(savePageState('r1', page.path, { state: 'x'.repeat(300 * 1024) }), /256 KB/);
	await assert.rejects(savePageState('r1', page.path, { fields: { a: { nested: 1 } } }), /string or a checked state/);
	await assert.rejects(savePageState('r1', page.path, { storage: { a: 1 } }), /stored value is a string/);
	await assert.rejects(savePageState('r1', 'notes.md', { state: 1 }), /Not a page/);
	await assert.rejects(savePageState('nope', page.path, { state: 1 }), /Session not found/);
});

test('the Artifacts page lists what the agent made in every task, with pages by their titles, and not your uploads', async () => {
	await insertSession({ id: 'r2', projectId: project.id, title: 'Reports', model: 'x', reasoning: null, branch: 'main', baseBranch: 'main', baseSha: 'abc', planMode: false });
	const page = await savePage('r2', { title: 'Revenue explorer', html: '<html><body><svg></svg></body></html>' });
	await saveOutput('r2', 'reports/summary.md', new TextEncoder().encode('# Hi'));
	await uploadOutput('r2', 'mine.csv', new TextEncoder().encode('a,b'));
	const listed = (await listArtifacts()).filter((artifact) => artifact.sessionId === 'r2');
	assert.deepEqual(listed.map((artifact) => [artifact.path, artifact.title, artifact.task.title]).sort(), [
		[page.path, 'Revenue explorer', 'Reports'],
		['reports/summary.md', 'summary.md', 'Reports'],
	]);
	// Kept until the Library changes, then read again.
	await removeOutput('r2', 'reports/summary.md');
	assert.deepEqual((await listArtifacts()).filter((artifact) => artifact.sessionId === 'r2').map((artifact) => artifact.path), [page.path]);
});

test('a page in a folder of its own files is served with them in it: its stylesheet, script and images', async () => {
	await saveOutput('r1', 'nourish/index.html', new TextEncoder().encode('<!doctype html><html><head><link rel="stylesheet" href="styles.css"><script src="https://cdn.example.com/x.js"></script></head><body><img src="./img/logo.png"><script src="app.js" defer></script></body></html>'));
	await saveOutput('r1', 'nourish/styles.css', new TextEncoder().encode('body{background:url(img/logo.png)}'));
	await saveOutput('r1', 'nourish/app.js', new TextEncoder().encode('localStorage.setItem("x","1");'));
	await saveOutput('r1', 'nourish/img/logo.png', new Uint8Array([137, 80, 78, 71]));
	const html = await renderPage('r1', 'nourish/index.html');
	assert.match(html, /<style>body\{background:url\("data:image\/png;base64,iVBORw=="\)\}<\/style>/);
	assert.match(html, /<script>localStorage\.setItem\("x","1"\);<\/script>/);
	assert.match(html, /<img src="data:image\/png;base64,iVBORw==">/);
	// The web stays out: the page has no network.
	assert.match(html, /<script src="https:\/\/cdn\.example\.com\/x\.js"><\/script>/);
	// The page gets a localStorage of its own, since a sandboxed page has none.
	assert.match(html, /install\("localStorage"/);
});

test('the page has no network, and its frame page lets it go nowhere but this origin', () => {
	assert.match(PAGE_CSP, /^sandbox allow-scripts allow-forms;/);
	assert.match(PAGE_CSP, /default-src 'none'/);
	assert.match(PAGE_CSP, /connect-src 'none'/);
	assert.match(PAGE_CSP, /form-action 'none'/);
	assert.doesNotMatch(PAGE_CSP, /allow-same-origin|allow-popups|allow-top-navigation|https?:/);
	const { html, csp } = renderFrame('r1', 'renders/chart-ab12cd.html');
	assert.match(csp, /frame-src 'self'/);
	// The frame page, Anton's own, reaches only this origin, for the page's state.
	assert.match(csp, /connect-src 'self'/);
	const nonce = /script-src 'nonce-([^']+)'/.exec(csp)?.[1];
	assert.ok(nonce && html.includes(`nonce="${nonce}"`));
	assert.match(html, /<iframe id="page" title="Page" sandbox="allow-scripts allow-forms" src="\/api\/sessions\/r1\/render\?path=renders%2Fchart-ab12cd\.html">/);
});

test('the page and its frame page are dark like the frames that hold them, so neither paints a white canvas', () => {
	assert.match(renderFrame('r1', 'renders/chart-ab12cd.html').html, /<style>:root\{color-scheme:dark\}/);
	assert.match(injectBootstrap('<html><head><style>:root{color-scheme:light}</style></head></html>'), /:root\{color-scheme:dark!important;/);
});

test('a page without a head still gets the bootstrap at its start', () => {
	assert.match(injectBootstrap('<div>x</div>'), /^<head><meta charset="utf-8">.*<\/head><div>x<\/div>$/);
	assert.match(injectBootstrap('<!DOCTYPE html><body>x</body>'), /^<!DOCTYPE html><head>/);
});

test('light theme frames and pages use light color-scheme and palette, sync theme changes live, and allowlist parent postMessages', () => {
	const lightFrame = renderFrame('r1', 'renders/chart-ab12cd.html', 'Chart', 'light');
	assert.match(lightFrame.html, /<style>:root\{color-scheme:light\}/);
	assert.match(lightFrame.html, /body\{background:#ffffff\}/);
	assert.match(lightFrame.html, /iframe\{display:block;border:0;width:100%;height:100%;color-scheme:light\}/);
	assert.match(lightFrame.html, /src="\/api\/sessions\/r1\/render\?path=renders%2Fchart-ab12cd\.html&theme=light"/);
	// Wrapper syncs colorScheme on live theme changes and only forwards allowlisted ui/ methods to location.origin.
	assert.match(lightFrame.html, /document\.documentElement\.style\.colorScheme=d\.params\.theme/);
	assert.match(lightFrame.html, /UI_METHODS=\{"ui\/notifications\/initialized":1,"ui\/notifications\/size-changed":1,"ui\/open-link":1,"ui\/message":1,"anton\/webmcp\/tools-changed":1,"anton\/webmcp\/result":1,"anton\/webmcp\/snapshot-result":1,"anton\/webmcp\/event":1\}/);
	assert.match(lightFrame.html, /window\.parent\.postMessage\(d,location\.origin\)/);
	assert.doesNotMatch(lightFrame.html, /window\.parent\.postMessage\(d,"\*"\)/);

	const lightPage = injectBootstrap('<html><head></head><body><p>hi</p></body></html>', undefined, 'light');
	assert.match(lightPage, /:root\{color-scheme:light!important;.*--text-primary:#18181b/);
	assert.match(lightPage, /color-scheme:"\+mode\+"!important;/);
});
