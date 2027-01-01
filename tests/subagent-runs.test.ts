import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

const dir = mkdtempSync(path.join(os.tmpdir(), 'anton-subagents-'));
process.env.ANTON_DATA_DIR = dir;
after(() => rmSync(dir, { recursive: true, force: true }));

const { recordSubagentEvent, resetSubagentRunsForTests, subagentRuns } = await import('../src/services/tasks/subagent-runs.ts');
const { onChange } = await import('../src/core/changes.ts');
const { getSetting } = await import('../src/db/settings.ts');
const { recordAgentEvent } = await import('../src/services/tasks/activity.ts');
/** A subagent runs inside its task's reply; these tests hold that reply open. */
const replying = (instanceId: string) => recordAgentEvent({ type: 'submission_running', instanceId, submissionId: `reply-${instanceId}` });

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
const usage = (input: number, output: number) => ({ input, output, cacheRead: 0, cacheWrite: 0, totalTokens: input + output, cost: { total: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } });
const inTask = { instanceId: 'task-1', taskId: 'sub-1' };

test('a subagent run is kept from the runtime events: its brief, model, tokens, each step, what it writes, and its answer', async () => {
	const told: unknown[] = [];
	const stop = onChange((change) => told.push(change));
	replying('task-1');
	recordSubagentEvent({ type: 'task_start', instanceId: 'task-1', taskId: 'sub-1', agent: 'browser', prompt: 'Count the blog posts on mrgb.in', toolCallId: 'call-9', timestamp: '2026-10-09T10:00:00.000Z' });
	recordSubagentEvent({ type: 'turn_request', ...inTask, request: { requestedModel: 'gpt-6-luna' } });
	recordSubagentEvent({ type: 'tool_start', ...inTask, toolName: 'browser', toolCallId: 't1', args: { action: 'open', url: 'mrgb.in', note: 'x'.repeat(5000) } });
	recordSubagentEvent({ type: 'turn', ...inTask, response: { usage: usage(954, 29) } });
	recordSubagentEvent({ type: 'tool', ...inTask, toolName: 'browser', toolCallId: 't1', isError: false, durationMs: 2100, result: { content: [
		{ type: 'text', text: '{"screenshot":"../outputs/screenshots/blog.png"}' },
		{ type: 'image', data: 'large-image-data', mimeType: 'image/png' },
	] } });
	recordSubagentEvent({ type: 'tool_start', ...inTask, toolName: 'browser', toolCallId: 't2', args: { action: 'click', target: 'text=Blog' } });
	recordSubagentEvent({ type: 'message_end', ...inTask, message: { role: 'assistant', content: [{ type: 'text', text: 'Looking at the blog list…' }] } });
	// Events of the main conversation and of other tasks are not this run's.
	recordSubagentEvent({ type: 'tool_start', instanceId: 'task-1', toolName: 'read', toolCallId: 'main-1' });
	recordSubagentEvent({ type: 'tool_start', instanceId: 'task-2', taskId: 'sub-1', toolName: 'read', toolCallId: 'other' });
	await settle();

	let [run] = await subagentRuns('task-1');
	assert.equal(run.status, 'running');
	assert.equal(run.agent, 'browser');
	assert.equal(run.toolCallId, 'call-9');
	assert.equal(run.model, 'gpt-6-luna');
	assert.equal(run.tokens, 983);
	assert.deepEqual(run.steps.map((step) => [step.id, step.state, step.durationMs]), [['t1', 'done', 2100], ['t2', 'running', null]]);
	assert.equal((run.steps[0].input as { note: string }).note.length, 1001, 'long strings are cut');
	assert.equal(run.writing, 'Looking at the blog list…');
	assert.deepEqual(await subagentRuns('task-2'), []);

	recordSubagentEvent({ type: 'task', ...inTask, agent: 'browser', isError: false, result: 'There are 4 posts.', durationMs: 12_500 });
	await settle();
	[run] = await subagentRuns('task-1');
	assert.equal(run.status, 'done');
	assert.equal(run.result, 'There are 4 posts.');
	assert.equal(run.durationMs, 12_500);
	assert.equal(run.writing, null);
	assert.equal(run.steps[1].state, 'done', 'a step left open ends with the run');

	await new Promise((resolve) => setTimeout(resolve, 450));
	assert.ok(told.some((change) => JSON.stringify(change) === JSON.stringify({ kind: 'task', id: 'task-1', what: 'subagents' })), 'open pages are told');
	stop();
	const saved = await getSetting<Array<{ id: string; status: string }>>('subagents.task-1', []);
	assert.deepEqual(saved.map((entry) => [entry.id, entry.status]), [['sub-1', 'done']], 'a finished run is saved at once');

	// After a restart the record comes back from storage.
	resetSubagentRunsForTests();
	assert.equal((await subagentRuns('task-1'))[0].result, 'There are 4 posts.');
	assert.equal((await subagentRuns('task-1', true))[0].steps[0].output, '{"screenshot":"../outputs/screenshots/blog.png"}');
	assert.equal((await subagentRuns('task-1'))[0].steps[0].output, undefined, 'only Progress receives the output');
});

