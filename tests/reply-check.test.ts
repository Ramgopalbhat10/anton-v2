import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import type { DecisionModel } from '../src/core/ports.ts';

const dir = mkdtempSync(path.join(os.tmpdir(), 'anton-reply-'));
process.env.ANTON_DATA_DIR = dir;
after(() => rmSync(dir, { recursive: true, force: true }));

const { checkReply, closingOf, questionOf, recordReplyText, replyEnding, stallReminder, startStallCheck } = await import('../src/services/replies/reply-check.ts');
const { recordLatestInput } = await import('../src/services/tasks/latest-input.ts');
const { setProviders } = await import('../src/providers/index.ts');
const { upsertProject } = await import('../src/db/projects.ts');
const { insertSession, getSessionRecord } = await import('../src/db/sessions.ts');

const project = await upsertProject('acme/demo', 'main');
for (const id of ['a', 'b', 'c', 'r']) {
	await insertSession({ id, projectId: project.id, title: 'T', model: 'x', reasoning: null, branch: 'main', baseBranch: 'main', baseSha: 'abc', planMode: false });
}
const reply = (id: string, text: string, patch: Record<string, unknown> = {}) =>
	recordReplyText({ type: 'message_end', instanceId: id, agentName: 'Coder', session: 'default', message: { role: 'assistant', content: [{ type: 'text', text }] }, ...patch });
const providers = (decisions: DecisionModel | null) => setProviders({ sandbox: {} as never, store: {} as never, git: {} as never, models: { name: 'x', list: async () => [] }, decisions });

test('the question is the reply’s last sentence that asks something, plain', () => {
	assert.equal(questionOf('I found two configs.\n\n- **Should I** merge them into one? Or keep both.'), 'Should I merge them into one?');
	assert.equal(questionOf('Done. Tests pass.'), 'Done. Tests pass.');
	assert.equal(questionOf('Should the docs live in `README.md`, or in a new `docs/projects.md`?\n\nWaiting for your answer.'), 'Should the docs live in README.md, or in a new docs/projects.md?');
});

test('without a decision model, a reply ending in a question waits on you; a message from you ends that', async () => {
	providers(null);
	reply('a', 'The migration is ready. Do you want me to run it against production too?');
	await checkReply('a');
	assert.equal((await getSessionRecord('a'))?.asking, 'Do you want me to run it against production too?');
	await recordLatestInput('a', 'Yes, go ahead');
	assert.equal((await getSessionRecord('a'))?.asking, null);
	reply('a', 'Done: the tests pass and the pull request is open.');
	await checkReply('a');
	assert.equal((await getSessionRecord('a'))?.asking, null);
});

test('with one, the decision model judges; a subagent’s or the reviewer’s words are not the reply', async () => {
	const asked: unknown[] = [];
	providers({
		name: 'jev',
		async decide(state) {
			asked.push(state);
			return { answers: { waits: { yes: String(state.reply).includes('which') ? 0.9 : 0.1 } }, inputTokens: 50, cost: 0.0001 };
		},
	});
	reply('b', 'There are two ways to do this, which would you like: a cache or a queue');
	reply('b', 'Subagent notes?', { taskId: 'sub', session: 'task:default:sub' });
	reply('b', 'Review posted?', { agentName: 'Reviewer' });
	await checkReply('b');
	assert.equal(asked.length, 1);
	assert.match(String((asked[0] as { reply: string }).reply), /which would you like/);
	assert.equal((await getSessionRecord('b'))?.asking, 'There are two ways to do this, which would you like: a cache or a queue');
	// Offering more at the end of finished work is not waiting.
	reply('c', 'All done. Want me to add tests as well?');
	await checkReply('c');
	assert.equal((await getSessionRecord('c'))?.asking, null);
});

test('a reply in several messages comes back whole, while only its last words are checked for a question', async () => {
	providers(null);
	reply('a', 'The routes, grouped by area: ...');
	reply('a', 'Reported above.');
	assert.equal(await checkReply('a'), 'The routes, grouped by area: ...\n\nReported above.');
	assert.equal((await getSessionRecord('a'))?.asking, null);
	assert.equal(await checkReply('a'), null, 'the next reply starts empty');
});

test('what a reply ends on is read before it ends, without clearing it, and is nothing when its last message had no words', async () => {
	providers(null);
	const report = `Summary of the work. ${'The parser handles each case. '.repeat(10)}`.trim();
	reply('e', 'Let me read the entry point.');
	reply('e', report);
	reply('e', 'The rest is not complete.');
	assert.equal(replyEnding('e'), `${report}\n\nThe rest is not complete.`);
	assert.equal(replyEnding('e'), `${report}\n\nThe rest is not complete.`, 'reading it leaves it');
	reply('e', '', { message: { role: 'assistant', content: [] } });
	assert.equal(replyEnding('e'), '');
	assert.equal(replyEnding('never'), '');
	await checkReply('e');
	assert.equal(replyEnding('e'), '');
});

test('a reply comes to its last message of substance and what follows it, not the narration before', () => {
	const report = `I have a thorough picture now. ${'The modules are listed below. '.repeat(12)}`;
	assert.equal(closingOf(["I'll start by exploring the repository.", 'Let me read the entry point.', report, 'Want me to go deeper?']), `${report}\n\nWant me to go deeper?`);
	assert.equal(closingOf(['Short.', 'Also short.']), 'Short.\n\nAlso short.');
	assert.equal(closingOf([]), null);
});

