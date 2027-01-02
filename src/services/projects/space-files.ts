import { createHash } from 'node:crypto';
import { uploadName } from '../../core/upload-name.ts';
import { announce } from '../../core/changes.ts';
import { InvalidInputError, NotFoundError } from '../../core/errors.ts';
import { listMachineFiles, readMachineFile, writeMachineFile, type MachineFileInfo } from '../../core/machine-fs.ts';
import type { Machine, ObjectRange } from '../../core/ports.ts';
import { quote, safeRelativePath } from '../../core/shell.ts';
import { getSessionRecord, listThreadRecords } from '../../db/sessions.ts';
import { getSpace } from '../../db/spaces.ts';
import { getProviders } from '../../providers/index.ts';
import { documentSlice } from '../artifacts/documents.ts';
import { MAX_UPLOAD_BYTES } from '../artifacts/files.ts';
import { logProblem } from '../../core/log.ts';
import { downloadInto } from '../sandbox/machine-download.ts';
import { liveMachine } from '../sandbox/workspace.ts';

// Copied into every thread's machine at `../project-files`; a thread without a machine reads them with `read_project_file`.
const prefix = (spaceId: string) => `spaces/${spaceId}/files/`;
export const PROJECT_FILES = 'project-files';

export type SpaceFile = { path: string; size: number; modifiedAt: string };

async function existing(spaceId: string): Promise<void> {
	if (!(await getSpace(spaceId))) throw new NotFoundError('Project not found');
}

export async function listSpaceFiles(spaceId: string): Promise<SpaceFile[]> {
	await existing(spaceId);
	const objects = await getProviders().store.list(prefix(spaceId));
	return objects
		.map((object) => ({ path: object.key.slice(prefix(spaceId).length), size: object.size, modifiedAt: new Date(object.modifiedAt).toISOString() }))
		.filter((file) => file.path)
		.sort((a, b) => a.path.localeCompare(b.path));
}

function isSafePath(path: string): boolean {
	try {
		return safeRelativePath(path) === path;
	} catch {
		return false;
	}
}

const fileName = (name: string) => safeRelativePath(uploadName(name));

async function liveThreadMachines(spaceId: string): Promise<Machine[]> {
	const threads = await listThreadRecords(spaceId);
	const machines = await Promise.all(threads.filter((thread) => thread.machineState).map((thread) => liveMachine(thread.id).catch(() => null)));
	return machines.filter((machine): machine is Machine => machine !== null);
}

const copyKey = (spaceId: string, path: string) => `${spaceId}/${path}`;
const copyFailed = (error: unknown) => logProblem('warn', 'Could not copy a project file into a thread', error);

/** Settles once files added so far are in the running threads' machines. */
export async function copiesIntoThreads(spaceId: string): Promise<void> {
	await Promise.allSettled([...syncing].flatMap(([key, copy]) => (key.startsWith(copyKey(spaceId, '')) ? [copy] : [])));
}

export async function uploadSpaceFile(spaceId: string, name: string, bytes: Uint8Array, contentType?: string): Promise<SpaceFile> {
	await existing(spaceId);
	if (bytes.length > MAX_UPLOAD_BYTES) throw new InvalidInputError('Files up to 20 MB can be added to the Library.');
	const path = fileName(name);
	await new Promise<void>((saved, failed) => {
		oneAtATime(copyKey(spaceId, path), async () => {
			await getProviders().store.put(`${prefix(spaceId)}${path}`, bytes, contentType);
			// Answered here: `copiesIntoThreads` holds a thread's message until its machine has the file.
			saved();
			const machines = await liveThreadMachines(spaceId).catch((error: unknown) => (copyFailed(error), []));
			await Promise.all(machines.map((machine) => writeInto(machine, path, bytes).catch(copyFailed)));
		}).catch(failed);
	});
	announce({ kind: 'space', id: spaceId, what: 'files' });
	return { path, size: bytes.length, modifiedAt: new Date().toISOString() };
}

export async function removeSpaceFile(spaceId: string, rawPath: string): Promise<void> {
	await existing(spaceId);
	const path = safeRelativePath(rawPath);
	// In turn with the file's copies, one of which would otherwise bring it back.
	await oneAtATime(copyKey(spaceId, path), async () => {
		await getProviders().store.remove(`${prefix(spaceId)}${path}`);
		const machines = await liveThreadMachines(spaceId);
		await Promise.all(machines.map((machine) => machine.exec(`rm -f ${quote(`${machine.root}/${PROJECT_FILES}/${path}`)}`, { plain: true }).catch(() => undefined)));
	});
	announce({ kind: 'space', id: spaceId, what: 'files' });
}