test('runs are listed newest first, and a failed run keeps why', async () => {
	replying('task-3');
	recordSubagentEvent({ type: 'task_start', instanceId: 'task-3', taskId: 'a', agent: 'explorer', prompt: 'Map the code' });
	recordSubagentEvent({ type: 'task_start', instanceId: 'task-3', taskId: 'b', agent: 'tester', prompt: 'Run the tests' });
	recordSubagentEvent({ type: 'task', instanceId: 'task-3', taskId: 'b', isError: true, result: 'npm test exited 1', durationMs: 900 });
	await settle();
	const list = await subagentRuns('task-3');
	assert.deepEqual(list.map((run) => [run.id, run.status, run.result]), [['b', 'failed', 'npm test exited 1'], ['a', 'running', null]]);
});

test('a run still marked running once its reply is over (a restart the runtime did not resume) ends stopped when read', async () => {
	replying('task-o');
	recordSubagentEvent({ type: 'task_start', instanceId: 'task-o', taskId: 'orphan', agent: 'explorer', prompt: 'Map the code' });
	await settle();
	assert.equal((await subagentRuns('task-o'))[0].status, 'running', 'running while its reply is');
	recordAgentEvent({ type: 'submission_settled', instanceId: 'task-o', submissionId: 'reply-task-o' });
	const [run] = await subagentRuns('task-o');
	assert.equal(run.status, 'stopped');
	assert.match(run.result ?? '', /Ended without its reply/);
	// The runtime's own end, should it come, still wins.
	recordSubagentEvent({ type: 'task', instanceId: 'task-o', taskId: 'orphan', isError: false, result: 'Mapped.', durationMs: 100 });
	assert.equal((await subagentRuns('task-o'))[0].status, 'done');
});

test('what a tool did inside a step is kept on that step, even when it says so before the step is recorded', async () => {
	resetSubagentRunsForTests();
	const { noteStep } = await import('../src/services/tasks/subagent-runs.ts');
	const at = { instanceId: 'task-n', taskId: 'sub-n' };
	recordSubagentEvent({ type: 'task_start', ...at, agent: 'browser', prompt: 'Fill the form' });
	await settle();
	// The tool runs before its start event is recorded, and tells its first action then.
	await noteStep('task-n', 'd1', { outcome: null, actions: [{ what: 'Typed name into textbox "Name"', p: 0.99 }], decisions: 1, cost: 0.0001 });
	recordSubagentEvent({ type: 'tool_start', ...at, toolName: 'browser', toolCallId: 'd1', args: { action: 'do', goal: 'Fill the form' } });
	await settle();
	let [run] = await subagentRuns('task-n');
	assert.equal(run.steps[0].detail?.actions.length, 1);
	await noteStep('task-n', 'd1', { outcome: 'needs_confirmation', actions: [{ what: 'Typed name into textbox "Name"', p: 0.99 }, { what: 'x'.repeat(500), p: null }], decisions: 3, cost: 0.0003 });
	[run] = await subagentRuns('task-n');
	assert.equal(run.steps[0].detail?.outcome, 'needs_confirmation');
	assert.equal(run.steps[0].detail?.decisions, 3);
	assert.equal(run.steps[0].detail?.actions[1].what.length, 300);
});

