import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, mock, test } from 'node:test';

const dir = mkdtempSync(path.join(os.tmpdir(), 'anton-running-'));
process.env.ANTON_DATA_DIR = dir;
after(() => rmSync(dir, { recursive: true, force: true }));

test('a read after a pause is answered from the last running set while the provider is asked again; a stop still waits for a fresh one', async () => {
	const { setProviders } = await import('../src/providers/index.ts');
	const { onChange } = await import('../src/core/changes.ts');
	const { invalidateRunning, runningKeys } = await import('../src/services/tasks/sessions.ts');
	let running = new Set(['a']);
	let asked = 0;
	let release: () => void = () => undefined;
	let gate: Promise<void> = Promise.resolve();
	setProviders({
		sandbox: { name: 'slow', find: async () => null, running: async () => (asked++, await gate, new Set(running)) } as never,
		store: {} as never,
		git: {} as never,
		models: { name: 'x', list: async () => [] },
	});
	const changes: string[] = [];
	onChange((change) => changes.push(change.kind));
	mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
	try {
		invalidateRunning();
		assert.deepEqual([...(await runningKeys())], ['a']);
		assert.equal(asked, 1);

		// Within a few seconds the set is reused.
		mock.timers.tick(4_000);
		await runningKeys();
		assert.equal(asked, 1);

		// After a pause the provider is slow, but the read does not wait for it.
		mock.timers.tick(60_000);
		gate = new Promise((resolve) => (release = resolve));
		running = new Set(['a', 'b']);
		changes.length = 0;
		assert.deepEqual([...(await runningKeys())], ['a']);
		assert.deepEqual([...(await runningKeys())], ['a'], 'a second read joins the same background ask');
		assert.equal(asked, 2);
		release();
		await new Promise((resolve) => setImmediate(resolve));
		assert.deepEqual(changes, ['sessions'], 'pages hear that the set moved');
		assert.deepEqual([...(await runningKeys())].sort(), ['a', 'b']);
		assert.equal(asked, 2);

		// Anton's own stop invalidates, so the next read waits for the provider.
		running = new Set(['b']);
		invalidateRunning();
		assert.deepEqual([...(await runningKeys())], ['b']);

		// A set far too old is not served: the read waits.
		mock.timers.tick(11 * 60_000);
		running = new Set();
		assert.deepEqual([...(await runningKeys())], []);
	} finally {
		mock.timers.reset();
	}
});

test('a listing the provider failed keeps the last set, and what acts on the answer asks for it now', async () => {
	const { setProviders } = await import('../src/providers/index.ts');
	const { onChange } = await import('../src/core/changes.ts');
	const { forgetRunning, runningKeys, runningNow } = await import('../src/services/tasks/running.ts');
	const settle = () => new Promise((resolve) => setImmediate(resolve));
	let running = new Set(['a', 'b']);
	let down = false;
	let asked = 0;
	setProviders({
		sandbox: { name: 'flaky', find: async () => null, running: async () => { asked++; if (down) throw new Error('unavailable'); return new Set(running); } } as never,
		store: {} as never,
		git: {} as never,
		models: { name: 'x', list: async () => [] },
	});
	const changes: string[] = [];
	const stop = onChange((change) => changes.push(change.kind));
	mock.timers.enable({ apis: ['Date'], now: 2_000_000 });
	try {
		forgetRunning();
		assert.deepEqual([...(await runningKeys())], ['a', 'b']);

		down = true;
		mock.timers.tick(6_000);
		await runningKeys();
		await settle();
		assert.deepEqual([...(await runningKeys())], ['a', 'b'], 'every task does not read as stopped');
		assert.equal(asked, 2, 'a provider that is down is asked every few seconds, not on every read');
		assert.deepEqual(changes, []);

		down = false;
		running = new Set(['b']);
		assert.deepEqual([...(await runningNow())], ['b']);
		assert.deepEqual(changes, ['sessions']);

		// With no set to keep, a failed listing is not trusted for long: the read after it waits.
		down = true;
		forgetRunning();
		assert.deepEqual([...(await runningKeys())], []);
		down = false;
		mock.timers.tick(6_000);
		assert.deepEqual([...(await runningKeys())], ['b']);
	} finally {
		mock.timers.reset();
		if (typeof stop === 'function') stop();
	}
});
