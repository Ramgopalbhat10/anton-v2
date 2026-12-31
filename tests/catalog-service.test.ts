import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import type { GitHost, ModelCatalog, ObjectStore, SandboxProvider } from '../src/core/ports.ts';

const dir = mkdtempSync(path.join(os.tmpdir(), 'anton-catalog-'));
process.env.ANTON_DATA_DIR = path.join(dir, 'data');
after(() => rmSync(dir, { recursive: true, force: true }));
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
function repository(name: string, files: Record<string, string>) {
	const root = path.join(dir, name);
	mkdirSync(root);
	git(root, 'init', '-q', '-b', 'main');
	git(root, 'config', 'user.name', 'Test');
	git(root, 'config', 'user.email', 'test@example.com');
	for (const [file, text] of Object.entries(files)) {
		mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
		writeFileSync(path.join(root, file), text);
	}
	git(root, 'add', '.');
	git(root, '-c', 'commit.gpgsign=false', 'commit', '-qm', 'Skills');
	return root;
}
const skill = (name: string) => `---\nname: ${name}\ndescription: Does ${name}.\n---\nInstructions for ${name}.`;
const source = repository('source', {
	'plugins/docs/skills/pdf/SKILL.md': skill('pdf'),
	'plugins/docs/skills/xlsx/SKILL.md': skill('xlsx'),
	'plugins/engineering/skills/tdd/SKILL.md': skill('tdd'),
});
git(source, 'tag', 'stable');
const pinned = git(source, 'rev-parse', 'stable');
// A later default-branch commit must not replace the marketplace's pinned source.
writeFileSync(path.join(source, 'plugins/docs/skills/pdf/SKILL.md'), skill('changed'));
git(source, 'add', '.');
git(source, '-c', 'commit.gpgsign=false', 'commit', '-qm', 'Later version');
const market = repository('market', {
	'.claude-plugin/marketplace.json': JSON.stringify({
		plugins: [
			{ name: 'docs', source: { source: 'github', repo: 'acme/source', path: 'plugins/docs', ref: 'stable' }, skills: ['skills/pdf'] },
			{ name: 'engineering', source: { source: 'github', repo: 'acme/source', path: 'plugins/engineering', ref: 'stable' } },
		],
	}),
});
const repos: Record<string, string> = { 'acme/market': market, 'acme/source': source };
/** Searches GitHub was asked to run. */
const searched: string[] = [];
/** Archives GitHub was asked for. */
const archived: string[] = [];
const host: Pick<GitHost, 'getRepo' | 'resolveRef' | 'archive' | 'file' | 'searchFiles' | 'searchRepos'> = {
	getRepo: async (fullName) => ({ fullName, defaultBranch: 'main', private: false }),
	resolveRef: async (repo, ref) => git(repos[repo], 'rev-parse', ref),
	archive: async (repo, sha) => (archived.push(repo), new Blob([execFileSync('git', ['archive', '--format=tar.gz', '--prefix=snapshot/', sha], { cwd: repos[repo] })]).stream()),
	file: async (repo, ref, file) => new TextEncoder().encode(git(repos[repo], 'show', `${ref}:${file}`)),
	searchFiles: async (query, filename) => {
		searched.push(`${filename}: ${query}`);
		return [
			{ repo: 'acme/source', path: 'plugins/docs/skills/pdf/SKILL.md', ref: pinned },
			{ repo: 'acme/source', path: 'plugins/docs/skills/pdf/SKILL.md', ref: pinned },
		];
	},
	searchRepos: async (query) => {
		searched.push(`repos: ${query}`);
		throw new Error('GitHub /search/repositories: 403 API rate limit exceeded');
	},
};
const { setProviders } = await import('../src/providers/index.ts');
setProviders({ git: host as GitHost, sandbox: {} as SandboxProvider, store: {} as ObjectStore, models: {} as ModelCatalog });
const { catalog, installPlugin, pluginFile, pluginSkillsFor, previewPlugin, primeSkills, searchGitHub } = await import('../src/services/settings/plugins.ts');
const { savePlugin } = await import('../src/db/plugins.ts');
const { insertSession } = await import('../src/db/sessions.ts');
const { getSetting } = await import('../src/db/settings.ts');