test('one subagent is stopped on its own: its task call answers with what it had done, and the run ends stopped', async () => {
	resetSubagentRunsForTests();
	const { stopSubagent } = await import('../src/services/tasks/subagent-runs.ts');
	const { subagentStopInterceptor } = await import('../src/flue/subagent-stop.ts');
	const at = { instanceId: 'task-s', taskId: 'sub-s' };
	recordSubagentEvent({ type: 'task_start', ...at, agent: 'browser', prompt: 'Check the Library page\nin detail' });
	recordSubagentEvent({ type: 'tool_start', ...at, toolName: 'bash', toolCallId: 's1', args: { command: 'sleep   12' } });
	recordSubagentEvent({ type: 'message_end', ...at, message: { role: 'assistant', content: 'Waiting on the page…' } });
	await settle();
	assert.equal(await stopSubagent('task-s', 'sub-s'), false, 'nothing to stop until the run is in the runtime');

	let aborted = false;
	// The subagent's own work, which only ends when the runtime aborts it.
	const work = new Promise<{ text: string }>((_, reject) => setTimeout(() => ((aborted = true), reject(new Error('aborted'))), 50));
	const call = subagentStopInterceptor({ type: 'task', taskId: 'sub-s' }, {}, () => work);
	assert.equal(await stopSubagent('task-s', 'sub-s'), true);
	const answer = (await call) as { text: string };
	const [stopping] = await subagentRuns('task-s');
	assert.deepEqual([stopping.status, stopping.result], ['stopped', answer.text], 'shown stopped at once, before the runtime ends the run');
	assert.match(answer.text, /^The user stopped this subagent before it finished\. Do not start it again unless they ask/);
	assert.match(answer.text, /browser subagent, stopped: "Check the Library page"\. 1 steps over/);
	assert.match(answer.text, /- bash sleep 12 \(running\)/);
	assert.match(answer.text, /What it last wrote: Waiting on the page…/);
	await new Promise((resolve) => setTimeout(resolve, 80));
	assert.ok(aborted, "the subagent's own end is left to the runtime");

	recordSubagentEvent({ type: 'task', ...at, isError: false, result: answer.text, durationMs: 4000 });
	await settle();
	const [run] = await subagentRuns('task-s');
	assert.equal(run.status, 'stopped');
	assert.equal(run.result, answer.text);
	assert.equal(run.steps[0].state, 'done', 'an interrupted step is not a failure');
	assert.equal(await stopSubagent('task-s', 'sub-s'), false, 'a finished run is not stopped again');
});

test('stopping the whole reply ends its running subagents as stopped, not failed', async () => {
	resetSubagentRunsForTests();
	const { noteRepliesStopping } = await import('../src/services/tasks/subagent-runs.ts');
	const at = { instanceId: 'task-a', taskId: 'sub-a' };
	recordSubagentEvent({ type: 'task_start', ...at, agent: 'tester', prompt: 'Run the tests' });
	recordSubagentEvent({ type: 'tool_start', ...at, toolName: 'bash', toolCallId: 'a1', args: { command: 'npm test' } });
	await settle();
	const told: unknown[] = [];
	const stop = onChange((change) => told.push(change));
	noteRepliesStopping('task-a');
	stop();
	// Ended as the stop is pressed: the runtime's own end comes only once the run lets go of its step.
	let [run] = await subagentRuns('task-a');
	assert.deepEqual([run.status, run.result, run.steps[0].state], ['stopped', 'Stopped with the reply.', 'done']);
	assert.deepEqual(told, [{ kind: 'task', id: 'task-a', what: 'subagents' }], 'open pages are told at once, not after the usual pause');
	recordSubagentEvent({ type: 'tool', ...at, toolName: 'bash', toolCallId: 'a1', isError: true, result: 'This operation was aborted', durationMs: 2900 });
	recordSubagentEvent({ type: 'task', ...at, isError: true, result: 'This operation was aborted', durationMs: 3000 });
	await settle();
	[run] = await subagentRuns('task-a');
	assert.deepEqual([run.status, run.result, run.durationMs], ['stopped', 'Stopped with the reply.', 3000]);
	assert.deepEqual([run.steps[0].state, run.steps[0].durationMs], ['done', null], "the abort's own error is not the step's failure");
});

