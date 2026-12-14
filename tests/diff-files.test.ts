import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { createClient } from '@libsql/client';
import { InvalidInputError, NotFoundError } from '../src/core/errors.ts';
import type { GitHost, ModelCatalog, PullRequestInfo } from '../src/core/ports.ts';
import { bareRemote } from './bare-remote.ts';

const dir = mkdtempSync(path.join(os.tmpdir(), 'anton-diff-files-'));
process.env.ANTON_DATA_DIR = path.join(dir, 'data');
after(() => rmSync(dir, { recursive: true, force: true }));

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

const remote = path.join(dir, 'remote.git');
const seed = path.join(dir, 'seed');
execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote]);
execFileSync('git', ['init', '-q', '-b', 'main', seed]);
git(seed, 'config', 'user.email', 'test@example.com');
git(seed, 'config', 'user.name', 'Test');
git(seed, 'config', 'commit.gpgsign', 'false');
writeFileSync(path.join(seed, 'README.md'), 'line 1\nline 2\nline 3\n');
writeFileSync(path.join(seed, 'old.txt'), 'remove me\n');
writeFileSync(path.join(seed, 'rename-src.txt'), 'first\nsecond\n');
git(seed, 'add', '.');
git(seed, 'commit', '-q', '-m', 'init');
git(seed, 'push', '-q', remote, 'main');
const base0 = git(remote, 'rev-parse', 'main');

const pushes = bareRemote(remote);
const pulls: PullRequestInfo[] = [];
const fakeHost = {
	name: 'fake',
	getRepo: async (fullName: string) => ({ fullName, defaultBranch: 'main', private: false }),
	listBranches: async () => ['main'],
	resolveRef: async (_repo: string, ref: string) => git(remote, 'rev-parse', ref),
	tree: async (_repo: string, sha: string) => git(remote, 'ls-tree', '-r', '--name-only', sha).split('\n'),
	archive: async (_repo: string, sha: string) =>
		new Blob([execFileSync('git', ['archive', '--format=tar.gz', '--prefix=acme-demo/', sha], { cwd: remote })]).stream(),
	file: async (_repo: string, sha: string, filePath: string) => {
		try {
			return new Uint8Array(execFileSync('git', ['show', `${sha}:${filePath}`], { cwd: remote, stdio: ['ignore', 'pipe', 'ignore'] }));
		} catch {
			throw new NotFoundError(`missing ${sha}:${filePath}`);
		}
	},
	cloneUrl: () => remote,
	gitAuthEnv: () => ({}),
	branchHead: pushes.branchHead,
	pushCommits: pushes.pushCommits,
	pullRequest: async (url: string) => {
		const pull = pulls.find((item) => item.url === url);
		if (!pull) throw new NotFoundError(`missing pull request ${url}`);
		return pull;
	},
	mergeBase: async (_repo: string, a: string, b: string) => git(remote, 'merge-base', a, b),
} as unknown as GitHost;
const fakeCatalog: ModelCatalog = { name: 'fake', list: async () => [] };

const { useDatabase } = await import('../src/db/client.ts');
useDatabase(createClient({ url: `file:${path.join(dir, 'anton.db')}` }));
const { setProviders } = await import('../src/providers/index.ts');
const { localSandboxProvider } = await import('../src/providers/local/sandbox.ts');
const { diskStore } = await import('../src/providers/disk/store.ts');
const local = localSandboxProvider(path.join(dir, 'data'));
const started: string[] = [];
setProviders({
	sandbox: {
		...local,
		acquire: async (request) => {
			started.push(request.key);
			return local.acquire(request);
		},
	},
	store: diskStore(path.join(dir, 'data', 'objects')),
	git: fakeHost,
	models: fakeCatalog,
});
const { config } = await import('../src/config.ts');
config.prepareImages = false;
config.prewarmSandbox = false;

const { addProject } = await import('../src/services/projects/projects.ts');
const { updateSession } = await import('../src/db/sessions.ts');
const { recordPullRequest } = await import('../src/db/pull-requests.ts');
const sessions = await import('../src/services/tasks/sessions.ts');
const { machineFor } = await import('../src/services/sandbox/workspace.ts');
const { saveCheckpoint } = await import('../src/services/git/checkpoints.ts');
const { MAX_DIFF_CONTEXT_BYTES, changesView, checkpointDiffFilesView, clearCachedChangesView, diffFilesView, withCachedChangesView } = await import('../src/services/artifacts/files.ts');
const { pullRequestDiffFiles } = await import('../src/services/git/pull-requests.ts');

const project = await addProject('acme/demo');

