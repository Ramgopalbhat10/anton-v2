import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

const dir = mkdtempSync(path.join(os.tmpdir(), 'anton-tool-results-'));
process.env.ANTON_DATA_DIR = dir;
after(() => rmSync(dir, { recursive: true, force: true }));

const { toolResultCutInterceptor } = await import('../src/flue/tool-result-cut.ts');
const { cutHeadAndTail, cutResult, forgetResults, MAX_RESULT_BYTES, partAt, readFullResult } = await import('../src/services/context/tool-results.ts');
const { upsertProject } = await import('../src/db/projects.ts');
const { insertSession } = await import('../src/db/sessions.ts');
const { loadGate } = await import('../src/services/replies/gate-state.ts');
const { noteRequest } = await import('../src/services/replies/finish-review.ts');
const { writeTodos } = await import('../src/services/replies/todos.ts');
const { noteCompaction } = await import('../src/services/replies/compaction-pin.ts');
const { CLOCK_AFTER_MS, startReplyClock } = await import('../src/services/replies/reply-clock.ts');
const { primeIncognitoModel } = await import('../src/services/tasks/sessions.ts');
const { recordSubagentEvent } = await import('../src/services/tasks/subagent-runs.ts');
const { startReviewerRuns } = await import('../src/services/replies/reviewer-runs.ts');
const { setProviders } = await import('../src/providers/index.ts');
const { config } = await import('../src/config.ts');

// Model priming reads the full catalog; these interceptor tests must not launch Claude Code.
setProviders({ sandbox: {} as never, store: {} as never, git: {} as never, models: { name: 'test', list: async () => [] } });

const project = await upsertProject('acme/demo', 'main');

const result = (text: string, ...more: Array<Record<string, unknown>>) => ({ content: [{ type: 'text', text }, ...more], details: { customTool: 'web_fetch' } });
const page = (size: number) => Array.from({ length: Math.ceil(size / 10) }, (_, index) => String(index).padStart(9, '0') + '\n').join('').slice(0, size);

test('a result up to 50KB joins the conversation whole', () => {
	const small = result(page(MAX_RESULT_BYTES));
	assert.equal(cutResult('task', 'c1', 'web_fetch', small), small);
	assert.equal(cutResult('task', 'c1', 'web_fetch', 'not a result'), 'not a result');
});

test('a longer one keeps its first 50KB and a note, and the agent reads on from where it was cut', () => {
	forgetResults('task');
	const text = page(130_000);
	const image = { type: 'image', data: 'abc', mimeType: 'image/png' };
	const cut = cutResult('task', 'call-1', 'connector_call', result(text, image));
	const [head, picture] = cut.content as Array<{ type: string; text?: string }>;
	assert.deepEqual(picture, image, 'pictures pass as they are');
	assert.equal(cut.details.customTool, 'web_fetch', 'what the thread shows is left alone');
	assert.ok(head.text!.startsWith(text.slice(0, MAX_RESULT_BYTES)));
	assert.match(head.text!, /\[Result cut at 50KB: characters up to 51,200 of 130,000 shown\. Call read_full_result with id "call-1" and offset 51200 for more, or ask the tool for less\.\]$/);

	const second = readFullResult('task', 'call-1', 51_200);
	assert.ok(second.startsWith(text.slice(51_200, 102_400)));
	assert.match(second, /offset 102400 for more/);
	const last = readFullResult('task', 'call-1', 102_400);
	assert.equal(last, text.slice(102_400), 'the last part has no note');
	assert.match(readFullResult('task', 'missing', 0), /^No result "missing" is kept/);
	assert.match(readFullResult('other', 'call-1', 0), /^No result/, 'each conversation reads only its own');
});

test('the runtime’s read and bash cut their own output, and reading on is never cut again', () => {
	const long = result(page(80_000));
	for (const tool of ['read', 'bash', 'read_full_result']) assert.equal(cutResult('task', 'c2', tool, long), long);
});

test('a cut never splits a character', () => {
	const text = 'é'.repeat(30_000);
	const part = partAt(text, 0);
	assert.ok(Buffer.byteLength(part) <= MAX_RESULT_BYTES);
	assert.equal(part, 'é'.repeat(25_600));
	assert.equal(partAt('😀😀', 0, 5), '😀', 'nor a surrogate pair');
});