test('a run ended by a restart that then resumes still records a step that fails', async () => {
	resetSubagentRunsForTests();
	const at = { instanceId: 'task-resumed', taskId: 'sub-resumed' };
	recordSubagentEvent({ type: 'task_start', ...at, agent: 'tester', prompt: 'Run the tests' });
	recordSubagentEvent({ type: 'tool_start', ...at, toolName: 'read', toolCallId: 'r1', args: { path: 'missing.ts' } });
	await settle();
	let [run] = await subagentRuns('task-resumed');
	assert.equal(run.status, 'stopped', 'no reply is working, so the run reads as cut off');
	recordSubagentEvent({ type: 'tool', ...at, toolName: 'read', toolCallId: 'r1', isError: true, result: 'No such file', durationMs: 40 });
	await settle();
	[run] = await subagentRuns('task-resumed');
	assert.deepEqual([run.steps[0].state, run.steps[0].durationMs], ['failed', 40]);
});

test("the agent reads its subagents' runs as a short report", async () => {
	const { runReport } = await import('../src/services/tasks/subagent-runs.ts');
	const run = {
		id: 'r',
		agent: 'explorer',
		prompt: 'Map the code',
		description: 'Map it',
		toolCallId: null,
		status: 'done' as const,
		startedAt: '2026-10-14T10:00:00.000Z',
		durationMs: 125_000,
		model: null,
		tokens: 0,
		calls: 0,
		steps: Array.from({ length: 14 }, (_, index) => ({ id: `s${index}`, tool: 'read', input: { path: `src/${index}.ts` }, state: 'done' as const, at: '2026-10-14T10:00:00.000Z', durationMs: 5 })),
		writing: null,
		result: 'It is a Hono app.',
	};
	const report = runReport(run);
	assert.match(report, /^explorer subagent, done: "Map it"\. 14 steps over 2m 5s\.\nIts last 12 steps:\n- read src\/2\.ts/);
	assert.match(report, /Its answer: It is a Hono app\.$/);
});

test('a subagent past its time budget ends as a stop does, with what it had done and why it ended', async () => {
	resetSubagentRunsForTests();
	const { subagentStopInterceptor } = await import('../src/flue/subagent-stop.ts');
	const at = { instanceId: 'task-o', taskId: 'sub-o' };
	recordSubagentEvent({ type: 'task_start', ...at, agent: 'browser', prompt: 'Read the sign-in docs' });
	recordSubagentEvent({ type: 'tool_start', ...at, toolName: 'browser', toolCallId: 'o1', args: { action: 'open', url: 'github.com/acme/app' } });
	await settle();
	const work = new Promise<{ text: string }>(() => undefined);
	const answer = (await subagentStopInterceptor({ type: 'task', taskId: 'sub-o' }, { instanceId: 'task-o' }, () => work, 60)) as { text: string };
	assert.match(answer.text, /^This subagent ran past its 0 minutes and was ended\. Use what it found/);
	assert.match(answer.text, /browser github\.com\/acme\/app \(running\)/);
	recordSubagentEvent({ type: 'task', ...at, isError: true, result: 'This operation was aborted' });
	await settle();
	const [run] = await subagentRuns('task-o');
	assert.equal(run.status, 'stopped', 'ended over time is not a failure');
});

