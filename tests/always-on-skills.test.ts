import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import type { GitHost } from '../src/core/ports.ts';

const dir = mkdtempSync(path.join(os.tmpdir(), 'anton-always-on-'));
process.env.ANTON_DATA_DIR = path.join(dir, 'data');
after(() => rmSync(dir, { recursive: true, force: true }));

const { normalizeSkillName } = await import('../src/core/plugins.ts');
const { savePlugin } = await import('../src/db/plugins.ts');
const { upsertProject } = await import('../src/db/projects.ts');
const { insertSession } = await import('../src/db/sessions.ts');
const { saveEval } = await import('../src/db/skill-evals.ts');
const { setProviders } = await import('../src/providers/index.ts');
const {
	alwaysOnSkills,
	alwaysOnSkillsFor,
	forgetPrimedSkills,
	offeredSkills,
	onDemandSkillsFor,
	pluginSkillsFor,
	pluginsView,
	primeIncognitoSkills,
	primeSkills,
	removePlugin,
	sessionSkills,
	setAlwaysOnSkill,
	setEnabled,
	skillsFor,
} = await import('../src/services/settings/plugins.ts');
const { alwaysOnSkillsPrompt } = await import('../src/agents/coder/prompts.ts');
const { pluginRoutes } = await import('../src/routes/plugins.ts');

const repoSkillFiles: Record<string, string> = {
	'.agents/skills/caveman/SKILL.md': '---\nname: caveman\ndescription: Repo caveman rules.\n---\nRepo caveman instructions.',
	'.agents/skills/caveman/references/guide.md': 'Guide text',
};

const fakeGit: Partial<GitHost> = {
	tree: async () => Object.keys(repoSkillFiles),
	file: async (_repo, _sha, filePath) => {
		const content = repoSkillFiles[filePath];
		if (content === undefined) throw new Error(`missing ${filePath}`);
		return new TextEncoder().encode(content);
	},
};

setProviders({ sandbox: {} as never, store: {} as never, git: fakeGit as GitHost, models: {} as never, subscriptions: [] });

test('normalizeSkillName strips leading slashes, lowercases, and rejects invalid names', () => {
	assert.equal(normalizeSkillName('caveman'), 'caveman');
	assert.equal(normalizeSkillName('  /PonyTail  '), 'ponytail');
	assert.equal(normalizeSkillName('///my-skill-2'), 'my-skill-2');
	assert.equal(normalizeSkillName(''), null);
	assert.equal(normalizeSkillName('bad_name'), null);
	assert.equal(normalizeSkillName('bad--name'), null);
	assert.equal(normalizeSkillName('a'.repeat(65)), null);
	assert.equal(normalizeSkillName('a'.repeat(64)), 'a'.repeat(64));
});

