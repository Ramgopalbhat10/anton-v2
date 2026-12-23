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

test('taskSandbox refuses mutations and execs while Plan mode is on without waking the machine', async () => {
	const { PLAN_SANDBOX_REFUSAL, PLAN_WRITE_REFUSAL, taskSandbox } = await import('../src/flue/task-sandbox.ts');
	let machineCalls = 0;
	let packagedReads = 0;
	const fake = {
		exec: async () => ({ stdout: '', stderr: '', exitCode: 0 }),
		readFile: async (target: string) => {
			packagedReads += 1;
			return `skill:${target}`;
		},
		readFileBuffer: async () => new Uint8Array([1, 2]),
		writeFile: async () => undefined,
		stat: async () => ({ isFile: true, isDirectory: false, isSymbolicLink: false, size: 0, mtime: new Date() }),
		exists: async () => false,
		readdir: async () => [],
		mkdir: async () => undefined,
		rm: async () => undefined,
	};
	const sandbox = taskSandbox(
		'/work/repo',
		async () => {
			machineCalls += 1;
			return fake as never;
		},
		{ canWrite: () => false, canExec: () => false },
	);
	await assert.rejects(() => sandbox.writeFile('src/a.ts', 'x'), new RegExp(PLAN_WRITE_REFUSAL));
	await assert.rejects(() => sandbox.mkdir('dir'), new RegExp(PLAN_WRITE_REFUSAL));
	await assert.rejects(() => sandbox.rm('src/a.ts'), new RegExp(PLAN_WRITE_REFUSAL));
	await assert.rejects(() => sandbox.readFile('src/a.ts'), new RegExp(PLAN_WRITE_REFUSAL));
	await assert.rejects(() => sandbox.readFileBuffer('src/a.ts'), new RegExp(PLAN_WRITE_REFUSAL));
	await assert.rejects(() => sandbox.exec('npm test'), new RegExp(PLAN_SANDBOX_REFUSAL));
	assert.equal(machineCalls, 0);

	assert.equal(await sandbox.readFile('/.flue/packaged-skills/pdf/SKILL.md'), 'skill:/.flue/packaged-skills/pdf/SKILL.md');
	assert.equal(machineCalls, 1);
	assert.equal(packagedReads, 1);
});

test('a secret replaced while a command runs is hidden under both its values', async () => {
	let late: Record<string, string> = { TOKEN: 'first-value-123' };
	const machine = {
		exec: async () => {
			late = { TOKEN: 'second-value-456' };
			return { stdout: new TextEncoder().encode('first-value-123 second-value-456 repo-value-789'), stderr: '', exitCode: 0 };
		},
	} as unknown as Machine;
	const sandbox = machineSandbox(machine, '/work/repo', () => true, { TOKEN: 'repo-value-789' }, undefined, undefined, { lateSecrets: async () => late });
	assert.equal((await sandbox.exec('env')).stdout, '[TOKEN hidden] [TOKEN hidden] [TOKEN hidden]');
});
