import { Type } from 'typebox';
import { type Sandbox, type SandboxDriver, type SandboxToolFactory, sandboxFromDriver } from '@flue/runtime';
import { outlineOf } from '../services/sandbox/outline.ts';
import { MAX_READ_LINES, numberedLines, READ_LINES } from '../services/sandbox/repo-snapshot.ts';
import type { ToolProfile } from '../core/tool-profile.ts';
import type { GlobInput, GrepInput, ReadInput } from '../services/sandbox/task-files.ts';
import { changeTools, type ImageSight, imageResult, imageType, text, type Tool } from './sandbox-tools.ts';
import { createShellTool } from './shell-tool.ts';

const DISCOVERED = /(?:^|\/)(?:AGENTS\.md|CLAUDE\.md|\.agents\/skills)$/;
/** Files of activated skills the runtime serves itself (Flue's packaged-skill overlay). */
const PACKAGED = '/.flue/packaged-skills/';

export const PLAN_WRITE_REFUSAL = 'Plan mode is on: nothing can be changed until the user approves your plan. Call propose_plan instead.';
export const PLAN_SANDBOX_REFUSAL =
	'Plan mode is on: no sandbox is running and commands or changes cannot run until the user approves your plan. Investigate with read, grep and glob, then call propose_plan.';

export type TaskSandboxOptions = {
	canWrite?: () => boolean;
	canExec?: () => boolean;
};

/**
 * Given to the runtime from the first model call, so the tool list and system prompt never change. The runtime reads
 * AGENTS.md, CLAUDE.md, `.agents/skills` and a listing into the prompt when a reply starts; it finds none here, as they
 * would change the prompt, and Anton adds them from the task's base commit instead.
 */
export function taskSandbox(cwd: string, machine: (work: boolean) => Promise<Sandbox>, options: TaskSandboxOptions = {}): Sandbox {
	const writable = () => {
		if (options.canWrite?.() === false) throw new Error(PLAN_WRITE_REFUSAL);
	};
	const executable = () => {
		if (options.canExec?.() === false) throw new Error(PLAN_SANDBOX_REFUSAL);
	};
	const driver: SandboxDriver = {
		exec: async (command, execOptions) => {
			executable();
			return (await untilStopped(machine(true), execOptions?.signal)).exec(command, execOptions);
		},
		readFile: async (path) => {
			if (!path.startsWith(PACKAGED) && options.canExec?.() === false) throw new Error(PLAN_WRITE_REFUSAL);
			return (await machine(false)).readFile(path);
		},
		readFileBuffer: async (path) => {
			if (!path.startsWith(PACKAGED) && options.canExec?.() === false) throw new Error(PLAN_WRITE_REFUSAL);
			return (await machine(false)).readFileBuffer(path);
		},
		writeFile: async (path, content) => {
			writable();
			return (await machine(true)).writeFile(path, content);
		},
		stat: async (path) => (await machine(false)).stat(path),
		exists: async (path) => !DISCOVERED.test(path) && (await machine(false)).exists(path),
		async readdir() {
			throw new Error('List folders with the glob tool.');
		},
		mkdir: async (path, mkdirOptions) => {
			writable();
			return (await machine(true)).mkdir(path, mkdirOptions);
		},
		rm: async (path, rmOptions) => {
			writable();
			return (await machine(true)).rm(path, rmOptions);
		},
	};
	return sandboxFromDriver(driver, cwd);
}

export type TaskFiles = {
	read: (input: ReadInput) => Promise<string>;
	bytes: (path: string, repo?: string) => Promise<Uint8Array>;
	grep: (input: GrepInput) => Promise<string>;
	glob: (input: GlobInput) => Promise<string>;
};

const REPO = Type.Optional(Type.String({ description: "Another GitHub repository to read instead of this task's, as owner/name, optionally @branch, tag or commit" }));

/** Files one read may take: its path and as many more. */
export const MAX_READ_FILES = 8;

