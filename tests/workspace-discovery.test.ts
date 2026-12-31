import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import type { Sandbox } from '@flue/runtime';
import type { ExecOptions, ExecResult, Machine } from '../src/core/ports.ts';
import { machineSandbox } from '../src/flue/machine-sandbox.ts';

const root = mkdtempSync(path.join(os.tmpdir(), 'anton-discovery-'));
after(() => rmSync(root, { recursive: true, force: true }));

function bashMachine(commands: string[]): Machine {
	return {
		id: 'bash',
		root,
		exec: (command: string, options?: ExecOptions) =>
			new Promise<ExecResult>((resolve) => {
				commands.push(command);
				const child = execFile('bash', ['-c', command], { cwd: options?.cwd ?? root, encoding: 'buffer', maxBuffer: 64 * 1024 * 1024 }, (error, stdout, stderr) => {
					const code = error && typeof (error as { code?: unknown }).code === 'number' ? ((error as { code: number }).code as number) : 0;
					resolve({ stdout: new Uint8Array(stdout), stderr: stderr.toString(), exitCode: code });
				});
				child.stdin?.end(options?.stdin ?? undefined);
			}),
	} as unknown as Machine;
}

/** The reads Flue's `discoverSessionContext` makes at a reply's start, in its order. */
async function discover(env: Sandbox) {
	const agents: string[] = [];
	for (const name of ['AGENTS.md', 'CLAUDE.md']) {
		const file = `${env.cwd}/${name}`;
		if (await env.exists(file)) agents.push((await env.readFile(file)).trim());
	}
	const skills: Record<string, string> = {};
	const dir = `${env.cwd}/.agents/skills`;
	if (await env.exists(dir)) {
		for (const entry of await env.readdir(dir)) {
			try {
				if (!(await env.stat(`${dir}/${entry}`)).isDirectory) continue;
			} catch {
				continue;
			}
			if (!(await env.exists(`${dir}/${entry}/SKILL.md`))) continue;
			skills[entry] = await env.readFile(`${dir}/${entry}/SKILL.md`);
		}
	}
	return { agents, skills, listing: await env.readdir(env.cwd) };
}

function workspace(name: string, files: Record<string, string>): string {
	const dir = path.join(root, name);
	for (const [file, content] of Object.entries(files)) {
		mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
		writeFileSync(path.join(dir, file), content);
	}
	mkdirSync(dir, { recursive: true });
	return dir;
}

test('the reply-start reads come from one command and match what the driver reads one by one', async () => {
	const cwd = workspace('full', {
		'AGENTS.md': '# Rules\n\nUse tabs. — ünïcode ✓\n',
		'CLAUDE.md': 'More rules\n',
		'.agents/skills/deploy/SKILL.md': '---\nname: deploy\ndescription: Ship it\n---\nSteps\n',
		'.agents/skills/empty/notes.txt': 'no skill here\n',
		'.agents/skills/loose.md': 'a file, not a skill\n',
		'src/index.ts': 'export {};\n',
		'.env.example': 'A=1\n',
	});
	const plainCommands: string[] = [];
	const plain = await discover(machineSandbox(bashMachine(plainCommands), cwd));
	const commands: string[] = [];
	const fast = await discover(machineSandbox(bashMachine(commands), cwd, () => true, {}, undefined, () => '', { discovery: true }));
	assert.deepEqual(fast, plain);
	assert.ok(plainCommands.length >= 8);
	assert.equal(commands.length, 1);
	assert.equal(fast.agents[0], '# Rules\n\nUse tabs. — ünïcode ✓');
	assert.deepEqual(Object.keys(fast.skills), ['deploy']);
});

test('a workspace with no instructions or skills is read the same way', async () => {
	const cwd = workspace('bare', { 'README.md': 'hi\n' });
	const plain = await discover(machineSandbox(bashMachine([]), cwd));
	const commands: string[] = [];
	const fast = await discover(machineSandbox(bashMachine(commands), cwd, () => true, {}, undefined, () => '', { discovery: true }));
	assert.deepEqual(fast, plain);
	assert.equal(commands.length, 1);
});

test('after the listing, and for any other first use, every call goes to the machine', async () => {
	const cwd = workspace('later', { 'AGENTS.md': 'first\n' });
	const commands: string[] = [];
	const sandbox = machineSandbox(bashMachine(commands), cwd, () => true, {}, undefined, () => '', { discovery: true });
	await discover(sandbox);
	writeFileSync(path.join(cwd, 'AGENTS.md'), 'changed\n');
	assert.equal(await sandbox.readFile(`${cwd}/AGENTS.md`), 'changed\n');
	assert.equal(commands.length, 2);

	const other: string[] = [];
	const used = machineSandbox(bashMachine(other), cwd, () => true, {}, undefined, () => '', { discovery: true });
	assert.equal(await used.readFile(`${cwd}/AGENTS.md`), 'changed\n');
	assert.equal(await used.exists(`${cwd}/AGENTS.md`), true);
	assert.ok(other.every((command) => !command.includes('__anton_discovery_end__')));
});

test('a write or command between the reads ends the snapshot', async () => {
	const cwd = workspace('written', { 'AGENTS.md': 'before\n' });
	const sandbox = machineSandbox(bashMachine([]), cwd, () => true, {}, undefined, () => '', { discovery: true });
	assert.equal(await sandbox.exists(`${cwd}/AGENTS.md`), true);
	await sandbox.writeFile(`${cwd}/AGENTS.md`, 'after\n');
	assert.equal(await sandbox.readFile(`${cwd}/AGENTS.md`), 'after\n');
});

test('a cut-off answer is not used', async () => {
	const cwd = workspace('cut', { 'AGENTS.md': 'whole\n' });
	const commands: string[] = [];
	const real = bashMachine(commands);
	const cut = {
		...real,
		exec: async (command: string, options?: ExecOptions) => {
			const result = await real.exec(command, options);
			if (!command.includes('__anton_discovery_end__')) return result;
			const text = new TextDecoder().decode(result.stdout);
			return { ...result, stdout: new TextEncoder().encode(text.slice(0, text.indexOf('__anton_discovery_end__'))) };
		},
	} as Machine;
	const sandbox = machineSandbox(cut, cwd, () => true, {}, undefined, () => '', { discovery: true });
	assert.deepEqual(await discover(sandbox), await discover(machineSandbox(bashMachine([]), cwd)));
	assert.ok(commands.length > 1);
});

test("a pinned listing answers the reply start's discovery, while the agent's own reads of the folder stay live", async () => {
	const cwd = workspace('pinned', { 'AGENTS.md': 'rules\n', 'README.md': 'hi\n' });
	let kept: string[] | null = null;
	const listing = { pinned: () => kept, keep: (entries: string[]) => (kept = entries) };
	const open = () => machineSandbox(bashMachine([]), cwd, () => true, {}, undefined, () => '', { discovery: true, listing });

	const first = await discover(open());
	assert.deepEqual(first.listing.sort(), ['AGENTS.md', 'README.md']);
	assert.deepEqual(kept, first.listing);

	writeFileSync(path.join(cwd, 'play.html'), '<p>new</p>\n');
	const sandbox = open();
	const next = await discover(sandbox);
	assert.deepEqual(next.listing, first.listing, 'the next reply composes the same prompt');
	assert.ok((await sandbox.readdir(cwd)).includes('play.html'), 'a read after discovery sees the folder as it is');
});