export async function readSpaceFile(spaceId: string, rawPath: string): Promise<Uint8Array | null> {
	return getProviders().store.get(`${prefix(spaceId)}${safeRelativePath(rawPath)}`);
}

export async function readSpaceFileRange(spaceId: string, rawPath: string, range: string): Promise<ObjectRange | null | 'unsupported'> {
	const { store } = getProviders();
	if (!store.getRange) return 'unsupported';
	return store.getRange(`${prefix(spaceId)}${safeRelativePath(rawPath)}`, range);
}

async function writeInto(machine: Machine, path: string, bytes: Uint8Array): Promise<void> {
	const target = `${machine.root}/${PROJECT_FILES}/${path}`;
	await machine.exec(`mkdir -p ${quote(target.slice(0, target.lastIndexOf('/')))}`, { plain: true });
	await writeMachineFile(machine, target, bytes);
}

export const keptFolder = (title: string) => `From threads/${title.replace(/[^\w.\- ]+/g, '_').trim() || 'Untitled'}`;

/** Otherwise they go with the thread; kept in a folder named for it, so they stay where the project's Library showed them. */
export async function keepThreadFiles(spaceId: string, title: string, files: Array<{ path: string; bytes: Uint8Array }>): Promise<string[]> {
	if (!files.length) return [];
	const existing = (await listSpaceFiles(spaceId)).map((file) => file.path);
	// A thread deleted earlier under the same title kept its files there: these get a folder of their own.
	let folder = keptFolder(title);
	for (let n = 2; existing.some((path) => path.startsWith(`${folder}/`)); n += 1) folder = `${keptFolder(title)} ${n}`;
	const kept: string[] = [];
	for (const file of files) {
		const path = safeRelativePath(`${folder}/${file.path}`);
		await getProviders().store.put(`${prefix(spaceId)}${path}`, file.bytes);
		kept.push(path);
	}
	announce({ kind: 'space', id: spaceId, what: 'files' });
	return kept;
}

/** Kept in the machine beside the folder, so it is gone exactly when the folder is, and compares each clock only with itself. */
type Seen = Record<string, { size: number; mtimeMs: number; libraryAt: number; sha?: string }>;

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

/** One round trip for them all. A machine without sha256sum gives none, so its files are judged by size and time alone. */
async function hashMachineFiles(machine: Machine, dir: string, paths: string[]): Promise<Map<string, string>> {
	const sums = new Map<string, string>();
	if (!paths.length) return sums;
	const result = await machine
		.exec(`cd ${quote(dir)} && xargs -0 sha256sum -z --`, { plain: true, stdin: new TextEncoder().encode(paths.join('\0')) })
		.catch(() => null);
	// A file gone since the listing fails only its own line.
	for (const entry of result ? new TextDecoder().decode(result.stdout).split('\0') : []) {
		const match = /^([0-9a-f]{64}) [ *](.+)$/s.exec(entry);
		if (match) sums.set(match[2], match[1]);
	}
	return sums;
}

async function librarySum(spaceId: string, path: string): Promise<string | null> {
	const bytes = await readSpaceFile(spaceId, path).catch(() => null);
	return bytes && sha256(bytes);
}

/**
 * Modal brings a machine back from its snapshot with new times on files nobody touched, and each one taken for a change
 * was read and saved one at a time before the agent could run a command: 145 screenshots held a thread's first command for
 * 6 minutes. A file the size it was when last matched is compared by its contents instead. Its record is brought up to date.
 */
async function untouched(machine: Machine, spaceId: string, changed: MachineFileInfo[], seen: Seen, library: Map<string, number>): Promise<Set<string>> {
	const candidates = changed.filter((file) => seen[file.path]?.size === file.size);
	const sums = await hashMachineFiles(machine, `${machine.root}/${PROJECT_FILES}`, candidates.map((file) => file.path));
	// A record from before contents were kept is compared with the Library's copy.
	const older = candidates.filter((file) => !seen[file.path].sha && sums.has(file.path) && library.has(file.path));
	const inLibrary = new Map<string, string | null>();
	const queue = [...older];
	const worker = async () => {
		for (let file = queue.shift(); file; file = queue.shift()) inLibrary.set(file.path, await librarySum(spaceId, file.path));
	};
	await Promise.all(Array.from({ length: Math.min(8, older.length) }, worker));
	const same = new Set<string>();
	for (const file of candidates) {
		const sum = sums.get(file.path);
		const before = seen[file.path];
		if (!sum || sum !== (before.sha ?? inLibrary.get(file.path))) continue;
		seen[file.path] = before.sha ? { ...before, mtimeMs: file.mtimeMs } : { size: file.size, mtimeMs: file.mtimeMs, libraryAt: library.get(file.path)!, sha: sum };
		same.add(file.path);
	}
	return same;
}

