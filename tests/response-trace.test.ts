import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cacheVerdict, type ModelSpan } from '../src/core/trace.ts';
import { finishTrace, recordSideCall, recordTraceEvent, startTrace } from '../src/services/context/response-trace.ts';

/** Events as the runtime sends them, which the recorder reads only in part. */
const record = (event: Record<string, unknown>) => recordTraceEvent(event as Parameters<typeof recordTraceEvent>[0]);

const usage = (input: number, output: number, cacheRead = 0, cacheWrite = 0) => ({ input, output, cacheRead, cacheWrite, totalTokens: input + output + cacheRead + cacheWrite, cost: { total: 0.01 } });
const at = (ms: number) => new Date(Date.now() + ms).toISOString();
const request = (messages: unknown[], systemPrompt = 'You are Anton.') => ({
	providerId: 'openrouter',
	requestedModel: 'anthropic/claude-sonnet-5.5',
	input: { systemPrompt, messages, tools: [{ name: 'read', description: 'Read a file', parameters: {} }] },
});

test('a trace keeps each call, what it added to the context, its tools and its subagents on one clock', () => {
	const id = 'trace-task';
	const base = { instanceId: id, agentName: 'Coder', session: 'default' };
	startTrace(id);
	const first = [{ role: 'user', content: 'Fix the login bug.' }];
	record({ ...base, type: 'turn_request', turnId: 't1', purpose: 'agent', request: request(first), timestamp: at(0) });
	record({
		...base,
		type: 'turn',
		turnId: 't1',
		purpose: 'agent',
		durationMs: 1200,
		timestamp: at(1200),
		request: { providerId: 'openrouter', requestedModel: 'anthropic/claude-sonnet-5.5' },
		response: { usage: usage(2000, 80, 0, 1800), output: { content: [{ type: 'text', text: 'Looking.' }, { type: 'toolCall', id: 'c1', name: 'read', arguments: { path: 'a.ts' } }] } },
	});
	record({ ...base, type: 'tool_start', toolName: 'read', toolCallId: 'c1', args: { path: 'a.ts' }, timestamp: at(1250) });
	record({ ...base, type: 'tool', toolName: 'read', toolCallId: 'c1', isError: false, durationMs: 40, result: { content: [{ type: 'text', text: 'export const a = 1;' }] }, timestamp: at(1290) });
	record({ ...base, type: 'tool_start', toolName: 'task', toolCallId: 'c2', args: { prompt: 'Find the tests', description: 'Find tests' }, timestamp: at(1300) });
	record({ ...base, type: 'task_start', taskId: 'sub-1', prompt: 'Find the tests', agent: 'explorer', timestamp: at(1310) });
	record({ ...base, taskId: 'sub-1', session: 'x', type: 'turn_request', turnId: 's1', purpose: 'agent', request: request([{ role: 'user', content: 'Find the tests' }], 'Explore.'), timestamp: at(1320) });
	record({ ...base, taskId: 'sub-1', session: 'x', type: 'turn', turnId: 's1', purpose: 'agent', durationMs: 500, timestamp: at(1820), response: { usage: usage(300, 20) } });
	record({ ...base, type: 'task', taskId: 'sub-1', isError: false, durationMs: 600, result: 'tests/login.test.ts', timestamp: at(1910) });
	record({ ...base, type: 'tool', toolName: 'task', toolCallId: 'c2', isError: false, durationMs: 620, result: 'tests/login.test.ts', timestamp: at(1920) });
	const second = [...first, { role: 'assistant', content: [{ type: 'text', text: 'Looking.' }] }, { role: 'toolResult', toolName: 'read', content: [{ type: 'text', text: 'export const a = 1;' }] }];
	record({ ...base, type: 'turn_request', turnId: 't2', purpose: 'agent', request: request(second), timestamp: at(1930) });
	record({ ...base, type: 'turn', turnId: 't2', purpose: 'agent', durationMs: 900, timestamp: at(2830), response: { usage: usage(150, 60, 3800) } });
	// The reviewer and other tasks are not in it.
	record({ ...base, agentName: 'Reviewer', type: 'tool_start', toolName: 'read', toolCallId: 'r1', timestamp: at(2900) });
	record({ ...base, instanceId: 'other', type: 'tool_start', toolName: 'read', toolCallId: 'o1', timestamp: at(2900) });
	const trace = finishTrace(id)!;
	assert.equal(finishTrace(id), null, 'finishing ends the trace');
	assert.equal(trace.model, 'openrouter/anthropic/claude-sonnet-5.5');
	assert.deepEqual(
		trace.spans.map((span) => `${span.kind}:${span.lane}:${span.id}`),
		['model:main:t1', 'tool:main:c1', 'tool:main:c2', 'agent:sub-1:sub-1', 'model:sub-1:s1', 'model:main:t2'],
	);
	const [t1, read, , agent, , t2] = trace.spans as [ModelSpan, Extract<(typeof trace.spans)[number], { kind: 'tool' }>, unknown, Extract<(typeof trace.spans)[number], { kind: 'agent' }>, unknown, ModelSpan];
	assert.equal(t1.start >= 0 && t1.start < 100, true, 'a call starts its duration before it ended');
	assert.deepEqual(t1.added.map((message) => message.text), ['Fix the login bug.']);
	assert.deepEqual(t1.output.toolCalls, [{ id: 'c1', name: 'read' }]);
	assert.equal(Object.values(t1.parts).reduce((a, b) => a + b, 0), 3800, 'the parts add up to what the provider counted');
	assert.deepEqual(
		t2.added.map((message) => `${message.role}:${message.text}`),
		['assistant:Looking.', 'toolResult:export const a = 1;'],
		'the next call added the model’s word and the tool’s result',
	);
	assert.equal(read.output, 'export const a = 1;');
	assert.equal(read.input.includes('a.ts'), true);
	assert.deepEqual([agent.agent, agent.parent, agent.call, agent.description, agent.result], ['explorer', 'main', 'c2', 'Find tests', 'tests/login.test.ts']);
	assert.equal(t1.prompt, t2.prompt);
	assert.equal(trace.prompts[t1.prompt], 'You are Anton.');
	assert.deepEqual(cacheVerdict(t2, t1).tone, 'success');
	assert.equal(cacheVerdict(t1, null).label, 'Written');
});

