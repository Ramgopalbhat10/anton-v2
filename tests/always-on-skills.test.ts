import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

const dir = mkdtempSync(path.join(os.tmpdir(), 'anton-always-on-'));
process.env.ANTON_DATA_DIR = path.join(dir, 'data');
after(() => rmSync(dir, { recursive: true, force: true }));

const { savePlugin } = await import('../src/db/plugins.ts');
const { insertSession } = await import('../src/db/sessions.ts');
const { alwaysOnSkills, listedSkillsFor, offeredSkills, primeSkills, setAlwaysOnSkills } = await import('../src/services/settings/plugins.ts');
const { alwaysOnSkillsPrompt } = await import('../src/agents/coder/prompts.ts');

const skill = (name: string, instructions: string, files: Record<string, { text: string }> = {}) => ({ name, description: `${name} skill.`, instructions, files, folder: name, omitted: [] });

test('pinned skills go in the system prompt, and only those with files stay listed for activate_skill', async () => {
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
	await assert.rejects(() => setAlwaysOnSkills(['bad_name']), /lowercase letters/);
	assert.deepEqual(await setAlwaysOnSkills(['/Caveman', 'caveman', 'diagrams', 'repo-only']), ['caveman', 'diagrams', 'repo-only']);
	assert.deepEqual(await alwaysOnSkills(), ['caveman', 'diagrams', 'repo-only']);

	await insertSession({ id: 'chat', projectId: null as never, title: 'chat', model: 'x', reasoning: null, branch: '', baseBranch: '', baseSha: '', planMode: false });
	await primeSkills('chat');
	const prompt = alwaysOnSkillsPrompt('chat');
	assert.match(prompt, /<always_on_skills>[\s\S]*<skill name="caveman">\nTalk briefly\.\n<\/skill>/);
	assert.match(prompt, /<skill name="diagrams">\nIts supporting files are in \.\.\/skills\/diagrams\/ in the sandbox/);
	assert.doesNotMatch(prompt, /review|repo-only/);
	assert.deepEqual(listedSkillsFor('chat', false).map((item) => item.name), ['diagrams', 'review']);
	assert.deepEqual(offeredSkills('chat').map((item) => item.name), ['diagrams', 'review']);

	// A task primed before an unpin keeps its prompt until its next message primes it again.
	await setAlwaysOnSkills([]);
	assert.match(alwaysOnSkillsPrompt('chat'), /caveman/);
	await primeSkills('chat');
	assert.equal(alwaysOnSkillsPrompt('chat'), '');
	assert.deepEqual(listedSkillsFor('chat', false).map((item) => item.name), ['caveman', 'diagrams', 'review']);
});