async function waitUntil(ready: () => Promise<boolean> | boolean, timeoutMs = 5_000) {
	const deadline = performance.now() + timeoutMs;
	while (!(await ready())) {
		if (performance.now() >= deadline) return;
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
}

test('concurrent external bundle browsing and cold-cache installation preserve the pinned single skill', async () => {
	const initial = await catalog('acme/market');
	assert.deepEqual(
		initial.map((item) => [item.name, item.browseable]),
		[
			['docs', true],
			['engineering', true],
		],
	);
	const [docs, engineering] = await Promise.all([catalog('acme/market', 'docs'), catalog('acme/market', 'engineering')]);
	assert.deepEqual(
		docs.map((item) => [item.name, item.source.path, item.source.ref]),
		[['docs/pdf', 'plugins/docs/skills/pdf', pinned]],
	);
	assert.deepEqual(
		engineering.map((item) => item.name),
		['engineering/tdd'],
	);
	assert.deepEqual(
		(await catalog('acme/market'))
			.filter((item) => item.bundle)
			.map((item) => item.name)
			.sort(),
		['docs/pdf', 'engineering/tdd'],
	);
	const clock = Date.now;
	const future = clock() + 11 * 60_000;
	Date.now = () => future;
	try {
		const installed = await installPlugin({ marketplace: 'acme/market', name: 'docs/pdf' });
		assert.deepEqual(
			installed.skills.map((item) => item.name),
			['pdf'],
		);
		assert.equal(installed.sha, pinned);
		assert.equal(installed.source.path, 'plugins/docs/skills/pdf');
		assert.equal((await catalog('acme/market', 'docs'))[0].installed, true);
	} finally {
		Date.now = clock;
	}
});

test('a plugin can be looked through before it is installed, and an installed one shows its newer commit', async () => {
	const docs = await previewPlugin({ marketplace: 'acme/market', name: 'docs' });
	assert.equal(docs.sha, pinned);
	assert.deepEqual(
		docs.skills.map((item) => [item.name, item.folder]),
		[['pdf', 'plugins/docs/skills/pdf']],
	);
	assert.deepEqual(docs.files, ['plugins/docs/skills/pdf/SKILL.md', 'plugins/docs/skills/xlsx/SKILL.md'], 'every file in its folder');
	assert.equal(docs.installed, null);
	assert.match(new TextDecoder().decode((await pluginFile('acme/source', pinned, 'plugins/docs/skills/xlsx/SKILL.md'))!), /name: xlsx/);
	await assert.rejects(() => pluginFile('acme/source', 'main', 'README.md'), /commit/);

	const engineering = await installPlugin({ address: 'acme/source/plugins/engineering' });
	const before = await previewPlugin({ plugin: engineering.id });
	assert.deepEqual(before.installed, { sha: engineering.sha, enabled: true });
	assert.equal(before.update, null);

	writeFileSync(path.join(source, 'plugins/engineering/skills/tdd/SKILL.md'), skill('tdd').replace('Instructions', 'Better instructions'));
	git(source, 'add', '.');
	git(source, '-c', 'commit.gpgsign=false', 'commit', '-qm', 'Newer tdd');
	const newer = git(source, 'rev-parse', 'HEAD');
	const stale = await previewPlugin({ plugin: engineering.id });
	assert.equal(stale.sha, engineering.sha, 'shows what is installed');
	assert.equal(stale.update, newer);
	const updated = await installPlugin({ plugin: engineering.id });
	assert.equal(updated.id, engineering.id);
	assert.equal(updated.sha, newer);
	assert.match(updated.skills[0].instructions, /Better instructions/);
	assert.equal((await previewPlugin({ address: 'acme/source/plugins/engineering' })).update, null);
});

test('GitHub search finds skills by their SKILL.md, keeps each search a while, and says when a search is limited', async () => {
	const found = await searchGitHub('  pdf ');
	assert.deepEqual(found.skills, [{ address: 'acme/source/plugins/docs/skills/pdf', repo: 'acme/source', name: 'pdf', description: 'Does pdf.' }]);
	assert.deepEqual(found.repos, []);
	assert.match(found.problems[0], /limit/);
	assert.deepEqual(await searchGitHub('p'), { skills: [], repos: [], problems: [] }, 'too short to search');
	searched.length = 0;
	await searchGitHub('pdf');
	assert.equal(searched.length, 2, 'a limited search is tried again');
});

test('a plugin packed before files were picked by importance is packed again from its commit, keeping that commit', async () => {
	repos['acme/figures'] = repository('figures', {
		'SKILL.md': `---\nname: figures\ndescription: Draws figures.\n---\nRead \`references/craft.md\` first.`,
		'references/craft.md': '# Craft',
	});
	const installed = await installPlugin({ address: 'acme/figures' });
	assert.deepEqual(installed.skills[0].omitted, []);
	// As an older Anton saved it: no list of what was left out, and the reference lost.
	const { omitted: _omitted, ...old } = installed.skills[0];
	await savePlugin({ ...installed, skills: [{ ...old, files: {} }] });
	await insertSession({ id: 'chat-figures', projectId: null as never, title: 'Figures', model: 'x', reasoning: null, branch: '', baseBranch: '', baseSha: '', planMode: false });
	await primeSkills('chat-figures');
	const figures = pluginSkillsFor('chat-figures').find((skill) => skill.name === 'figures')!;
	assert.equal(figures.files['references/craft.md'], '# Craft');
	const saved = (await previewPlugin({ plugin: installed.id })).installed;
	assert.deepEqual(saved, { sha: installed.sha, enabled: true });
});

test('a stale catalog shows at once, is refreshed behind it, and is kept across restarts', async () => {
	repos['acme/shelf'] = repository('shelf', { 'skills/one/SKILL.md': skill('one') });
	const shelf = repos['acme/shelf'];
	archived.length = 0;
	assert.deepEqual(
		(await catalog('acme/shelf')).filter((item) => item.bundle).map((item) => item.name),
		['shelf/one'],
	);
	assert.deepEqual(archived, ['acme/shelf']);

	// Unchanged on GitHub: refreshed without reading the archive again.
	const clock = Date.now;
	Date.now = () => clock() + 11 * 60_000;
	try {
		await catalog('acme/shelf');
		await catalog('acme/shelf', undefined, true);
		assert.deepEqual(archived, ['acme/shelf']);

		mkdirSync(path.join(shelf, 'skills/two'));
		writeFileSync(path.join(shelf, 'skills/two/SKILL.md'), skill('two'));
		git(shelf, 'add', '.');
		git(shelf, '-c', 'commit.gpgsign=false', 'commit', '-qm', 'Two');
		Date.now = () => clock() + 22 * 60_000;
		const stale = await catalog('acme/shelf');
		assert.deepEqual(stale.filter((item) => item.bundle).map((item) => item.name), ['shelf/one'], 'the stale catalog, not waiting on GitHub');
		await waitUntil(async () => (await catalog('acme/shelf')).some((item) => item.name === 'shelf/two'));
		assert.deepEqual((await catalog('acme/shelf')).filter((item) => item.bundle).map((item) => item.name), ['shelf/one', 'shelf/two']);
	} finally {
		Date.now = clock;
	}

	// A restarted server shows the kept catalog before asking GitHub.
	const latestSha = git(shelf, 'rev-parse', 'HEAD');
	await waitUntil(async () => (await getSetting<{ sha?: string }>(`marketplace-catalog:${JSON.stringify(['acme/shelf', '', null])}`, {})).sha === latestSha);
	const restarted = (await import(`../src/services/settings/plugins.ts?restart=${Date.now()}`)) as typeof import('../src/services/settings/plugins.ts');
	let release = () => {};
	const held = new Promise<void>((resolve) => (release = resolve));
	const resolveRef = host.resolveRef;
	host.resolveRef = async (repo, ref) => (await held, resolveRef(repo, ref));
	try {
		assert.deepEqual((await restarted.catalog('acme/shelf')).filter((item) => item.bundle).map((item) => item.name), ['shelf/one', 'shelf/two']);
	} finally {
		release();
		host.resolveRef = resolveRef;
	}
});

test('a snapshot missing a file it lists is built again', async () => {
	repos['acme/broken'] = repository('broken', { '.claude-plugin/marketplace.json': JSON.stringify({ plugins: [{ name: 'one', source: './one' }] }), 'one/skills/one/SKILL.md': skill('one') });
	const sha = git(repos['acme/broken'], 'rev-parse', 'HEAD');
	const { snapshotFiles } = await import('../src/services/sandbox/repo-snapshot.ts');
	await snapshotFiles('acme/broken', sha);
	rmSync(path.join(dir, 'data', 'snapshots', `acme__broken@${sha}`, 'files', '.claude-plugin'), { recursive: true });
	await assert.rejects(() => catalog('acme/broken'), /ENOENT/);
	assert.deepEqual((await catalog('acme/broken')).map((item) => item.name), ['one', 'one/one']);
});

test('evicting old snapshots leaves a build still unpacking alone, and clears an abandoned one', async () => {
	const snapshots = path.join(dir, 'data', 'snapshots');
	const old = new Date(Date.now() - 2 * 60 * 60_000);
	for (let index = 0; index < 12; index += 1) {
		mkdirSync(path.join(snapshots, `acme__old${index}@x`), { recursive: true });
		writeFileSync(path.join(snapshots, `acme__old${index}@x`, 'index.json'), '[]');
		utimesSync(path.join(snapshots, `acme__old${index}@x`, 'index.json'), old, old);
	}
	const building = path.join(snapshots, 'acme__busy@y.partial-1-1');
	const abandoned = path.join(snapshots, 'acme__gone@z.partial-1-1');
	mkdirSync(path.join(building, 'files'), { recursive: true });
	mkdirSync(abandoned, { recursive: true });
	utimesSync(abandoned, old, old);
	repos['acme/fresh'] = repository('fresh', { 'skills/fresh/SKILL.md': skill('fresh') });
	const { snapshotFiles } = await import('../src/services/sandbox/repo-snapshot.ts');
	await snapshotFiles('acme/fresh', git(repos['acme/fresh'], 'rev-parse', 'HEAD'));
	assert.equal(existsSync(building), true);
	assert.equal(existsSync(abandoned), false);
	assert.equal(readdirSync(snapshots).filter((name) => !name.includes('.partial-')).length, 10, 'old snapshots are still evicted');
});

test('a refresh with the marketplace unchanged browses bundles from other repos again, and a changed catalog is announced', async () => {
	repos['acme/follow'] = repository('follow', { 'skills/lead/SKILL.md': skill('lead') });
	const follow = repos['acme/follow'];
	repos['acme/listing'] = repository('listing', {
		'.claude-plugin/marketplace.json': JSON.stringify({ plugins: [{ name: 'follow', source: { source: 'github', repo: 'acme/follow' } }] }),
	});
	const first = git(follow, 'rev-parse', 'HEAD');
	assert.deepEqual((await catalog('acme/listing', 'follow')).map((item) => [item.name, item.source.ref]), [['follow/lead', first]]);
	writeFileSync(path.join(follow, 'skills/lead/SKILL.md'), skill('lead').replace('Instructions', 'Newer instructions'));
	git(follow, 'add', '.');
	git(follow, '-c', 'commit.gpgsign=false', 'commit', '-qm', 'Newer');
	const { onChange } = await import('../src/core/changes.ts');
	const changes: string[] = [];
	const stop = onChange((change) => changes.push(change.kind));
	const clock = Date.now;
	Date.now = () => clock() + 11 * 60_000;
	try {
		const installed = await installPlugin({ marketplace: 'acme/listing', name: 'follow/lead' });
		assert.equal(installed.sha, git(follow, 'rev-parse', 'HEAD'), 'not the commit first browsed');
		assert.deepEqual(changes, [], 'the listing itself did not change');
		writeFileSync(path.join(repos['acme/listing'], 'README.md'), 'Listing');
		git(repos['acme/listing'], 'add', '.');
		git(repos['acme/listing'], '-c', 'commit.gpgsign=false', 'commit', '-qm', 'Readme');
		Date.now = () => clock() + 22 * 60_000;
		await catalog('acme/listing');
		await waitUntil(() => changes.length > 0);
		assert.deepEqual(changes, ['catalog']);
	} finally {
		Date.now = clock;
		stop();
	}
});

test('an expired request for a browsed bundle from another repo still lists its skills while the refresh runs', async () => {
	repos['acme/far'] = repository('far', { 'skills/far/SKILL.md': skill('far') });
	repos['acme/near'] = repository('near', {
		'.claude-plugin/marketplace.json': JSON.stringify({ plugins: [{ name: 'far', source: { source: 'github', repo: 'acme/far' } }] }),
	});
	assert.deepEqual((await catalog('acme/near', 'far')).map((item) => item.name), ['far/far']);
	const clock = Date.now;
	Date.now = () => clock() + 11 * 60_000;
	const { appDb } = await import('../src/db/client.ts');
	const db = await appDb();
	const execute = db.execute;
	let release = () => {};
	const held = new Promise<void>((resolve) => (release = resolve));
	let reading = () => {};
	const read = new Promise<void>((resolve) => (reading = resolve));
	// Holds this request's read of what is installed until the refresh it started has settled.
	db.execute = (async (statement: Parameters<typeof execute>[0]) => {
		if (statement === 'SELECT * FROM plugins ORDER BY installed_at') {
			db.execute = execute;
			reading();
			await held;
		}
		return execute.call(db, statement);
	}) as typeof execute;
	try {
		const expired = catalog('acme/near', 'far');
		await read;
		// A second request waits on the same refresh; once it answers, the refresh has replaced the catalog.
		await catalog('acme/near', undefined, true);
		release();
		assert.deepEqual((await expired).map((item) => item.name), ['far/far']);
		assert.deepEqual((await catalog('acme/near', 'far')).map((item) => item.name), ['far/far'], 'browsed again after the refresh');
	} finally {
		db.execute = execute;
		release();
		Date.now = clock;
	}
});

test('marketplaces whose paths differ only in case keep their own catalogs', async () => {
	repos['acme/cased'] = repository('cased', { 'Skills/upper/SKILL.md': skill('upper'), 'skills/lower/SKILL.md': skill('lower') });
	const names = async (address: string, current = false) => (await catalog(address, undefined, current)).filter((item) => item.bundle).map((item) => item.name.split('/').pop());
	assert.deepEqual(await names('acme/cased/Skills'), ['upper']);
	assert.deepEqual(await names('acme/cased/skills', true), ['lower']);
	assert.deepEqual(await names('ACME/cased/skills'), ['lower'], 'the repository name is not case-sensitive');
});

test('snapshotFiles unpacks multi-directory repositories with >32 files intact and sorted', async () => {
	const files: Record<string, string> = {};
	for (let i = 0; i < 45; i += 1) files[`dir${i % 5}/sub${i % 3}/file-${String(i).padStart(2, '0')}.txt`] = `payload-${i}`;
	repos['acme/many'] = repository('many', files);
	const sha = git(repos['acme/many'], 'rev-parse', 'HEAD');
	const { snapshotFiles } = await import('../src/services/sandbox/repo-snapshot.ts');
	const snap = await snapshotFiles('acme/many', sha);
	assert.equal(snap.paths.length, 45);
	assert.deepEqual(snap.paths, [...snap.paths].sort((a, b) => (a < b ? -1 : 1)));
	assert.equal(new TextDecoder().decode((await snap.read('dir0/sub0/file-00.txt'))!), 'payload-0');
	assert.equal(new TextDecoder().decode((await snap.read('dir4/sub2/file-44.txt'))!), 'payload-44');
});