test('a changed system prompt is named as the cache’s undoing', () => {
	const id = 'trace-miss';
	const base = { instanceId: id, agentName: 'Coder' };
	startTrace(id);
	record({ ...base, type: 'turn_request', turnId: 'a', purpose: 'agent', request: request([{ role: 'user', content: 'hi' }], 'One.') });
	record({ ...base, type: 'turn', turnId: 'a', purpose: 'agent', durationMs: 10, response: { usage: usage(1000, 10, 0, 1000) } });
	record({ ...base, type: 'turn_request', turnId: 'b', purpose: 'agent', request: request([{ role: 'user', content: 'hi' }], 'Two.') });
	record({ ...base, type: 'turn', turnId: 'b', purpose: 'agent', durationMs: 10, response: { usage: usage(1000, 10) } });
	record({ ...base, type: 'tool_start', toolName: 'bash', toolCallId: 'left-open' });
	const [a, b, open] = finishTrace(id)!.spans as [ModelSpan, ModelSpan, { error: string | null }];
	const verdict = cacheVerdict(b, a);
	assert.equal(verdict.label, 'Miss');
	assert.match(verdict.why, /system prompt changed/);
	assert.match(open.error ?? '', /Unfinished/, 'a call the reply never closed ends with it');
});

test('the prompt and tools keep their tokens from call to call, and the messages take what the count grew by', () => {
	const id = 'trace-steady';
	const base = { instanceId: id, agentName: 'Coder', session: 'default' };
	const prompt = 'You are Anton. '.repeat(400);
	startTrace(id);
	const first = [{ role: 'user', content: 'Look.' }];
	record({ ...base, type: 'turn_request', turnId: 'a', purpose: 'agent', request: request(first, prompt) });
	record({ ...base, type: 'turn', turnId: 'a', purpose: 'agent', durationMs: 10, request: request(first, prompt), response: { usage: usage(1200, 10) } });
	// Code tokenizes denser than prose, so a length-only estimate of the next call's messages falls short of the count.
	const second = [...first, { role: 'assistant', content: 'Reading.' }, { role: 'toolResult', toolName: 'read', content: [{ type: 'text', text: 'x'.repeat(4000) }] }];
	record({ ...base, type: 'turn_request', turnId: 'b', purpose: 'agent', request: request(second, prompt) });
	record({ ...base, type: 'turn', turnId: 'b', purpose: 'agent', durationMs: 10, request: request(second, prompt), response: { usage: usage(3000, 10, 1200) } });
	const [a, b] = finishTrace(id)!.spans as [ModelSpan, ModelSpan];
	assert.equal(b.parts.systemPrompt, a.parts.systemPrompt);
	assert.equal(b.parts.tools, a.parts.tools);
	assert.equal(Object.values(b.parts).reduce((x, y) => x + y, 0), 4200, 'still the provider’s count');

	// The task's next reply splits the same prompt and tools as this one did.
	startTrace(id);
	const third = [...second, { role: 'user', content: 'More.' }];
	record({ ...base, type: 'turn_request', turnId: 'c', purpose: 'agent', request: request(third, prompt) });
	record({ ...base, type: 'turn', turnId: 'c', purpose: 'agent', durationMs: 10, request: request(third, prompt), response: { usage: usage(100, 10, 4200) } });
	const [c] = finishTrace(id)!.spans as [ModelSpan];
	assert.equal(c.parts.systemPrompt, a.parts.systemPrompt);
});