test('diffFilesView reads live branch, unpushed, added, deleted, and renamed files without waking stopped tasks', async () => {
	const session = await sessions.createSession({ projectId: project.id, title: 'Context expansion' });
	assert.deepEqual(
		await diffFilesView(session.id, { path: 'README.md', scope: 'branch' }),
		{ oldText: 'line 1\nline 2\nline 3\n', newText: 'line 1\nline 2\nline 3\n' },
	);
	assert.equal(started.length, 0, 'viewing a fresh task before starting its sandbox starts no machine');

	const machine = await machineFor(session.id);
	assert.equal(started.length, 1);
	const repo = `${machine.root}/repo`;

	writeFileSync(path.join(repo, 'README.md'), 'line 1\ncommitted on branch\nline 3\n');
	writeFileSync(path.join(repo, 'added.txt'), 'hello\n');
	git(repo, 'config', 'user.email', 'test@example.com');
	git(repo, 'config', 'user.name', 'Test');
	git(repo, 'config', 'commit.gpgsign', 'false');
	git(repo, 'add', '-A');
	git(repo, 'commit', '-q', '-m', 'pushed');
	git(repo, 'push', '-q', remote, `HEAD:refs/heads/${session.branch}`);
	const pushedSha = git(repo, 'rev-parse', 'HEAD');
	await updateSession(session.id, { pushedSha });

	writeFileSync(path.join(repo, 'README.md'), 'line 1\nunpushed change\nline 3\n');
	rmSync(path.join(repo, 'old.txt'));
	rmSync(path.join(repo, 'rename-src.txt'));
	writeFileSync(path.join(repo, 'rename-dst.txt'), 'first\nsecond changed\n');

	assert.deepEqual(await diffFilesView(session.id, { path: 'README.md', scope: 'branch' }), {
		oldText: 'line 1\nline 2\nline 3\n',
		newText: 'line 1\nunpushed change\nline 3\n',
	});
	assert.deepEqual(await diffFilesView(session.id, { path: 'README.md', scope: 'unpushed' }), {
		oldText: 'line 1\ncommitted on branch\nline 3\n',
		newText: 'line 1\nunpushed change\nline 3\n',
	});
	assert.deepEqual(await diffFilesView(session.id, { path: 'added.txt', scope: 'branch' }), {
		oldText: null,
		newText: 'hello\n',
	});
	assert.deepEqual(await diffFilesView(session.id, { path: 'old.txt', scope: 'branch' }), {
		oldText: 'remove me\n',
		newText: null,
	});
	assert.deepEqual(await diffFilesView(session.id, { path: 'rename-dst.txt', prevPath: 'rename-src.txt', scope: 'branch' }), {
		oldText: 'first\nsecond\n',
		newText: 'first\nsecond changed\n',
	});

	const checkpoint = await saveCheckpoint(session.id, machine);
	await sessions.stopSession(session.id);

	const startsBefore = started.length;
	assert.deepEqual(await diffFilesView(session.id, { path: 'README.md', scope: 'branch' }), {
		oldText: 'line 1\nline 2\nline 3\n',
		newText: 'line 1\nunpushed change\nline 3\n',
	});
	assert.deepEqual(await diffFilesView(session.id, { path: 'README.md', scope: 'unpushed' }), {
		oldText: 'line 1\ncommitted on branch\nline 3\n',
		newText: 'line 1\nunpushed change\nline 3\n',
	});
	assert.deepEqual(await diffFilesView(session.id, { path: 'added.txt', scope: 'branch' }), {
		oldText: null,
		newText: 'hello\n',
	});
	assert.deepEqual(await diffFilesView(session.id, { path: 'old.txt', scope: 'branch' }), {
		oldText: 'remove me\n',
		newText: null,
	});
	assert.deepEqual(await diffFilesView(session.id, { path: 'rename-dst.txt', prevPath: 'rename-src.txt', scope: 'branch' }), {
		oldText: 'first\nsecond\n',
		newText: 'first\nsecond changed\n',
	});
	assert.deepEqual(await checkpointDiffFilesView(session.id, checkpoint.at, { path: 'README.md' }), {
		oldText: 'line 1\nline 2\nline 3\n',
		newText: 'line 1\nunpushed change\nline 3\n',
	});
	assert.deepEqual(await checkpointDiffFilesView(session.id, checkpoint.at, { path: 'old.txt' }), {
		oldText: 'remove me\n',
		newText: null,
	});
	assert.equal(started.length, startsBefore, 'reading stopped diff/checkpoint files never starts a machine');
});

test('diffFilesView rejects traversal paths, binary files, and oversized files', async () => {
	const session = await sessions.createSession({ projectId: project.id, title: 'Limits' });
	const machine = await machineFor(session.id);
	const repo = `${machine.root}/repo`;

	await assert.rejects(diffFilesView(session.id, { path: '../secret', scope: 'branch' }), InvalidInputError);

	writeFileSync(path.join(repo, 'bin.dat'), Buffer.from([0x61, 0x00, 0x62]));
	await assert.rejects(diffFilesView(session.id, { path: 'bin.dat', scope: 'branch' }), /Binary file cannot expand context/);

	writeFileSync(path.join(repo, 'huge.txt'), 'x'.repeat(MAX_DIFF_CONTEXT_BYTES + 1));
	await assert.rejects(diffFilesView(session.id, { path: 'huge.txt', scope: 'branch' }), /File too large to expand context/);

	mkdirSync(path.join(repo, 'nested'), { recursive: true });
	writeFileSync(path.join(repo, 'nested', 'ok.txt'), 'safe\n');
	assert.deepEqual(await diffFilesView(session.id, { path: 'nested/ok.txt', scope: 'branch' }), {
		oldText: null,
		newText: 'safe\n',
	});

	await sessions.stopSession(session.id);
});

