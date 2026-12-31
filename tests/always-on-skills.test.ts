import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import type { GitHost } from '../src/core/ports.ts';

const dir = mkdtempSync(path.join(os.tmpdir(), 'anton-always-on-'));
process.env.ANTON_DATA_DIR = path.join(dir, 'data');
after(() => rmSync(dir, { recursive: true, force: true }));

const { savePlugin } = await import('../src/db/plugins.ts');
const { insertSession } = await import('../src/db/sessions.ts');
const { getSpace, insertSpace, updateSpace } = await import('../src/db/spaces.ts');
const { setProviders } = await import('../src/providers/index.ts');
const { listedSkillsFor, offeredSkills, primeSkills, projectSkills } = await import('../src/services/settings/plugins.ts');
const { alwaysOnSkillsPrompt } = await import('../src/agents/coder/prompts.ts');

const repoFiles: Record<string, string> = { '.agents/skills/house-style/SKILL.md': '---\nname: house-style\ndescription: How we write code here.\n---\nUse tabs.' };
const git: Partial<GitHost> = {
	branchHead: async () => 'abc123',
	tree: async () => Object.keys(repoFiles),
	file: async (_repo, _sha, file) => new TextEncoder().encode(repoFiles[file] ?? ''),
};
setProviders({ sandbox: {} as never, store: {} as never, git: git as GitHost, models: {} as never, subscriptions: [] });

const skill = (name: string, instructions: string, files: Record<string, { text: string }> = {}) => ({ name, description: `${name} skill.`, instructions, files, folder: name, omitted: [] });
const thread = (id: string, spaceId: string | null) =>
	insertSession({ id, projectId: null as never, title: id, model: 'x', reasoning: null, branch: '', baseBranch: '', baseSha: '', planMode: false, spaceId });

test("a project's pinned skills go in its threads' system prompt, and only those with files stay listed", async () => {
	await savePlugin({
		id: 'pack',
		name: 'pack',
		description: 'Three skills.',
		source: { repo: 'acme/skills', path: '', ref: null },
		sha: 'abc',
		marketplace: null,
		pick: null,
		skills: [skill('caveman', 'Talk briefly.'), skill('diagrams', 'Draw boxes.', { 'reference.md': { text: 'Shapes.' } }), skill('review', 'Review code.')],
		mcpServers: [],
		skipped: [],
	});
	const spaceId = await insertSpace({ name: 'Pinned', icon: null, goal: '' });
	await updateSpace(spaceId, { alwaysOnSkills: ['caveman', 'diagrams', 'repo-only'] });
	assert.deepEqual((await getSpace(spaceId))?.alwaysOnSkills, ['caveman', 'diagrams', 'repo-only']);

	await thread('in-project', spaceId);
	await thread('outside', null);
	await primeSkills('in-project');
	await primeSkills('outside');
	const prompt = alwaysOnSkillsPrompt('in-project');
	assert.match(prompt, /<always_on_skills>[\s\S]*<skill name="caveman">\nTalk briefly\.\n<\/skill>/);
	assert.match(prompt, /<skill name="diagrams">\nIts supporting files are in \.\.\/skills\/diagrams\/ in the sandbox/);
	assert.doesNotMatch(prompt, /review|repo-only/);
	assert.deepEqual(listedSkillsFor('in-project', false).map((item) => item.name), ['diagrams', 'review']);
	assert.deepEqual(offeredSkills('in-project').map((item) => item.name), ['diagrams', 'review']);
	assert.equal(alwaysOnSkillsPrompt('outside'), '', 'a task or chat outside the project gets none');

	// A thread primed before an unpin keeps its prompt until its next message primes it again.
	await updateSpace(spaceId, { alwaysOnSkills: [] });
	assert.match(alwaysOnSkillsPrompt('in-project'), /caveman/);
	await primeSkills('in-project');
	assert.equal(alwaysOnSkillsPrompt('in-project'), '');
});

test("a project can pin its repositories' own skills and the installed ones, the repository's winning a name", async () => {
	repoFiles['.claude/skills/caveman/SKILL.md'] = '---\nname: caveman\ndescription: The repo caveman.\n---\nGrunt.';
	const skills = await projectSkills([{ repoFullName: 'acme/api', defaultBranch: 'main' }]);
	assert.deepEqual(
		skills.map(({ name, from }) => [name, from]),
		[['house-style', 'acme/api'], ['caveman', 'acme/api'], ['diagrams', 'Installed'], ['review', 'Installed']],
	);
	assert.equal(skills[0]?.tokens, 3);
});
