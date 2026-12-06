import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ExecOptions, Machine } from '../src/core/ports.ts';
import { EXEC_TIMEOUT_MS, machineSandbox } from '../src/flue/machine-sandbox.ts';

test('a command through the sandbox gets a timeout when it names none, and keeps its own', async () => {
	const seen: Array<number | undefined> = [];
	const machine = {
		id: 'fake',
		root: '/work',
		exec: async (_command: string, options?: ExecOptions) => {
			seen.push(options?.timeoutMs);
			return { stdout: new Uint8Array(), stderr: '', exitCode: 0 };
		},
	} as unknown as Machine;
	const sandbox = machineSandbox(machine, '/work/repo');
	await sandbox.exec('grep -rl 10723 /');
	await sandbox.exec('make docs', { timeoutMs: 3_600_000 });
	assert.deepEqual(seen, [EXEC_TIMEOUT_MS, 3_600_000]);
});

test("a command's result ends with the line the clock gives, when it gives one", async () => {
	const machine = { id: 'fake', root: '/work', exec: async () => ({ stdout: new TextEncoder().encode('ok\n'), stderr: 'warn', exitCode: 0 }) } as unknown as Machine;
	const lines = ['', '\n[anton] 25m since this reply started.'];
	const sandbox = machineSandbox(machine, '/work/repo', () => true, {}, undefined, () => lines.shift() ?? '');
	assert.equal((await sandbox.exec('true')).stderr, 'warn');
	const told = await sandbox.exec('true');
	assert.equal(told.stderr, 'warn\n[anton] 25m since this reply started.');
	assert.equal(told.stdout, 'ok\n');
});

test('sandbox FS helpers run with plain: true while exec keeps the login shell', async () => {
	const seen: Array<{ command: string; plain: boolean | undefined }> = [];
	const machine = {
		id: 'fake',
		root: '/work',
		exec: async (command: string, options?: ExecOptions) => {
			seen.push({ command, plain: options?.plain });
			return {
				stdout: new TextEncoder().encode(command.startsWith('stat ') ? 'regular file|10|1000\nplain\n' : 'a.ts\n'),
				stderr: '',
				exitCode: 0,
			};
		},
	} as unknown as Machine;
	const sandbox = machineSandbox(machine, '/work/repo');
	await sandbox.stat('a.ts');
	await sandbox.readdir('.');
	await sandbox.exists('a.ts');
	await sandbox.mkdir('dir', { recursive: true });
	await sandbox.rm('dir', { recursive: true, force: true });
	await sandbox.exec('echo hi');
	assert.deepEqual(
		seen.map((entry) => entry.plain),
		[true, true, true, true, true, undefined],
	);
});
