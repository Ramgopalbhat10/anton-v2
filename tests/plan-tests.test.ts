import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import { buildDependencyGraph, parseNameStatus, planTests } from '../scripts/plan-tests.ts';

const graph = buildDependencyGraph(path.resolve(import.meta.dirname, '..'));

test('pure UI change selects only UI tests and skips server/docker', () => {
	const plan = planTests({ changedFiles: ['src/web/components/kit/instrument.tsx'], graph });
	assert.equal(plan.mode, 'selected');
	assert.equal(plan.runServer, false);
	assert.equal(plan.serverMode, 'skip');
	assert.equal(plan.runDocker, false);
	assert.equal(plan.runWeb, true);
	assert.equal(plan.runBuild, true);
	assert.ok(plan.uiTests.includes('tests/ui/segmented.test.tsx'));
	assert.equal(plan.runOracles, false);
});

test('pure server change outside src/core skips web and build', () => {
	const plan = planTests({ changedFiles: ['src/services/sandbox/background-jobs.ts'], graph });
	assert.equal(plan.mode, 'selected');
	assert.equal(plan.runServer, true);
	assert.equal(plan.serverMode, 'selected');
	assert.ok(plan.serverTests.includes('tests/background-jobs.test.ts'));
	assert.equal(plan.runWeb, false);
	assert.equal(plan.runDocker, false);
});

test('shared src/core change selects both server and UI importers', () => {
	const plan = planTests({ changedFiles: ['src/core/space-todos.ts'], graph });
	assert.equal(plan.runServer, true);
	assert.equal(plan.runWeb, true);
	assert.ok(plan.serverTests.includes('tests/space-todos.test.ts'));
	assert.ok(plan.uiTests.includes('tests/ui/project-todos.test.tsx'));
});

test('new URL(..., import.meta.url) reference is tracked as url-ref', () => {
	const plan = planTests({ changedFiles: ['src/agents/coordinator.ts'], graph });
	assert.ok(plan.serverTests.includes('tests/briefs.test.ts'));
	assert.ok(plan.reasons['tests/briefs.test.ts']?.some((r) => r.startsWith('url-ref:')));
	assert.equal(plan.runBuild, true);
});

test('task-lifecycle.suite.ts fans out to all three shards', () => {
	const plan = planTests({ changedFiles: ['tests/task-lifecycle.suite.ts'], graph });
	for (const shard of ['tests/task-lifecycle-1.test.ts', 'tests/task-lifecycle-2.test.ts', 'tests/task-lifecycle-3.test.ts']) {
		assert.ok(plan.serverTests.includes(shard), `expected ${shard}`);
	}
});

test('fixture changes select owning tests', () => {
	const docPlan = planTests({ changedFiles: ['tests/fixtures/documents/sample.pdf'], graph });
	assert.ok(docPlan.serverTests.includes('tests/attachments.test.ts'));

	const promptPlan = planTests({ changedFiles: ['tests/fixtures/edit-profile-prompts.json'], graph });
	assert.ok(promptPlan.serverTests.includes('tests/tool-profiles.test.ts'));
});

test('docker provider change enables docker cache and docker-sandbox test', () => {
	const plan = planTests({ changedFiles: ['src/providers/docker/sandbox.ts'], graph });
	assert.equal(plan.runDocker, true);
	assert.ok(plan.serverTests.includes('tests/docker-sandbox.test.ts'));
});

test('check-bundle-budget.ts selects bundle-budget test and build', () => {
	const plan = planTests({ changedFiles: ['scripts/check-bundle-budget.ts'], graph });
	assert.equal(plan.runBuild, true);
	assert.ok(plan.serverTests.includes('tests/bundle-budget.test.ts'));
});

test('oracle-owned file triggers runOracles', () => {
	const plan = planTests({ changedFiles: ['src/core/conversation-window.ts'], graph });
	assert.equal(plan.runOracles, true);
	assert.ok(plan.oracleTests.includes('tests/conversation-window.oracle.ts'));
});

test('global fallback files and forceFull run everything including oracles and docker', () => {
	for (const file of ['package-lock.json', 'tsconfig.json', '.github/workflows/ci.yml', 'scripts/plan-tests.ts']) {
		const plan = planTests({ changedFiles: [file], graph });
		assert.equal(plan.mode, 'full', file);
		assert.equal(plan.serverMode, 'full', file);
		assert.equal(plan.webMode, 'full', file);
		assert.equal(plan.runBuild, true, file);
		assert.equal(plan.runOracles, true, file);
		assert.equal(plan.runDocker, true, file);
	}
	const forced = planTests({ changedFiles: [], graph, forceFull: true });
	assert.equal(forced.mode, 'full');
	assert.equal(forced.runOracles, true);
});

test('server fallback files widen server suite without forcing web suite', () => {
	const plan = planTests({ changedFiles: ['src/core/ports.ts'], graph });
	assert.equal(plan.serverMode, 'full');
	assert.equal(plan.runDocker, true);
	assert.ok(plan.reasons['*']?.some((r) => r.startsWith('fallback-server:')));
});

test('deleting an unmapped src file widens the corresponding suite to full', () => {
	const serverDel = planTests({ changedFiles: [], deletedFiles: ['src/services/unknown-deleted.ts'], graph });
	assert.equal(serverDel.serverMode, 'full');
	const webDel = planTests({ changedFiles: [], deletedFiles: ['src/web/components/unknown-deleted.tsx'], graph });
	assert.equal(webDel.webMode, 'full');
	assert.equal(webDel.runBuild, true);
});

test('docs-only changes skip all checks', () => {
	const plan = planTests({ changedFiles: ['docs/architecture/development.md', 'CHANGELOG.md'], graph });
	assert.equal(plan.runServer, false);
	assert.equal(plan.runWeb, false);
	assert.equal(plan.runBuild, false);
	assert.equal(plan.runOracles, false);
});

test('untested server file still triggers runServer for check:types without running unrelated tests', () => {
	const plan = planTests({ changedFiles: ['src/server.ts'], graph });
	assert.equal(plan.runServer, true);
	assert.equal(plan.serverMode, 'skip');
	assert.deepEqual(plan.serverTests, []);
	assert.equal(plan.runWeb, false);
	assert.equal(plan.runDocker, false);
});

test('parseNameStatus preserves renames and deletions', () => {
	const parsed = parseNameStatus('M\tsrc/a.ts\nD\tsrc/old.ts\nR100\tsrc/from.ts\tsrc/to.ts\n');
	assert.deepEqual(parsed.changedFiles, ['src/a.ts', 'src/to.ts']);
	assert.deepEqual(parsed.deletedFiles, ['src/old.ts', 'src/from.ts']);
});