const ReadParams = Type.Object({
	path: Type.String({ description: 'Path from the repository root, or absolute' }),
	offset: Type.Optional(Type.Number({ description: 'First line to show' })),
	limit: Type.Optional(Type.Number({ description: `Lines to show (default ${READ_LINES}, at most ${MAX_READ_LINES})` })),
	outline: Type.Optional(Type.Boolean({ description: "Instead of the lines, list the file's declarations (or headings, or keys) with their line numbers: for a long file you need only part of" })),
	repo: REPO,
	more: Type.Optional(
		Type.Array(
			Type.Object({
				path: Type.String(),
				offset: Type.Optional(Type.Number()),
				limit: Type.Optional(Type.Number()),
				outline: Type.Optional(Type.Boolean()),
			}),
			{ description: `Other files to read in the same call, each with its own offset and limit (up to ${MAX_READ_FILES - 1})` },
		),
	),
});

type ReadEntry = { path: string; offset?: number; limit?: number; outline?: boolean };

const GrepParams = Type.Object({
	pattern: Type.String({ description: 'Regular expression' }),
	path: Type.Optional(Type.String({ description: 'Folder or file to search (default: the repository)' })),
	glob: Type.Optional(Type.String({ description: 'Only files matching this glob, such as *.ts or src/**/*.tsx' })),
	ignoreCase: Type.Optional(Type.Boolean()),
	context: Type.Optional(Type.Number({ description: 'Lines to show before and after each match (up to 10)' })),
	filesOnly: Type.Optional(Type.Boolean({ description: 'List only the files that match' })),
	repo: REPO,
});

const GlobParams = Type.Object({
	pattern: Type.String({ description: 'Glob, such as **/*.ts or package.json' }),
	path: Type.Optional(Type.String({ description: 'Folder to search (default: the repository)' })),
	repo: REPO,
});

const READ_MORE = 'To read several files you already know you need, pass the others as more: one call, read at once, each under a ==> path <== line.';

const READ_DESCRIPTION: Record<ToolProfile, string> = {
	edit:
		"Read a file with line numbers: each line comes as its number, →, then the line exactly as in the file (leave the number and the → out of edit's oldText). " +
		'Long files come in pages; pass offset to read on. An image (PNG, JPEG, GIF or WebP) comes back as the picture itself. ' +
		READ_MORE,
	patch:
		'Read a file with line numbers: each line comes as its number, →, then the line exactly as in the file (leave the number and the → out of a patch). ' +
		'Long files come in pages; pass offset to read on. An image (PNG, JPEG, GIF or WebP) comes back as the picture itself. ' +
		READ_MORE,
};

/**
 * Ends a tool's wait when its reply is stopped. A read that waits for the machine waits for its whole setup, and on This
 * server that is a clone and an install: not ending it at Stop left the step "could not be confirmed cancelled".
 */
export function untilStopped<T>(work: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
	if (!signal) return work;
	if (signal.aborted) return Promise.reject(signal.reason ?? new Error('The operation was aborted.'));
	return new Promise<T>((resolve, reject) => {
		const stop = () => reject(signal.reason ?? new Error('The operation was aborted.'));
		signal.addEventListener('abort', stop, { once: true });
		work.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
	});
}

const whole = (value: unknown, min: number, max: number) => (typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, Math.floor(value))) : undefined);

