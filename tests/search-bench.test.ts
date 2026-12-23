import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { variant } from '../scripts/search-bench-machine.ts';
import { localSandboxProvider } from '../src/providers/local/sandbox.ts';
import { globMachine, searchMachine } from '../src/services/sandbox/task-files.ts';

test('search benchmark distinguishes silent failures from misses and capped output', async (t) => {
	const dir = mkdtempSync(join(tmpdir(), 'search-status-'));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const { machine } = await localSandboxProvider(dir).acquire({
		key: 'test', state: null, image: null, baseImage: null, ports: [],
		resources: { runtime: 'container', cpu: 1, memoryMiB: 1024, regions: [], allowedDomains: [], idleTimeoutMs: 0, lifetimeMs: 0 },
	});
	const bench = variant(machine, 'bgrep', dir, dir);
	const executable = (body: string) => writeFileSync(join(dir, 'rg'), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
	const search = (glob?: string) => searchMachine(bench, machine.root, machine.root, { pattern: 'NoSuchAntonSymbolXYZ', glob });
	executable('exit 1');
	assert.equal(await search(), 'No matches.');
	assert.equal(await search('*.ts'), 'No matches.');
	executable('exit 2');
	await assert.rejects(search(), /exit 2/);
	await assert.rejects(search('*.ts'), /exit 2/);
	await assert.rejects(globMachine(bench, machine.root, machine.root, '*.ts'), /exit 2/);
	for (const status of [1, 2]) {
		executable(`if [[ $1 == --files ]]; then echo a.ts; else exit ${status}; fi`);
		if (status === 1) assert.equal(await search('*.ts'), 'No matches.');
		else await assert.rejects(search('*.ts'), /exit 2/);
	}
	executable('exit 141');
	await assert.rejects(search(), /exit 141/);
	executable(`if [[ $1 == --files ]]; then echo a.ts; exit 0; fi
exec awk 'BEGIN {for (i=1; i<=20000; i++) printf "a.ts%c%d:hit\\n", 0, i}'`);
	assert.match(await search(), /more matches/);
	assert.match(await search('*.ts'), /more matches/);
});
