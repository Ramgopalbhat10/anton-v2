import { AsyncLocalStorage } from 'node:async_hooks';
import { uploadName } from '../../core/upload-name.ts';
import { readMachineFile } from '../../core/machine-fs.ts';
import { CommandError, quote, run, safeRelativePath, text } from '../../core/shell.ts';
import { deletedOutputs, deletePage, noteDeletedOutput, outputIndexGeneration, readOutputIndexFor, writeOutputIndexBatch } from '../../db/pages.ts';
import { getProject } from '../../db/projects.ts';
import { existingSessionIds, getSessionRecord, updateSession } from '../../db/sessions.ts';
import type { SessionRecord } from '../../core/types.ts';
import { hasCommit } from '../git/host-commits.ts';
import { logProblem } from '../../core/log.ts';
import { getProviders } from '../../providers/index.ts';
import { type Checkpoint, type SavedOutput, deleteOutput, inOrder, readBlob, readCheckpoint, readCheckpointAt, readCheckpointPatch, readOutput, readOutputRange, readUnpushedPatch, saveOutput, savedOutputs } from '../git/checkpoints.ts';
import { announce } from '../../core/changes.ts';
import { writeMachineFile } from '../../core/machine-fs.ts';
import { type ChangeFileSummary, type FileChange, type LogEntry, changedFiles, changesSummaryWithPushed, changesWithPushed, listFiles, repoDir } from '../git/git.ts';
import type { Machine, ObjectRange } from '../../core/ports.ts';
import { liveMachine } from '../sandbox/workspace.ts';
import { InvalidInputError, NotFoundError } from '../../core/errors.ts';

/** Best first. Viewing never starts a machine. */
export type Source = 'live' | 'saved' | 'base';

export type FileTree = { source: Source; at: string | null; paths: string[]; changes: FileChange[] };
/** `unpushed` is the work the host lacks, so it empties once a pull request has everything; `branch` is everything since the task began. */
export type ChangesScope = 'unpushed' | 'branch';
export type ChangesView = {
	source: Source;
	at: string | null;
	branch: string;
	baseBranch: string;
	scope: ChangesScope;
	pushedSha: string | null;
	patch: string;
	log: LogEntry[];
};
export type ChangesSummaryView = {
	source: Source;
	at: string | null;
	branch: string;
	baseBranch: string;
	scope: ChangesScope;
	pushedSha: string | null;
	files: ChangeFileSummary[];
};
export type OutputsView = {
	source: Source;
	at: string | null;
	outputs: Array<Omit<SavedOutput, 'key'>>;
	deleted: string[];
};

type Context = {
	id: string;
	repo: string;
	baseSha: string;
	pushedSha: string | null;
	branch: string;
	baseBranch: string;
	checkpoint: Checkpoint | null;
	checkpointAt: string | null;
	machine: Machine | null;
	source: Source;
};

const lookedUp = new Set<string>();

/** For a pull request opened before Anton kept what it pushed; the pull request's head once a merge deleted the branch. */
async function pushedHead(session: SessionRecord, repo: string): Promise<string | null> {
	if (!session.prUrl || session.review || !repo || lookedUp.has(session.id)) return null;
	lookedUp.add(session.id);
	const { git } = getProviders();
	try {
		const head = (await git.branchHead(repo, session.branch)) ?? (await git.pullRequest(session.prUrl)).headSha;
		await updateSession(session.id, { pushedSha: head });
		return head;
	} catch (error) {
		logProblem('warn', 'Could not read what was pushed', error, session.id);
		return null;
	}
}

