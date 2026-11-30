import assert from 'node:assert/strict';
import { test } from 'node:test';
import { countReplyCall, finishReply, replyFacts, replyTotal, startReply } from '../src/services/models/response-usage.ts';

const usage = (input: number, output: number, cacheRead = 0) => ({ input, output, cacheRead, cacheWrite: 0, totalTokens: input + output + cacheRead, cost: { total: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } });
const turn = (patch: Record<string, unknown>, used: ReturnType<typeof usage>) => ({ type: 'turn', instanceId: 'task', agentName: 'Coder', session: 'default', response: { usage: used }, ...patch });

test('a reply counts every call it made, its subagents too, apart; the reviewer and other tasks are not in it', () => {
	startReply('task');
	countReplyCall(turn({}, usage(3179, 75, 1000)));
	countReplyCall(turn({ session: 'task:default:browser-1', taskId: 'browser-1' }, usage(954, 29)));
	countReplyCall(turn({ agentName: 'browser', session: 'task:default:browser-1', taskId: 'browser-1' }, usage(1880, 31)));
	countReplyCall(turn({ agentName: 'Reviewer' }, usage(9000, 900)));
	countReplyCall(turn({ instanceId: 'other' }, usage(500, 5)));
	countReplyCall({ type: 'turn_request', instanceId: 'task' });
	countReplyCall(turn({}, usage(4331, 17)));
	const reply = finishReply('task');
	assert.deepEqual(reply?.main, { inputTokens: 8510, outputTokens: 92, cost: 0, cachedTokens: 1000, calls: 2 });
	assert.deepEqual(reply?.subagents, { inputTokens: 2834, outputTokens: 60, cost: 0, cachedTokens: 0, calls: 2 });
	assert.deepEqual(replyTotal(reply!), { inputTokens: 11_344, outputTokens: 152, cost: 0, cachedTokens: 1000 });
	assert.equal(finishReply('task'), null, 'finishing ends the count');
});

test('a reply whose start was not seen, as after a restart, has no count of its own', () => {
	countReplyCall(turn({ instanceId: 'resumed' }, usage(100, 1)));
	assert.equal(finishReply('resumed'), null);
	startReply('quiet');
	assert.equal(finishReply('quiet'), null, 'nor one that made no calls');
});

test('a reply is on the plan only when every call ran on it; a subagent on a paid model makes it charged', () => {
	const planned = { request: { providerId: 'openai' } };
	startReply('plan');
	countReplyCall(turn({ instanceId: 'plan', ...planned }, usage(100, 1)));
	countReplyCall(turn({ instanceId: 'plan', taskId: 'sub', ...planned }, usage(100, 1)));
	assert.equal(finishReply('plan')?.billing, 'plan');
	startReply('mixed');
	countReplyCall(turn({ instanceId: 'mixed', ...planned }, usage(100, 1)));
	countReplyCall(turn({ instanceId: 'mixed', taskId: 'sub', request: { providerId: 'openrouter' } }, usage(100, 1)));
	assert.equal(finishReply('mixed')?.billing, 'api');
});

test('a reply keeps the largest context one of its agent’s calls held, and where its conversation was compacted', () => {
	const request = { providerId: 'opencode-go', requestedModel: 'deepseek-v4-pro' };
	startReply('long');
	countReplyCall(turn({ instanceId: 'long', purpose: 'agent', request }, usage(356_000, 900)));
	countReplyCall(turn({ instanceId: 'long', purpose: 'agent', request }, usage(1200, 700, 357_000)));
	countReplyCall(turn({ instanceId: 'long', purpose: 'agent', request }, usage(800, 400, 358_500)));
	// A subagent's own conversation and compaction's summaries are billed, but are not the window.
	countReplyCall(turn({ instanceId: 'long', taskId: 'browser-1', session: 'long:default:browser-1', request }, usage(500_000, 10)));
	countReplyCall({ type: 'compaction_start', instanceId: 'long', agentName: 'Coder', session: 'default', estimatedTokens: 362_000 });
	countReplyCall(turn({ instanceId: 'long', purpose: 'compaction', request }, usage(400_000, 3000)));
	countReplyCall({ type: 'compaction', instanceId: 'long', agentName: 'Coder', session: 'default' });
	countReplyCall({ type: 'compaction', instanceId: 'long', taskId: 'browser-1', session: 'long:default:browser-1' });
	countReplyCall({ type: 'compaction', instanceId: 'long', agentName: 'Coder', session: 'default', isError: true });
	countReplyCall(turn({ instanceId: 'long', purpose: 'agent', request }, usage(14_000, 600)));
	const reply = finishReply('long')!;
	assert.equal(reply.peak, 359_700);
	assert.equal(reply.model, 'opencode-go/deepseek-v4-pro');
	assert.deepEqual(
		reply.compactions.map(({ before, after }) => ({ before, after })),
		[{ before: 362_000, after: 14_600 }],
		'only the agent’s own compactions that worked, with the size the next call held',
	);
	assert.equal(reply.main.calls, 5);
	assert.equal(replyTotal(reply).inputTokens, 356_000 + 358_200 + 359_300 + 500_000 + 400_000 + 14_000);
	const models = [{ id: 'opencode-go/deepseek-v4-pro', contextLength: 1_000_000 }] as unknown as Parameters<typeof replyFacts>[1];
	const facts = replyFacts(reply, models);
	assert.deepEqual(facts.context, { peak: 359_700, window: 1_000_000 });
	assert.equal(facts.compactions.length, 1);
	assert.equal(facts.estimated, false);
	assert.deepEqual(replyFacts(reply, []).context, { peak: 359_700, window: 0 }, 'a model not listed has no window to show');
});

