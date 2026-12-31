import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export interface DependencyEdge {
	from: string;
	kind: 'import' | 'url-ref' | 'fixture-dir';
}

export interface DependencyGraph {
	reverseEdges: Map<string, DependencyEdge[]>;
	allServerTests: string[];
	allUiTests: string[];
	allOracleTests: string[];
	allFiles: Set<string>;
}

export interface PlanInput {
	changedFiles: string[];
	deletedFiles?: string[];
	graph: DependencyGraph;
	forceFull?: boolean;
	forceReason?: string;
}

export type SuiteMode = 'full' | 'selected' | 'skip';

export interface TestPlan {
	mode: 'full' | 'selected';
	runServer: boolean;
	serverMode: SuiteMode;
	serverTests: string[];
	runWeb: boolean;
	webMode: SuiteMode;
	uiTests: string[];
	runBuild: boolean;
	runOracles: boolean;
	oracleTests: string[];
	runDocker: boolean;
	reasons: Record<string, string[]>;
}

const GLOBAL_FULL_FILES = new Set([
	'package.json',
	'package-lock.json',
	'.nvmrc',
	'tsconfig.json',
	'.github/workflows/ci.yml',
	'scripts/patch-flue.ts',
	'scripts/plan-tests.ts',
]);

const SERVER_FULL_FILES = new Set([
	'src/core/ports.ts',
	'src/app.ts',
	'src/config.ts',
	'src/db/client.ts',
	'src/db/migrations.ts',
	'src/db/adapter.ts',
	'tests/bare-remote.ts',
]);

const WEB_FULL_FILES = new Set([
	'src/web/tsconfig.json',
	'vitest.config.ts',
	'vite.config.ui.ts',
	'.oxlintrc.json',
	'tests/ui/setup.ts',
	'tests/ui/render.tsx',
]);

const TASK_LIFECYCLE_SUITE = 'tests/task-lifecycle.suite.ts';
const TASK_LIFECYCLE_SHARDS = [
	'tests/task-lifecycle-1.test.ts',
	'tests/task-lifecycle-2.test.ts',
	'tests/task-lifecycle-3.test.ts',
];

const DOC_ONLY = (file: string) =>
	file.startsWith('docs/') || file === 'README.md' || file === 'CHANGELOG.md' || file === 'AGENTS.md';

const IMPORT_RE =
	/(?:^|[\s;])(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]|\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/gm;