const seenFile = (machine: Machine) => `${machine.root}/.anton-project-files.json`;

async function readSeen(machine: Machine): Promise<Seen> {
	const result = await machine.exec(`cat ${quote(seenFile(machine))} 2>/dev/null`, { plain: true });
	if (result.exitCode !== 0) return {};
	try {
		return JSON.parse(new TextDecoder().decode(result.stdout)) as Seen;
	} catch {
		return {};
	}
}

const writeSeen = (machine: Machine, seen: Seen) => writeMachineFile(machine, seenFile(machine), new TextEncoder().encode(JSON.stringify(seen)));

/** By session, so a save and a copy never read the same record at once; by `copyKey`, so one file's saves, copies and removal stay in order. */
const syncing = new Map<string, Promise<unknown>>();

function oneAtATime<T>(key: string, work: () => Promise<T>): Promise<T> {
	const next = (syncing.get(key) ?? Promise.resolve()).catch(() => undefined).then(work);
	syncing.set(key, next);
	void next.finally(() => {
		if (syncing.get(key) === next) syncing.delete(key);
	}).catch(() => undefined);
	return next;
}

function besideName(path: string, title: string): string {
	const slash = path.lastIndexOf('/');
	const dot = path.lastIndexOf('.');
	const [base, ext] = dot > slash + 1 ? [path.slice(0, dot), path.slice(dot)] : [path, ''];
	const from = title.replace(/[^\w.\- ]+/g, '_').trim().slice(0, 40) || 'thread';
	return `${base} (${from})${ext}`;
}

/** A file changed in the Library by another thread since is kept beside it under the thread's name, so neither change is lost. Deleting in the machine does not delete it. */
export function saveSpaceFiles(machine: Machine, sessionId: string): Promise<string[]> {
	return oneAtATime(sessionId, () => saveChanged(machine, sessionId));
}

async function saveChanged(machine: Machine, sessionId: string): Promise<string[]> {
	const session = await getSessionRecord(sessionId);
	if (!session?.spaceId) return [];
	const spaceId = session.spaceId;
	const [present, seen, library] = await Promise.all([listMachineFiles(machine, `${machine.root}/${PROJECT_FILES}`), readSeen(machine), listSpaceFiles(spaceId)]);
	const inLibrary = new Map(library.map((file) => [file.path, Date.parse(file.modifiedAt)]));
	const retimed = present.filter((file) => {
		const before = seen[file.path];
		return !before || before.size !== file.size || before.mtimeMs !== file.mtimeMs;
	});
	if (!retimed.length) return [];
	const same = await untouched(machine, spaceId, retimed, seen, inLibrary);
	const changed = retimed.filter((file) => !same.has(file.path));
	const saved: string[] = [];
	let matched = same.size > 0;
	for (const file of changed) {
		let path: string;
		try {
			path = safeRelativePath(file.path);
		} catch {
			continue;
		}
		if (file.size > MAX_UPLOAD_BYTES) continue;
		const before = seen[file.path];
		const libraryAt = inLibrary.get(path);
		const bytes = await readMachineFile(machine, `${machine.root}/${PROJECT_FILES}/${file.path}`);
		let target = path;
		if (libraryAt !== undefined && libraryAt !== before?.libraryAt) {
			// The Library's copy changed since this machine last matched it: the same bytes came from the Library; other bytes may be
			// another thread's save, so both are kept.
			const current = await readSpaceFile(spaceId, path);
			if (current && Buffer.from(current).equals(Buffer.from(bytes))) {
				seen[path] = { size: file.size, mtimeMs: file.mtimeMs, libraryAt, sha: sha256(bytes) };
				matched = true;
				continue;
			}
			target = besideName(path, session.title);
		}
		await getProviders().store.put(`${prefix(spaceId)}${target}`, bytes);
		saved.push(target);
		if (target === path) seen[path] = { size: file.size, mtimeMs: file.mtimeMs, libraryAt: Number.NaN, sha: sha256(bytes) };
	}
	if (!saved.length) {
		if (matched) await writeSeen(machine, seen);
		return [];
	}
	// The Library's times for what was just saved, so the next copy knows these are this machine's own.
	const after = new Map((await listSpaceFiles(spaceId)).map((file) => [file.path, Date.parse(file.modifiedAt)]));
	for (const path of saved) if (seen[path]) seen[path].libraryAt = after.get(path) ?? Number.NaN;
	await writeSeen(machine, seen);
	announce({ kind: 'space', id: spaceId, what: 'files' });
	return saved;
}

