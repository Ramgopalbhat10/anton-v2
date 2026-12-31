import { type FileStat, type Sandbox, type SandboxDriver, sandboxFromDriver } from '@flue/runtime';
import { readMachineFile, writeMachineFile } from '../core/machine-fs.ts';
import type { Machine } from '../core/ports.ts';
import { redactor } from '../core/redact.ts';
import { CommandError, quote, text } from '../core/shell.ts';
import { type ListingPin, withDiscoverySnapshot } from './workspace-discovery.ts';

type ShellOptions = { cwd?: string; env?: Record<string, string>; timeoutMs?: number; signal?: AbortSignal };

/** A `grep -r /` must not hold the task for good. The agent's own `bash` always names a timeout; this is for the others, such as Flue's `grep`. */
export const EXEC_TIMEOUT_MS = 10 * 60_000;

/**
 * Secrets' values are replaced by their names in command output, so the agent does not repeat them; files are read as
 * they are, so an edit never writes a placeholder over a real value. `canWrite` is asked at each call, and
 * `lateSecrets`, those that can be added while the agent works, as each command starts and ends.
 */
export function machineSandbox(
	machine: Machine,
	cwd: string,
	canWrite: () => boolean = () => true,
	secrets: Record<string, string> = {},
	refusal = 'Plan mode is on: nothing can be changed until the user approves your plan. Call propose_plan instead.',
	clock: () => string = () => '',
	options: { discovery?: boolean; listing?: ListingPin; lateSecrets?: () => Promise<Record<string, string>> } = {},
): Sandbox {
	const known = redactor(secrets);
	function writable(): void {
		if (!canWrite()) throw new Error(refusal);
	}

	async function check(command: string): Promise<string> {
		const result = await machine.exec(command, { plain: true });
		if (result.exitCode !== 0) throw new CommandError(command, result);
		return text(result.stdout);
	}

	const driver: SandboxDriver = {
		async exec(command: string, shell?: ShellOptions) {
			// Those it started with too: one replaced or removed while it runs may still be in its output.
			const before = await options.lateSecrets?.();
			const result = await machine.exec(command, { ...shell, timeoutMs: shell?.timeoutMs ?? EXEC_TIMEOUT_MS });
			const hide = before ? redactor(secrets, before, (await options.lateSecrets?.()) ?? {}) : known;
			return { stdout: hide(text(result.stdout)), stderr: hide(result.stderr) + clock(), exitCode: result.exitCode };
		},
		readFile: async (path) => text(await readMachineFile(machine, path)),
		readFileBuffer: (path) => readMachineFile(machine, path),
		async writeFile(path, content) {
			writable();
			await writeMachineFile(machine, path, typeof content === 'string' ? new TextEncoder().encode(content) : content);
		},
		async stat(path): Promise<FileStat> {
			const out = await check(`stat -L -c '%F|%s|%Y' -- ${quote(path)} && { test -L ${quote(path)} && echo link || echo plain; }`);
			const [fields, link] = out.trim().split('\n');
			const [type, size, mtime] = fields.split('|');
			return {
				isFile: type.startsWith('regular'),
				isDirectory: type === 'directory',
				isSymbolicLink: link === 'link',
				size: Number(size),
				mtime: new Date(Number(mtime) * 1000),
			};
		},
		readdir: async (path) => (await check(`ls -A1 -- ${quote(path)}`)).split('\n').filter(Boolean),
		exists: async (path) => (await machine.exec(`test -e ${quote(path)}`, { plain: true })).exitCode === 0,
		async mkdir(path, options) {
			writable();
			await check(`mkdir ${options?.recursive ? '-p ' : ''}-- ${quote(path)}`);
		},
		async rm(path, options) {
			writable();
			const flags = `${options?.recursive ? 'r' : ''}${options?.force ? 'f' : ''}`;
			await check(`rm ${flags ? `-${flags} ` : ''}-- ${quote(path)}`);
		},
	};
	return sandboxFromDriver(options.discovery ? withDiscoverySnapshot(driver, machine, cwd, Date.now, options.listing) : driver, cwd);
}