async function context(id: string, options: { needCheckpoint?: boolean } = {}): Promise<Context> {
	const session = await getSessionRecord(id);
	if (!session) throw new NotFoundError('Session not found');
	const [project, machine, preloadedCheckpoint] = await Promise.all([
		getProject(session.projectId),
		liveMachine(id),
		options.needCheckpoint && session.checkpointAt ? readCheckpoint(id) : Promise.resolve(null),
	]);
	if (session.projectId && !project) throw new NotFoundError('Session not found');
	const checkpoint = preloadedCheckpoint ?? (!machine && session.checkpointAt ? await readCheckpoint(id) : null);
	const source: Source = machine ? 'live' : checkpoint ? 'saved' : 'base';
	return {
		id,
		repo: project?.repoFullName ?? '',
		baseSha: session.baseSha,
		pushedSha: session.pushedSha ?? (await pushedHead(session, project?.repoFullName ?? '')),
		branch: session.branch,
		baseBranch: session.baseBranch,
		checkpoint,
		checkpointAt: checkpoint?.at ?? session.checkpointAt ?? null,
		machine,
		source,
	};
}

const BASE_TREE_CACHE_LIMIT = 64;
const baseTreeCache = new Map<string, Promise<string[]>>();

async function baseTree(repo: string, sha: string): Promise<string[]> {
	if (!repo) return [];
	const cacheKey = `${repo}:${sha}`;
	const hit = baseTreeCache.get(cacheKey);
	if (hit) {
		baseTreeCache.delete(cacheKey);
		baseTreeCache.set(cacheKey, hit);
		return [...(await hit)];
	}
	const pending = (async () => {
		const { store, git } = getProviders();
		const key = `trees/${repo}/${sha}.json`;
		const cached = await store.get(key);
		if (cached) return JSON.parse(text(cached)) as string[];
		const paths = await git.tree(repo, sha);
		await store.put(key, JSON.stringify(paths), 'application/json');
		return paths;
	})().catch((err) => {
		if (baseTreeCache.get(cacheKey) === pending) baseTreeCache.delete(cacheKey);
		throw err;
	});
	if (baseTreeCache.size >= BASE_TREE_CACHE_LIMIT) {
		const oldest = baseTreeCache.keys().next().value;
		if (oldest !== undefined) baseTreeCache.delete(oldest);
	}
	baseTreeCache.set(cacheKey, pending);
	return [...(await pending)];
}

function overlay(paths: string[], files: FileChange[]): string[] {
	const removed = new Set(files.filter((file) => file.status === 'D').map((file) => file.path));
	const added = files.filter((file) => file.status === 'A').map((file) => file.path);
	return [...paths.filter((path) => !removed.has(path)), ...added].sort();
}

const trees: Record<Source, (ctx: Context) => Promise<Omit<FileTree, 'source' | 'at'>>> = {
	async live(ctx) {
		const machine = ctx.machine as Machine;
		const [paths, files] = await Promise.all([listFiles(machine), changedFiles(machine, ctx.baseSha)]);
		return { paths, changes: files };
	},
	async saved(ctx) {
		const files = ctx.checkpoint?.files ?? [];
		return { paths: overlay(await baseTree(ctx.repo, ctx.baseSha), files), changes: files };
	},
	base: async (ctx) => ({ paths: await baseTree(ctx.repo, ctx.baseSha), changes: [] }),
};

export async function projectFiles(projectId: string, branch?: string): Promise<string[]> {
	const project = await getProject(projectId);
	if (!project) throw new NotFoundError('Project not found');
	const sha = await getProviders().git.resolveRef(project.repoFullName, branch || project.defaultBranch);
	return baseTree(project.repoFullName, sha);
}

export async function fileTree(id: string): Promise<FileTree> {
	const ctx = await context(id);
	return { source: ctx.source, at: ctx.checkpointAt, ...(await trees[ctx.source](ctx)) };
}

async function savedOrBase(ctx: Context, path: string): Promise<Uint8Array> {
	const saved = ctx.checkpoint?.files.find((file) => file.path === path);
	if (saved?.status === 'D') throw new NotFoundError('File was deleted');
	if (saved?.blob) return (await readBlob(saved.blob)) ?? Promise.reject(new NotFoundError('Saved file is missing'));
	if (saved) throw new InvalidInputError('File too large to preview');
	if (!ctx.repo) throw new NotFoundError('File not found');
	return getProviders().git.file(ctx.repo, ctx.baseSha, path);
}

