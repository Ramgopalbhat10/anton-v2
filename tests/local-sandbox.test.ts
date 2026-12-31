import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { localSandboxProvider } from '../src/providers/local/sandbox.ts';

const dir = mkdtempSync(path.join(os.tmpdir(), 'anton-local-'));
after(() => rmSync(dir, { recursive: true, force: true }));

test('a command returns when it leaves a server running in the background', async () => {
	const { machine } = await localSandboxProvider(dir).acquire({ key: 'bg', state: null, image: null, baseImage: null, ports: [], resources: { runtime: 'container', cpu: 1, memoryMiB: 1024, idleTimeoutMs: 60_000, lifetimeMs: 60_000, regions: [], allowedDomains: [] } });
	const started = Date.now();
	// The background job keeps the shell's output open, as `npm run dev &` does.
	const result = await machine.exec('sleep 20 & echo started');
	assert.equal(result.exitCode, 0);
	assert.equal(new TextDecoder().decode(result.stdout).trim(), 'started');
	assert.ok(Date.now() - started < 5000, 'did not wait for the background job');
	await machine.exec('pkill -f "^sleep 20$" || true');
});

test('a background server that logs to the shell keeps running after the command returns', async () => {
	const { machine } = await localSandboxProvider(dir).acquire({ key: 'bg-log', state: null, image: null, baseImage: null, ports: [], resources: { runtime: 'container', cpu: 1, memoryMiB: 1024, idleTimeoutMs: 60_000, lifetimeMs: 60_000, regions: [], allowedDomains: [] } });
	const server = `require('http').createServer((q, s) => { console.log('hit', q.url); s.end('ok'); }).listen(43391)`;
	await machine.exec(`node -e ${JSON.stringify(server)} & sleep 0.1; echo started`);
	for (let attempt = 0; attempt < 60; attempt += 1) {
		try {
			const probe = await fetch('http://127.0.0.1:43391/');
			if (probe.ok) break;
		} catch {}
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
	await new Promise((resolve) => setTimeout(resolve, 150));
	for (let attempt = 0; attempt < 3; attempt += 1) {
		const response = await fetch('http://127.0.0.1:43391/');
		assert.equal(await response.text(), 'ok', `request ${attempt} answered`);
	}
	await machine.exec('pkill -f "listen\\(43391\\)" || true');
});

test('output that keeps arriving after the shell exits is read in full', async () => {
	const { machine } = await localSandboxProvider(dir).acquire({ key: 'bg-out', state: null, image: null, baseImage: null, ports: [], resources: { runtime: 'container', cpu: 1, memoryMiB: 1024, idleTimeoutMs: 60_000, lifetimeMs: 60_000, regions: [], allowedDomains: [] } });
	// The background writer outlives the shell but keeps writing; every byte it writes before going quiet counts.
	const result = await machine.exec('(for i in 1 2 3; do sleep 0.2; echo line$i; done) & echo first');
	assert.deepEqual(new TextDecoder().decode(result.stdout).trim().split('\n'), ['first', 'line1', 'line2', 'line3']);
});

test('large stdin sent to a fast-exiting command resolves its exit code without uncaught EPIPE', async () => {
	const { machine } = await localSandboxProvider(dir).acquire({ key: 'stdin-epipe', state: null, image: null, baseImage: null, ports: [], resources: { runtime: 'container', cpu: 1, memoryMiB: 1024, idleTimeoutMs: 60_000, lifetimeMs: 60_000, regions: [], allowedDomains: [] } });
	const largeStdin = new Uint8Array(1024 * 1024);
	for (let i = 0; i < 5; i += 1) {
		const result = await machine.exec('exit 7', { plain: true, stdin: largeStdin });
		assert.equal(result.exitCode, 7);
	}
});