/** What the thread changed is saved first, so a copy never writes over it. A file unchanged since the last match is left, so a running machine costs a listing. */
export function copySpaceFiles(machine: Machine, sessionId: string): Promise<void> {
	return oneAtATime(sessionId, async () => {
		const session = await getSessionRecord(sessionId);
		if (!session?.spaceId) return;
		await saveChanged(machine, sessionId);
		const spaceId = session.spaceId;
		const dir = `${machine.root}/${PROJECT_FILES}`;
		// The folder is there even before the project has a file, so a thread can start one.
		await machine.exec(`mkdir -p ${quote(dir)}`);
		const [files, present, seen] = await Promise.all([listSpaceFiles(spaceId), listMachineFiles(machine, dir), readSeen(machine)]);
		const there = new Map(present.map((file) => [file.path, file]));
		const next: Seen = {};
		const wanted: SpaceFile[] = [];
		for (const file of files) {
			const copy = there.get(file.path);
			const before = seen[file.path];
			if (copy && before && before.libraryAt === Date.parse(file.modifiedAt) && before.size === copy.size && before.mtimeMs === copy.mtimeMs) next[file.path] = before;
			else if (isSafePath(file.path)) wanted.push(file);
		}
		// All at once: a new thread's machine has none of them, and one at a time a project's screenshots took a minute and a half.
		const target = (path: string) => `${dir}/${path}`;
		const missing = new Set(await downloadInto(machine, wanted.map((file) => ({ key: `${prefix(spaceId)}${file.path}`, target: target(file.path), size: file.size }))));
		const written = wanted.filter((file) => !missing.has(target(file.path))).map((file) => file.path);
		for (const file of wanted) if (!missing.has(target(file.path))) next[file.path] = { size: file.size, mtimeMs: 0, libraryAt: Date.parse(file.modifiedAt) };
		// A file removed from the Library while this machine was away goes from the machine too, unless the
		// thread changed it since, in which case the save above put it back.
		const inLibrary = new Set(files.map((file) => file.path));
		const removed = present.filter((file) => !inLibrary.has(file.path) && seen[file.path]?.size === file.size && seen[file.path]?.mtimeMs === file.mtimeMs);
		if (removed.length) await machine.exec(`cd ${quote(dir)} && rm -f -- ${removed.map((file) => quote(file.path)).join(' ')}`);
		if (written.length) {
			const [listed, sums] = await Promise.all([listMachineFiles(machine, dir), hashMachineFiles(machine, dir, written)]);
			const now = new Map(listed.map((file) => [file.path, file]));
			for (const path of written) {
				const file = now.get(path);
				if (file) next[path] = { ...next[path], size: file.size, mtimeMs: file.mtimeMs, ...(sums.has(path) && { sha: sums.get(path) }) };
			}
		}
		await writeSeen(machine, next);
	});
}

export async function readSpaceFileForAgent(spaceId: string, rawPath?: string, offset = 0): Promise<string> {
	const files = await listSpaceFiles(spaceId);
	if (!rawPath) return files.length ? files.map((file) => `${file.path} (${file.size.toLocaleString()} bytes)`).join('\n') : 'The project has no files yet.';
	const path = rawPath.trim().replace(new RegExp(`^(\\.\\./)?${PROJECT_FILES}/`), '');
	const bytes = await readSpaceFile(spaceId, path);
	if (!bytes) return `No project file ${rawPath}. The files are:\n${files.map((file) => file.path).join('\n')}`;
	return documentSlice(path, bytes, offset, 'read the next part with read_project_file');
}

export async function readProjectFileForAgent(sessionId: string, rawPath?: string, offset = 0): Promise<string> {
	const session = await getSessionRecord(sessionId);
	if (!session?.spaceId) return 'This task is not part of a project, so it has no project files.';
	return readSpaceFileForAgent(session.spaceId, rawPath, offset);
}