export async function readFile(id: string, rawPath: string): Promise<Uint8Array> {
	const path = safeRelativePath(rawPath);
	const session = await getSessionRecord(id);
	if (!session) throw new NotFoundError('Session not found');
	const [project, machine] = await Promise.all([getProject(session.projectId), liveMachine(id)]);
	if (session.projectId && !project) throw new NotFoundError('Session not found');
	if (machine) return readMachineFile(machine, `${repoDir(machine)}/${path}`);
	const repo = project?.repoFullName ?? '';
	const [checkpoint, pushedSha] = await Promise.all([
		session.checkpointAt ? readCheckpoint(id) : Promise.resolve(null),
		session.pushedSha ? Promise.resolve(session.pushedSha) : pushedHead(session, repo),
	]);
	return savedOrBase(
		{
			id,
			repo,
			baseSha: session.baseSha,
			pushedSha,
			branch: session.branch,
			baseBranch: session.baseBranch,
			checkpoint,
			checkpointAt: checkpoint?.at ?? session.checkpointAt ?? null,
			machine: null,
			source: checkpoint ? 'saved' : 'base',
		},
		path,
	);
}

function markPushed(log: LogEntry[], pushedSha: string | null): LogEntry[] {
	if (!pushedSha || log.some((entry) => entry.pushed !== undefined)) return log;
	const at = log.findIndex((entry) => entry.sha === pushedSha);
	return at === -1 ? log : log.map((entry, index) => ({ ...entry, pushed: index >= at }));
}

async function savedUnpushed(ctx: Context): Promise<string> {
	const checkpoint = ctx.checkpoint;
	if (!checkpoint) return '';
	if (checkpoint.unpushed && checkpoint.unpushed.pushedSha === ctx.pushedSha) return readUnpushedPatch(ctx.id, checkpoint);
	// Saved before it kept unpushed work: a checkpoint whose branch ends at the pushed commit had nothing more, as
	// a push commits everything first; otherwise there is no telling, so the whole branch shows.
	if (ctx.pushedSha && checkpoint.log[0]?.sha === ctx.pushedSha) return '';
	return readCheckpointPatch(ctx.id);
}

export const MAX_DIFF_CONTEXT_BYTES = 2 * 1024 * 1024;
export type DiffFileContents = { oldText: string | null; newText: string | null };

export function decodeDiffText(bytes: Uint8Array | null): string | null {
	if (bytes === null) return null;
	if (bytes.length > MAX_DIFF_CONTEXT_BYTES) throw new InvalidInputError('File too large to expand context.');
	if (bytes.subarray(0, 8000).includes(0)) throw new InvalidInputError('Binary file cannot expand context.');
	return text(bytes);
}

export async function hostFileOrNull(repo: string, sha: string, path: string): Promise<Uint8Array | null> {
	if (!repo || !sha) return null;
	try {
		return await getProviders().git.file(repo, sha, path);
	} catch (error) {
		const status = (error as { status?: unknown } | null)?.status;
		if (error instanceof NotFoundError || status === 404) return null;
		throw error;
	}
}

async function gitBlobAt(machine: Machine, sha: string, path: string): Promise<Uint8Array | null> {
	if (!sha) return null;
	const result = await machine.exec(`git cat-file blob ${quote(`${sha}:${path}`)}`, { cwd: repoDir(machine), plain: true });
	return result.exitCode === 0 ? result.stdout : null;
}

async function liveFileOrNull(machine: Machine, path: string): Promise<Uint8Array | null> {
	try {
		return await readMachineFile(machine, `${repoDir(machine)}/${path}`);
	} catch (error) {
		if (error instanceof NotFoundError) return null;
		if (error instanceof CommandError && /No such file or directory|Not a directory/i.test(error.result.stderr)) return null;
		throw error;
	}
}

async function savedFileBytes(saved: Checkpoint['files'][number]): Promise<Uint8Array | null> {
	if (saved.status === 'D') return null;
	if (saved.blob) {
		const bytes = await readBlob(saved.blob);
		if (!bytes) throw new NotFoundError('Saved file is missing');
		return bytes;
	}
	throw new InvalidInputError('File too large to expand context.');
}

