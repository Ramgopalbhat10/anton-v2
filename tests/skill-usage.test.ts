import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, beforeEach, test } from 'node:test';

const dir = mkdtempSync(path.join(os.tmpdir(), 'anton-skill-usage-'));
process.env.ANTON_DATA_DIR = path.join(dir, 'data');
after(() => rmSync(dir, { recursive: true, force: true }));

const { changedLines, lineHash, noteSkillRequests, recordSkillEvent, resetSkillUsage, setSkillSources, settleSkillEvents, skillAt, summarizeSkillUsage } = await import('../src/services/insights/skill-usage.ts');
const { listSkillEvents } = await import('../src/db/skill-events.ts');
const { skillEventsFromTraces } = await import('../src/services/insights/skill-backfill.ts');

const offered = [
	{ name: 'tdd', version: 'v-tdd', source: 'repo' as const, origin: 'acme/api@abc:.agents/skills/tdd', listingTokens: 20, bodyTokens: 400 },
	{ name: 'design', version: 'v-design', source: 'installed' as const, origin: 'installed', listingTokens: 30, bodyTokens: 900 },
];

beforeEach(() => {
	resetSkillUsage();
	setSkillSources({ offered: () => offered, folder: (_id, name) => (name === 'tdd' ? '.agents/skills/tdd' : name === 'design' ? '../skills/design' : null) });
});
after(() => setSkillSources(null));

let call = 0;
function tool(id: string, toolName: string, args: Record<string, unknown>, extra: { taskId?: string; isError?: boolean; result?: unknown } = {}) {
	const toolCallId = `c${++call}`;
	const common = { instanceId: id, agentName: extra.taskId ? 'explorer' : 'coder', ...(extra.taskId ? { taskId: extra.taskId } : {}), toolName, toolCallId };
	recordSkillEvent({ type: 'tool_start', ...common, args });
	recordSkillEvent({ type: 'tool', ...common, isError: extra.isError ?? false, result: extra.result ?? { content: [{ type: 'text', text: 'ok' }] } });
}

test('changedLines counts what each change tool adds, by file', () => {
	assert.deepEqual(changedLines('write', { path: 'a.ts', content: 'one\ntwo' }), [{ path: 'a.ts', added: ['one', 'two'], removed: null }]);
	assert.deepEqual(changedLines('edit', { path: 'b.ts', edits: [{ oldText: 'keep\nold', newText: 'keep\nnew line\nanother' }] }), [{ path: 'b.ts', added: ['new line', 'another'], removed: 1 }]);
	const patch = ['*** Begin Patch', '*** Add File: c.ts', '+const c = 1;', '*** Update File: d.ts', '@@', ' same', '-gone', '+fresh line', '*** End Patch'].join('\n');
	assert.deepEqual(changedLines('apply_patch', { input: patch }), [
		{ path: 'c.ts', added: ['const c = 1;'], removed: 0 },
		{ path: 'd.ts', added: ['fresh line'], removed: 1 },
	]);
	assert.deepEqual(changedLines('apply_patch', { input: 'not a patch' }), []);
});

test('lineHash ignores whitespace and skips lines too short to tell apart', () => {
	assert.equal(lineHash('  return x;'), lineHash('return x;\t'));
	assert.equal(lineHash('}'), null);
	assert.equal(lineHash('  '), null);
});

test('skillAt finds a skill by its packaged, repository or installed folder', () => {
	assert.equal(skillAt('t', '/.flue/packaged-skills/tdd/reference.md'), 'tdd');
	assert.equal(skillAt('t', '.agents/skills/tdd/scripts/run.js'), 'tdd');
	assert.equal(skillAt('t', '../skills/design/scripts/shot.js'), 'design');
	assert.equal(skillAt('t', 'src/skills.ts'), null);
});

test('a reply records requests, activations, skill files, changes made while active, and closes the window on compaction', async () => {
	const id = 'task-1';
	recordSkillEvent({ type: 'submission_running', instanceId: id, submissionId: 'sub-1' });
	noteSkillRequests(id, 'Fix the bug, use /tdd please. Not /unknown.');
	tool(id, 'activate_skill', { name: 'tdd' }, { result: { content: [], details: { skill: 'tdd' } } });
	tool(id, 'activate_skill', { name: 'nope' }, { result: { content: [], details: { skill: 'nope' } } });
	tool(id, 'read_skill_resource', { path: '/.flue/packaged-skills/tdd/ref.md' });
	tool(id, 'bash', { command: 'node ../skills/design/scripts/shot.js' }, { result: { content: [], details: { exitCode: 1 } } });
	tool(id, 'edit', { path: 'src/a.ts', oldText: 'a', newText: 'a\nconst added = 1;' });
	tool(id, 'activate_skill', { name: 'design' }, { taskId: 'explorer-1', result: { content: [], details: { skill: 'design' } } });
	tool(id, 'write', { path: 'src/b.ts', content: 'export const b = 2;\nexport const c = 3;' }, { taskId: 'explorer-1' });
	tool(id, 'report_problem', { problem: 'The test runner is missing\nmore detail' });
	tool(id, 'edit', { path: 'src/failed.ts', oldText: 'x', newText: 'y' }, { isError: true });
	recordSkillEvent({ type: 'compaction', instanceId: id, agentName: 'coder' });
	tool(id, 'edit', { path: 'src/after.ts', oldText: 'x', newText: 'x\nlater line' });
	recordSkillEvent({ type: 'submission_settled', instanceId: id, submissionId: 'sub-1' });
	await settleSkillEvents();

	const events = await listSkillEvents(id);
	const kinds = events.map((event) => `${event.kind}:${event.skill ?? event.path ?? ''}`);
	assert.deepEqual(kinds, [
		'offered:tdd',
		'offered:design',
		'requested:tdd',
		'activated:tdd',
		'resource_read:tdd',
		'script_run:design',
		'file_change:src/a.ts',
		'activated:design',
		'file_change:src/b.ts',
		'problem_reported:',
		'window_closed:',
		'window_closed:',
	]);
	const byKind = (kind: string) => events.filter((event) => event.kind === kind);
	assert.deepEqual(byKind('activated').map((event) => [event.skill, event.trigger, event.lane, event.version]), [
		['tdd', 'user_named', 'main', 'v-tdd'],
		['design', 'subagent', 'explorer-1', 'v-design'],
	]);
	assert.deepEqual(byKind('window_closed').map((event) => [event.lane, event.detail?.skills]), [['main', ['tdd']], ['explorer-1', ['design']]], 'a subagent’s skills end with the reply');
	assert.equal(byKind('script_run')[0]!.ok, false);
	assert.deepEqual(byKind('file_change')[1]!.detail?.skills, ['tdd', 'design']);
	assert.equal(byKind('file_change')[0]!.detail?.hashes?.length, 1);
	assert.equal(byKind('file_change')[0]!.submissionId, 'sub-1');
	assert.equal(byKind('problem_reported')[0]!.detail?.text, 'The test runner is missing');

	const summary = summarizeSkillUsage(events);
	assert.deepEqual(
		summary.map((item) => [item.skill, item.trigger, item.activations, item.files, item.linesAdded, item.resourceReads, item.scriptRuns, item.failedScripts, item.problems]),
		[
			['tdd', 'user_named', 1, 2, 2, 1, 0, 0, 1],
			['design', 'subagent', 1, 1, 1, 0, 1, 1, 0],
		],
	);
});

