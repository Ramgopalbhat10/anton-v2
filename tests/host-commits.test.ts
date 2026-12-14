import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

const dir = mkdtempSync(path.join(os.tmpdir(), 'anton-host-commits-'));
process.env.ANTON_DATA_DIR = path.join(dir, 'data');
after(() => rmSync(dir, { recursive: true, force: true }));

const { localSandboxProvider } = await import('../src/providers/local/sandbox.ts');
const { getProviders, setProviders } = await import('../src/providers/index.ts');
const { bringCommit, buildFastImportBlobBatch, parseFastImportMarks, writeBlobs } = await import('../src/services/git/host-commits.ts');

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const hashBlob = (cwd: string, bytes: Uint8Array) => execFileSync('git', ['hash-object', '--stdin'], { cwd, input: bytes, encoding: 'utf8' }).trim();

test('writeBlobs writes text, binary-NUL, and empty blobs via git fast-import with exact SHAs', async () => {
	const { machine } = await localSandboxProvider(path.join(dir, 'sb')).acquire({
		key: 'blobs',
		state: null,
		image: null,
		baseImage: null,
		ports: [],
		resources: { runtime: 'container', cpu: 1, memoryMiB: 1024, idleTimeoutMs: 60_000, lifetimeMs: 60_000, regions: [], allowedDomains: [] },
	});
	const repo = `${machine.root}/repo`;
	mkdirSync(repo, { recursive: true });
	git(repo, 'init', '-q', '-b', 'main');

	const samples = [
		new TextEncoder().encode('export const ok = true;\n'),
		new Uint8Array([0, 1, 2, 10, 13, 255, 0, 42]),
		new Uint8Array(0),
	];
	const blobs = new Map<string, Uint8Array>(samples.map((bytes) => [hashBlob(repo, bytes), bytes]));

	const batch = [...blobs];
	const payload = buildFastImportBlobBatch(batch);
	assert.ok(new TextDecoder().decode(payload).endsWith('\ndone\n'));
	const parsed = parseFastImportMarks(':1 0123456789abcdef0123456789abcdef01234567\n');
	assert.equal(parsed.get(1), '0123456789abcdef0123456789abcdef01234567');

	await writeBlobs(machine, blobs);
	for (const [sha, expected] of blobs) {
		const actual = new Uint8Array(execFileSync('git', ['cat-file', 'blob', sha], { cwd: repo }));
		assert.deepEqual(actual, expected);
	}

	// Mismatched expected SHA fails verification rather than silently succeeding.
	const badSha = 'f'.repeat(40);
	await assert.rejects(() => writeBlobs(machine, new Map([[badSha, samples[0]!]])), new RegExp(`instead of ${badSha}`));
});

test('bringCommit reconstructs commit tree and replace ref via fast-import batch', async () => {
	const { machine } = await localSandboxProvider(path.join(dir, 'sb2')).acquire({
		key: 'bring',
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
	writeFileSync(path.join(repo, 'README.md'), 'init\n');
	git(repo, 'add', '.');
	git(repo, 'commit', '-q', '-m', 'base');
	const parentSha = git(repo, 'rev-parse', 'HEAD');

	const upstream = path.join(dir, 'upstream');
	mkdirSync(upstream, { recursive: true });
	git(upstream, 'init', '-q', '-b', 'main');
	git(upstream, 'config', 'user.email', 'test@example.com');
	git(upstream, 'config', 'user.name', 'Test');
	git(upstream, 'config', 'commit.gpgsign', 'false');
	writeFileSync(path.join(upstream, 'README.md'), 'updated\n');
	mkdirSync(path.join(upstream, 'sub'), { recursive: true });
	writeFileSync(path.join(upstream, 'sub/data.bin'), new Uint8Array([0, 9, 8, 255]));
	git(upstream, 'add', '-A');
	git(upstream, 'commit', '-q', '-m', 'target');
	const targetSha = git(upstream, 'rev-parse', 'HEAD');
	const targetTree = git(upstream, 'rev-parse', `${targetSha}^{tree}`);
	const entries = git(upstream, 'ls-tree', '-r', '-t', targetTree)
		.split('\n')
		.map((line) => {
			const [meta, p] = line.split('\t');
			const [mode, type, sha] = meta!.split(' ');
			return { mode: mode!, type: type as 'blob' | 'tree', sha: sha!, path: p! };
		});
	const blobs = new Map(
		entries
			.filter((e) => e.type === 'blob')
			.map((e) => [e.sha, new Uint8Array(execFileSync('git', ['cat-file', 'blob', e.sha], { cwd: upstream }))]),
	);

	const orig = getProviders();
	setProviders({
		...orig,
		git: {
			treeEntries: async () => ({ sha: targetTree, entries }),
			blob: async (_r: string, sha: string) => blobs.get(sha)!,
		} as never,
	});
	try {
		await bringCommit(machine, 'acme/demo', targetSha, parentSha, 'bring target');
		assert.equal(git(repo, 'rev-parse', `${targetSha}^{tree}`), targetTree);
	} finally {
		setProviders(orig);
	}
});