export async function diffFilesView(id: string, input: { path: string; prevPath?: string; scope: ChangesScope }): Promise<DiffFileContents> {
	const path = safeRelativePath(input.path);
	const oldPath = input.prevPath ? safeRelativePath(input.prevPath) : path;
	const ctx = await context(id);
	if (ctx.machine) {
		const pushedSha = input.scope === 'unpushed' && ctx.pushedSha && (await hasCommit(ctx.machine, ctx.pushedSha)) ? ctx.pushedSha : null;
		const fromSha = pushedSha ?? ctx.baseSha;
		const [oldBytes, newBytes] = await Promise.all([gitBlobAt(ctx.machine, fromSha, oldPath), liveFileOrNull(ctx.machine, path)]);
		return { oldText: decodeDiffText(oldBytes), newText: decodeDiffText(newBytes) };
	}
	const oldSha = input.scope === 'unpushed' && ctx.pushedSha && ctx.checkpoint?.unpushed?.pushedSha === ctx.pushedSha ? ctx.pushedSha : ctx.baseSha;
	const saved = ctx.checkpoint?.files.find((file) => file.path === path);
	const [oldBytes, newBytes] = await Promise.all([
		hostFileOrNull(ctx.repo, oldSha, oldPath),
		saved ? savedFileBytes(saved) : hostFileOrNull(ctx.repo, ctx.baseSha, path),
	]);
	return { oldText: decodeDiffText(oldBytes), newText: decodeDiffText(newBytes) };
}

export async function checkpointDiffFilesView(id: string, at: string, input: { path: string; prevPath?: string }): Promise<DiffFileContents> {
	const path = safeRelativePath(input.path);
	const oldPath = input.prevPath ? safeRelativePath(input.prevPath) : path;
	const [checkpoint, ctx] = await Promise.all([readCheckpointAt(id, at), context(id)]);
	if (!checkpoint) throw new NotFoundError('Checkpoint not found');
	const oldBytes =
		ctx.machine && (await hasCommit(ctx.machine, checkpoint.baseSha))
			? await gitBlobAt(ctx.machine, checkpoint.baseSha, oldPath)
			: await hostFileOrNull(ctx.repo, checkpoint.baseSha, oldPath);
	const saved = checkpoint.files.find((file) => file.path === path);
	const newBytes = saved ? await savedFileBytes(saved) : oldBytes;
	return { oldText: decodeDiffText(oldBytes), newText: decodeDiffText(newBytes) };
}

const cachedChanges = new AsyncLocalStorage<Map<string, Promise<unknown>>>();

/** Shares one `changesView` / `settleFetchedBase` lookup per key across read-only finish checks; rejects are never kept. */
export function withCachedChangesView<T>(fn: () => Promise<T>): Promise<T> {
	return cachedChanges.run(new Map(), fn);
}

export function clearCachedChangesView(): void {
	cachedChanges.getStore()?.clear();
}

export function memoizeInChangesView<T>(key: string, fn: () => Promise<T>): Promise<T> {
	const store = cachedChanges.getStore();
	if (!store) return fn();
	let pending = store.get(key) as Promise<T> | undefined;
	if (!pending) {
		pending = fn();
		void pending.catch(() => {
			if (store.get(key) === pending) store.delete(key);
		});
		store.set(key, pending);
	}
	return pending;
}

async function computeChangesView(id: string, scope: ChangesScope): Promise<ChangesView> {
	const ctx = await context(id);
	const header = { source: ctx.source, at: ctx.checkpointAt, branch: ctx.branch, baseBranch: ctx.baseBranch, scope };
	if (ctx.machine) {
		const diff = await changesWithPushed(ctx.machine, ctx.baseSha, ctx.pushedSha, scope);
		return { ...header, pushedSha: diff.pushedSha, patch: diff.patch, log: diff.log };
	}
	const patch = scope === 'unpushed' ? await savedUnpushed(ctx) : await readCheckpointPatch(id);
	return { ...header, pushedSha: ctx.pushedSha, patch, log: markPushed(ctx.checkpoint?.log ?? [], ctx.pushedSha) };
}