test('a call that read back all the previous call sent is a hit, however much was added since', () => {
	const span = (input: number, cacheRead: number) => ({ prompt: 'p', toolset: 't', usage: { input, output: 10, cacheRead, cacheWrite: 0, cost: 0 } });
	const verdict = cacheVerdict(span(7449, 10_427), span(10_430, 0));
	assert.equal(verdict.tone, 'success');
	assert.equal(verdict.label, 'Hit · 58%');
	assert.match(verdict.why, /All but 3 of the 10,430 tokens.*other 7,446 tokens are new since/);
	const partial = cacheVerdict(span(12_000, 5_000), span(10_000, 0));
	assert.equal(partial.tone, 'warning');
	assert.match(partial.why, /Only 5,000 of the 10,000 tokens/);
	assert.equal(cacheVerdict(span(3000, 7000), span(10_000, 0)).tone, 'warning', 'a large share is still partial when the previous call was not all read back');
	assert.equal(cacheVerdict(span(50, 0), span(50, 0)).label, 'Miss', 'a short call that read nothing');
	assert.equal(cacheVerdict(span(100, 100), span(200, 0)).label, 'Partial · 50%', 'half of a short call read back');
	// OpenAI reads in blocks of 128: the tail it left is told apart from what is new.
	const block = cacheVerdict(span(1_500, 1_152), span(1_250, 0));
	assert.equal(block.label, 'Hit · 43%');
	assert.match(block.why, /All but 98 of the 1,250 tokens/);
	assert.match(block.why, /other 1,402 tokens are new since/);
});

test('a reply whose start was not seen has no trace', () => {
	record({ type: 'tool_start', instanceId: 'unseen', toolCallId: 'x', toolName: 'read' });
	assert.equal(finishTrace('unseen'), null);
	startTrace('quiet');
	assert.equal(finishTrace('quiet'), null, 'nor one that did nothing');
});

test('a reply resumed after a restart, which ran no start hook, is traced from its next model call and marked resumed', () => {
	const id = 'resumed-task';
	const base = { instanceId: id, agentName: 'Coder', session: 'default' };
	record({ ...base, type: 'turn_request', turnId: 'r1', purpose: 'agent', request: request([{ role: 'user', content: 'Go on.' }]), timestamp: at(0) });
	record({ ...base, type: 'turn', turnId: 'r1', purpose: 'agent', durationMs: 500, timestamp: at(500), request: { providerId: 'openrouter', requestedModel: 'anthropic/claude-sonnet-5.5' }, response: { usage: usage(100, 10) } });
	const trace = finishTrace(id);
	assert.ok(trace);
	assert.equal(trace.resumed, true);
	assert.equal(trace.spans.length, 1);
	// Never for an incognito chat, the reviewer, a subagent's call or an agent that is not the Coder.
	for (const event of [
		{ ...base, instanceId: 'inco_x' },
		{ ...base, agentName: 'reviewer' },
		{ ...base, taskId: 'sub' },
		{ ...base, agentName: 'Coordinator' },
		{ instanceId: id, session: 'default' },
	]) {
		record({ ...event, type: 'turn_request', turnId: 'r2', purpose: 'agent', request: request([{ role: 'user', content: 'x' }]), timestamp: at(0) });
		assert.equal(finishTrace(event.instanceId), null);
	}
	// A reply that started as usual is not marked.
	startTrace('fresh');
	record({ ...base, instanceId: 'fresh', type: 'turn_request', turnId: 'f1', purpose: 'agent', request: request([{ role: 'user', content: 'Hi' }]), timestamp: at(0) });
	assert.equal(finishTrace('fresh')?.resumed, undefined);
});

test("Auto's routing before the reply and the advisor during it are calls on the reply's trace", () => {
	const id = 'trace-auto';
	const base = { instanceId: id, agentName: 'Coder', session: 'default' };
	const routedAt = Date.now() - 2000;
	recordSideCall(id, { purpose: 'route', model: 'openrouter/~typesafe/jev-latest', startedAt: routedAt, durationMs: 900, usage: { input: 500, output: 0, cost: 0.0001 }, asked: 'Redesign the picker', answer: 'Classed risky.' });
	startTrace(id);
	record({ ...base, type: 'turn_request', turnId: 't1', purpose: 'agent', request: request([{ role: 'user', content: 'Redesign the picker' }]), timestamp: at(0) });
	record({ ...base, type: 'turn', turnId: 't1', purpose: 'agent', durationMs: 1000, timestamp: at(0), request: { providerId: 'openrouter', requestedModel: 'anthropic/claude-sonnet-5.5' }, response: { usage: usage(2000, 50) } });
	recordSideCall(id, { purpose: 'advisor', model: 'openrouter/anthropic/claude-opus-5.5', startedAt: Date.now(), durationMs: 3000, usage: { input: 4000, output: 200, cost: 0.02 }, asked: 'Which approach?', answer: 'PLAN: keep the list.' });
	const trace = finishTrace(id)!;
	assert.equal(trace.startedAt, new Date(routedAt).toISOString(), "the reply's clock starts with the routing that held it up");
	const [routing, call, advisor] = trace.spans as ModelSpan[];
	assert.deepEqual([routing.purpose, routing.start, routing.durationMs, routing.usage?.input, routing.output.text], ['route', 0, 900, 500, 'Classed risky.']);
	assert.ok(call.start >= 1000, 'the conversation starts after the routing');
	assert.deepEqual([advisor.purpose, advisor.added[0].text, advisor.output.text, advisor.usage?.output], ['advisor', 'Which approach?', 'PLAN: keep the list.', 200]);
});
