import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

const dir = mkdtempSync(path.join(os.tmpdir(), 'anton-ckpt-incr-'));
process.env.ANTON_DATA_DIR = path.join(dir, 'data');
after(() => rmSync(dir, { recursive: true, force: true }));

const { getProviders, setProviders } = await import('../src/providers/index.ts');
const { localSandboxProvider } = await import('../src/providers/local/sandbox.ts');
const { diskStore } = await import('../src/providers/disk/store.ts');
const { upsertProject } = await import('../src/db/projects.ts');
const { insertSession, updateSession } = await import('../src/db/sessions.ts');
const { changes, checkpointChanges } = await import('../src/services/git/git.ts');
const { applyFiles, readBlob, saveCheckpoint } = await import('../src/services/git/checkpoints.ts');

const local = localSandboxProvider(path.join(dir, 'sb'));
const rawStore = diskStore(path.join(dir, 'objects'));

let hasCalls = 0;
let putCalls = 0;
setProviders({
	sandbox: local,
	store: {
		...rawStore,
		async has(key) {
			hasCalls += 1;
			return rawStore.has(key);
		},
		async put(key, body, ct) {
			putCalls += 1;
			return rawStore.put(key, body, ct);
		},
	},
	git: {} as never,
	models: { name: 'test', list: async () => [] },
});

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

test('checkpointChanges matches separate changes(base) and changes(base, pushed) calls across valid, invalid, and null pushedSha', async () => {
	const { machine } = await local.acquire({
		key: 'ckpt-git',
		state: null,
		image: null,
		baseImage: null,
		ports: [],
		resources: { runtime: 'container', cpu: 1, memoryMiB: 1024, idleTimeoutMs: 60_000, lifetimeMs: 60_000, regions: [], allowedDomains: [] },
	});
	const repo = `${machine.root}/repo`;
	mkdirSync(repo, { recursive: true });
	git(repo, 'init', '-q', '-b', 'main');
	git(repo, 'config', 'user.email', 'test@example.com');
	git(repo, 'config', 'user.name', 'Test');
	git(repo, 'config', 'commit.gpgsign', 'false');
	writeFileSync(path.join(repo, 'a.txt'), 'v0\n');
	git(repo, 'add', '.');
	git(repo, 'commit', '-q', '-m', 'base');
	const baseSha = git(repo, 'rev-parse', 'HEAD');

	writeFileSync(path.join(repo, 'a.txt'), 'v1\n');
	writeFileSync(path.join(repo, 'b.txt'), 'new\n');
	git(repo, 'add', '-A');
	git(repo, 'commit', '-q', '-m', 'pushed commit');
	const pushedSha = git(repo, 'rev-parse', 'HEAD');

	writeFileSync(path.join(repo, 'b.txt'), 'new updated unpushed\n');

	const [combined, sepWhole, sepSince] = await Promise.all([
		checkpointChanges(machine, baseSha, pushedSha),
		changes(machine, baseSha, null, pushedSha),
		changes(machine, baseSha, pushedSha),
	]);
	assert.equal(combined.pushedSha, pushedSha);
	assert.deepEqual(combined.whole, sepWhole);
	assert.deepEqual(combined.since, { files: sepSince.files, patch: sepSince.patch });

	const missingPushed = await checkpointChanges(machine, baseSha, 'a'.repeat(40));
	assert.equal(missingPushed.pushedSha, null);
	assert.equal(missingPushed.since, null);
	assert.deepEqual(missingPushed.whole, await changes(machine, baseSha));

	const nullPushed = await checkpointChanges(machine, baseSha, null);
	assert.equal(nullPushed.pushedSha, null);
	assert.equal(nullPushed.since, null);
	assert.deepEqual(nullPushed.whole, await changes(machine, baseSha));
});

test('saveCheckpoint skips reading and checking storage for unchanged regular files while keeping modified files and symlinks accurate', async () => {
	const project = await upsertProject('acme/demo', 'main');
	const { machine } = await local.acquire({
		key: 'ckpt-incr',
		state: null,
		image: null,
		baseImage: null,
		ports: [],
		resources: { runtime: 'container', cpu: 1, memoryMiB: 1024, idleTimeoutMs: 60_000, lifetimeMs: 60_000, regions: [], allowedDomains: [] },
	});
	const repo = `${machine.root}/repo`;
	mkdirSync(repo, { recursive: true });
	git(repo, 'init', '-q', '-b', 'main');
	git(repo, 'config', 'user.email', 'test@example.com');
	git(repo, 'config', 'user.name', 'Test');
	git(repo, 'config', 'commit.gpgsign', 'false');
	writeFileSync(path.join(repo, 'base.txt'), 'base\n');
	writeFileSync(path.join(repo, 'todelete.txt'), 'bye\n');
	git(repo, 'add', '.');
	git(repo, 'commit', '-q', '-m', 'base');
	const baseSha = git(repo, 'rev-parse', 'HEAD');

	for (let i = 0; i < 12; i += 1) {
		writeFileSync(path.join(repo, `keep_${i}.txt`), `unchanged-${i}\n`);
	}
	writeFileSync(path.join(repo, 'edit.txt'), 'turn1\n');
	symlinkSync('missing-target', path.join(repo, 'dangling-link'));
	unlinkSync(path.join(repo, 'todelete.txt'));
	git(repo, 'add', '-A');
	git(repo, 'commit', '-q', '-m', 'turn1');
	const pushedSha = git(repo, 'rev-parse', 'HEAD');

	await insertSession({
		id: 'sess-incr',
		projectId: project.id,
		title: 'Incr',
		model: 'x',
		reasoning: null,
		branch: 'main',
		baseBranch: 'main',
		baseSha,
		planMode: false,
	});
	await updateSession('sess-incr', { pushedSha });

	const first = await saveCheckpoint('sess-incr', machine);
	assert.equal(first.files.length, 15);

	// Turn 2: edit 1 file; keep_0..11, todelete.txt, and dangling-link are unchanged.
	writeFileSync(path.join(repo, 'edit.txt'), 'turn2\n');
	const readPaths: string[] = [];
	const origRead = getProviders();
	const instrumentedMachine = {
		...machine,
		async readFile(filePath: string) {
			readPaths.push(path.basename(filePath));
			return machine.readFile!(filePath);
		},
	};
	hasCalls = 0;
	putCalls = 0;
	const second = await saveCheckpoint('sess-incr', instrumentedMachine);
	assert.deepEqual(readPaths, ['edit.txt'], 'only the changed regular file is read');
	assert.equal(hasCalls, 2, 'store.has called only for the modified file and the symlink');
	assert.equal(second.files.length, 15);
	const editEntry = second.files.find((f) => f.path === 'edit.txt')!;
	assert.equal(new TextDecoder().decode((await readBlob(editEntry.blob!))!), 'turn2\n');
	const linkEntry = second.files.find((f) => f.path === 'dangling-link')!;
	assert.equal(new TextDecoder().decode((await readBlob(linkEntry.blob!))!), 'missing-target');

	// Verify restore via applyFiles reconstructs turn 2 state cleanly.
	writeFileSync(path.join(repo, 'edit.txt'), 'dirty\n');
	unlinkSync(path.join(repo, 'keep_0.txt'));
	const skipped = await applyFiles(machine, second.files);
	assert.deepEqual(skipped, []);
	assert.equal(new TextDecoder().decode((await machine.readFile!(path.join(repo, 'edit.txt')))!), 'turn2\n');
	assert.equal(new TextDecoder().decode((await machine.readFile!(path.join(repo, 'keep_0.txt')))!), 'unchanged-0\n');
	assert.equal(origRead.store.name, 'disk');
});