test('pullRequestDiffFiles compares the 3-dot merge-base against the PR head commit', async () => {
	const session = await sessions.createSession({ projectId: project.id, title: 'PR context' });
	git(seed, 'checkout', '-q', '-b', 'feature-pr', base0);
	writeFileSync(path.join(seed, 'README.md'), 'line 1\nfeature change\nline 3\n');
	rmSync(path.join(seed, 'old.txt'));
	writeFileSync(path.join(seed, 'pr-added.txt'), 'from pr\n');
	git(seed, 'add', '-A');
	git(seed, 'commit', '-q', '-m', 'pr work');
	git(seed, 'push', '-q', remote, 'feature-pr');
	const headSha = git(remote, 'rev-parse', 'feature-pr');

	git(seed, 'checkout', '-q', 'main');
	writeFileSync(path.join(seed, 'README.md'), 'line 1\nadvanced on main\nline 3\n');
	git(seed, 'add', 'README.md');
	git(seed, 'commit', '-q', '-m', 'main moves');
	git(seed, 'push', '-q', remote, 'main');
	const baseSha = git(remote, 'rev-parse', 'main');

	const url = 'https://example.test/pull/42';
	pulls.push({
		url,
		number: 42,
		title: 'PR context',
		state: 'open',
		draft: false,
		headBranch: 'feature-pr',
		updatedAt: '2026-10-01T00:00:00Z',
		repo: 'acme/demo',
		author: 'ada',
		trusted: true,
		body: '',
		baseBranch: 'main',
		baseSha,
		headSha,
		commits: [],
	});
	await recordPullRequest({
		url,
		sessionId: session.id,
		repo: 'acme/demo',
		number: 42,
		title: 'PR context',
		head: 'feature-pr',
		base: 'main',
		state: 'open',
	});

	const startsBefore = started.length;
	assert.deepEqual(await pullRequestDiffFiles(session.id, 42, { path: 'README.md' }), {
		oldText: 'line 1\nline 2\nline 3\n',
		newText: 'line 1\nfeature change\nline 3\n',
	});
	assert.deepEqual(await pullRequestDiffFiles(session.id, 42, { path: 'pr-added.txt' }), {
		oldText: null,
		newText: 'from pr\n',
	});
	assert.deepEqual(await pullRequestDiffFiles(session.id, 42, { path: 'old.txt' }), {
		oldText: 'remove me\n',
		newText: null,
	});
	assert.equal(started.length, startsBefore, 'pullRequestDiffFiles never starts a sandbox');
});

test('withCachedChangesView reuses one git diff across repeated reads until cleared', async () => {
	const session = await sessions.createSession({ projectId: project.id, title: 'Cached branch view' });
	const machine = await machineFor(session.id);
	const repo = `${machine.root}/repo`;
	writeFileSync(path.join(repo, 'README.md'), 'cached first\n');

	await withCachedChangesView(async () => {
		const first = await changesView(session.id, 'branch');
		writeFileSync(path.join(repo, 'README.md'), 'modified after first read\n');
		const second = await changesView(session.id, 'branch');
		assert.equal(second, first, 'returns exact cached result while scope is warm');
		assert.match(second.patch, /\+cached first/);

		clearCachedChangesView();
		const fresh = await changesView(session.id, 'branch');
		assert.notEqual(fresh, first);
		assert.match(fresh.patch, /\+modified after first read/);
	});

	await sessions.stopSession(session.id);
});