export function changesView(id: string, scope: ChangesScope = 'unpushed'): Promise<ChangesView> {
	return memoizeInChangesView(`changes\0${id}\0${scope}`, () => computeChangesView(id, scope));
}

export function summarizePatch(patch: string): ChangeFileSummary[] {
	if (!patch) return [];
	const files: ChangeFileSummary[] = [];
	let current: ChangeFileSummary | null = null;
	let binary = false;
	let inHunk = false;
	const flush = () => {
		if (!current) return;
		if (binary) current.binary = true;
		files.push(current);
		binary = false;
		inHunk = false;
	};
	let start = 0;
	while (start < patch.length) {
		const end = patch.indexOf('\n', start);
		const raw = end === -1 ? patch.slice(start) : patch.slice(start, end);
		start = end === -1 ? patch.length : end + 1;
		if (raw.startsWith('diff --git ')) {
			flush();
			const match = / b\/(.+)$/.exec(raw);
			current = { path: match?.[1] ?? raw.slice(11), status: 'M', added: 0, removed: 0 };
			continue;
		}
		if (!current) continue;
		if (!inHunk) {
			if (raw.startsWith('new file mode')) current.status = 'A';
			else if (raw.startsWith('deleted file mode')) current.status = 'D';
			else if (raw.startsWith('rename to ')) current.path = raw.slice('rename to '.length);
			else if (raw.startsWith('GIT binary patch') || raw.startsWith('Binary files ')) binary = true;
			else if (raw.startsWith('@@')) inHunk = true;
			continue;
		}
		if (raw.startsWith('@@')) continue;
		if (raw.startsWith('+')) current.added += 1;
		else if (raw.startsWith('-')) current.removed += 1;
	}
	flush();
	return files;
}

async function computeChangesSummaryView(id: string, scope: ChangesScope): Promise<ChangesSummaryView> {
	const ctx = await context(id);
	const header = { source: ctx.source, at: ctx.checkpointAt, branch: ctx.branch, baseBranch: ctx.baseBranch, scope };
	if (ctx.machine) {
		const summary = await changesSummaryWithPushed(ctx.machine, ctx.baseSha, ctx.pushedSha, scope);
		return { ...header, pushedSha: summary.pushedSha, files: summary.files };
	}
	const checkpoint = ctx.checkpoint;
	if (!checkpoint) return { ...header, pushedSha: ctx.pushedSha, files: [] };
	if (scope === 'branch' && checkpoint.files.length === 0) return { ...header, pushedSha: ctx.pushedSha, files: [] };
	if (scope === 'unpushed') {
		const matchesPushed = Boolean(checkpoint.unpushed && checkpoint.unpushed.pushedSha === ctx.pushedSha);
		if (matchesPushed && checkpoint.unpushed!.files.length === 0) return { ...header, pushedSha: ctx.pushedSha, files: [] };
		if (!matchesPushed && (checkpoint.files.length === 0 || (ctx.pushedSha && checkpoint.log[0]?.sha === ctx.pushedSha))) {
			return { ...header, pushedSha: ctx.pushedSha, files: [] };
		}
	}
	const patch = scope === 'unpushed' ? await savedUnpushed(ctx) : await readCheckpointPatch(id);
	return { ...header, pushedSha: ctx.pushedSha, files: summarizePatch(patch) };
}

export function changesSummaryView(id: string, scope: ChangesScope = 'unpushed'): Promise<ChangesSummaryView> {
	return memoizeInChangesView(`changes-summary\0${id}\0${scope}`, () => computeChangesSummaryView(id, scope));
}

function library(checkpoint: Checkpoint | null, saved: SavedOutput[]): OutputsView['outputs'] {
	const fromMachine = checkpoint?.outputs ?? [];
	const all = [...fromMachine, ...saved.filter((output) => !fromMachine.some((other) => other.path === output.path))];
	return all.map(({ key: _key, ...output }) => output);
}

