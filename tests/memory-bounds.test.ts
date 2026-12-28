import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

const dir = mkdtempSync(path.join(os.tmpdir(), 'anton-memory-bounds-'));
process.env.ANTON_DATA_DIR = dir;
after(() => rmSync(dir, { recursive: true, force: true }));

const {
	recordSubagentEvent,
	resetSubagentRunsForTests,
	subagentCacheSizeForTests,
	subagentRuns,
} = await import('../src/services/tasks/subagent-runs.ts');
const {
	noteScriptCalls,
	resetScriptRunsForTests,
	scriptCacheSizeForTests,
	scriptCalls,
} = await import('../src/services/tasks/script-runs.ts');
const {
	modelChoiceCacheSizeForTests,
	primeIncognitoModel,
} = await import('../src/services/tasks/sessions.ts');
const {
	isChat,
	primeIncognito,
	primedTaskCountForTests,
	releaseTaskState,
} = await import('../src/services/tasks/agent-runner.ts');
const { recordAgentEvent } = await import('../src/services/tasks/activity.ts');

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitUntil(check: () => boolean, timeoutMs = 6000): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (!check() && Date.now() < deadline) await sleep(50);
}

test('subagent-runs bounds cache to 24 tasks, re-hydrates evicted tasks from SQLite, and keeps running tasks pinned', async () => {
	resetSubagentRunsForTests();

	// Keep one task actively running so it must never be evicted.
	const activeId = 'sub-active';
	recordAgentEvent({ type: 'submission_running', instanceId: activeId, submissionId: 'reply-active' });
	recordSubagentEvent({
		type: 'task_start',
		instanceId: activeId,
		taskId: 'run-active',
		agent: 'explorer',
		prompt: 'Stay pinned while running',
		timestamp: '2026-10-09T10:00:00.000Z',
	});

	// Seed 30 settled tasks.
	const total = 30;
	for (let i = 0; i < total; i++) {
		const id = `sub-task-${i}`;
		recordAgentEvent({ type: 'submission_running', instanceId: id, submissionId: `reply-${id}` });
		recordSubagentEvent({
			type: 'task_start',
			instanceId: id,
			taskId: `run-${i}`,
			agent: 'explorer',
			prompt: `Prompt ${i}`,
			timestamp: '2026-10-09T10:00:00.000Z',
		});
		recordSubagentEvent({
			type: 'task',
			instanceId: id,
			taskId: `run-${i}`,
			agent: 'explorer',
			isError: false,
			result: `Result ${i}`,
			durationMs: 100 + i,
		});
		recordAgentEvent({ type: 'submission_settled', instanceId: id, submissionId: `reply-${id}` });
	}

	// Wait for the 2s save debounce on the running task and immediate saves on settled tasks to flush.
	await waitUntil(() => subagentCacheSizeForTests() <= 24);
	assert.ok(subagentCacheSizeForTests() <= 24, `expected <= 24 cached tasks, got ${subagentCacheSizeForTests()}`);

	// The oldest settled task was evicted from memory, yet re-hydrates identically from SQLite.
	const evicted = await subagentRuns('sub-task-0');
	assert.equal(evicted.length, 1);
	assert.equal(evicted[0].id, 'run-0');
	assert.equal(evicted[0].result, 'Result 0');
	assert.equal(evicted[0].status, 'done');

	// The newest settled task was never self-evicted before saving.
	const newestSub = await subagentRuns(`sub-task-${total - 1}`);
	assert.equal(newestSub.length, 1);
	assert.equal(newestSub[0].id, `run-${total - 1}`);
	assert.equal(newestSub[0].result, `Result ${total - 1}`);

	// The running task stayed intact and running.
	const active = await subagentRuns(activeId);
	assert.equal(active.length, 1);
	assert.equal(active[0].id, 'run-active');
	assert.equal(active[0].status, 'running');

	recordAgentEvent({ type: 'submission_settled', instanceId: activeId, submissionId: 'reply-active' });
	resetSubagentRunsForTests();
});

test('script-runs bounds cache to 24 tasks and transparently re-hydrates evicted tasks from SQLite', async () => {
	resetScriptRunsForTests();

	const total = 30;
	for (let i = 0; i < total; i++) {
		await noteScriptCalls(`script-task-${i}`, `call-${i}`, [
			{ tool: 'read', input: `file-${i}.ts`, state: 'done', durationMs: 10 + i },
		]);
	}

	// Wait for the 2s save debounce to flush and prune.
	await waitUntil(() => scriptCacheSizeForTests() <= 24);
	assert.ok(scriptCacheSizeForTests() <= 24, `expected <= 24 cached script tasks, got ${scriptCacheSizeForTests()}`);

	const rehydrated = await scriptCalls('script-task-0');
	assert.equal(rehydrated['call-0']?.length, 1);
	assert.equal(rehydrated['call-0'][0].tool, 'read');
	assert.equal(rehydrated['call-0'][0].input, 'file-0.ts');

	const newestScript = await scriptCalls(`script-task-${total - 1}`);
	assert.equal(newestScript[`call-${total - 1}`]?.length, 1);
	assert.equal(newestScript[`call-${total - 1}`][0].input, `file-${total - 1}.ts`);
	assert.ok(scriptCacheSizeForTests() <= 24);

	resetScriptRunsForTests();
});

test('sessions and agent-runner bound primed idle task caches and releaseTaskState cleans maps', async () => {
	for (let i = 0; i < 70; i++) {
		const id = `mem-task-${i}`;
		await primeIncognito(id);
		await primeIncognitoModel(id, {});
	}

	assert.ok(primedTaskCountForTests() <= 48, `expected <= 48 primed tasks, got ${primedTaskCountForTests()}`);
	assert.ok(modelChoiceCacheSizeForTests() <= 64, `expected <= 64 model choices, got ${modelChoiceCacheSizeForTests()}`);

	const newest = 'mem-task-69';
	assert.equal(isChat(newest), true);
	releaseTaskState(newest);
	assert.equal(isChat(newest), false);
});