test('git.changes computes files, patch, log, pushed flags, and scratch ignores in a single exec without mutating .git/index', async () => {
	const { changes, SCRATCH_BASE } = await import('../src/services/git/git.ts');
	const { settleFetchedBase } = await import('../src/services/git/base-merge.ts');

	const session = await sessions.createSession({ projectId: project.id, title: 'Single exec changes' });
	const rawMachine = await machineFor(session.id);
	const repo = `${rawMachine.root}/repo`;

	// Empty diff uses a single exec call.
	let execCount = 0;
	const countedMachine = {
		...rawMachine,
		exec: async (...args: Parameters<typeof rawMachine.exec>) => {
			execCount += 1;
			return rawMachine.exec(...args);
		},
	};
	const empty = await changes(countedMachine, session.baseSha);
	assert.equal(execCount, 1);
	assert.deepEqual(empty, { patch: '', files: [], log: [] });

	// Tracked modification, untracked file, committed history, and pushed marker all resolve in one exec.
	writeFileSync(path.join(repo, 'README.md'), 'line 1\ncommitted\nline 3\n');
	git(repo, 'config', 'user.email', 'test@example.com');
	git(repo, 'config', 'user.name', 'Test');
	git(repo, 'config', 'commit.gpgsign', 'false');
	git(repo, 'add', 'README.md');
	git(repo, 'commit', '-q', '-m', 'first commit');
	const firstSha = git(repo, 'rev-parse', 'HEAD');
	writeFileSync(path.join(repo, 'untracked.txt'), 'new file\n');

	execCount = 0;
	const full = await changes(countedMachine, session.baseSha, null, firstSha);
	assert.equal(execCount, 1);
	assert.deepEqual(
		full.files.map((file) => [file.path, file.status]),
		[
			['README.md', 'M'],
			['untracked.txt', 'A'],
		],
	);
	assert.match(full.patch, /\+committed/);
	assert.match(full.patch, /\+new file/);
	assert.equal(full.log.length, 1);
	assert.equal(full.log[0].sha, firstSha);
	assert.equal(full.log[0].pushed, true);
	// Agent's own index must not stage untracked.txt.
	assert.equal(git(repo, 'diff', '--cached', '--name-only'), '');

	// `since` excludes already-pushed commits from patch & files.
	execCount = 0;
	const unpushed = await changes(countedMachine, session.baseSha, firstSha, firstSha);
	assert.equal(execCount, 1);
	assert.deepEqual(
		unpushed.files.map((file) => [file.path, file.status]),
		[['untracked.txt', 'A']],
	);
	assert.doesNotMatch(unpushed.patch, /README\.md/);

	// settleFetchedBase is memoized within withCachedChangesView and refreshes after clearCachedChangesView.
	execCount = 0;
	await withCachedChangesView(async () => {
		await settleFetchedBase(session.id, countedMachine);
		await settleFetchedBase(session.id, countedMachine);
		assert.equal(execCount, 1);
		clearCachedChangesView();
		await settleFetchedBase(session.id, countedMachine);
		assert.equal(execCount, 2);
	});

	await sessions.stopSession(session.id);

	// SCRATCH_BASE ignores node_modules inside the same single exec on a scratch chat sandbox.
	const chatSession = await sessions.createSession({ title: 'Scratch single exec' });
	const chatMachine = await machineFor(chatSession.id);
	const chatRepo = `${chatMachine.root}/repo`;
	mkdirSync(path.join(chatRepo, 'node_modules', 'pkg'), { recursive: true });
	writeFileSync(path.join(chatRepo, 'node_modules', 'pkg', 'index.js'), 'ignored\n');
	writeFileSync(path.join(chatRepo, 'note.txt'), 'kept\n');
	let scratchExecs = 0;
	const countedChat = {
		...chatMachine,
		exec: async (...args: Parameters<typeof chatMachine.exec>) => {
			scratchExecs += 1;
			return chatMachine.exec(...args);
		},
	};
	const scratch = await changes(countedChat, SCRATCH_BASE);
	assert.equal(scratchExecs, 1);
	assert.deepEqual(scratch.files.map((file) => file.path), ['note.txt']);
	await sessions.stopSession(chatSession.id);
});

test('commitAll and unpushedCommits each complete in a single exec call', async () => {
	const { commitAll, unpushedCommits } = await import('../src/services/git/git.ts');
	const session = await sessions.createSession({ projectId: project.id, title: 'Commit and unpushed execs' });
	const rawMachine = await machineFor(session.id);
	const repo = `${rawMachine.root}/repo`;
	let execCount = 0;
	const countedMachine = {
		...rawMachine,
		exec: async (...args: Parameters<typeof rawMachine.exec>) => {
			execCount += 1;
			return rawMachine.exec(...args);
		},
	};
	writeFileSync(path.join(repo, 'README.md'), 'line 1\nchanged\nline 3\n');
	git(repo, 'config', 'user.email', 'test@example.com');
	git(repo, 'config', 'user.name', 'Test');
	git(repo, 'config', 'commit.gpgsign', 'false');

	execCount = 0;
	assert.equal(await commitAll(countedMachine, { baseSha: session.baseSha, message: 'commit 1' }), 1);
	assert.equal(execCount, 1);
	const firstSha = git(repo, 'rev-parse', 'HEAD');

	writeFileSync(path.join(repo, 'README.md'), 'line 1\nchanged twice\nline 3\n');
	execCount = 0;
	assert.equal(await commitAll(countedMachine, { baseSha: session.baseSha, message: 'commit 2' }), 2);
	assert.equal(execCount, 1);
	const secondSha = git(repo, 'rev-parse', 'HEAD');

	execCount = 0;
	assert.deepEqual(await unpushedCommits(countedMachine, session.baseSha, firstSha), [secondSha]);
	assert.equal(execCount, 1);

	execCount = 0;
	assert.deepEqual(await unpushedCommits(countedMachine, session.baseSha, '0'.repeat(40)), [firstSha, secondSha]);
	assert.equal(execCount, 1);

	await sessions.stopSession(session.id);
});