export async function outputsView(id: string): Promise<OutputsView> {
	const [ctx, saved, removed] = await Promise.all([context(id, { needCheckpoint: true }), savedOutputs(id), deletedOutputs(id)]);
	const outputs = library(ctx.checkpoint, saved);
	// One the agent wrote again since is back, and no longer deleted.
	const kept = new Set(outputs.map((output) => output.path));
	return { source: ctx.source, at: ctx.checkpointAt, outputs, deleted: removed.filter((path) => !kept.has(path)) };
}

export async function storedOutputs(id: string): Promise<OutputsView['outputs']> {
	const [checkpoint, saved] = await Promise.all([readCheckpoint(id), savedOutputs(id)]);
	return library(checkpoint, saved);
}

/** Most tasks whose saved Libraries one read returns. */
export const MAX_OUTPUT_TASKS = 50;

/**
 * Several tasks' saved Libraries in one read, for a project that lists its threads' files. Only what is saved (the
 * checkpoint and the files kept beside it), the same list `outputsView` gives, without asking whether each sandbox runs.
 * A task with nothing saved, or none by that id, has an empty list.
 */
const STORED_READS_AT_ONCE = 8;

export async function storedOutputsOf(ids: string[]): Promise<Record<string, OutputsView['outputs']>> {
	const unique = [...new Set(ids)].slice(0, MAX_OUTPUT_TASKS);
	if (!unique.length) return {};
	const indexed = await readOutputIndexFor(unique);
	const missing = unique.filter((id) => !indexed.has(id));
	if (missing.length) {
		const existing = await existingSessionIds(missing);
		const toWrite: Array<{ sessionId: string; outputs: OutputsView['outputs']; generation: number }> = [];
		let next = 0;
		await Promise.all(
			Array.from({ length: Math.min(STORED_READS_AT_ONCE, missing.length) }, async () => {
				while (next < missing.length) {
					const id = missing[next++]!;
					const generation = outputIndexGeneration(id);
					const outputs = await storedOutputs(id).catch(() => []);
					indexed.set(id, outputs);
					if (existing.has(id)) toWrite.push({ sessionId: id, outputs, generation });
				}
			}),
		);
		if (toWrite.length) await writeOutputIndexBatch(toWrite).catch(() => undefined);
	}
	return Object.fromEntries(unique.map((id) => [id, indexed.get(id) ?? []] as const));
}

export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
const MAX_LIVE_OUTPUT_BYTES = 50 * 1024 * 1024;

/** One file's uploads and removals, so its sandbox copy ends as its saved one does. */
const fileTurn = (id: string, path: string) => `library\0${id}\0${path}`;

export async function uploadOutput(id: string, name: string, bytes: Uint8Array, contentType?: string): Promise<string> {
	if (!(await getSessionRecord(id))) throw new NotFoundError('Session not found');
	if (bytes.length > MAX_UPLOAD_BYTES) throw new InvalidInputError('Files up to 20 MB can be added to the Library.');
	const base = uploadName(name);
	const path = safeRelativePath(`uploads/${base}`);
	const copyToMachine = async () => {
		const machine = await liveMachine(id);
		if (!machine) return false;
		await machine.exec(`mkdir -p ${quote(`${machine.root}/outputs/uploads`)}`, { plain: true });
		await writeMachineFile(machine, `${machine.root}/outputs/${path}`, bytes);
		return true;
	};
	await inOrder(fileTurn(id, path), async () => {
		// Both end before the turn does, even when one fails: a write still going would land over the retry's.
		const [copied, saved] = await Promise.allSettled([copyToMachine(), saveOutput(id, path, bytes, contentType)]);
		if (saved.status === 'rejected') throw saved.reason;
		if (copied.status === 'rejected') throw copied.reason;
		// A sandbox that started meanwhile may have read the Library before this file was in it.
		if (!copied.value) await copyToMachine();
	});
	announce({ kind: 'task', id, what: 'files' });
	return path;
}