test('summarizeSubagentRun keeps only the latest step without detail and serves ?view=summary from HTTP', async () => {
	resetSubagentRunsForTests();
	const { summarizeSubagentRun, subagentRunSummaries } = await import('../src/services/tasks/subagent-runs.ts');
	const { upsertProject } = await import('../src/db/projects.ts');
	const { insertSession } = await import('../src/db/sessions.ts');
	const { setSetting } = await import('../src/db/settings.ts');
	const { sessionRoutes } = await import('../src/routes/sessions.ts');
	const { site } = await import('../src/core/site.ts');

	const project = await upsertProject('acme/demo', 'main');
	await insertSession({ id: 'task-sum', projectId: project.id, title: 'Summary', model: 'x', reasoning: null, branch: 'main', baseBranch: 'main', baseSha: 'abc', planMode: false });

	const longPrompt = `Brief: ${'p'.repeat(400)}`;
	const longResult = `Answer: ${'r'.repeat(900)}`;
	const runs = [
		{
			id: 'with-id',
			agent: 'explorer',
			prompt: longPrompt,
			description: 'With call id',
			toolCallId: 'call-1',
			status: 'done' as const,
			startedAt: '2026-10-14T10:00:00.000Z',
			durationMs: 1200,
			model: 'gpt-6-luna',
			tokens: 500,
			calls: 2,
			steps: [
				{ id: 's1', tool: 'read', input: { path: 'a.ts' }, state: 'done' as const, at: '2026-10-14T10:00:00.000Z', durationMs: 10, detail: { outcome: null, actions: [{ what: 'first', p: 1 }], decisions: 1, cost: 0.001 } },
				{ id: 's2', tool: 'bash', input: { command: 'npm test' }, state: 'done' as const, at: '2026-10-14T10:00:01.000Z', durationMs: 20, detail: { outcome: null, actions: [{ what: 'second', p: 1 }], decisions: 2, cost: 0.002 } },
			],
			writing: null,
			result: longResult,
		},
		{
			id: 'no-id',
			agent: 'tester',
			prompt: longPrompt,
			description: 'Without call id',
			toolCallId: null,
			status: 'running' as const,
			startedAt: '2026-10-14T10:01:00.000Z',
			durationMs: null,
			model: null,
			tokens: 100,
			calls: 1,
			steps: [{ id: 's3', tool: 'read', input: { path: 'b.ts' }, state: 'running' as const, at: '2026-10-14T10:01:00.000Z', durationMs: null }],
			writing: null,
			result: null,
		},
	];
	await setSetting('subagents.task-sum', runs);
	const summarized = summarizeSubagentRun(runs[0]!);
	assert.equal(summarized.stepCount, 2);
	assert.equal(summarized.steps.length, 1);
	assert.equal(summarized.steps[0]!.id, 's2');
	assert.equal('detail' in summarized.steps[0]!, false);
	assert.equal(summarized.prompt.length, 201);
	assert.equal(summarized.result?.length, 601);

	const noIdSummary = summarizeSubagentRun(runs[1]!);
	assert.equal(noIdSummary.prompt, longPrompt, 'prompt kept intact for prompt-equality fallback when toolCallId is null');

	const fromService = await subagentRunSummaries('task-sum');
	assert.equal(fromService.length, 2);

	const app = site(sessionRoutes.fetch, dir);
	const fullRes = await app.request('/api/sessions/task-sum/subagents');
	assert.equal(fullRes.status, 200);
	const fullBody = (await fullRes.json()) as { runs: typeof runs };
	assert.equal(fullBody.runs.find((r) => r.id === 'with-id')!.steps.length, 2);

	const summaryRes = await app.request('/api/sessions/task-sum/subagents?view=summary');
	assert.equal(summaryRes.status, 200);
	const summaryBody = (await summaryRes.json()) as { runs: Array<(typeof runs)[0] & { stepCount?: number }> };
	const sumWithId = summaryBody.runs.find((r) => r.id === 'with-id')!;
	assert.equal(sumWithId.steps.length, 1);
	assert.equal(sumWithId.stepCount, 2);
});
