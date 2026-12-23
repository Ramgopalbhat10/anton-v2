import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { setTimeout as wait } from 'node:timers/promises';
import type { Machine } from '../src/core/ports.ts';
import { localSandboxProvider } from '../src/providers/local/sandbox.ts';
import { globMachine, searchMachine, type GrepInput } from '../src/services/sandbox/task-files.ts';

// Run from the repo root. Only the local machine's PATH changes, including for rg launched by xargs.
const { values } = parseArgs({ options: { rounds: { type: 'string', default: '24' }, out: { type: 'string' } } });
const rounds = Number(values.rounds);
assert(Number.isSafeInteger(rounds) && rounds > 0, 'Expected a positive number of rounds');
const bgrep = resolve(process.env.BGREP_BIN ?? execFileSync('which', ['bgrep'], { encoding: 'utf8' }).trim());
const commit = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const modes = ['rg', 'bgrep', 'fresh', 'reuse'] as const;
type Mode = (typeof modes)[number];
const rotating = ['toolProfile', 'outputChars', 'ToolSpan', 'toolset', 'durationMs', 'parseRoute', 'inputTokens', 'cacheWrite', 'unrouted', 'toolResult', 'submissionId', 'cacheRead'];
const glob = '**/*trace*.ts';
const queries: Record<string, (round: number) => GrepInput | null> = {
	literal: () => ({ pattern: 'outputChars' }),
	miss: () => ({ pattern: 'NoSuchAntonSymbolXYZ' }),
	regex: () => ({ pattern: 'Tool(Span|Profile)\\b' }),
	context: () => ({ pattern: 'ToolSpan', context: 2 }),
	ignoreCase: () => ({ pattern: 'TOOLPROFILE', ignoreCase: true }),
	filesOnly: () => ({ pattern: 'unrouted', filesOnly: true }),
	filtered: () => ({ pattern: 'toolProfile', glob: '**/*.ts' }),
	rotating: (round) => ({ pattern: rotating[round % rotating.length] }),
	glob: () => null,
	edit: () => ({ pattern: 'AntonEditProbe' }),
};

function variant(machine: Machine, mode: Mode, bin: string, cache: string): Machine {
	const env = {
		PATH: mode === 'rg' ? process.env.PATH! : `${bin}:${process.env.PATH}`,
		BGREP_CACHE: mode === 'fresh' || mode === 'reuse' ? '1' : '0',
		BGREP_CACHE_DIR: cache,
	};
	return {
		...machine,
		async exec(command, options) {
			const result = await machine.exec(command, { ...options, env });
			// The trailing head in the search pipeline can hide a failed search process.
			assert.equal(result.exitCode, 0, result.stderr);
			assert.equal(result.stderr, '');
			return result;
		},
	};
}

function corpus(root: string, copies: number) {
	mkdirSync(root);
	execFileSync('git', ['init', '-q', root]);
	const tree = copies === 0 ? 'src/core' : 'src';
	const archive = execFileSync('git', ['archive', commit, tree], { maxBuffer: 128 * 1024 * 1024 });
	execFileSync('tar', ['-xf', '-', '-C', root], { input: archive });
	for (let i = 1; i < copies; i++) cpSync(join(root, 'src'), join(root, `src-${i}`), { recursive: true });
	const files = readdirSync(root, { recursive: true, encoding: 'utf8' })
		.filter((name) => name.startsWith('src'))
		.map((name) => statSync(join(root, name)))
		.filter((s) => s.isFile());
	writeFileSync(join(root, '.probe.ts'), 'AntonEditOther\n');
	writeFileSync(join(root, '.gitignore'), 'ignored.ts\n');
	writeFileSync(join(root, 'ignored.ts'), 'AntonEditProbe\n');
	return { files: files.length, bytes: files.reduce((sum, s) => sum + s.size, 0), rootDev: statSync(root).dev, fileDev: files[0].dev };
}

function cacheBytes(dir: string) {
	return readdirSync(dir).reduce((sum, name) => sum + statSync(join(dir, name)).size, 0);
}

async function benchmark(dir: string) {
	const { machine } = await localSandboxProvider(dir).acquire({
		key: 'bench', state: null, image: null, baseImage: null, ports: [],
		resources: { runtime: 'container', cpu: 1, memoryMiB: 1024, regions: [], allowedDomains: [], idleTimeoutMs: 0, lifetimeMs: 0 },
	});
	const bin = join(dir, 'bin');
	mkdirSync(bin);
	symlinkSync(bgrep, join(bin, 'rg'));
	const version = async (mode: Mode) => Buffer.from((await variant(machine, mode, bin, dir).exec('rg --version', { plain: true })).stdout).toString().split('\n')[0];
	const meta = { commit, rounds, node: process.version, cpus: availableParallelism(), rg: await version('rg'), bgrep: await version('bgrep') };
	assert.match(meta.rg, /^ripgrep /);
	assert.match(meta.bgrep, /^bgrep /);
	console.log(meta);
	const rows = [];
	for (const [size, copies] of Object.entries({ small: 0, medium: 1, large: 10 })) {
		const root = join(machine.root, size);
		const info = corpus(root, copies);
		console.log(size, info);
		// bgrep won't index files changed in the current second.
		await wait(1100);
		for (const [name, query] of Object.entries(queries)) {
			const reuse = mkdtempSync(join(dir, 'reuse-'));
			const fresh = join(dir, 'fresh');
			const samples: Record<Mode, number[]> = { rg: [], bgrep: [], fresh: [], reuse: [] };
			const machines = modes.map((mode) => variant(machine, mode, bin, mode === 'fresh' ? fresh : reuse));
			const inputs = [];
			// One untimed warm-up, then rotate first position. Fresh resets bgrep, not the OS page cache.
			for (let i = 0; i <= rounds; i++) {
				const input = query(i);
				inputs.push(input ?? { glob });
				if (name === 'edit' && i) writeFileSync(join(root, '.probe.ts'), i % 2 ? 'AntonEditProbe\n' : 'AntonEditOther\n');
				rmSync(fresh, { recursive: true, force: true });
				mkdirSync(fresh);
				const results: string[] = [];
				for (let j = 0; j < modes.length; j++) {
					const index = (i + j) % modes.length;
					const m = machines[index];
					const start = performance.now();
					results[index] = input ? await searchMachine(m, root, root, input) : await globMachine(m, root, root, glob);
					if (i) samples[modes[index]].push(performance.now() - start);
				}
				if (name === 'edit') assert.equal(results[0], i % 2 ? '.probe.ts:1: AntonEditProbe' : 'No matches.');
				for (const [index, answer] of results.entries()) assert.equal(answer, results[0], `${size}/${name}/${modes[index]} round ${i}`);
			}
			const summary = modes.map((mode) => {
				const sorted = samples[mode].toSorted((a, b) => a - b);
				const percentile = (p: number) => Number(sorted[Math.ceil(p * rounds) - 1].toFixed(2));
				return { mode, p50: percentile(0.5), p95: percentile(0.95) };
			});
			const cache = cacheBytes(reuse);
			console.log(name, `cache=${cache}B`, ...summary.map(({ mode, p50, p95 }) => `${mode} ${p50}/${p95}ms`));
			rows.push({ size, ...info, name, reuseBytes: cache, inputs, summary, samples });
		}
	}
	console.log('All formatted results and edit checks matched.');
	if (values.out) writeFileSync(values.out, JSON.stringify({ meta, rows }, null, 2));
}

const dir = mkdtempSync(join(tmpdir(), 'anton-search-'));
try {
	await benchmark(dir);
} finally {
	rmSync(dir, { recursive: true, force: true });
}