test('a question asked with the ask tool marks the task waiting on you, whatever the reply says', async () => {
	const { noteAsk } = await import('../src/services/replies/asks.ts');
	providers(null);
	reply('a', 'I compared both options.');
	noteAsk('a', 'Which database should the app use?');
	assert.equal(await checkReply('a'), 'I compared both options.\n\nWhich database should the app use?');
	assert.equal((await getSessionRecord('a'))?.asking, 'Which database should the app use?');
	// Asked once: the next reply is judged on its own words again.
	reply('a', 'Done. Tests pass.');
	await checkReply('a');
	assert.equal((await getSessionRecord('a'))?.asking, null);
});

test('a plan proposed in the reply waits on your approval, until a reply proposes none', async () => {
	const { notePlan } = await import('../src/services/replies/asks.ts');
	providers(null);
	reply('c', 'The plan is above.');
	notePlan('c', '1. Change `app.ts`');
	assert.equal(await checkReply('c'), 'The plan is above.\n\nPlan waiting for approval:\n1. Change `app.ts`');
	assert.equal((await getSessionRecord('c'))?.plan, '1. Change `app.ts`');
	reply('c', 'Built it. Tests pass.');
	await checkReply('c');
	assert.equal((await getSessionRecord('c'))?.plan, null);
});

test('a question or plan the reply made survives a restart before the reply ends', async () => {
	const { noteAsk, notePlan } = await import('../src/services/replies/asks.ts');
	const { loadGate, restartGates } = await import('../src/services/replies/gate-state.ts');
	providers(null);
	// A reply's checks read their saved state as it starts.
	await loadGate('r');
	reply('r', 'Here is the plan.');
	noteAsk('r', 'Postgres or SQLite?');
	notePlan('r', '1. Add the schema');
	await restartGates();
	// What a new server reads back from the task's row.
	const { gate } = await import('../src/services/replies/gate-state.ts');
	await loadGate('r');
	assert.deepEqual([gate('r').ask, gate('r').plan], ['Postgres or SQLite?', '1. Add the schema']);
	await checkReply('r');
	const record = await getSessionRecord('r');
	assert.equal(record?.asking, 'Postgres or SQLite?');
	assert.equal(record?.plan, '1. Add the schema');
});

test('a reply judged after you already sent the next message leaves the task working on it', async () => {
	const { noteSending, recordAgentEvent } = await import('../src/services/tasks/activity.ts');
	providers({
		name: 'jev',
		async decide() {
			// You answer while the decision model is still reading the reply.
			noteSending('a');
			return { answers: { waits: { yes: 0.9 } }, inputTokens: 1, cost: 0 };
		},
	});
	reply('a', 'Which branch should I use?');
	await checkReply('a');
	assert.equal((await getSessionRecord('a'))?.asking, null);
	recordAgentEvent({ type: 'submission_running', instanceId: 'a', submissionId: 'next' });
	recordAgentEvent({ type: 'submission_settled', instanceId: 'a', submissionId: 'next' });
});

test('a reply that ends announcing a step it never took is sent back to take it, once a reply', () => {
	const tool = (name: string) => [{ tool: name }];
	startStallCheck('s');
	reply('s', 'I’ll start by exploring the repository structure.');
	assert.match(stallReminder('s', tool('bash')) ?? '', /Carry on with the work now/);
	assert.equal(stallReminder('s', tool('bash')), null);
	startStallCheck('s');
	assert.match(stallReminder('s', []) ?? '', /Carry on/);
	for (const [text, calls] of [
		['Let me know if you want the docs updated too.', []],
		['I’ll leave the config as it is. Should I also bump the version?', []],
		[`I’ll summarise: ${'the change adds a retry and a test for it. '.repeat(8)}`, []],
		['Done: the tests pass.', []],
		['Let me ask which branch you meant.', tool('ask')],
		['I’ll wait for your approval of the plan.', tool('propose_plan')],
	] as const) {
		startStallCheck('s');
		reply('s', text);
		assert.equal(stallReminder('s', calls), null, text);
	}
	startStallCheck('s');
	reply('s', 'Let me run the tests.');
	reply('s', '', { message: { role: 'assistant', content: [] } });
	assert.equal(stallReminder('s', []), null, 'a reply whose last message had no words is not read from an earlier one');
});

test('a reply that ends on a connector call waiting on Run is left alone by every check, until the next reply starts', async () => {
	const { endsOnUser, noteAwaitingRun, startAwaitingRun } = await import('../src/services/replies/asks.ts');
	const { todoReminder } = await import('../src/services/replies/todos.ts');
	const { finishReview } = await import('../src/services/replies/finish-review.ts');
	const { completionGate } = await import('../src/services/replies/completion-gate.ts');
	const { jobsGate } = await import('../src/services/sandbox/background-jobs.ts');
	const { checkGate } = await import('../src/services/sandbox/repo-check.ts');
	const calls = [{ tool: 'update_todos', isError: false }, { tool: 'connector_call', isError: false }];
	startAwaitingRun('w');
	assert.equal(endsOnUser('w', calls), false, 'a connector call that ran at once is ordinary work');
	startStallCheck('w');
	reply('w', 'I’ll create the schema first.');
	assert.match(stallReminder('w', calls) ?? '', /Carry on/);
	noteAwaitingRun('w');
	startStallCheck('w');
	reply('w', 'I’ll create the schema first.');
	assert.equal(endsOnUser('w', calls), true);
	assert.equal(stallReminder('w', calls), null);
	assert.equal(await todoReminder('w', calls), null);
	assert.equal(await finishReview('w', calls), null);
	assert.equal(await completionGate('w', calls, { chat: false, workspace: true }), null);
	assert.equal(await jobsGate('w', calls), null);
	assert.equal(await checkGate('w', calls), null);
	startAwaitingRun('w');
	assert.equal(endsOnUser('w', calls), false, 'the next reply starts without it');
});