test('always-on persistence, validation, deduplication, pluginsView, and removePlugin pruning', async () => {
	await savePlugin({
		id: 'p1',
		name: 'pack-one',
		description: 'First pack',
		source: { repo: 'acme/one', path: '', ref: null },
		sha: '1'.repeat(40),
		marketplace: null,
		pick: null,
		skills: [
			{ name: 'caveman', description: 'Installed caveman.', instructions: 'Talk briefly.', files: { 'notes.md': { text: 'note' } }, folder: 'caveman', omitted: [] },
			{ name: 'ponytail', description: 'Tie it back.', instructions: 'Keep code neat.', files: {}, folder: 'ponytail', omitted: [] },
		],
		mcpServers: [],
		skipped: [],
	});
	await savePlugin({
		id: 'p2',
		name: 'pack-two',
		description: 'Second pack',
		source: { repo: 'acme/two', path: '', ref: null },
		sha: '2'.repeat(40),
		marketplace: null,
		pick: null,
		skills: [{ name: 'caveman', description: 'Backup caveman.', instructions: 'Backup.', files: {}, folder: 'caveman', omitted: [] }],
		mcpServers: [],
		skipped: [],
	});

	await assert.rejects(() => setAlwaysOnSkill('bad_name!', true), /lowercase letters/);
	assert.deepEqual(await setAlwaysOnSkill('/Caveman', true), ['caveman']);
	assert.deepEqual(await setAlwaysOnSkill('caveman', true), ['caveman']);
	assert.deepEqual(await setAlwaysOnSkill('ponytail', true), ['caveman', 'ponytail']);
	assert.deepEqual(await setAlwaysOnSkill('repo-only', true), ['caveman', 'ponytail', 'repo-only']);
	assert.deepEqual(await alwaysOnSkills(), ['caveman', 'ponytail', 'repo-only']);

	const view = await pluginsView();
	const p1 = view.find((item) => item.id === 'p1')!;
	assert.deepEqual(p1.skills.map((skill) => [skill.name, skill.alwaysOn, skill.tokens]), [
		['caveman', true, Math.ceil('Talk briefly.'.length / 4)],
		['ponytail', true, Math.ceil('Keep code neat.'.length / 4)],
	]);

	// Removing p1 prunes `ponytail` (no longer installed anywhere) but keeps `caveman` (still in p2) and `repo-only`.
	await removePlugin('p1');
	assert.deepEqual(await alwaysOnSkills(), ['caveman', 'repo-only']);

	// Removing p2 leaves `repo-only` untouched because it was never owned by an installed plugin.
	await removePlugin('p2');
	assert.deepEqual(await alwaysOnSkills(), ['repo-only']);

	assert.deepEqual(await setAlwaysOnSkill('repo-only', false), []);
});

