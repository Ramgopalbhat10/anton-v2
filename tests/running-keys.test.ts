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
