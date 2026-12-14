import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { localSandboxProvider } from '../src/providers/local/sandbox.ts';
import { copySkillFiles, copySkillFilesSoon, skillFilesReady, skillsDir } from '../src/services/sandbox/skill-files.ts';

const dir = mkdtempSync(path.join(os.tmpdir(), 'anton-skill-files-'));
after(() => rmSync(dir, { recursive: true, force: true }));

test("installed skills' files are copied into the sandbox, and copied again only when they change", async () => {
	const { machine } = await localSandboxProvider(dir).acquire({ key: 'skills', state: null, image: null, baseImage: null, ports: [], resources: { runtime: 'container', cpu: 1, memoryMiB: 1024, idleTimeoutMs: 60_000, lifetimeMs: 60_000, regions: [], allowedDomains: [] } });
	const anatomy = {
		name: 'anatomy',
		description: 'Builds figures.',
		instructions: 'Read references/craft.md.',
		files: { 'references/craft.md': "# Craft\n\nIt's a heredoc's worst case:\nANTON_SKILL_FILE\n", 'kit/logo.bin': new Uint8Array([0, 1, 2, 255]) },
	};
	await copySkillFiles(machine, [anatomy, { name: 'plain', description: 'No files.', instructions: 'Nothing.', files: {} }]);
	const root = skillsDir(machine);
	assert.equal(readFileSync(path.join(root, 'anatomy/references/craft.md'), 'utf8'), anatomy.files['references/craft.md']);
	assert.deepEqual([...readFileSync(path.join(root, 'anatomy/kit/logo.bin'))], [0, 1, 2, 255]);

	// An unchanged copy is left alone; a changed skill replaces it.
	await machine.exec(`touch ${root}/anatomy/scratch`);
	await copySkillFiles(machine, [anatomy]);
	assert.equal((await machine.exec(`test -e ${root}/anatomy/scratch`)).exitCode, 0);
	await copySkillFiles(machine, [{ ...anatomy, files: { 'references/craft.md': 'new' } }]);
	assert.equal(readFileSync(path.join(root, 'anatomy/references/craft.md'), 'utf8'), 'new');
	assert.notEqual((await machine.exec(`test -e ${root}/anatomy/scratch`)).exitCode, 0);
});

test('a sandbox starts without waiting for the copy, and an activated skill waits for it to finish', async () => {
	const { machine } = await localSandboxProvider(dir).acquire({ key: 'soon', state: null, image: null, baseImage: null, ports: [], resources: { runtime: 'container', cpu: 1, memoryMiB: 1024, idleTimeoutMs: 60_000, lifetimeMs: 60_000, regions: [], allowedDomains: [] } });
	const big = { name: 'big', description: 'Many files.', instructions: 'Read them.', files: Object.fromEntries(Array.from({ length: 40 }, (_, index) => [`references/${index}.md`, 'x'.repeat(20_000)])) };
	const problems: unknown[] = [];
	copySkillFilesSoon('task-soon', machine, [big], (error) => problems.push(error));
	// Nothing half-written shows meanwhile: the folder appears whole or not at all.
	const during = await machine.exec(`ls ${skillsDir(machine)}/big/references 2>/dev/null | wc -l`);
	const count = (typeof during.stdout === 'string' ? during.stdout : new TextDecoder().decode(during.stdout)).trim();
	assert.ok(['0', '40'].includes(count), `saw ${count} files`);
	await skillFilesReady('task-soon');
	assert.deepEqual(problems, []);
	assert.equal(readFileSync(path.join(skillsDir(machine), 'big/references/39.md'), 'utf8').length, 20_000);
	// A task with no copy running is ready at once.
	await skillFilesReady('no-such-task');
});

test('tar.gz packaging handles USTAR prefix splits, PAX long and UTF-8 paths, empty files, and rejects unsafe paths', async () => {
	const { packTarGz } = await import('../src/services/sandbox/skill-files.ts');
	const { existsSync } = await import('node:fs');
	const { machine } = await localSandboxProvider(dir).acquire({ key: 'edge-tar', state: null, image: null, baseImage: null, ports: [], resources: { runtime: 'container', cpu: 1, memoryMiB: 1024, idleTimeoutMs: 60_000, lifetimeMs: 60_000, regions: [], allowedDomains: [] } });

	const ustarSplitPath = `${'folder/'.repeat(18)}split.md`; // >100 chars, <=155 prefix + <=100 name
	const paxLongPath = `${'very-long-segment-name/'.repeat(13)}deep.txt`; // >280 chars
	const utf8Path = 'references/résumé-日本語.md';
	const bin = new Uint8Array([0, 255, 13, 10, 42]);
	const edge = {
		name: 'edge',
		description: 'Edge cases.',
		instructions: 'Check paths.',
		files: {
			[ustarSplitPath]: 'split content',
			[paxLongPath]: 'deep pax content',
			[utf8Path]: 'utf8 content',
			'empty.txt': '',
			'raw.bin': bin,
		},
	};
	await copySkillFiles(machine, [edge]);
	const root = path.join(skillsDir(machine), 'edge');
	assert.equal(readFileSync(path.join(root, ustarSplitPath), 'utf8'), 'split content');
	assert.equal(readFileSync(path.join(root, paxLongPath), 'utf8'), 'deep pax content');
	assert.equal(readFileSync(path.join(root, utf8Path), 'utf8'), 'utf8 content');
	assert.equal(readFileSync(path.join(root, 'empty.txt'), 'utf8'), '');
	assert.deepEqual(new Uint8Array(readFileSync(path.join(root, 'raw.bin'))), bin);
	assert.equal(existsSync(path.join(skillsDir(machine), 'PaxHeader')), false);

	assert.throws(() => packTarGz([{ path: '../escape.txt', content: new Uint8Array(1) }]), /Invalid skill archive path/);
	assert.throws(() => packTarGz([{ path: '/abs.txt', content: new Uint8Array(1) }]), /Invalid skill archive path/);
	assert.throws(() => packTarGz([{ path: 'bad\0name.txt', content: new Uint8Array(1) }]), /Invalid skill archive path/);
});