test('priming, shadowing, disabled plugins, eval withholding, offeredSkills exclusion, and prompt formatting', async () => {
	await savePlugin({
		id: 'installed-pack',
		name: 'installed-pack',
		description: 'Installed skills',
		source: { repo: 'acme/installed', path: '', ref: null },
		sha: 'a'.repeat(40),
		marketplace: null,
		pick: null,
		skills: [
			{ name: 'caveman', description: 'Installed caveman.', instructions: 'Installed instructions.', files: {}, folder: 'caveman', omitted: [] },
			{ name: 'helper', description: 'Helper skill.', instructions: 'Be helpful.', files: { 'ref/a.md': { text: 'a' }, 'ref/b.md': { text: 'b' }, 'root.txt': { text: 'r' } }, folder: 'helper', omitted: [] },
			{ name: 'ondemand', description: 'On demand.', instructions: 'Run later.', files: {}, folder: 'ondemand', omitted: [] },
		],
		mcpServers: [],
		skipped: [],
	});

	await setAlwaysOnSkill('caveman', true);
	await setAlwaysOnSkill('helper', true);

	const project = await upsertProject('acme/repo', 'main');
	await insertSession({ id: 'repo-task', projectId: project.id, title: 'Repo task', model: 'x', reasoning: null, branch: 'main', baseBranch: 'main', baseSha: 'abc', planMode: false });
	await insertSession({ id: 'eval-without', projectId: project.id, title: 'Eval arm', model: 'x', reasoning: null, branch: 'main', baseBranch: 'main', baseSha: 'abc', planMode: false });
	await saveEval(
		{ id: 'eval-1', skill: 'helper', status: 'running', createdAt: new Date().toISOString(), finishedAt: null, draftFix: null, draftAt: null },
		[],
		[{ id: 'run-1', evalId: 'eval-1', position: 0, caseId: 'c1', caseKind: 'golden', grader: 'model', withSession: 'repo-task', withoutSession: 'eval-without', aIsWith: true, status: 'queued', verdict: null, reason: null, withPatch: null, withoutPatch: null, withCost: null, withoutCost: null, withActivated: null, judgeCost: null, error: null, startedAt: null, decidedAt: null }],
	);

	await primeSkills('repo-task');
	await primeSkills('eval-without');
	await primeIncognitoSkills('inco_test');

	// Repo `.agents/skills/caveman` wins over installed and is included even when workspace=true.
	assert.deepEqual(alwaysOnSkillsFor('repo-task').map((skill) => skill.name), ['caveman', 'helper']);
	assert.equal(alwaysOnSkillsFor('repo-task')[0]!.instructions, 'Repo caveman instructions.');
	assert.deepEqual(onDemandSkillsFor('repo-task', false).map((skill) => skill.name), ['ondemand']);
	assert.deepEqual(offeredSkills('repo-task').map((skill) => skill.name), ['ondemand']);
	// `skillsFor` and `pluginSkillsFor` keep always-on skills so sandbox file copying still ships their files.
	assert.deepEqual(skillsFor('repo-task', false).map((skill) => skill.name), ['caveman', 'helper', 'ondemand']);
	assert.deepEqual(pluginSkillsFor('repo-task').map((skill) => skill.name), ['helper', 'ondemand']);

	assert.deepEqual(
		(await sessionSkills('repo-task')).map((skill) => [skill.name, skill.alwaysOn]),
		[
			['caveman', true],
			['helper', true],
			['ondemand', false],
		],
	);

	// Withheld eval arm omits `helper` even though it is always-on.
	assert.deepEqual(alwaysOnSkillsFor('eval-without').map((skill) => skill.name), ['caveman']);

	// Prompt formatting: repo skill shows folder regardless of hasSandbox; installed skill shows ../skills/ only with sandbox.
	const noSandboxPrompt = alwaysOnSkillsPrompt('repo-task', false);
	assert.match(noSandboxPrompt, /^\n\n<always_on_skills>\n/);
	assert.match(noSandboxPrompt, /<skill name="caveman">\nSupporting files in \.agents\/skills\/caveman\/: references\/ guide\.md\n<skill_instructions>\nRepo caveman instructions\.\n<\/skill_instructions>\n<\/skill>/);
	assert.match(noSandboxPrompt, /<skill name="helper">\n<skill_instructions>\nBe helpful\.\n<\/skill_instructions>\n<\/skill>/);
	assert.doesNotMatch(noSandboxPrompt, /\.\.\/skills\/helper/);

	const sandboxPrompt = alwaysOnSkillsPrompt('repo-task', true);
	assert.match(sandboxPrompt, /Supporting files in \.\.\/skills\/helper\/: ref\/ a\.md, b\.md; root\.txt/);
	assert.match(sandboxPrompt, /<\/always_on_skills>$/);

	// Incognito gets installed always-on skills (no repo context).
	assert.deepEqual(alwaysOnSkillsFor('inco_test').map((skill) => skill.name), ['caveman', 'helper']);
	assert.equal(alwaysOnSkillsFor('inco_test')[0]!.instructions, 'Installed instructions.');
	forgetPrimedSkills('inco_test');
	assert.deepEqual(alwaysOnSkillsFor('inco_test'), []);
	assert.equal(alwaysOnSkillsPrompt('inco_test', false), '');

	// Disabling the plugin removes installed always-on skills while keeping the repo's own.
	await setEnabled('installed-pack', false);
	await primeSkills('repo-task');
	assert.deepEqual(alwaysOnSkillsFor('repo-task').map((skill) => skill.name), ['caveman']);
});

test('pluginRoutes serves GET /api/plugins and PUT /api/plugins/always-on with validation', async () => {
	const { Hono } = await import('hono');
	const { statusOf } = await import('../src/core/errors.ts');
	const app = new Hono();
	app.onError((error, c) => c.json({ error: error.message }, statusOf(error) as 400 | 404 | 409 | 500));
	app.route('/', pluginRoutes);
	const put = (payload: unknown) =>
		app.request('/api/plugins/always-on', {
			method: 'PUT',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(payload),
		});

	const ok = await put({ skill: '/Ponytail', alwaysOn: true });
	assert.equal(ok.status, 200);
	const okBody = (await ok.json()) as { plugins: unknown[]; alwaysOn: string[] };
	assert.ok(okBody.alwaysOn.includes('ponytail'));
	assert.ok(Array.isArray(okBody.plugins));

	const get = await app.request('/api/plugins');
	assert.equal(get.status, 200);
	const getBody = (await get.json()) as { alwaysOn: string[] };
	assert.ok(getBody.alwaysOn.includes('ponytail'));

	const bad = await put({ skill: 'invalid name!', alwaysOn: true });
	assert.equal(bad.status, 400);
});