/** The same schema whether the snapshot or the machine answers, so they never change. */
export function taskTools(files: TaskFiles, sight: ImageSight, profile: ToolProfile = 'edit'): SandboxToolFactory {
	return (sandbox) => {
		// Another repository's paths are from its root; this task's from the session's folder.
		const at = (path: string | undefined, repo: string | undefined) => (repo ? path : sandbox.resolvePath(path ?? '.'));
		const read: Tool = {
			name: 'read',
			label: 'Read File',
			description: READ_DESCRIPTION[profile],
			parameters: ReadParams,
			async execute(_toolCallId, params, signal) {
				signal?.throwIfAborted();
				const input = params as ReadInput & { more?: ReadEntry[] };
				const one = async (entry: ReadEntry): Promise<Awaited<ReturnType<Tool['execute']>>> => {
					const offset = whole(entry.offset, 1, Number.MAX_SAFE_INTEGER);
					const limit = whole(entry.limit, 1, MAX_READ_LINES);
					if (!input.repo && entry.path.startsWith(PACKAGED)) {
						const content = await sandbox.readFile(entry.path);
						return { content: [text(entry.outline ? outlineOf(content, entry.path) : numberedLines(content, offset, limit))], details: { path: entry.path } };
					}
					const mimeType = imageType(entry.path);
					if (mimeType) return imageResult(entry.path, await files.bytes(at(entry.path, input.repo) as string, input.repo), mimeType, sight);
					const outline = entry.outline === true ? { outline: true } : {};
					return { content: [text(await files.read({ path: at(entry.path, input.repo) as string, offset, limit, repo: input.repo, ...outline }))], details: { path: entry.path } };
				};
				const more = (Array.isArray(input.more) ? input.more : []).filter((entry) => typeof entry?.path === 'string' && entry.path);
				// One file reads exactly as it did before `more`, so its result and the conversation's bytes stay the same.
				if (!more.length) return untilStopped(one(input), signal);
				const entries = [input, ...more];
				const taken = entries.slice(0, MAX_READ_FILES);
				// Each file is read on its own, as a lone read would be, and a failure stays with its file.
				const results = await untilStopped(
					Promise.all(
						taken.map((entry) =>
							one(entry).catch((error: unknown) => ({ content: [text(`Could not read it: ${error instanceof Error ? error.message : String(error)}`)], details: { path: entry.path } })),
						),
					),
					signal,
				);
				const parts = results.flatMap((result, index) => [text(`${index ? '\n' : ''}==> ${taken[index].path} <==`), ...result.content]);
				const left = entries.length - taken.length;
				if (left) parts.push(text(`\n${left} more ${left === 1 ? 'file was' : 'files were'} left out: one read takes up to ${MAX_READ_FILES}. Read ${left === 1 ? 'it' : 'them'} in another call.`));
				// The text comes as one part, as a lone read's does; an image keeps a part of its own.
				const content: typeof parts = [];
				for (const part of parts) {
					const last = content.at(-1);
					if (part.type === 'text' && last?.type === 'text') content[content.length - 1] = text(`${last.text}\n${part.text}`);
					else content.push(part);
				}
				return { content, details: { path: input.path, paths: taken.map((entry) => entry.path) } };
			},
		};
		const grep: Tool = {
			name: 'grep',
			label: 'Search Files',
			description: 'Search file contents with a regular expression. Matches come as path:line: text; context adds the lines around each, filesOnly lists only the files. Skips what .gitignore leaves out.',
			parameters: GrepParams,
			async execute(_toolCallId, params, signal) {
				signal?.throwIfAborted();
				const input = params as GrepInput;
				const output = await untilStopped(files.grep({ ...input, path: at(input.path, input.repo), context: whole(input.context, 0, 10) }), signal);
				return { content: [text(output)], details: { pattern: input.pattern } };
			},
		};
		const glob: Tool = {
			name: 'glob',
			label: 'Find Files',
			description: 'Find files by glob, such as **/*.ts or package.json, optionally under a folder. Skips what .gitignore leaves out.',
			parameters: GlobParams,
			async execute(_toolCallId, params, signal) {
				signal?.throwIfAborted();
				const input = params as GlobInput;
				return { content: [text(await untilStopped(files.glob({ ...input, path: at(input.path, input.repo) }), signal))], details: { pattern: input.pattern } };
			},
		};
		return [read, ...changeTools(sandbox, profile), createShellTool(sandbox), grep, glob];
	};
}