test('a call that holds an ACP turn’s total counts as the context it named, and is billed whole', async () => {
	const { noteCallContext } = await import('../src/core/call-context.ts');
	const request = { providerId: 'antigravity', requestedModel: 'gemini-4-neon' };
	startReply('acp');
	countReplyCall(turn({ instanceId: 'acp', purpose: 'agent', request }, usage(150_000, 900)));
	noteCallContext('acp-turn-end', 180_000);
	countReplyCall({ ...turn({ instanceId: 'acp', purpose: 'agent', request }, usage(100_000, 4000, 2_500_000)), response: { responseId: 'acp-turn-end', usage: usage(100_000, 4000, 2_500_000) } });
	const reply = finishReply('acp')!;
	assert.equal(reply.peak, 180_000);
	assert.equal(reply.last, 180_000);
	assert.equal(replyTotal(reply).inputTokens, 150_000 + 2_600_000);

	// A bill with no context measured leaves the peak alone, and is still counted and names the model.
	startReply('acp-unmeasured');
	noteCallContext('acp-unmeasured-end', 0);
	countReplyCall({ ...turn({ instanceId: 'acp-unmeasured', purpose: 'agent', request }, usage(2_600_000, 4000)), response: { responseId: 'acp-unmeasured-end', usage: usage(2_600_000, 4000) } });
	const unmeasured = finishReply('acp-unmeasured')!;
	assert.equal(unmeasured.peak, 0);
	assert.equal(unmeasured.model, 'antigravity/gemini-4-neon');
	assert.equal(unmeasured.main.inputTokens, 2_600_000);
});

test('a compaction that ends the reply has no size after it, and one with no size given takes the last call’s', () => {
	startReply('end');
	countReplyCall(turn({ instanceId: 'end', purpose: 'agent' }, usage(250_000, 500)));
	countReplyCall({ type: 'compaction', instanceId: 'end', agentName: 'Coder', session: 'default' });
	assert.deepEqual(
		finishReply('end')!.compactions.map(({ before, after }) => ({ before, after })),
		[{ before: 250_500, after: null }],
	);
});

test('Cursor’s calls are counted from their text, and the reply says so', () => {
	startReply('cursor');
	countReplyCall(turn({ instanceId: 'cursor', request: { providerId: 'cursor', requestedModel: 'grok-4.7' } }, usage(66_000, 500)));
	assert.equal(finishReply('cursor')!.estimated, true);
});

test('a reply counts the tool calls each model made, by tool, its subagents’ under their own model', () => {
	const calls = (...names: string[]) => ({ output: { content: [{ type: 'text', text: 'ok' }, ...names.map((name, index) => ({ type: 'toolCall', id: `c${index}`, name, arguments: {} }))] } });
	const gpt = { request: { providerId: 'openai', requestedModel: 'gpt-6.1-terra[872k]' } };
	startReply('mix');
	countReplyCall({ ...turn({ instanceId: 'mix', ...gpt }, usage(10, 1)), response: { usage: usage(10, 1), ...calls('apply_patch', 'bash', 'apply_patch') } });
	countReplyCall({ ...turn({ instanceId: 'mix', ...gpt }, usage(10, 1)), response: { usage: usage(10, 1), ...calls('bash') } });
	countReplyCall({ ...turn({ instanceId: 'mix', taskId: 'sub', request: { providerId: 'openrouter', requestedModel: 'anthropic/claude-haiku-5.5#via=anthropic' } }, usage(10, 1)), response: { usage: usage(10, 1), ...calls('read', 'read') } });
	countReplyCall({ ...turn({ instanceId: 'mix', ...gpt }, usage(10, 1)), response: { usage: usage(10, 1), ...calls() } });
	const reply = finishReply('mix')!;
	assert.deepEqual(replyFacts(reply, []).tools, { 'openai/gpt-6.1-terra[872k]': { apply_patch: 2, bash: 2 }, 'openrouter/anthropic/claude-haiku-5.5': { read: 2 } });
});