const URL_REF_RE = /new\s+URL\(\s*['"]([^'"]+)['"]\s*,\s*import\.meta\.url\s*\)/g;
const FIXTURE_DIR_RE = /['"]((?:\.\.?\/)*fixtures\/[a-zA-Z0-9._/-]+)['"]/g;

function normalizePosix(p: string): string {
	return p.split(path.sep).join('/').replace(/^\.\//, '');
}

function walkSourceFiles(rootDir: string, relDir: string, out: string[]): void {
	const fullDir = path.join(rootDir, relDir);
	if (!existsSync(fullDir)) return;
	for (const entry of readdirSync(fullDir, { withFileTypes: true })) {
		if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name.startsWith('.')) continue;
		const relPath = normalizePosix(path.join(relDir, entry.name));
		if (entry.isDirectory()) {
			walkSourceFiles(rootDir, relPath, out);
		} else if (/\.(?:ts|tsx|mts|cts)$/.test(entry.name) && !entry.name.endsWith('.d.ts')) {
			out.push(relPath);
		}
	}
}

function resolveSpecifier(fromFile: string, rawSpec: string, allFiles: Set<string>, rootDir: string): string | null {
	const spec = rawSpec.replace(/[?#].*$/, '');
	if (!spec) return null;

	let candidateBase: string;
	if (spec.startsWith('@/')) {
		candidateBase = normalizePosix(path.join('src/web', spec.slice(2)));
	} else if (spec.startsWith('./') || spec.startsWith('../')) {
		candidateBase = normalizePosix(path.posix.join(path.posix.dirname(fromFile), spec));
	} else {
		return null;
	}

	const candidates = [
		candidateBase,
		`${candidateBase}.ts`,
		`${candidateBase}.tsx`,
		`${candidateBase}.mts`,
		`${candidateBase}/index.ts`,
		`${candidateBase}/index.tsx`,
	];
	for (const cand of candidates) {
		if (allFiles.has(cand) || existsSync(path.join(rootDir, cand))) {
			return cand;
		}
	}
	return null;
}

function addReverseEdge(reverseEdges: Map<string, DependencyEdge[]>, target: string, edge: DependencyEdge): void {
	let list = reverseEdges.get(target);
	if (!list) {
		list = [];
		reverseEdges.set(target, list);
	}
	if (!list.some((existing) => existing.from === edge.from && existing.kind === edge.kind)) {
		list.push(edge);
	}
}

export function buildDependencyGraph(rootDir = process.cwd()): DependencyGraph {
	const scanned: string[] = [];
	for (const dir of ['src', 'tests', 'scripts']) {
		walkSourceFiles(rootDir, dir, scanned);
	}
	const allFiles = new Set(scanned);
	const reverseEdges = new Map<string, DependencyEdge[]>();
	const allServerTests: string[] = [];
	const allUiTests: string[] = [];
	const allOracleTests: string[] = [];

	for (const file of scanned) {
		if (/^tests\/[^/]+\.test\.ts$/.test(file)) allServerTests.push(file);
		else if (/^tests\/ui\/.+\.test\.tsx$/.test(file)) allUiTests.push(file);
		else if (/^tests\/.+\.oracle\.ts$/.test(file)) allOracleTests.push(file);

		const text = readFileSync(path.join(rootDir, file), 'utf8');

		IMPORT_RE.lastIndex = 0;
		for (const match of text.matchAll(IMPORT_RE)) {
			const spec = match[1] ?? match[2];
			if (!spec) continue;
			const target = resolveSpecifier(file, spec, allFiles, rootDir);
			if (target) addReverseEdge(reverseEdges, target, { from: file, kind: 'import' });
		}

		URL_REF_RE.lastIndex = 0;
		for (const match of text.matchAll(URL_REF_RE)) {
			const spec = match[1];
			if (!spec) continue;
			const target = resolveSpecifier(file, spec, allFiles, rootDir);
			if (target) addReverseEdge(reverseEdges, target, { from: file, kind: 'url-ref' });
		}

		if (file.startsWith('tests/')) {
			FIXTURE_DIR_RE.lastIndex = 0;
			for (const match of text.matchAll(FIXTURE_DIR_RE)) {
				const raw = match[1];
				if (!raw) continue;
				const rel = normalizePosix(path.posix.join(path.posix.dirname(file), raw));
				if (rel.startsWith('tests/fixtures/')) {
					addReverseEdge(reverseEdges, rel, { from: file, kind: 'fixture-dir' });
				}
			}
		}
	}

	allServerTests.sort();
	allUiTests.sort();
	allOracleTests.sort();

	return { reverseEdges, allServerTests, allUiTests, allOracleTests, allFiles };
}

function addReason(reasons: Record<string, string[]>, key: string, reason: string): void {
	let list = reasons[key];
	if (!list) {
		list = [];
		reasons[key] = list;
	}
	if (!list.includes(reason)) list.push(reason);
}

export function planTests(input: PlanInput): TestPlan {
	const { graph, forceFull = false, forceReason = 'force-full' } = input;
	const changedFiles = [...new Set(input.changedFiles.map(normalizePosix).filter(Boolean))];
	const deletedSet = new Set((input.deletedFiles ?? []).map(normalizePosix).filter(Boolean));
	const allChanged = [...new Set([...changedFiles, ...deletedSet])];
	const reasons: Record<string, string[]> = {};

	const serverTestSet = new Set(graph.allServerTests);
	const uiTestSet = new Set(graph.allUiTests);
	const oracleTestSet = new Set(graph.allOracleTests);

	const fullGlobalReasons: string[] = [];
	if (forceFull) fullGlobalReasons.push(forceReason);
	for (const file of allChanged) {
		if (GLOBAL_FULL_FILES.has(file)) fullGlobalReasons.push(`fallback-global:${file}`);
	}

	if (fullGlobalReasons.length > 0) {
		for (const reason of fullGlobalReasons) addReason(reasons, '*', reason);
		return {
			mode: 'full',
			runServer: true,
			serverMode: 'full',
			serverTests: [...graph.allServerTests],
			runWeb: true,
			webMode: 'full',
			uiTests: [...graph.allUiTests],
			runBuild: true,
			runOracles: true,
			oracleTests: [...graph.allOracleTests],
			runDocker: true,
			reasons,
		};
	}

	let serverFull = false;
	let webFull = false;
	let runBuild = false;
	let hasServerCodeChange = false;
	const selectedServer = new Set<string>();
	const selectedUi = new Set<string>();
	const selectedOracles = new Set<string>();

	const recordTarget = (target: string, reason: string): void => {
		if (target === TASK_LIFECYCLE_SUITE) {
			for (const shard of TASK_LIFECYCLE_SHARDS) {
				if (serverTestSet.has(shard)) {
					selectedServer.add(shard);
					addReason(reasons, shard, `shard-fanout:${reason}`);
				}
			}
			return;
		}
		if (serverTestSet.has(target)) {
			selectedServer.add(target);
			addReason(reasons, target, reason);
		} else if (uiTestSet.has(target)) {
			selectedUi.add(target);
			addReason(reasons, target, reason);
		} else if (oracleTestSet.has(target)) {
			selectedOracles.add(target);
			addReason(reasons, target, reason);
		}
	};

	const traverse = (start: string): void => {
		const queue: string[] = [start];
		const seen = new Set<string>([start]);
		while (queue.length > 0) {
			const current = queue.shift()!;
			const edges = graph.reverseEdges.get(current) ?? [];
			for (const edge of edges) {
				const reason = edge.kind === 'url-ref'
					? `url-ref:${start}`
					: edge.kind === 'fixture-dir'
						? `explicit-owner:${start}`
						: `reverse-import:${start}`;
				recordTarget(edge.from, reason);
				if (!seen.has(edge.from)) {
					seen.add(edge.from);
					queue.push(edge.from);
				}
			}
		}
	};

	for (const file of allChanged) {
		if (DOC_ONLY(file)) continue;

		if (SERVER_FULL_FILES.has(file)) {
			serverFull = true;
			addReason(reasons, '*', `fallback-server:${file}`);
		}
		if (WEB_FULL_FILES.has(file)) {
			webFull = true;
			runBuild = true;
			addReason(reasons, '*', `fallback-web:${file}`);
		}

		if (
			file.startsWith('src/web/') ||
			file.startsWith('src/agents/') ||
			file === 'vite.config.ts' ||
			file === 'vite.config.ui.ts' ||
			file === 'scripts/check-bundle-budget.ts'
		) {
			runBuild = true;
			addReason(reasons, 'build', `explicit-owner:${file}`);
		}

		if (file === 'scripts/check-bundle-budget.ts' && serverTestSet.has('tests/bundle-budget.test.ts')) {
			selectedServer.add('tests/bundle-budget.test.ts');
			addReason(reasons, 'tests/bundle-budget.test.ts', `explicit-owner:${file}`);
		}

		if (file.startsWith('src/providers/docker/') && serverTestSet.has('tests/docker-sandbox.test.ts')) {
			selectedServer.add('tests/docker-sandbox.test.ts');
			addReason(reasons, 'tests/docker-sandbox.test.ts', `explicit-owner:${file}`);
		}

		if (
			(file.startsWith('src/') && !file.startsWith('src/web/')) ||
			(file.startsWith('tests/') && !file.startsWith('tests/ui/')) ||
			file.startsWith('scripts/')
		) {
			hasServerCodeChange = true;
		}

		if (!deletedSet.has(file)) {
			if (serverTestSet.has(file) || uiTestSet.has(file) || oracleTestSet.has(file)) {
				recordTarget(file, `changed-test:${file}`);
			} else if (file === TASK_LIFECYCLE_SUITE) {
				recordTarget(file, `changed-test:${file}`);
			}
		}

		const beforeCount = selectedServer.size + selectedUi.size + selectedOracles.size;
		traverse(file);

		// Match fixture directory owners when a file inside tests/fixtures/<dir>/... changes.
		if (file.startsWith('tests/fixtures/')) {
			const parts = file.split('/');
			for (let len = 3; len < parts.length; len += 1) {
				const dir = parts.slice(0, len).join('/');
				traverse(dir);
			}
		}

		const afterCount = selectedServer.size + selectedUi.size + selectedOracles.size;
		if (deletedSet.has(file) && afterCount === beforeCount) {
			if (file.startsWith('src/web/')) {
				webFull = true;
				runBuild = true;
				addReason(reasons, '*', `fallback-web:deleted:${file}`);
			} else if (file.startsWith('src/')) {
				serverFull = true;
				addReason(reasons, '*', `fallback-server:deleted:${file}`);
			}
		}
	}

	const serverTests = serverFull ? [...graph.allServerTests] : [...selectedServer].sort();
	const uiTests = webFull ? [...graph.allUiTests] : [...selectedUi].sort();
	const oracleTests = [...selectedOracles].sort();

	const serverMode: SuiteMode = serverFull ? 'full' : serverTests.length > 0 ? 'selected' : 'skip';
	const webMode: SuiteMode = webFull ? 'full' : uiTests.length > 0 ? 'selected' : 'skip';
	const runServer = serverMode !== 'skip' || hasServerCodeChange;
	const runWeb = webMode !== 'skip';
	const runOracles = oracleTests.length > 0;
	const runDocker = serverMode === 'full' || serverTests.includes('tests/docker-sandbox.test.ts');

	return {
		mode: serverFull && webFull ? 'full' : 'selected',
		runServer,
		serverMode,
		serverTests,
		runWeb,
		webMode,
		uiTests,
		runBuild,
		runOracles,
		oracleTests,
		runDocker,
		reasons,
	};
}

function getGitDiff(base: string, head: string, rootDir: string): { changedFiles: string[]; deletedFiles: string[] } {
	const raw = execFileSync('git', ['diff', '--name-status', '-M', `${base}...${head}`], {
		cwd: rootDir,
		encoding: 'utf8',
		stdio: ['ignore', 'pipe', 'pipe'],
	});
	return parseNameStatus(raw);
}

function getLocalChanged(rootDir: string): { changedFiles: string[]; deletedFiles: string[] } {
	const changed = new Set<string>();
	const deleted = new Set<string>();

	const merge = (parsed: { changedFiles: string[]; deletedFiles: string[] }) => {
		for (const file of parsed.changedFiles) changed.add(file);
		for (const file of parsed.deletedFiles) deleted.add(file);
	};

	try {
		merge(parseNameStatus(execFileSync('git', ['diff', '--name-status', '-M', 'origin/main...HEAD'], { cwd: rootDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })));
	} catch {
		merge(parseNameStatus(execFileSync('git', ['diff', '--name-status', '-M', 'HEAD'], { cwd: rootDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })));
	}
	merge(parseNameStatus(execFileSync('git', ['diff', '--name-status', '-M'], { cwd: rootDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })));
	merge(parseNameStatus(execFileSync('git', ['diff', '--name-status', '-M', '--cached'], { cwd: rootDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })));

	const untracked = execFileSync('git', ['ls-files', '--others', '--exclude-standard'], {
		cwd: rootDir,
		encoding: 'utf8',
		stdio: ['ignore', 'pipe', 'pipe'],
	});
	for (const line of untracked.split('\n')) {
		const trimmed = line.trim();
		if (trimmed) changed.add(normalizePosix(trimmed));
	}

	return { changedFiles: [...changed], deletedFiles: [...deleted] };
}

export function parseNameStatus(output: string): { changedFiles: string[]; deletedFiles: string[] } {
	const changedFiles: string[] = [];
	const deletedFiles: string[] = [];
	for (const line of output.split('\n')) {
		const trimmed = line.trim();
		if (!trimmed) continue;
		const parts = trimmed.split('\t');
		const status = parts[0] ?? '';
		if (status.startsWith('R') || status.startsWith('C')) {
			const oldPath = parts[1];
			const newPath = parts[2];
			if (oldPath && status.startsWith('R')) deletedFiles.push(normalizePosix(oldPath));
			if (newPath) changedFiles.push(normalizePosix(newPath));
		} else if (status.startsWith('D')) {
			if (parts[1]) deletedFiles.push(normalizePosix(parts[1]));
		} else if (parts[1]) {
			changedFiles.push(normalizePosix(parts[1]));
		}
	}
	return { changedFiles, deletedFiles };
}

function formatSummaryMarkdown(plan: TestPlan, changedCount: number, deletedCount: number): string {
	const lines = [
		'### Test Selection Plan',
		'',
		'| Check | Mode | Selected |',
		'| --- | --- | --- |',
		`| Server (\`npm test\`) | \`${plan.serverMode}\` | ${plan.runServer ? `${plan.serverTests.length} file(s)` : 'skipped'} |`,
		`| Web (\`test:ui\`) | \`${plan.webMode}\` | ${plan.runWeb ? `${plan.uiTests.length} file(s)` : 'skipped'} |`,
		`| Build & bundle | \`${plan.runBuild ? 'run' : 'skip'}\` | — |`,
		`| Oracles | \`${plan.runOracles ? 'run' : 'skip'}\` | ${plan.oracleTests.length} file(s) |`,
		`| Docker cache | \`${plan.runDocker ? 'run' : 'skip'}\` | — |`,
		'',
		`Changed: ${changedCount} file(s), Deleted: ${deletedCount} file(s).`,
	];

	const reasonEntries = Object.entries(plan.reasons).slice(0, 20);
	if (reasonEntries.length > 0) {
		lines.push('', '<details><summary>Selection reasons (first 20)</summary>', '');
		for (const [target, list] of reasonEntries) {
			lines.push(`- \`${target}\`: ${list.join(', ')}`);
		}
		lines.push('', '</details>');
	}
	return `${lines.join('\n')}\n`;
}

function runCommand(cmd: string, args: string[]): number {
	const res = spawnSync(cmd, args, { stdio: 'inherit' });
	return res.status ?? 1;
}

function parseFlag(argv: string[], name: string): string | undefined {
	const idx = argv.indexOf(name);
	if (idx >= 0 && idx + 1 < argv.length) return argv[idx + 1];
	return undefined;
}

function main(): void {
	const argv = process.argv.slice(2);
	const rootDir = process.cwd();
	const graph = buildDependencyGraph(rootDir);

	const forceFullFlag = argv.includes('--force-full') || process.env.ANTON_CI_FULL === '1';
	const base = parseFlag(argv, '--base');
	const head = parseFlag(argv, '--head') ?? 'HEAD';
	const ghOutput = parseFlag(argv, '--github-output');
	const summaryPath = parseFlag(argv, '--summary');
	const runMode = argv.includes('--run');
	const checkMode = argv.includes('--check');

	let changedFiles: string[] = [];
	let deletedFiles: string[] = [];
	let forceFull = forceFullFlag;
	let forceReason = process.env.ANTON_CI_FULL === '1' ? 'env:ANTON_CI_FULL' : 'force-full';

	if (!forceFull) {
		try {
			if (base) {
				({ changedFiles, deletedFiles } = getGitDiff(base, head, rootDir));
			} else if (runMode || checkMode) {
				({ changedFiles, deletedFiles } = getLocalChanged(rootDir));
			} else {
				({ changedFiles, deletedFiles } = getLocalChanged(rootDir));
			}
		} catch (error) {
			forceFull = true;
			forceReason = `git-diff-unavailable:${error instanceof Error ? error.message.split('\n')[0] : 'unknown'}`;
		}
	}

	const plan = planTests({ changedFiles, deletedFiles, graph, forceFull, forceReason });

	if (ghOutput) {
		const outLines = [
			`run_server=${plan.runServer}`,
			`server_mode=${plan.serverMode}`,
			`server_tests_json=${JSON.stringify(plan.serverTests)}`,
			`run_web=${plan.runWeb}`,
			`web_mode=${plan.webMode}`,
			`ui_tests_json=${JSON.stringify(plan.uiTests)}`,
			`run_build=${plan.runBuild}`,
			`run_oracles=${plan.runOracles}`,
			`run_docker=${plan.runDocker}`,
		];
		appendFileSync(ghOutput, `${outLines.join('\n')}\n`);
	}

	if (summaryPath) {
		appendFileSync(summaryPath, formatSummaryMarkdown(plan, changedFiles.length, deletedFiles.length));
	}

	if (argv.includes('--json')) {
		console.log(JSON.stringify(plan, null, 2));
		return;
	}

	if (!runMode && !checkMode) {
		console.log(formatSummaryMarkdown(plan, changedFiles.length, deletedFiles.length));
		return;
	}

	console.log(formatSummaryMarkdown(plan, changedFiles.length, deletedFiles.length));

	if (checkMode) {
		if (plan.runServer || plan.runWeb || plan.runBuild) {
			if (runCommand('npm', ['run', 'check:types']) !== 0) process.exit(1);
		}
		if (plan.runWeb || plan.runBuild) {
			if (runCommand('npm', ['run', 'lint:hooks']) !== 0) process.exit(1);
		}
		if (plan.runBuild) {
			if (runCommand('npm', ['run', 'build']) !== 0) process.exit(1);
			if (runCommand('npm', ['run', 'check:bundle']) !== 0) process.exit(1);
		}
	}

	if (plan.serverMode === 'full') {
		if (runCommand('npm', ['test']) !== 0) process.exit(1);
	} else if (plan.serverMode === 'selected' && plan.serverTests.length > 0) {
		if (runCommand('node', ['--experimental-strip-types', '--test', '--test-concurrency=8', ...plan.serverTests]) !== 0) process.exit(1);
	}

	if (plan.webMode === 'full') {
		if (runCommand('npm', ['run', 'test:ui']) !== 0) process.exit(1);
	} else if (plan.webMode === 'selected' && plan.uiTests.length > 0) {
		if (runCommand('npx', ['vitest', 'run', ...plan.uiTests]) !== 0) process.exit(1);
	}

	if (plan.runOracles) {
		if (plan.oracleTests.length > 0 && plan.mode !== 'full') {
			if (runCommand('npx', ['vitest', 'run', '--config', 'vitest.oracle.config.ts', ...plan.oracleTests]) !== 0) process.exit(1);
		} else {
			if (runCommand('npm', ['run', 'test:oracles']) !== 0) process.exit(1);
		}
	}
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) main();
