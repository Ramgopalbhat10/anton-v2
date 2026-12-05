import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

const dir = mkdtempSync(path.join(os.tmpdir(), 'anton-plugin-skills-'));
process.env.ANTON_DATA_DIR = path.join(dir, 'data');
after(() => rmSync(dir, { recursive: true, force: true }));

const { savePlugin } = await import('../src/db/plugins.ts');
const { insertSession } = await import('../src/db/sessions.ts');
const { primeSkills, pluginSkillsFor, setEnabled } = await import('../src/services/settings/plugins.ts');

const chat = (id: string) => insertSession({ id, projectId: null as never, title: id, model: 'x', reasoning: null, branch: '', baseBranch: '', baseSha: '', planMode: false });

test('every task shares one copy of the installed skills, read again when the plugins change', async () => {
	const plugin = await savePlugin({
		id: 'big',
		name: 'big',
		description: 'A plugin with a large reference file.',
		source: { repo: 'acme/skills', path: '', ref: null },
		sha: 'abc',
		marketplace: null,
		pick: null,
		skills: [{ name: 'diagrams', description: 'Draws diagrams.', instructions: 'Draw.', files: { 'reference.md': { text: 'x'.repeat(100_000) } }, folder: 'diagrams', omitted: [] }],
		mcpServers: [],
		skipped: [],
	});
	await chat('first');
	await chat('second');
	await primeSkills('first');
	await primeSkills('second');
	const [first] = pluginSkillsFor('first');
	assert.equal(first?.name, 'diagrams');
	// The same object, not an equal copy: a copy per task is what ran the server out of memory.
	assert.equal(pluginSkillsFor('second')[0], first);

	await setEnabled(plugin.id, false);
	await primeSkills('second');
	assert.deepEqual(pluginSkillsFor('second'), []);
	// A task primed before the change keeps what it had until it is primed again.
	assert.equal(pluginSkillsFor('first')[0], first);
});