test('an agent’s own conversation is cut to read on, a subagent’s to its start and end, other work passes whole', async () => {
	const long = result(page(80_000));
	const run = (operation: Parameters<typeof toolResultCutInterceptor>[0], ctx: Parameters<typeof toolResultCutInterceptor>[1]) =>
		toolResultCutInterceptor(operation, ctx, async () => long);
	const tool = { type: 'tool' as const, toolCallId: 'c3', toolName: 'web_fetch' };
	assert.notEqual(await run(tool, { instanceId: 'task', session: 'default' }), long);
	assert.notEqual(await run(tool, { instanceId: 'project' }), long, 'a coordinator’s');
	const subagent = (await run(tool, { instanceId: 'task', taskId: 'browser-1', session: 'task:default:browser-1' })) as typeof long;
	assert.deepEqual(subagent, cutHeadAndTail('web_fetch', long));
	assert.equal(await run(tool, { instanceId: 'task', harness: 'invocation-1' }), long);
	assert.equal(await run({ type: 'task', taskId: 'browser-1' }, { instanceId: 'task' }), long);
	assert.equal(await run(tool, {}), long);
});

test('web search and fetch results are cut sooner: a search at 12KB, a page at 24KB', () => {
	forgetResults('task');
	const text = page(60_000);
	const [search] = cutResult('task', 'call-s', 'mcp__web__web_search', result(text)).content as Array<{ text: string }>;
	assert.ok(search.text.startsWith(text.slice(0, 12_288)));
	assert.match(search.text, /\[Result cut at 12KB: characters up to 12,288 of 60,000 shown\. Call read_full_result with id "call-s" and offset 12288/);
	const [fetched] = cutResult('task', 'call-f', 'mcp__web__web_fetch', result(text)).content as Array<{ text: string }>;
	assert.match(fetched.text, /\[Result cut at 24KB: characters up to 24,576 of 60,000/);
	assert.equal(readFullResult('task', 'call-s', 12_288), text.slice(12_288), 'reading on, asked for, goes in the usual parts');
});

test('a subagent’s long result keeps its start and its end, where an error usually is', () => {
	const text = page(80_000);
	const image = { type: 'image', data: 'abc', mimeType: 'image/png' };
	const cut = cutHeadAndTail('connector_call', result(text, image));
	const [kept, picture] = cut.content as Array<{ type: string; text?: string }>;
	assert.deepEqual(picture, image);
	assert.ok(Buffer.byteLength(kept.text!) < 25_000);
	assert.ok(kept.text!.startsWith(text.slice(0, 16_000)));
	assert.ok(kept.text!.endsWith(text.slice(-8_000)));
	assert.match(kept.text!, /\[\d[\d,]* characters of 80,000 left out here\. Ask the tool for less to see them\.\]/);
	const short = result(page(20_000));
	assert.equal(cutHeadAndTail('connector_call', short), short);
	assert.equal(cutHeadAndTail('bash', result(text)).content[0].text, text, 'the runtime’s tools cut their own');
});

test('after a mid-reply compaction the pinned request rides on the next main-Coder tool result, never a subagent’s', async () => {
	const id = 'pin-mid-reply';
	await insertSession({ id, projectId: project.id, title: 'Pin', model: 'anthropic/claude-sonnet-5', reasoning: null, branch: 'main', baseBranch: 'main', baseSha: 'abc', planMode: false });
	await loadGate(id);
	noteRequest(id, 'Add flag `--check` to verify output.');
	await writeTodos(id, [{ content: 'Implement --check', status: 'in_progress' }]);
	noteCompaction({ type: 'compaction', isError: false, instanceId: id, agentName: 'Coder', session: 'default' });

	const rawSub = result('subagent ok');
	const subOut = await toolResultCutInterceptor({ type: 'tool', toolCallId: 'sub-1', toolName: 'edit' }, { instanceId: id, taskId: 'exp-1', session: 'task:default:exp-1' }, async () => rawSub);
	assert.equal(subOut, rawSub, 'subagent calls leave the pin for the main Coder');

	const rawMain = result('Successfully edited src/app.ts');
	const mainOut = (await toolResultCutInterceptor({ type: 'tool', toolCallId: 'm-1', toolName: 'edit' }, { instanceId: id, agentName: 'Coder', session: 'default' }, async () => rawMain)) as unknown as {
		content: Array<{ text: string }>;
	};
	assert.equal(mainOut.content.length, 2);
	assert.match(mainOut.content[1].text, /Add flag `--check`/);
	assert.match(mainOut.content[1].text, /1\. Implement --check \(in_progress\)/);

	const nextMain = await toolResultCutInterceptor({ type: 'tool', toolCallId: 'm-2', toolName: 'edit' }, { instanceId: id, agentName: 'Coder', session: 'default' }, async () => rawMain);
	assert.equal(nextMain, rawMain, 'delivered once per compaction');
});

test('pending notices ride on non-bash main-Coder tools, and skip ACP raw read/write tools', async () => {
	const regular = 'notice-edit';
	await insertSession({ id: regular, projectId: project.id, title: 'Edit notice', model: 'anthropic/claude-sonnet-5', reasoning: null, branch: 'main', baseBranch: 'main', baseSha: 'abc', planMode: false });
	await loadGate(regular);
	startReplyClock(regular, Date.now() - CLOCK_AFTER_MS - 60_000);
	const raw = result('Successfully edited a.ts');
	const edited = (await toolResultCutInterceptor({ type: 'tool', toolCallId: 'e-1', toolName: 'edit' }, { instanceId: regular, agentName: 'Coder', session: 'default' }, async () => raw)) as unknown as {
		content: Array<{ text: string }>;
	};
	assert.equal(edited.content.length, 2);
	assert.match(edited.content[1].text, /^\[anton\] \d+m since this reply started/);
	assert.equal(await toolResultCutInterceptor({ type: 'tool', toolCallId: 'e-2', toolName: 'edit' }, { instanceId: regular, agentName: 'Coder', session: 'default' }, async () => raw), raw);

	const acp = 'notice-acp';
	await insertSession({ id: acp, projectId: project.id, title: 'ACP notice', model: 'devin/swe-2', reasoning: null, branch: 'main', baseBranch: 'main', baseSha: 'abc', planMode: false });
	await primeIncognitoModel(acp, { model: 'devin/swe-2' });
	assert.equal(existsSync(config.claudeCode.configDir), false, 'priming the model must not launch the real Claude Code runtime');
	await loadGate(acp);
	startReplyClock(acp, Date.now() - CLOCK_AFTER_MS - 60_000);
	const rawRead = result('1→const x = 1;');
	assert.equal(
		await toolResultCutInterceptor({ type: 'tool', toolCallId: 'r-1', toolName: 'read' }, { instanceId: acp, agentName: 'Coder', session: 'default' }, async () => rawRead),
		rawRead,
		'ACP read must not consume or attach sidecar notices',
	);
	assert.equal(
		await toolResultCutInterceptor({ type: 'tool', toolCallId: 'w-1', toolName: 'write' }, { instanceId: acp, agentName: 'Coder', session: 'default' }, async () => raw),
		raw,
		'ACP write must not consume or attach sidecar notices',
	);
	const grepOut = (await toolResultCutInterceptor({ type: 'tool', toolCallId: 'g-1', toolName: 'grep' }, { instanceId: acp, agentName: 'Coder', session: 'default' }, async () => result('a.ts:1: x'))) as unknown as {
		content: Array<{ text: string }>;
	};
	assert.equal(grepOut.content.length, 2);
	assert.match(grepOut.content[1].text, /^\[anton\] \d+m since this reply started/);
});

test('toolResultCutInterceptor enforces at most one reviewer subagent run per reply without mutating subagent tools', async () => {
	const id = 'reviewer-guard-task';
	await insertSession({ id, projectId: project.id, title: 'Reviewer guard', model: 'openrouter/openai/gpt-5', reasoning: null, branch: 'main', baseBranch: 'main', baseSha: 'abc', planMode: false });
	await loadGate(id);
	startReviewerRuns(id);

	let nextCalls = 0;
	const runTask = (toolCallId: string, agent: string) => {
		recordSubagentEvent({ type: 'tool_start', instanceId: id, toolName: 'task', toolCallId, args: { agent, prompt: 'Check diff' } });
		return toolResultCutInterceptor(
			{ type: 'tool', toolCallId, toolName: 'task' },
			{ instanceId: id, agentName: 'Coder', session: 'default' },
			async () => {
				nextCalls += 1;
				return result(`${agent} ran`);
			},
		);
	};

	const explorer = (await runTask('t-exp', 'explorer')) as unknown as { content: Array<{ text: string }> };
	assert.equal(explorer.content[0].text, 'explorer ran');
	assert.equal(nextCalls, 1);

	const first = (await runTask('t-rev-1', 'reviewer')) as unknown as { content: Array<{ text: string }> };
	assert.equal(first.content[0].text, 'reviewer ran');
	assert.equal(nextCalls, 2);

	const second = (await runTask('t-rev-2', 'reviewer')) as unknown as { content: Array<{ text: string }>; details?: { skipped?: boolean } };
	assert.equal(nextCalls, 2, '2nd reviewer call in the same reply must short-circuit before next()');
	assert.match(second.content[0].text, /already ran once in this reply/);
	assert.equal(second.details?.skipped, true);

	startReviewerRuns(id);
	const nextReply = (await runTask('t-rev-3', 'reviewer')) as unknown as { content: Array<{ text: string }> };
	assert.equal(nextReply.content[0].text, 'reviewer ran');
	assert.equal(nextCalls, 3, 'reviewer is allowed again on a new reply');
});