test('a skill still in the conversation after a restart keeps crediting changes', async () => {
	const id = 'task-2';
	recordSkillEvent({ type: 'submission_running', instanceId: id, submissionId: 's1' });
	tool(id, 'activate_skill', { name: 'tdd' }, { result: { content: [], details: { skill: 'tdd' } } });
	recordSkillEvent({ type: 'submission_settled', instanceId: id, submissionId: 's1' });
	await settleSkillEvents();
	resetSkillUsage();
	recordSkillEvent({ type: 'submission_running', instanceId: id, submissionId: 's2' });
	tool(id, 'edit', { path: 'src/next.ts', oldText: 'a', newText: 'a\nnext reply line' });
	await settleSkillEvents();
	const change = (await listSkillEvents(id)).find((event) => event.kind === 'file_change');
	assert.deepEqual(change?.detail?.skills, ['tdd']);
	assert.equal((await listSkillEvents(id)).filter((event) => event.kind === 'offered').length, 2, 'offered once per version, even after a restart');
});

test('incognito tasks and the reviewer record nothing', async () => {
	recordSkillEvent({ type: 'submission_running', instanceId: 'inco_1', submissionId: 's' });
	tool('inco_1', 'activate_skill', { name: 'tdd' }, { result: { content: [], details: { skill: 'tdd' } } });
	recordSkillEvent({ type: 'tool', instanceId: 'task-3', agentName: 'reviewer', toolName: 'activate_skill', toolCallId: 'r1', args: { name: 'tdd' }, result: { details: { skill: 'tdd' } } });
	await settleSkillEvents();
	assert.deepEqual(await listSkillEvents('inco_1'), []);
	assert.deepEqual(await listSkillEvents('task-3'), []);
});

test('backfill reads activations, requests, skill files and changes from kept traces', () => {
	const span = (id: string, start: number, tool: string, input: unknown, lane = 'main') => ({ kind: 'tool' as const, id, lane, start, durationMs: 1, error: null, tool, input: JSON.stringify(input), output: '', outputChars: 0 });
	const model = { kind: 'model' as const, id: 'm1', lane: 'main', start: 0, durationMs: 1, error: null, purpose: 'agent', model: 'x', served: null, usage: null, parts: { systemPrompt: 0, skills: 0, tools: 0, mcpTools: 0, messages: 0 }, messages: 1, added: [{ role: 'user' as const, text: 'use /tdd', chars: 8 }], addedMore: 0, prompt: 'p', toolset: 't', output: { text: '', thinking: '', toolCalls: [] }, finish: null };
	const trace = (id: string, spans: unknown[]) => ({ id, sessionId: 'old', startedAt: '2026-12-01T00:00:00.000Z', durationMs: 10, model: null, spans, prompts: {}, toolsets: {}, dropped: 0 }) as never;
	const events = skillEventsFromTraces([
		trace('r1', [model, span('a', 1, 'activate_skill', { name: 'tdd' }), span('b', 2, 'read_skill_resource', { path: '/.flue/packaged-skills/tdd/x.md' }), span('c', 3, 'edit', { path: 'src/a.ts', oldText: 'a', newText: 'b' })]),
		trace('r2', [span('d', 1, 'write', { path: 'src/b.ts', content: 'x' }), { kind: 'compaction', id: 'k', lane: 'main', start: 2, durationMs: 1, error: null, reason: null, tokensBefore: null, messagesBefore: null, messagesAfter: null }, span('e', 3, 'write', { path: 'src/c.ts', content: 'y' })]),
	]);
	assert.deepEqual(events.map((event) => `${event.kind}:${event.skill ?? event.path ?? ''}:${event.trigger ?? ''}`), [
		'requested:tdd:user_named',
		'activated:tdd:user_named',
		'resource_read:tdd:',
		'file_change:src/a.ts:',
		'file_change:src/b.ts:',
		'window_closed::',
	]);
	assert.ok(events.every((event) => event.detail?.backfill));
});