test('live changesView, fileTree, and diffFilesView skip checkpoint.json store reads while outputsView still reads them', async () => {
	const { fileTree, outputsView } = await import('../src/services/artifacts/files.ts');
	const { getProviders } = await import('../src/providers/index.ts');
	const session = await sessions.createSession({ projectId: project.id, title: 'Skip live checkpoint' });
	const machine = await machineFor(session.id);
	writeFileSync(path.join(machine.root, 'repo', 'README.md'), 'updated live\n');
	mkdirSync(path.join(machine.root, 'outputs'), { recursive: true });
	writeFileSync(path.join(machine.root, 'outputs', 'report.txt'), 'output body\n');
	const checkpoint = await saveCheckpoint(session.id, machine);

	const orig = getProviders();
	const gets: string[] = [];
	setProviders({
		...orig,
		store: {
			...orig.store,
			get: (key) => {
				gets.push(key);
				return orig.store.get(key);
			},
		},
	});
	try {
		const liveChanges = await changesView(session.id, 'branch');
		assert.equal(liveChanges.at, checkpoint.at);
		assert.match(liveChanges.patch, /\+updated live/);

		const tree = await fileTree(session.id);
		assert.equal(tree.at, checkpoint.at);

		const diff = await diffFilesView(session.id, { path: 'README.md', scope: 'branch' });
		assert.equal(diff.newText, 'updated live\n');

		assert.equal(
			gets.some((key) => key.endsWith('/checkpoint.json')),
			false,
			`Expected no checkpoint.json read on live views, saw ${JSON.stringify(gets)}`,
		);

		gets.length = 0;
		const outputs = await outputsView(session.id);
		assert.equal(
			gets.some((key) => key.endsWith('/checkpoint.json')),
			true,
			'outputsView still reads checkpoint.json',
		);
		assert.ok(outputs.outputs.some((item) => item.path === 'report.txt'));
	} finally {
		setProviders(orig);
		await sessions.stopSession(session.id);
	}
});

test('initScratch, cloneRepo and changes use plain: true with single-exec initScratch and cloneRepo; the commit runs in a login shell for the repo\'s hooks', async () => {
	const { initScratch, cloneRepo, changes, commitAndPush, SCRATCH_BASE } = await import('../src/services/git/git.ts');
	const scratchSandbox = await local.acquire({
		key: `scratch-${Date.now()}`,
		state: null,
		image: null,
		baseImage: null,
		ports: [],
		resources: { runtime: 'container', cpu: 1, memoryMiB: 512, idleTimeoutMs: 60_000, lifetimeMs: 60_000, regions: [], allowedDomains: [] },
	});
	const opts: Array<{ command: string; plain?: boolean }> = [];
	const tracked = {
		...scratchSandbox.machine,
		exec: async (command: string, options?: Parameters<typeof scratchSandbox.machine.exec>[1]) => {
			opts.push({ command, plain: options?.plain });
			return scratchSandbox.machine.exec(command, options);
		},
	};
	try {
		await initScratch(tracked);
		assert.equal(opts.length, 1);
		assert.equal(opts[0].plain, true);
		assert.equal(git(`${tracked.root}/repo`, 'rev-parse', 'HEAD'), SCRATCH_BASE);

		opts.length = 0;
		await cloneRepo(tracked, remote, {});
		assert.equal(opts.length, 1);
		assert.equal(opts[0].plain, true);

		opts.length = 0;
		writeFileSync(path.join(tracked.root, 'repo', 'README.md'), 'cloned edit\n');
		await changes(tracked, base0);
		assert.ok(opts.length >= 1 && opts.every((o) => o.plain === true));

		opts.length = 0;
		const head = await commitAndPush(tracked, fakeHost, { repo: 'acme/demo', branch: 'feat-plain', baseSha: base0, message: 'plain push' });
		assert.ok(head);
		const commit = opts.filter((o) => o.command.includes('git add -A'));
		assert.equal(commit.length, 1);
		assert.notEqual(commit[0].plain, true, 'git commit runs hooks that may need the login profile');
		assert.ok(opts.filter((o) => !o.command.includes('git add -A')).every((o) => o.plain === true));
	} finally {
		await local.stop(scratchSandbox.state);
	}
});