export async function saveToLibrary(id: string, rawPath: string, bytes: Uint8Array, contentType?: string): Promise<string> {
	const path = safeRelativePath(rawPath);
	if (bytes.length > MAX_LIVE_OUTPUT_BYTES) throw new InvalidInputError('Files up to 50 MB can be saved to the Library.');
	await saveOutput(id, path, bytes, contentType);
	const machine = await liveMachine(id).catch(() => null);
	if (machine) {
		await machine.exec(`mkdir -p ${quote(`${machine.root}/outputs/${path}`.replace(/\/[^/]*$/, ''))}`, { plain: true });
		await writeMachineFile(machine, `${machine.root}/outputs/${path}`, bytes);
	}
	announce({ kind: 'task', id, what: 'files' });
	return path;
}

export async function removeOutput(id: string, rawPath: string): Promise<void> {
	const path = safeRelativePath(rawPath);
	await inOrder(fileTurn(id, path), async () => {
		const machine = await liveMachine(id);
		if (machine) await machine.exec(`rm -f ${quote(`${machine.root}/outputs/${path}`)}`, { plain: true });
		await deleteOutput(id, path);
	});
	await deletePage(id, path);
	await noteDeletedOutput(id, path);
	announce({ kind: 'task', id, what: 'files' });
}

/** Outputs reach storage at a reply's end, so one made this reply is read from the running sandbox until then; a stopped one is never started. */
export function readOutputFile(id: string, rawPath: string): Promise<Uint8Array | null> {
	return outputReader(id)(rawPath);
}

/** Reads only the requested byte range from storage when supported, keeping `readOutputFile`'s storage-then-sandbox precedence. */
export async function readOutputFileRange(
	id: string,
	rawPath: string,
	range: string,
): Promise<{ kind: 'range'; result: ObjectRange } | { kind: 'full'; data: Uint8Array | null } | null> {
	const path = safeRelativePath(rawPath);
	const partial = await readOutputRange(id, path, range);
	if (partial === 'unsupported') return null;
	if (partial) return { kind: 'range', result: partial };
	const found = await liveMachine(id).catch(() => null);
	return { kind: 'full', data: found ? await readMachineOutput(found, path) : null };
}

/**
 * `readOutputFile` for several files, such as a page's assets, with the sandbox looked up once. `current` reads the running
 * sandbox's copy first, as `readCurrentOutput` does, so a page and its scripts are all from the same moment.
 */
export function outputReader(id: string, { current = false } = {}): (rawPath: string) => Promise<Uint8Array | null> {
	let machine: Promise<Machine | null> | undefined;
	const live = async (path: string) => {
		machine ??= liveMachine(id).catch(() => null);
		const found = await machine;
		return found ? readMachineOutput(found, path) : null;
	};
	return async (rawPath) => {
		const path = safeRelativePath(rawPath);
		if (current) return (await live(path)) ?? readOutput(id, path);
		return (await readOutput(id, path)) ?? live(path);
	};
}

/** The running sandbox's copy first, which this reply's own edits change before they are saved, else the saved one. */
export async function readCurrentOutput(id: string, rawPath: string): Promise<Uint8Array | null> {
	const path = safeRelativePath(rawPath);
	const machine = await liveMachine(id).catch(() => null);
	if (!machine) return readOutput(id, path);
	const file = `${machine.root}/outputs/${path}`;
	const size = (await run(machine, `stat -c %s -- ${quote(file)}`, { plain: true }).catch(() => '')).trim();
	if (!/^\d+$/.test(size)) return readOutput(id, path);
	// The sandbox has it but it can't be read: the saved copy may be older, and a change made from it would undo the sandbox's.
	if (Number(size) > MAX_LIVE_OUTPUT_BYTES) throw new InvalidInputError(`../outputs/${path} is too big to read.`);
	return readMachineFile(machine, file).catch((error: unknown) => {
		throw new Error(`Could not read ../outputs/${path} in the sandbox: ${error instanceof Error ? error.message : String(error)}`);
	});
}

async function readMachineOutput(machine: Machine, path: string): Promise<Uint8Array | null> {
	const file = `${machine.root}/outputs/${path}`;
	const size = (await run(machine, `stat -c %s -- ${quote(file)}`, { plain: true }).catch(() => '')).trim();
	if (!/^\d+$/.test(size) || Number(size) > MAX_LIVE_OUTPUT_BYTES) return null;
	return readMachineFile(machine, file).catch(() => null);
}
