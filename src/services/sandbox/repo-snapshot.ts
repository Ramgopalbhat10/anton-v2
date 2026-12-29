import { mkdir, readFile, readdir, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { config } from '../../config.ts';
import { InvalidInputError, NotFoundError } from '../../core/errors.ts';
import { safeRelativePath } from '../../core/shell.ts';
import { LINE_MARK } from '../../core/tool-profile.ts';
import { outlineOf } from './outline.ts';
import type { RepoFiles } from '../../core/plugins.ts';
import { readTar } from '../../core/tar.ts';
import { getProject } from '../../db/projects.ts';
import { getSessionRecord } from '../../db/sessions.ts';
import { getProviders } from '../../providers/index.ts';

/** A read-only copy of a repo at one commit on Anton's own disk, so questions about the code need no sandbox; shared by every task on that commit. */
type Entry = { path: string; size: number; kind: 'file' | 'symlink'; stored: boolean; target?: string };
type Snapshot = { dir: string; entries: Entry[] };

/** Larger files are listed but not kept: questions rarely need them, and a workspace can read them. */
const MAX_FILE_BYTES = 1024 * 1024;
const MAX_TOTAL_BYTES = 500 * 1024 * 1024;
const KEEP = 10;
const SEARCH_TIMEOUT_MS = 20_000;
export const MAX_LISTED = 500;

const root = () => path.join(config.dataDir, 'snapshots');
const INDEX = 'index.json';
const loaded = new Map<string, Promise<Snapshot>>();

const UNPACK_CONCURRENCY = 32;

/** Keeps only regular files under the size limit and never follows a link. */
async function unpack(repo: string, sha: string, dir: string): Promise<Entry[]> {
	const archive = await getProviders().git.archive(repo, sha);
	const entries: Entry[] = [];
	const dirs = new Map<string, Promise<unknown>>();
	const ensureDir = (parent: string) => {
		let ready = dirs.get(parent);
		if (!ready) {
			ready = mkdir(parent, { recursive: true });
			dirs.set(parent, ready);
		}
		return ready;
	};
	let total = 0;
	let firstError: unknown;
	const pending = new Set<Promise<void>>();
	const schedule = (work: Promise<void>) => {
		const tracked = work
			.catch((error: unknown) => {
				if (firstError === undefined) firstError = error;
			})
			.finally(() => {
				pending.delete(tracked);
			});
		pending.add(tracked);
	};
	try {
		for await (const entry of readTar(archive.pipeThrough(new DecompressionStream('gzip')), MAX_FILE_BYTES)) {
			if (firstError !== undefined) throw firstError;
			// Entries sit under one top-level folder named after the commit.
			const inner = entry.path.split('/').slice(1).join('/');
			if (!inner || (entry.kind !== 'file' && entry.kind !== 'symlink')) continue;
			let relative: string;
			try {
				relative = safeRelativePath(inner);
			} catch {
				continue;
			}
			if (entry.kind === 'symlink') {
				entries.push({ path: relative, size: 0, kind: 'symlink', stored: false, target: entry.target ?? '' });
				continue;
			}
			total += entry.size;
			if (total > MAX_TOTAL_BYTES) throw new Error('This repository is too large to read without a workspace.');
			const stored = entry.content !== null;
			if (entry.content) {
				const target = path.join(dir, 'files', relative);
				const content = entry.content;
				schedule(ensureDir(path.dirname(target)).then(() => writeFile(target, content)));
				if (pending.size >= UNPACK_CONCURRENCY) await Promise.race(pending);
			}
			entries.push({ path: relative, size: entry.size, kind: 'file', stored });
		}
		await Promise.all(pending);
		if (firstError !== undefined) throw firstError;
	} catch (error) {
		await Promise.all(pending);
		throw error;
	}
	return entries.sort((a, b) => (a.path < b.path ? -1 : 1));
}

/** A build still unpacking has no index yet; removing it would leave its snapshot without the files its index lists. */
const PARTIAL_MS = 60 * 60_000;
const PARTIAL = /\.partial-\d+-\d+$/;

async function evict(): Promise<void> {
	const names = await readdir(root()).catch(() => [] as string[]);
	const partial = names.filter((name) => PARTIAL.test(name));
	const abandoned = await Promise.all(
		partial.map(async (name) => ((await stat(path.join(root(), name)).catch(() => null))?.mtimeMs ?? 0) < Date.now() - PARTIAL_MS),
	);
	await Promise.all(partial.filter((_, index) => abandoned[index]).map((name) => rm(path.join(root(), name), { recursive: true, force: true })));
	const used = await Promise.all(
		names
			.filter((name) => !PARTIAL.test(name))
			.map(async (name) => ({ name, at: (await stat(path.join(root(), name, INDEX)).catch(() => null))?.mtimeMs ?? 0 })),
	);
	const stale = used.sort((a, b) => b.at - a.at).slice(KEEP);
	await Promise.all(stale.map(({ name }) => rm(path.join(root(), name), { recursive: true, force: true })));
	for (const { name } of stale) loaded.delete(name);
}

async function build(repo: string, sha: string, key: string): Promise<Snapshot> {
	const dir = path.join(root(), key);
	const index = path.join(dir, INDEX);
	const existing = await readFile(index, 'utf8').catch(() => null);
	if (existing) {
		const now = new Date();
		await utimes(index, now, now).catch(() => undefined);
		return { dir, entries: JSON.parse(existing) as Entry[] };
	}
	// Built aside and moved into place whole, so a half-written snapshot is never read.
	const partial = `${dir}.partial-${process.pid}-${Date.now()}`;
	try {
		const entries = await unpack(repo, sha, partial);
		await mkdir(partial, { recursive: true });
		await writeFile(path.join(partial, INDEX), JSON.stringify(entries));
		await rm(dir, { recursive: true, force: true });
		await rename(partial, dir);
		await evict();
		return { dir, entries };
	} finally {
		await rm(partial, { recursive: true, force: true });
	}
}

const keyOf = (repo: string, sha: string) => `${repo.replace('/', '__')}@${sha}`;

export function snapshot(repo: string, sha: string): Promise<Snapshot> {
	const key = keyOf(repo, sha);
	let pending = loaded.get(key);
	if (pending) {
		// Marks it used, so eviction keeps the snapshots read most recently.
		const now = new Date();
		void pending.then(({ dir }) => utimes(path.join(dir, INDEX), now, now)).catch(() => undefined);
	} else {
		pending = build(repo, sha, key);
		loaded.set(key, pending);
		pending.catch(() => loaded.delete(key));
	}
	return pending;
}

/** Files too large to keep read as missing. */
export async function snapshotFiles(repo: string, sha: string): Promise<RepoFiles> {
	const key = keyOf(repo, sha);
	const pending = snapshot(repo, sha);
	const { dir, entries } = await pending;
	const stored = new Set(entries.filter((entry) => entry.stored).map((entry) => entry.path));
	return {
		paths: [...stored],
		read: async (file) => {
			if (!stored.has(file)) return null;
			try {
				return new Uint8Array(await readFile(path.join(dir, 'files', file)));
			} catch (error) {
				// A snapshot missing a file it lists is damaged; the next read builds it again.
				// Moved aside before it is forgotten, so no request reloads its index meanwhile; only the build that failed is dropped.
				if ((error as NodeJS.ErrnoException).code === 'ENOENT' && loaded.get(key) === pending) {
					const discarded = `${dir}.partial-${process.pid}-${Date.now()}`;
					const moved = await rename(dir, discarded).then(
						() => true,
						() => false,
					);
					if (loaded.get(key) === pending) loaded.delete(key);
					if (moved) await rm(discarded, { recursive: true, force: true });
				}
				throw error;
			}
		},
	};
}

/** So follow-ups read the same files without asking GitHub again. */
const REF_MS = 10 * 60_000;
const refs = new Map<string, { sha: string; at: number }>();

export function parseRepo(text: string): { fullName: string; ref: string | null } {
	const match = /^(?:https?:\/\/github\.com\/)?([\w.-]+\/[\w.-]+?)(?:\.git)?(?:@(.+))?\/?$/.exec(text.trim());
	if (!match) throw new InvalidInputError(`"${text}" is not a repository: give it as owner/name, optionally @branch, tag or commit.`);
	return { fullName: match[1], ref: match[2]?.trim() || null };
}

async function commitOf(fullName: string, ref: string | null): Promise<string> {
	if (ref && /^[0-9a-f]{40}$/i.test(ref)) return ref.toLowerCase();
	const key = `${fullName.toLowerCase()}@${ref ?? ''}`;
	const known = refs.get(key);
	if (known && Date.now() - known.at < REF_MS) return known.sha;
	const { git } = getProviders();
	let sha: string;
	try {
		sha = await git.resolveRef(fullName, ref ?? (await git.getRepo(fullName)).defaultBranch);
	} catch (error) {
		throw new NotFoundError(`Could not read ${fullName}${ref ? `@${ref}` : ''}: ${error instanceof Error ? error.message : String(error)}. Check the name, or that GitHub access covers it.`);
	}
	refs.set(key, { sha, at: Date.now() });
	return sha;
}

async function snapshotFor(id: string, repo?: string): Promise<Snapshot> {
	const session = await getSessionRecord(id);
	if (!session) throw new NotFoundError('Session not found');
	const project = session.projectId ? await getProject(session.projectId) : null;
	if (repo?.trim()) {
		const { fullName, ref } = parseRepo(repo);
		if (!ref && project && fullName.toLowerCase() === project.repoFullName.toLowerCase()) return snapshot(project.repoFullName, session.baseSha);
		return snapshot(fullName, await commitOf(fullName, ref));
	}
	if (!session.projectId) throw new InvalidInputError('A chat has no repository to read: give repo as owner/name to read a GitHub repository.');
	if (!project) throw new NotFoundError('Session not found');
	return snapshot(project.repoFullName, session.baseSha);
}

/** `**` crosses folders, `*` and `?` do not, `{a,b}` picks one. */
export function globToRegExp(glob: string): RegExp {
	let out = '';
	for (let index = 0; index < glob.length; index += 1) {
		const char = glob[index];
		if (char === '*' && glob[index + 1] === '*') {
			out += glob[index + 2] === '/' ? '(?:.*/)?' : '.*';
			index += glob[index + 2] === '/' ? 2 : 1;
		} else if (char === '*') out += '[^/]*';
		else if (char === '?') out += '[^/]';
		else if (char === '{') out += '(?:';
		else if (char === '}') out += ')';
		else if (char === ',') out += '|';
		else out += char.replace(/[.+^$()|[\]\\]/g, '\\$&');
	}
	// A pattern without a folder matches the file name anywhere, as most tools do.
	return new RegExp(glob.includes('/') ? `^${out}$` : `(?:^|/)${out}$`);
}

type Filter = { path?: string; glob?: string; repo?: string };

function select(entries: Entry[], { path: folder, glob }: Filter): Entry[] {
	const relative = folder ? safeRelativePath(folder) : '';
	const prefix = relative && relative !== '.' ? `${relative}/` : '';
	const pattern = glob ? globToRegExp(glob) : null;
	return entries.filter((entry) =>
		entry.path === relative ? !pattern || pattern.test(entry.path) : entry.path.startsWith(prefix) && (!pattern || pattern.test(entry.path.slice(prefix.length))),
	);
}

export async function listRepoFiles(id: string, filter: Filter): Promise<string> {
	const picked = select((await snapshotFor(id, filter.repo)).entries, filter);
	if (picked.length === 0) return 'No files match.';
	const lines = picked.slice(0, MAX_LISTED).map((entry) => (entry.kind === 'symlink' ? `${entry.path} -> ${entry.target}` : entry.path));
	const more = picked.length - MAX_LISTED;
	return more > 0 ? `${lines.join('\n')}\n(${more} more; narrow it with path or glob)` : lines.join('\n');
}

async function fileBytes(id: string, file: string, repo?: string): Promise<{ bytes: Uint8Array } | { problem: string }> {
	const { dir, entries } = await snapshotFor(id, repo);
	const wanted = safeRelativePath(file);
	const entry = entries.find((item) => item.path === wanted);
	if (!entry) {
		const folder = entries.some((item) => item.path.startsWith(`${wanted}/`));
		return { problem: folder ? `${wanted} is a folder. List its files with glob.` : `${wanted} does not exist. List files to find the right path.` };
	}
	if (entry.kind === 'symlink') return { problem: `${wanted} is a link to ${entry.target}.` };
	if (!entry.stored) return { problem: `${wanted} is ${entry.size} bytes, too large to read without a workspace.` };
	return { bytes: new Uint8Array(await readFile(path.join(dir, 'files', wanted))) };
}

async function fileText(id: string, file: string, repo?: string): Promise<{ text: string } | { problem: string }> {
	const read = await fileBytes(id, file, repo);
	if ('problem' in read) return read;
	const text = new TextDecoder().decode(read.bytes);
	return text.includes('\0') ? { problem: `${safeRelativePath(file)} is a binary file.` } : { text };
}

export async function repoBytes(id: string, file: string, repo?: string): Promise<Uint8Array> {
	const read = await fileBytes(id, file, repo);
	if ('problem' in read) throw new Error(read.problem);
	return read.bytes;
}

export async function repoPaths(id: string, filter: Filter): Promise<string[]> {
	return select((await snapshotFor(id, filter.repo)).entries, filter).map((entry) => entry.path);
}

export async function repoText(id: string, file: string, repo?: string): Promise<string> {
	const read = await fileText(id, file, repo);
	if ('problem' in read) throw new Error(read.problem);
	return read.text;
}

export const READ_LINES = 400;
export const MAX_READ_LINES = 2000;
/** So one line (minified code, a data blob) cannot fill the context. */
const MAX_LINE_CHARS = 2000;

export function numberedLines(text: string, offset = 1, limit = READ_LINES): string {
	const lines = text.split('\n');
	const start = Math.max(1, offset);
	if (start > lines.length) return `(the file has ${lines.length} lines; offset ${start} is past its end)`;
	const shown = lines.slice(start - 1, start - 1 + limit);
	const cut = (line: string) => (line.length > MAX_LINE_CHARS ? `${line.slice(0, MAX_LINE_CHARS)}… (line cut at ${MAX_LINE_CHARS} characters)` : line);
	const numbered = shown.map((line, index) => `${start + index}${LINE_MARK}${cut(line)}`).join('\n');
	const end = start + shown.length - 1;
	return end < lines.length ? `${numbered}\n(lines ${start}-${end} of ${lines.length}; read on with offset ${end + 1})` : numbered;
}

export async function readRepoFile(id: string, file: string, offset = 1, limit = READ_LINES, repo?: string, outline = false): Promise<string> {
	const read = await fileText(id, file, repo);
	if ('problem' in read) return read.problem;
	return outline ? outlineOf(read.text, file) : numberedLines(read.text, offset, limit);
}

/** Runs in a worker thread, so a pattern that backtracks without end can be stopped without stalling Anton. Output as rg and grep print it. */
const SEARCH_WORKER = `
const { parentPort, workerData } = require('node:worker_threads');
const { readFileSync } = require('node:fs');
const { dir, files, pattern, flags, max, context, filesOnly } = workerData;
const regex = new RegExp(pattern, flags);
const show = (line) => line.trimEnd().slice(0, 300);
const out = [];
let found = 0;
let more = false;
for (const file of files) {
	let text;
	try { text = readFileSync(dir + '/files/' + file, 'utf8'); } catch { continue; }
	if (text.includes('\\u0000')) continue;
	const lines = text.split('\\n');
	const hits = new Set();
	for (let index = 0; index < lines.length; index += 1) if (regex.test(lines[index].slice(0, 2000))) hits.add(index);
	if (!hits.size) continue;
	if (filesOnly) {
		if (found === max) { more = true; break; }
		found += 1;
		out.push(file);
		continue;
	}
	let last = -1;
	for (const hit of hits) {
		if (found === max) { more = true; break; }
		found += 1;
		const from = Math.max(hit - context, last + 1);
		if (context && out.length && (last === -1 || from > last + 1)) out.push('--');
		for (let index = from; index < hit; index += 1) out.push(file + '-' + (index + 1) + '- ' + show(lines[index]));
		out.push(file + ':' + (hit + 1) + ': ' + show(lines[hit]));
		last = hit;
		for (let index = hit + 1; index <= Math.min(lines.length - 1, hit + context) && !hits.has(index); index += 1) {
			out.push(file + '-' + (index + 1) + '- ' + show(lines[index]));
			last = index;
		}
	}
	if (more) break;
}
parentPort.postMessage({ lines: out, more });
`;

export const MAX_MATCHES = 200;
export const MAX_FILES = 500;
export const NARROW_SEARCH = '(more matches; narrow the search with path or glob)';
export const NARROW_FILES = '(more files match; narrow the search with path or glob)';

export type SearchInput = Filter & { pattern: string; ignoreCase?: boolean; context?: number; filesOnly?: boolean };

export async function searchRepo(id: string, input: SearchInput): Promise<string> {
	const { dir, entries } = await snapshotFor(id, input.repo);
	const flags = input.ignoreCase ? 'i' : '';
	try {
		new RegExp(input.pattern, flags);
	} catch (error) {
		return `Invalid pattern: ${error instanceof Error ? error.message : String(error)}`;
	}
	const files = select(entries, input)
		.filter((entry) => entry.stored)
		.map((entry) => entry.path);
	const filesOnly = Boolean(input.filesOnly);
	const workerData = { dir, files, pattern: input.pattern, flags, max: filesOnly ? MAX_FILES : MAX_MATCHES, context: filesOnly ? 0 : (input.context ?? 0), filesOnly };
	const worker = new Worker(SEARCH_WORKER, { eval: true, workerData });
	const result = await new Promise<{ lines: string[]; more: boolean } | null>((resolve, reject) => {
		const timer = setTimeout(() => resolve(null), SEARCH_TIMEOUT_MS);
		worker.once('message', (message: { lines: string[]; more: boolean }) => {
			clearTimeout(timer);
			resolve(message);
		});
		worker.once('error', (error) => {
			clearTimeout(timer);
			reject(error);
		});
	}).finally(() => void worker.terminate());
	if (!result) return 'The search took too long. Use a simpler pattern, or narrow it with path or glob.';
	if (result.lines.length === 0) return 'No matches.';
	return result.more ? `${result.lines.join('\n')}\n${filesOnly ? NARROW_FILES : NARROW_SEARCH}` : result.lines.join('\n');
}