test('commitSource executes 1 command per commit (root, normal, merge) and 1 batch command for text + binary blobs', async () => {
	const { commitSource, parseBatchBlobs } = await import('../src/services/git/git.ts');
	const sb = await local.acquire({
		key: `commit-source-${Date.now()}`,
		state: null,
		image: null,
		baseImage: null,
		ports: [],
		resources: { runtime: 'container', cpu: 1, memoryMiB: 512, idleTimeoutMs: 60_000, lifetimeMs: 60_000, regions: [], allowedDomains: [] },
	});
	const repo = `${sb.machine.root}/repo`;
	let execCount = 0;
	const counted = {
		...sb.machine,
		exec: async (...args: Parameters<typeof sb.machine.exec>) => {
			execCount += 1;
			return sb.machine.exec(...args);
		},
	};
	try {
		mkdirSync(repo, { recursive: true });
		git(repo, 'init', '-q', '-b', 'main');
		git(repo, 'config', 'user.email', 't@example.com');
		git(repo, 'config', 'user.name', 'Test');
		git(repo, 'config', 'commit.gpgsign', 'false');

		// 1) Root commit (no parentTree)
		writeFileSync(path.join(repo, 'text.txt'), 'hello\nworld\n');
		const binaryBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0x0a, 0x0d, 0xff, 0x00, 0x42]);
		writeFileSync(path.join(repo, 'bin.dat'), binaryBytes);
		git(repo, 'add', '.');
		git(repo, 'commit', '-q', '-m', 'root');
		const rootSha = git(repo, 'rev-parse', 'HEAD');

		// 2) Feature branch commit
		git(repo, 'checkout', '-q', '-b', 'side');
		writeFileSync(path.join(repo, 'side.txt'), 'side\n');
		git(repo, 'add', 'side.txt');
		git(repo, 'commit', '-q', '-m', 'side commit');
		const sideSha = git(repo, 'rev-parse', 'HEAD');

		// 3) Advance main & merge side
		git(repo, 'checkout', '-q', 'main');
		writeFileSync(path.join(repo, 'main.txt'), 'main\n');
		git(repo, 'add', 'main.txt');
		git(repo, 'commit', '-q', '-m', 'main commit');
		const mainSha = git(repo, 'rev-parse', 'HEAD');
		git(repo, 'merge', '-q', '--no-ff', 'side', '-m', 'merge side');
		const mergeSha = git(repo, 'rev-parse', 'HEAD');

		const source = commitSource(counted);

		execCount = 0;
		const rootData = await source.commit(rootSha);
		assert.equal(execCount, 1, 'root commit reads in 1 exec');
		assert.equal(rootData.parentTree, null);
		assert.deepEqual(
			rootData.changes.map((c) => c.path).sort(),
			['bin.dat', 'text.txt'],
		);

		execCount = 0;
		const mainData = await source.commit(mainSha);
		assert.equal(execCount, 1, 'normal commit reads in 1 exec');
		assert.equal(mainData.parentTree, git(repo, 'rev-parse', `${rootSha}^{tree}`));
		assert.deepEqual(mainData.changes.map((c) => c.path), ['main.txt']);

		execCount = 0;
		const mergeData = await source.commit(mergeSha);
		assert.equal(execCount, 1, 'merge commit reads in 1 exec');
		assert.deepEqual(mergeData.parents, [mainSha, sideSha]);
		assert.equal(mergeData.parentTree, git(repo, 'rev-parse', `${mainSha}^{tree}`));
		assert.deepEqual(mergeData.changes.map((c) => c.path), ['side.txt']);

		const blobShas = rootData.changes.map((c) => c.sha!);
		execCount = 0;
		const loaded = await source.blobs!(blobShas);
		assert.equal(execCount, 1, 'multiple text + binary blobs load in 1 exec');
		const byPath = Object.fromEntries(rootData.changes.map((c) => [c.path, loaded.get(c.sha!)!]));
		assert.equal(new TextDecoder().decode(byPath['text.txt']), 'hello\nworld\n');
		assert.deepEqual(byPath['bin.dat'], binaryBytes);

		assert.throws(
			() => parseBatchBlobs(new TextEncoder().encode('deadbeef missing\n'), ['deadbeef']),
			/Could not read deadbeef/,
		);
	} finally {
		await local.stop(sb.state);
	}
});

test('changedFiles matches changes().files without generating a binary diff and changesWithPushed checks commit + diffs in 1 exec', async () => {
	const { changedFiles, changes, changesWithPushed, SCRATCH_BASE } = await import('../src/services/git/git.ts');
	const { fileTree } = await import('../src/services/artifacts/files.ts');
	const { symlinkSync } = await import('node:fs');

	const session = await sessions.createSession({ projectId: project.id, title: 'ChangedFiles and Pushed' });
	const rawMachine = await machineFor(session.id);
	const repo = `${rawMachine.root}/repo`;

	const seenCommands: string[] = [];
	const counted = {
		...rawMachine,
		exec: async (command: string, options?: Parameters<typeof rawMachine.exec>[1]) => {
			seenCommands.push(command);
			return rawMachine.exec(command, options);
		},
	};

	// Commit 1 (pushed), then Commit 2 (unpushed), plus working tree edits, delete, untracked, and symlink.
	git(repo, 'config', 'user.email', 'test@example.com');
	git(repo, 'config', 'user.name', 'Test');
	git(repo, 'config', 'commit.gpgsign', 'false');
	writeFileSync(path.join(repo, 'pushed-only.txt'), 'on host\n');
	git(repo, 'add', 'pushed-only.txt');
	git(repo, 'commit', '-q', '-m', 'pushed commit');
	const pushedSha = git(repo, 'rev-parse', 'HEAD');

	writeFileSync(path.join(repo, 'local-commit.txt'), 'unpushed commit\n');
	git(repo, 'add', 'local-commit.txt');
	git(repo, 'commit', '-q', '-m', 'local commit');
	const localSha = git(repo, 'rev-parse', 'HEAD');

	writeFileSync(path.join(repo, 'README.md'), 'dirty edit\n');
	writeFileSync(path.join(repo, 'untracked.txt'), 'untracked\n');
	symlinkSync('README.md', path.join(repo, 'readme-link'));
	rmSync(path.join(repo, 'old.txt'));

	// 1. changedFiles matches changes().files in 1 exec without --binary.
	seenCommands.length = 0;
	const filesOnly = await changedFiles(counted, session.baseSha);
	assert.equal(seenCommands.length, 1);
	assert.doesNotMatch(seenCommands[0], /--binary/);
	assert.deepEqual(filesOnly, (await changes(counted, session.baseSha)).files);

	// Since pushedSha matches too.
	assert.deepEqual(await changedFiles(counted, session.baseSha, pushedSha), (await changes(counted, session.baseSha, pushedSha)).files);

	// 2. changesWithPushed (existing pushedSha, unpushed scope) -> 1 exec.
	seenCommands.length = 0;
	const unpushed = await changesWithPushed(counted, session.baseSha, pushedSha, 'unpushed');
	assert.equal(seenCommands.length, 1);
	assert.equal(unpushed.pushedSha, pushedSha);
	assert.deepEqual(unpushed.files, (await changes(counted, session.baseSha, pushedSha)).files);
	assert.doesNotMatch(unpushed.patch, /pushed-only\.txt/);
	assert.match(unpushed.patch, /local-commit\.txt/);
	assert.deepEqual(
		unpushed.log.map((entry) => ({ sha: entry.sha, pushed: entry.pushed })),
		[
			{ sha: localSha, pushed: false },
			{ sha: pushedSha, pushed: true },
		],
	);

	// 3. changesWithPushed (existing pushedSha, branch scope) -> 1 exec, full diff + pushed marks.
	seenCommands.length = 0;
	const branchView = await changesWithPushed(counted, session.baseSha, pushedSha, 'branch');
	assert.equal(seenCommands.length, 1);
	assert.equal(branchView.pushedSha, pushedSha);
	assert.match(branchView.patch, /pushed-only\.txt/);
	assert.deepEqual(
		branchView.log.map((entry) => ({ sha: entry.sha, pushed: entry.pushed })),
		[
			{ sha: localSha, pushed: false },
			{ sha: pushedSha, pushed: true },
		],
	);

	// 4. changesWithPushed with missing 40-hex commit -> pushedSha: null, full diff, unmarked log in 1 exec.
	seenCommands.length = 0;
	const missingSha = 'a'.repeat(40);
	const missing = await changesWithPushed(counted, session.baseSha, missingSha, 'unpushed');
	assert.equal(seenCommands.length, 1);
	assert.equal(missing.pushedSha, null);
	assert.match(missing.patch, /pushed-only\.txt/);
	assert.equal(missing.log.every((entry) => entry.pushed === undefined), true);

	// 5. changesWithPushed with null or invalid SHA -> pushedSha: null in 1 exec.
	seenCommands.length = 0;
	const invalid = await changesWithPushed(counted, session.baseSha, 'not-a-sha', 'unpushed');
	assert.equal(seenCommands.length, 1);
	assert.equal(invalid.pushedSha, null);
	seenCommands.length = 0;
	const nil = await changesWithPushed(counted, session.baseSha, null, 'unpushed');
	assert.equal(seenCommands.length, 1);
	assert.equal(nil.pushedSha, null);

	// 6. live fileTree skips --binary diff generation too.
	const tree = await fileTree(session.id);
	assert.ok(tree.changes.some((c) => c.path === 'README.md'));
	await sessions.stopSession(session.id);

	// 7. Scratch base ignores node_modules inside changedFiles too.
	const chatSession = await sessions.createSession({ title: 'Scratch changedFiles' });
	const chatMachine = await machineFor(chatSession.id);
	mkdirSync(path.join(chatMachine.root, 'repo', 'node_modules', 'pkg'), { recursive: true });
	writeFileSync(path.join(chatMachine.root, 'repo', 'node_modules', 'pkg', 'index.js'), 'x\n');
	writeFileSync(path.join(chatMachine.root, 'repo', 'app.py'), 'print(1)\n');
	assert.deepEqual((await changedFiles(chatMachine, SCRATCH_BASE)).map((f) => f.path), ['app.py']);
	await sessions.stopSession(chatSession.id);
});

test('parseNumstatZ and summarizePatch match parsePatch and changesSummaryView summarizes live and empty saved diffs without reading patches', async () => {
	const { parseNumstatZ, changesSummaryWithPushed, SCRATCH_BASE } = await import('../src/services/git/git.ts');
	const { changesSummaryView, summarizePatch } = await import('../src/services/artifacts/files.ts');
	const { parsePatch } = await import('../src/web/lib/diff.ts');
	const { getProviders, setProviders } = await import('../src/providers/index.ts');

	// 1. parseNumstatZ handles added/removed counts, binaries, and missing paths.
	const numstat = parseNumstatZ(['3\t1\tsrc/a.ts', '-\t-\tassets/logo.png', '0\t0\tempty.txt', ''].join('\0'));
	assert.deepEqual(numstat.get('src/a.ts'), { added: 3, removed: 1, binary: false });
	assert.deepEqual(numstat.get('assets/logo.png'), { added: 0, removed: 0, binary: true });
	assert.deepEqual(numstat.get('empty.txt'), { added: 0, removed: 0, binary: false });

	// 2. summarizePatch matches parsePatch summary fields across add, modify, delete, and binary diffs.
	const samplePatch = [
		'diff --git a/src/mod.ts b/src/mod.ts',
		'index 1111111..2222222 100644',
		'--- a/src/mod.ts',
		'+++ b/src/mod.ts',
		'@@ -1,2 +1,3 @@',
		' keep',
		'-drop',
		'+add one',
		'+add two',
		'diff --git a/new.txt b/new.txt',
		'new file mode 100644',
		'index 0000000..3333333',
		'--- /dev/null',
		'+++ b/new.txt',
		'@@ -0,0 +1,2 @@',
		'+hello',
		'+world',
		'diff --git a/gone.txt b/gone.txt',
		'deleted file mode 100644',
		'index 4444444..0000000',
		'--- a/gone.txt',
		'+++ /dev/null',
		'@@ -1 +0,0 @@',
		'-bye',
		'diff --git a/img.bin b/img.bin',
		'new file mode 100644',
		'GIT binary patch',
		'literal 3',
		'KcmZQzU|<5P00002',
		'',
	].join('\n');
	const summary = summarizePatch(samplePatch);
	assert.deepEqual(summary, [
		{ path: 'src/mod.ts', status: 'M', added: 2, removed: 1 },
		{ path: 'new.txt', status: 'A', added: 2, removed: 0 },
		{ path: 'gone.txt', status: 'D', added: 0, removed: 1 },
		{ path: 'img.bin', status: 'A', added: 0, removed: 0, binary: true },
	]);
	assert.deepEqual(
		summary.map(({ path: p, status, added, removed }) => ({ path: p, status, added, removed })),
		parsePatch(samplePatch).map(({ path: p, status, added, removed }) => ({ path: p, status, added, removed })),
	);

	// 3. Live repo: changesSummaryWithPushed & changesSummaryView match full changesView without patch text.
	const session = await sessions.createSession({ projectId: project.id, title: 'Summary live and saved' });
	const machine = await machineFor(session.id);
	const repo = `${machine.root}/repo`;
	git(repo, 'config', 'user.email', 'test@example.com');
	git(repo, 'config', 'user.name', 'Test');
	git(repo, 'config', 'commit.gpgsign', 'false');
	writeFileSync(path.join(repo, 'README.md'), 'line 1\npushed line\nline 3\n');
	git(repo, 'add', 'README.md');
	git(repo, 'commit', '-q', '-m', 'pushed commit');
	git(repo, 'push', '-q', remote, `HEAD:refs/heads/${session.branch}`);
	const pushedSha = git(repo, 'rev-parse', 'HEAD');
	await updateSession(session.id, { pushedSha });

	writeFileSync(path.join(repo, 'README.md'), 'line 1\nworking line A\nworking line B\nline 3\n');
	writeFileSync(path.join(repo, 'added.txt'), 'first\nsecond\n');
	rmSync(path.join(repo, 'old.txt'));
	writeFileSync(path.join(repo, 'pic.bin'), Buffer.from([0x00, 0x01, 0x02, 0x03]));

	const rawUnpushed = await changesSummaryWithPushed(machine, base0, pushedSha, 'unpushed');
	assert.equal(rawUnpushed.pushedSha, pushedSha);
	assert.deepEqual(
		rawUnpushed.files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)),
		[
			{ path: 'README.md', status: 'M', added: 2, removed: 1 },
			{ path: 'added.txt', status: 'A', added: 2, removed: 0 },
			{ path: 'old.txt', status: 'D', added: 0, removed: 1 },
			{ path: 'pic.bin', status: 'A', added: 0, removed: 0, binary: true },
		],
	);

	const fullBranch = await changesView(session.id, 'branch');
	const summaryBranch = await changesSummaryView(session.id, 'branch');
	assert.equal(summaryBranch.source, 'live');
	assert.equal(summaryBranch.pushedSha, fullBranch.pushedSha);
	assert.deepEqual(
		summaryBranch.files,
		summarizePatch(fullBranch.patch),
	);

	// 4. Saved 0-file fast path avoids reading patch objects from object storage.
	const cleanSession = await sessions.createSession({ projectId: project.id, title: 'Clean saved summary' });
	const cleanMachine = await machineFor(cleanSession.id);
	await saveCheckpoint(cleanSession.id, cleanMachine);
	await sessions.stopSession(cleanSession.id);

	const orig = getProviders();
	const readKeys: string[] = [];
	setProviders({
		...orig,
		store: {
			...orig.store,
			get: async (key) => {
				readKeys.push(key);
				return orig.store.get(key);
			},
		},
	});
	try {
		const savedSummary = await changesSummaryView(cleanSession.id, 'branch');
		assert.equal(savedSummary.source, 'saved');
		assert.deepEqual(savedSummary.files, []);
		assert.deepEqual(readKeys.filter((key) => !key.endsWith('/checkpoint.json')), []);
	} finally {
		setProviders(orig);
	}

	// 5. Scratch session summary ignores node_modules.
	const scratchSession = await sessions.createSession({ title: 'Scratch summary' });
	const scratchMachine = await machineFor(scratchSession.id);
	mkdirSync(path.join(scratchMachine.root, 'repo', 'node_modules', 'dep'), { recursive: true });
	writeFileSync(path.join(scratchMachine.root, 'repo', 'node_modules', 'dep', 'index.js'), 'ignored\n');
	writeFileSync(path.join(scratchMachine.root, 'repo', 'main.ts'), 'export const x = 1;\n');
	const scratchSummary = await changesSummaryWithPushed(scratchMachine, SCRATCH_BASE, null, 'branch');
	assert.deepEqual(scratchSummary.files, [{ path: 'main.ts', status: 'A', added: 1, removed: 0 }]);

	await sessions.stopSession(session.id);
	await sessions.stopSession(scratchSession.id);
});
