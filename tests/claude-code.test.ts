import assert from 'node:assert/strict';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { after, beforeEach, test } from 'node:test';
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import type { Message } from '@earendil-works/pi-ai';
import type { AgentRuntime, AgentRuntimeStatus, ModelInfo, RuntimeContent, RuntimeConversationOptions, RuntimeEvent, RuntimeToolOutput, SubscriptionModel } from '../src/core/ports.ts';

const dir = mkdtempSync(path.join(os.tmpdir(), 'anton-claude-code-'));
process.env.ANTON_DATA_DIR = dir;

const { childEnv, isExtraUsageNotice, mcpToolDefinitions, READ_ONLY_TOOLS, startSignIn, statusFrom, toModels, toRuntimeEvents, toWindows, windowOf } = await import('../src/providers/claude-code/runtime.ts');
const { claudeCodeProvider, closeClaudeCodeConversations, continuation, fingerprint, IDLE_MS, runtimeProvider, sweepIdle, transcript } = await import('../src/flue/claude-code-models.ts');
const { setProviders } = await import('../src/providers/index.ts');
const subscriptions = await import('../src/services/models/subscriptions.ts');
const { listModels } = await import('../src/services/models/models.ts');
const { createModels } = await import('@earendil-works/pi-ai');

after(() => {
	closeClaudeCodeConversations();
	subscriptions.resetSubscriptionsForTests();
	rmSync(dir, { recursive: true, force: true });
});

/** A queue the fake Claude Code's events are read from. */
function queue<T>() {
	const items: T[] = [];
	let waiting: ((result: IteratorResult<T>) => void) | null = null;
	let closed = false;
	return {
		push(...more: T[]) {
			for (const item of more) {
				if (waiting) {
					const wake = waiting;
					waiting = null;
					wake({ value: item, done: false });
				} else items.push(item);
			}
		},
		close() {
			closed = true;
			waiting?.({ value: undefined, done: true });
		},
		[Symbol.asyncIterator]: () => ({
			next: (): Promise<IteratorResult<T>> =>
				items.length ? Promise.resolve({ value: items.shift()!, done: false }) : closed ? Promise.resolve({ value: undefined, done: true }) : new Promise((resolve) => (waiting = resolve)),
		}),
	};
}

type FakeConversation = {
	options: RuntimeConversationOptions;
	sent: RuntimeContent[][];
	events: ReturnType<typeof queue<RuntimeEvent>>;
	closed: boolean;
	toolUpdates: RuntimeConversationOptions['tools'][];
	/** What Claude Code does after a tool_use block: call the tool on Anton's MCP server. */
	callTool(id: string, name: string): Promise<RuntimeToolOutput>;
};

/** Claude Code as Anton's bridge sees it, with each conversation it opens kept for the test to drive. */
function fakeRuntime(status: Partial<AgentRuntimeStatus> = {}, models: SubscriptionModel[] = [], liveTools = true) {
	const opened: FakeConversation[] = [];
	const calls = { status: 0, list: 0 };
	const runtime: AgentRuntime = {
		id: 'claude',
		name: 'Claude',
		gateway: 'claude-code',
		signInCommand: 'CLAUDE_CONFIG_DIR=/data/claude-code /opt/claude auth login',
		status: async () => {
			calls.status += 1;
			return { signedIn: true, email: 'ada@example.com', plan: 'max', version: '2.5.0', problem: null, ...status };
		},
		listModels: async () => {
			calls.list += 1;
			return models;
		},
		open(options) {
			const events = queue<RuntimeEvent>();
			const conversation: FakeConversation = {
				options,
				sent: [],
				events,
				closed: false,
				toolUpdates: [],
				callTool: (id, name) => options.callTool(id, name),
			};
			opened.push(conversation);
			return {
				send: (content) => conversation.sent.push(content),
				events,
				close: () => {
					conversation.closed = true;
					events.close();
				},
				...(liveTools
					? {
							setTools: (tools: RuntimeConversationOptions['tools']) => {
								conversation.toolUpdates.push(tools);
								conversation.options.tools = tools;
							},
						}
					: {}),
			};
		},
	};
	return { runtime, opened, calls };
}

const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
const say = (text: string, id = 'msg_1'): RuntimeEvent[] => [
	{ type: 'message_start', id, usage: { ...usage, input: 1000, cacheRead: 4000 } },
	{ type: 'block_start', index: 0, block: { type: 'text' } },
	{ type: 'block_delta', index: 0, text },
	{ type: 'block_stop', index: 0 },
	{ type: 'message_delta', stopReason: 'end_turn', usage: { output: 20 } },
	{ type: 'message_stop' },
];
const callTools = (...calls: Array<[id: string, name: string, args: object]>): RuntimeEvent[] => [
	{ type: 'message_start', id: 'msg_t', usage: { ...usage, input: 10 } },
	...calls.flatMap(([id, name, args], index): RuntimeEvent[] => [
		{ type: 'block_start', index, block: { type: 'tool_use', id, name } },
		{ type: 'block_delta', index, json: JSON.stringify(args).slice(0, 5) },
		{ type: 'block_delta', index, json: JSON.stringify(args).slice(5) },
		{ type: 'block_stop', index },
	]),
	{ type: 'message_delta', stopReason: 'tool_use', usage: { output: 5 } },
	{ type: 'message_stop' },
];

const opus: ModelInfo = {
	id: 'claude-code/claude-opus-5',
	name: 'Claude Opus 5',
	vendor: 'Anthropic',
	description: '',
	createdAt: 0,
	contextLength: 200_000,
	maxOutput: 128_000,
	price: { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
	vision: true,
	reasoning: ['off', 'low', 'medium', 'high', 'max'],
	defaultReasoning: 'high',
	subscription: 'Claude',
};

function bridge(runtime: AgentRuntime | undefined, hooks: Parameters<typeof claudeCodeProvider>[2] = {}) {
	const models = createModels();
	models.setProvider(claudeCodeProvider(() => [opus, { ...opus, id: 'openrouter/anthropic/claude-opus-5' }], () => runtime, hooks));
	const model = models.getModel('claude-code', 'claude-opus-5');
	assert.ok(model, 'the plan model resolves under claude-code/');
	return { models, model };
}

const user = (text: string): Message => ({ role: 'user', content: text, timestamp: 0 });
const toolResult = (id: string, name: string, text: string): Message => ({ role: 'toolResult', toolCallId: id, toolName: name, content: [{ type: 'text', text }], isError: false, timestamp: 0 });
const readTool = { name: 'read', description: 'Reads a file.', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } } as never;

beforeEach(() => closeClaudeCodeConversations());

test('a plain answer streams through, with the model, effort, instructions and tools Claude Code is opened with', async () => {
	const fake = fakeRuntime();
	const { models, model } = bridge(fake.runtime);
	const reply = models.streamSimple(model, { systemPrompt: 'Be Anton.', messages: [user('Say ready.')], tools: [readTool] }, { sessionId: 's1', reasoning: 'minimal' });
	await new Promise((resolve) => setImmediate(resolve));
	const [conversation] = fake.opened;
	assert.equal(conversation.options.model, 'claude-opus-5');
	assert.equal(conversation.options.instructions, 'Be Anton.');
	assert.equal(conversation.options.effort, 'low', 'minimal has no counterpart and runs at low');
	assert.deepEqual(
		conversation.options.tools.map((tool) => [tool.name, tool.inputSchema.required]),
		[['read', ['path']]],
	);
	assert.deepEqual(conversation.sent, [[{ type: 'text', text: 'Say ready.' }]]);
	conversation.events.push(...say('Ready.'));
	const deltas: string[] = [];
	for await (const event of reply) if (event.type === 'text_delta') deltas.push(event.delta);
	const message = await reply.result();
	assert.equal(message.stopReason, 'stop', message.errorMessage);
	assert.deepEqual(deltas, ['Ready.']);
	assert.deepEqual(message.content, [{ type: 'text', text: 'Ready.' }]);
	assert.deepEqual([message.usage.input, message.usage.cacheRead, message.usage.output, message.usage.totalTokens], [1000, 4000, 20, 5020]);
	assert.ok(message.usage.cost.total > 0, 'calls are priced at API rates; the plan decides whether that counts');
});

test('tool calls end the step; the next step hands Claude Code their results and the same conversation streams on', async () => {
	const fake = fakeRuntime();
	const { models, model } = bridge(fake.runtime);
	const context = { systemPrompt: 'Be Anton.', messages: [user('Read both files.')], tools: [readTool] };
	const first = models.streamSimple(model, context, { sessionId: 's2', reasoning: 'high' });
	await new Promise((resolve) => setImmediate(resolve));
	const [conversation] = fake.opened;
	conversation.events.push(
		...callTools(['tu_a', 'read', { path: 'a.ts' }], ['tu_b', 'read', { path: 'b.ts' }]),
		...say('Both read.', 'msg_2'),
		{ type: 'turn_end' },
		...say('Hello again.', 'msg_3'),
	);
	const step1 = await first.result();
	assert.equal(step1.stopReason, 'toolUse', step1.errorMessage);
	assert.deepEqual(
		step1.content.map((block) => (block.type === 'toolCall' ? [block.id, block.name, block.arguments] : block.type)),
		[
			['tu_a', 'read', { path: 'a.ts' }],
			['tu_b', 'read', { path: 'b.ts' }],
		],
	);

	// Claude Code calls one tool before the next step and waits on it; the other it asks for after the result is in.
	const a = conversation.callTool('tu_a', 'read');
	const messages = [...context.messages, step1, toolResult('tu_a', 'read', 'A'), toolResult('tu_b', 'read', 'B')];
	const step2 = await models.completeSimple(model, { ...context, messages }, { sessionId: 's2', reasoning: 'high' });
	assert.equal(step2.stopReason, 'stop', step2.errorMessage);
	assert.deepEqual(await a, { content: [{ type: 'text', text: 'A' }], isError: false });
	assert.deepEqual(await conversation.callTool('tu_b', 'read'), { content: [{ type: 'text', text: 'B' }], isError: false });
	assert.equal(conversation.sent.length, 1, 'results go to the MCP calls, not as a message');

	// The user's next message goes to the same conversation; the last turn's end is skipped over.
	const step3 = await models.completeSimple(model, { ...context, messages: [...messages, step2, user('Hi.')] }, { sessionId: 's2', reasoning: 'high' });
	assert.equal(step3.stopReason, 'stop', step3.errorMessage);
	assert.deepEqual(step3.content, [{ type: 'text', text: 'Hello again.' }]);
	assert.equal(fake.opened.length, 1);
	assert.deepEqual(conversation.sent[1], [{ type: 'text', text: 'Hi.' }]);
});

test('a runtime that reports usage only at turn end leaves unmeasured steps at zero instead of estimating them', async () => {
	const zeroToolCall = (): RuntimeEvent[] => [
		{ type: 'message_start', id: 'msg_z', usage: { ...usage } },
		{ type: 'block_start', index: 0, block: { type: 'tool_use', id: 'tu_z', name: 'read' } },
		{ type: 'block_delta', index: 0, json: '{"path":"a.ts"}' },
		{ type: 'block_stop', index: 0 },
		{ type: 'message_delta', stopReason: 'tool_use', usage: {} },
		{ type: 'message_stop' },
	];
	const providerFor = (turnUsage?: boolean) => {
		const fake = fakeRuntime();
		const models = createModels();
		models.setProvider(
			runtimeProvider({ gateway: 'test-agent', name: 'Test', program: 'Test CLI', plan: 'Test', turnUsage }, () => [{ ...opus, id: 'test-agent/test-model' }], () => fake.runtime),
		);
		return { fake, models, model: models.getModel('test-agent', 'test-model')! };
	};
	const context = { systemPrompt: 'Be Anton.', messages: [user('Read a.ts.')], tools: [readTool] };

	// Without the flag the bridge estimates the whole context as fresh input, as it does for Cursor.
	const estimated = providerFor();
	const estep = estimated.models.completeSimple(estimated.model, context, { sessionId: 'est' });
	await new Promise((resolve) => setImmediate(resolve));
	estimated.fake.opened[0].events.push(...zeroToolCall());
	const estimateStep = await estep;
	assert.ok(estimateStep.usage.input > 0, 'the estimate fills an unmeasured step');

	// With it the step stays zero; the turn's real usage lands on the step that ends the turn.
	const measured = providerFor(true);
	const mstep = measured.models.completeSimple(measured.model, context, { sessionId: 'meas' });
	await new Promise((resolve) => setImmediate(resolve));
	measured.fake.opened[0].events.push(...zeroToolCall());
	const measuredStep = await mstep;
	assert.equal(measuredStep.stopReason, 'toolUse', measuredStep.errorMessage);
	assert.equal(measuredStep.usage.input, 0);
	assert.equal(measuredStep.usage.output, 0);
});

test('an agent that keeps its own context gives Flue no window, and a step holding a turn total names its real context', async () => {
	const { callContext } = await import('../src/core/call-context.ts');
	const fake = fakeRuntime();
	const models = createModels();
	models.setProvider(
		runtimeProvider({ gateway: 'keeper', name: 'Keeper', program: 'Keeper CLI', plan: 'Keeper', turnUsage: true, keepsContext: true }, () => [{ ...opus, id: 'keeper/model', contextLength: 1_000_000 }], () => fake.runtime),
	);
	const model = models.getModel('keeper', 'model')!;
	// Flue reads a step's input over the window as a silent overflow and compacts, which an agent like this never wants.
	assert.equal(model.contextWindow, 0);
	const step = models.completeSimple(model, { messages: [user('Hi.')] }, { sessionId: 'keep' });
	await new Promise((resolve) => setImmediate(resolve));
	fake.opened[0].events.push(
		{ type: 'message_start', id: 'keep-1', usage: { ...usage } },
		{ type: 'block_start', index: 0, block: { type: 'text' } },
		{ type: 'block_delta', index: 0, text: 'Done.' },
		{ type: 'block_stop', index: 0 },
		{ type: 'message_delta', stopReason: 'end_turn', usage: { input: 100_000, output: 4000, cacheRead: 2_500_000, cacheWrite: 0 } },
		{ type: 'message_stop', context: 180_000 },
		{ type: 'turn_end' },
	);
	const done = await step;
	assert.equal(done.usage.totalTokens, 2_604_000, 'the plan still counts the whole turn');
	assert.equal(callContext(done.responseId), 180_000);
});

test('a context that does not extend the last one starts a new conversation with the conversation so far', async () => {
	const fake = fakeRuntime();
	const { models, model } = bridge(fake.runtime);
	const first = models.completeSimple(model, { messages: [user('One.')] }, { sessionId: 's3' });
	await new Promise((resolve) => setImmediate(resolve));
	fake.opened[0].events.push(...say('First.'));
	const step1 = await first;
	assert.equal(fake.opened[0].options.effort, 'off', 'no reasoning level means thinking off');

	// Flue compacted, so the history it sends is not what this conversation saw.
	const second = models.completeSimple(model, { messages: [user('Summary of earlier work.'), step1, user('Two.')] }, { sessionId: 's3', reasoning: 'max' });
	await new Promise((resolve) => setImmediate(resolve));
	assert.equal(fake.opened.length, 2);
	assert.ok(fake.opened[0].closed, 'the old conversation is closed');
	const [intro, latest] = fake.opened[1].sent[0];
	assert.ok(intro.type === 'text' && intro.text.includes('<conversation_so_far>') && intro.text.includes('[assistant]\nFirst.'));
	assert.deepEqual(latest, { type: 'text', text: 'Two.' });
	assert.equal(fake.opened[1].options.effort, 'max');
	fake.opened[1].events.push(...say('Second.'));
	assert.equal((await second).stopReason, 'stop');
});

test('a changed tool list is swapped into the open conversation instead of respawning', async () => {
	const fake = fakeRuntime();
	const { models, model } = bridge(fake.runtime);
	const context = { systemPrompt: 'Be Anton.', messages: [user('Read.')], tools: [readTool] };
	const first = models.completeSimple(model, context, { sessionId: 't1' });
	await new Promise((resolve) => setImmediate(resolve));
	fake.opened[0].events.push(...say('Done.'));
	const step1 = await first;
	assert.equal(step1.stopReason, 'stop');

	// An MCP server came online between replies: same history plus a user message, new tools.
	const writeTool = { name: 'write', description: 'Writes a file.', parameters: { type: 'object', properties: { path: { type: 'string' } } } } as never;
	const second = models.completeSimple(
		model,
		{ ...context, tools: [readTool, writeTool], messages: [...context.messages, step1, user('Now write.')] },
		{ sessionId: 't1' },
	);
	await new Promise((resolve) => setImmediate(resolve));
	assert.equal(fake.opened.length, 1, 'no new conversation for a tool-only change');
	assert.deepEqual(
		fake.opened[0].toolUpdates.map((tools) => tools.map((tool) => tool.name)),
		[['read', 'write']],
	);
	fake.opened[0].events.push(...say('Written.'));
	const step2 = await second;
	assert.equal(step2.stopReason, 'stop', step2.errorMessage);
	assert.deepEqual(step2.content, [{ type: 'text', text: 'Written.' }]);
});

test('a changed tool list still respawns a runtime that cannot swap tools live', async () => {
	const fake = fakeRuntime({}, [], false);
	const { models, model } = bridge(fake.runtime);
	const context = { messages: [user('One.')], tools: [readTool] };
	const first = models.completeSimple(model, context, { sessionId: 't2' });
	await new Promise((resolve) => setImmediate(resolve));
	fake.opened[0].events.push(...say('First.'));
	const step1 = await first;

	const writeTool = { name: 'write', description: 'Writes a file.', parameters: { type: 'object', properties: {} } } as never;
	const second = models.completeSimple(
		model,
		{ ...context, tools: [readTool, writeTool], messages: [...context.messages, step1, user('Two.')] },
		{ sessionId: 't2' },
	);
	await new Promise((resolve) => setImmediate(resolve));
	assert.equal(fake.opened.length, 2, 'no setTools means a fresh session');
	fake.opened[1].events.push(...say('Second.'));
	assert.equal((await second).stopReason, 'stop');
});

test('a plan limit, an extra-usage notice, an early turn end and an abort are each reported and close the conversation', async () => {
	const fake = fakeRuntime();
	const noted = { limit: 0, extra: 0 };
	const { models, model } = bridge(fake.runtime, { onLimit: () => noted.limit++, onExtraUsage: () => noted.extra++ });

	const limited = models.completeSimple(model, { messages: [user('One.')] }, { sessionId: 's4' });
	await new Promise((resolve) => setImmediate(resolve));
	fake.opened[0].events.push({ type: 'extra_usage' }, { type: 'error', message: "You've hit your limit · resets 5pm", limit: true });
	const failed = await limited;
	assert.equal(failed.stopReason, 'error');
	assert.equal(failed.errorMessage, "Claude plan limit reached: You've hit your limit · resets 5pm");
	assert.deepEqual(noted, { limit: 1, extra: 1 });
	assert.ok(fake.opened[0].closed);

	const early = models.completeSimple(model, { messages: [user('Two.')] }, { sessionId: 's5' });
	await new Promise((resolve) => setImmediate(resolve));
	fake.opened[1].events.push({ type: 'turn_end' });
	assert.match((await early).errorMessage ?? '', /ended the turn without answering/);

	const controller = new AbortController();
	const aborted = models.completeSimple(model, { messages: [user('Three.')] }, { sessionId: 's6', signal: controller.signal });
	await new Promise((resolve) => setImmediate(resolve));
	controller.abort();
	assert.equal((await aborted).stopReason, 'aborted');
	assert.ok(fake.opened[2].closed);

	const missing = bridge(undefined);
	assert.match((await missing.models.completeSimple(missing.model, { messages: [user('Hi.')] })).errorMessage ?? '', /not set up/);
});

test('only so many conversations stay open; the longest idle closes first', async () => {
	const fake = fakeRuntime();
	const { models, model } = bridge(fake.runtime, { maxOpen: 2 });
	for (const session of ['m1', 'm2', 'm3']) {
		const reply = models.completeSimple(model, { messages: [user(session)] }, { sessionId: session });
		await new Promise((resolve) => setImmediate(resolve));
		fake.opened.at(-1)!.events.push(...say('ok'));
		await reply;
	}
	assert.deepEqual(
		fake.opened.map((conversation) => conversation.closed),
		[true, false, false],
	);
});

test('a conversation stays open while it waits on tools, and only waits out the idle limit otherwise', async () => {
	const fake = fakeRuntime();
	const { models, model } = bridge(fake.runtime, { maxOpen: 2 });
	// w1 asks for a tool, a subagent say, and waits on it; w2 answers and sits idle.
	const waiting = models.completeSimple(model, { messages: [user('w1')], tools: [readTool] }, { sessionId: 'w1' });
	await new Promise((resolve) => setImmediate(resolve));
	fake.opened[0].events.push(...callTools(['tu_w', 'read', { path: 'a.ts' }]));
	assert.equal((await waiting).stopReason, 'toolUse');
	const idle = models.completeSimple(model, { messages: [user('w2')] }, { sessionId: 'w2' });
	await new Promise((resolve) => setImmediate(resolve));
	fake.opened[1].events.push(...say('ok'));
	await idle;

	sweepIdle(Date.now() + 10 * 60_000 + 1);
	assert.deepEqual(fake.opened.map((conversation) => conversation.closed), [false, false], 'ten idle minutes are well inside the cache’s hour');
	sweepIdle(Date.now() + IDLE_MS + 1);
	assert.deepEqual(fake.opened.map((conversation) => conversation.closed), [false, true], 'past the limit the idle one closes; the one waiting on its tool stays');

	// A third conversation makes room only from idle ones, never from one waiting on a tool.
	const third = models.completeSimple(model, { messages: [user('w3')] }, { sessionId: 'w3' });
	await new Promise((resolve) => setImmediate(resolve));
	fake.opened[2].events.push(...say('ok'));
	await third;
	assert.equal(fake.opened[0].closed, false);
});

test('the bridge recognises the messages it saw, and tells results and new messages from a changed history', () => {
	const assistant = { role: 'assistant', content: [{ type: 'text', text: 'Hi' }, { type: 'toolCall', id: 'tu_1', name: 'read', arguments: {} }], responseId: 'x' } as unknown as Message;
	assert.equal(fingerprint(assistant), fingerprint({ ...assistant, responseId: 'y' } as Message));
	assert.equal(fingerprint(assistant), fingerprint(assistant), 'repeated calls on the same message reuse its cached fingerprint');
	const withImage = { role: 'user', content: [{ type: 'text', text: 'Look' }, { type: 'image', data: 'AAAA', mimeType: 'image/png' }], timestamp: 1 } as unknown as Message;
	assert.equal(fingerprint(withImage), fingerprint(withImage));
	assert.equal(fingerprint(withImage), fingerprint(structuredClone(withImage)));
	assert.match(fingerprint(assistant), /^a:x:.+,t:tu_1$/);
	assert.equal(fingerprint(toolResult('tu_1', 'read', 'A')), 'r:tu_1');

	assert.deepEqual(continuation([toolResult('tu_1', 'read', 'A')], new Set(['tu_1']))?.user, []);
	assert.equal(continuation([toolResult('tu_1', 'read', 'A')], new Set(['tu_1', 'tu_2'])), null, 'every awaited result must be there');
	assert.equal(continuation([toolResult('tu_9', 'read', 'A')], new Set()), null);
	assert.deepEqual(continuation([user('Next.')], new Set())?.user, [{ type: 'text', text: 'Next.' }]);
	assert.equal(continuation([assistant], new Set()), null);

	assert.deepEqual(transcript([user('Only.')]), [{ type: 'text', text: 'Only.' }]);
	const midTurn = transcript([user('Go.'), assistant, toolResult('tu_1', 'read', 'A')]);
	assert.deepEqual(midTurn[1], { type: 'text', text: 'Go.' }, 'the latest message goes whole, on its own');
	assert.ok(midTurn[2].type === 'text' && midTurn[2].text.includes('[called read {}]') && midTurn[2].text.includes('[result of read]\nA'));
	assert.deepEqual(midTurn.at(-1), { type: 'text', text: 'Carry on from the last tool result.' });
});

test('chunked tool-call arguments stream raw deltas immediately and finalize parsed arguments at block stop or message stop', async () => {
	const fake = fakeRuntime();
	const { models, model } = bridge(fake.runtime);
	const payload = JSON.stringify({ path: 'src/big.ts', content: 'x'.repeat(2000) });
	const chunks: RuntimeEvent[] = [];
	for (let i = 0; i < payload.length; i += 7) chunks.push({ type: 'block_delta', index: 0, json: payload.slice(i, i + 7) });

	const reply = models.streamSimple(model, { messages: [user('Write big.')], tools: [readTool] }, { sessionId: 's-chunked' });
	await new Promise((resolve) => setImmediate(resolve));
	fake.opened[0].events.push(
		{ type: 'message_start', id: 'msg_chunk', usage: { ...usage, input: 10 } },
		{ type: 'block_start', index: 0, block: { type: 'tool_use', id: 'tu_chunk', name: 'write' } },
		...chunks,
		{ type: 'block_stop', index: 0 },
		{ type: 'message_delta', stopReason: 'tool_use', usage: { output: 5 } },
		{ type: 'message_stop' },
	);
	let streamed = '';
	let endedArgs: unknown;
	for await (const ev of reply) {
		if (ev.type === 'toolcall_delta') streamed += ev.delta;
		if (ev.type === 'toolcall_end') endedArgs = ev.toolCall.arguments;
	}
	const final = await reply.result();
	assert.equal(streamed, payload);
	assert.deepEqual(endedArgs, { path: 'src/big.ts', content: 'x'.repeat(2000) });
	assert.equal(final.stopReason, 'toolUse');
	assert.deepEqual(final.content[0], { type: 'toolCall', id: 'tu_chunk', name: 'write', arguments: { path: 'src/big.ts', content: 'x'.repeat(2000) } });

	// Unstopped tool block still parses at message_stop.
	const unstopped = models.streamSimple(model, { messages: [user('Another.')], tools: [readTool] }, { sessionId: 's-unstopped' });
	await new Promise((resolve) => setImmediate(resolve));
	fake.opened[1].events.push(
		{ type: 'message_start', id: 'msg_unstop', usage: { ...usage, input: 10 } },
		{ type: 'block_start', index: 0, block: { type: 'tool_use', id: 'tu_unstop', name: 'read' } },
		{ type: 'block_delta', index: 0, json: '{"path":"unstopped.ts"}' },
		{ type: 'message_delta', stopReason: 'tool_use', usage: { output: 5 } },
		{ type: 'message_stop' },
	);
	const unstopResult = await unstopped.result();
	assert.deepEqual(unstopResult.content[0], { type: 'toolCall', id: 'tu_unstop', name: 'read', arguments: { path: 'unstopped.ts' } });
});

test('a replay to a new session fits its budget, dropping old tool output first and never the latest message', () => {
	const big = 'x'.repeat(20_000);
	const call = (id: string, name = 'read', args: object = { path: `f-${id}` }) =>
		({ role: 'assistant', content: [{ type: 'toolCall', id, name, arguments: args }] }) as unknown as Message;
	const history: Message[] = [user('Build the to-do feature.')];
	for (let i = 0; i < 100; i++) history.push(call(`a${i}`), toolResult(`a${i}`, 'read', big));
	history.push(call('todo', 'update_todos', { todos: [{ content: 'Step one', status: 'in_progress' }] }), toolResult('todo', 'update_todos', 'Todo list saved.'));
	const latest = `Fix these review comments: ${'c'.repeat(30_000)}`;
	history.push(user(latest));
	for (let i = 0; i < 50; i++) history.push(call(`b${i}`, 'edit', { path: `g-${i}`, text: big }), toolResult(`b${i}`, 'edit', big));

	const notes: Array<{ full: number; sent: number; omitted: number }> = [];
	const parts = transcript(history, 100_000, (replay) => notes.push(replay));
	const text = (part: (typeof parts)[number]) => (part.type === 'text' ? part.text : '');
	const sent = parts.reduce((sum, part) => sum + text(part).length, 0);
	assert.ok(sent < 100_000 + latest.length + 2_000, `sent ${sent}`);
	assert.ok(parts.some((part) => text(part) === latest), 'the latest message is whole');
	assert.equal(text(parts.at(-1)!), 'Carry on from the last tool result.');
	const past = text(parts[0]);
	assert.ok(past.includes('[user]\nBuild the to-do feature.'), 'the earlier request survives');
	assert.ok(past.includes('"Step one"'), 'the todo list write is kept whole');
	assert.match(past, /\[result of read\] 20,000 characters, left out/);
	const work = text(parts.find((part) => text(part).startsWith('<work_since_that_message>'))!);
	assert.ok(work.endsWith(`[result of edit]\n${big}\n</work_since_that_message>`), 'the newest result is whole');
	assert.equal(notes.length, 1);
	assert.ok(notes[0].full > 2_000_000 && notes[0].sent <= 100_000);

	const small = transcript([user('Go.'), call('s1'), toolResult('s1', 'read', 'A'), user('Next.')], 100_000, (replay) => notes.push(replay));
	assert.deepEqual(small.at(-1), { type: 'text', text: 'Next.' });
	assert.equal(notes.length, 1, 'nothing cut, nothing noted');
});

const stream = (event: object) => ({ type: 'stream_event', event, parent_tool_use_id: null }) as unknown as SDKMessage;

test('Claude Code’s messages become runtime events, with tool names unprefixed and limits recognised', () => {
	const state = { limited: false, failed: false };
	assert.deepEqual(toRuntimeEvents(stream({ type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'tu_1', name: 'mcp__anton__read', input: {} } }), state), [
		{ type: 'block_start', index: 1, block: { type: 'tool_use', id: 'tu_1', name: 'read' } },
	]);
	assert.deepEqual(toRuntimeEvents(stream({ type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"a' } }), state), [
		{ type: 'block_delta', index: 1, json: '{"a' },
	]);
	assert.deepEqual(toRuntimeEvents(stream({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 7 } }), state), [
		{ type: 'message_delta', stopReason: 'end_turn', usage: { output: 7 } },
	]);
	assert.deepEqual(toRuntimeEvents({ ...(stream({ type: 'message_stop' }) as object), parent_tool_use_id: 'tu_x' } as SDKMessage, state), [], 'a subagent’s events are left out');

	toRuntimeEvents({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected' } } as SDKMessage, state);
	const failed = toRuntimeEvents({ type: 'assistant', error: 'rate_limit', message: { content: [{ type: 'text', text: 'You have used it all.' }] }, parent_tool_use_id: null } as unknown as SDKMessage, state);
	assert.deepEqual(failed, [{ type: 'error', message: 'You have used it all.', limit: true }]);
	assert.deepEqual(toRuntimeEvents({ type: 'result', subtype: 'success', is_error: true, result: 'You have used it all.' } as SDKMessage, state), [{ type: 'turn_end' }], 'the error is reported once');
	assert.deepEqual(state, { limited: false, failed: false });
	assert.deepEqual(toRuntimeEvents({ type: 'result', subtype: 'error_during_execution', is_error: true, errors: ['boom'] } as unknown as SDKMessage, state), [
		{ type: 'error', message: 'boom', limit: false },
		{ type: 'turn_end' },
	]);

	assert.ok(isExtraUsageNotice({ type: 'system', subtype: 'informational', content: "You're now using extra usage · $5 left" } as unknown as SDKMessage));
	assert.ok(isExtraUsageNotice({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', isUsingOverage: true } } as SDKMessage));
	assert.ok(!isExtraUsageNotice({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed' } } as SDKMessage));
});

test('a sign-in counts only when it bills a plan, and the models Claude Code offers are listed by their full names', () => {
	assert.deepEqual(statusFrom({ email: 'ada@example.com', subscriptionType: 'max', tokenSource: 'claude.ai' }, '2.5.0'), {
		email: 'ada@example.com',
		plan: 'max',
		version: '2.5.0',
		signedIn: true,
		problem: null,
	});
	assert.equal(statusFrom({}, null).signedIn, false);
	assert.match(statusFrom({ apiKeySource: 'ANTHROPIC_API_KEY' }, null).problem ?? '', /API key/);
	assert.match(statusFrom({ apiProvider: 'bedrock', email: 'a@b' }, null).problem ?? '', /bedrock/);
	assert.equal(statusFrom({ email: 'a@b', subscriptionType: 'Claude API' }, null).plan, null);

	const models = toModels([
		{ value: 'default', displayName: 'Default', description: 'Recommended' },
		{ value: 'opus', resolvedModel: 'claude-opus-5-5', displayName: 'Opus', description: 'Opus 5.5 · Most capable', supportsAdaptiveThinking: true, supportedEffortLevels: ['low', 'medium', 'high', 'max'] },
		{ value: 'claude-opus-5-5', displayName: 'Opus', description: 'Opus 5.5' },
		{ value: 'claude-opus-5-6', displayName: 'Opus', description: 'Opus 5.6 · Most capable', supportsAdaptiveThinking: true, supportedEffortLevels: ['low', 'medium', 'high', 'max'] },
		{ value: 'haiku', resolvedModel: 'claude-haiku-4-5', displayName: 'Haiku', description: 'Haiku 4.5 · Fastest' },
		{ value: 'claude-haiku-4-5-20251001', displayName: 'Haiku', description: 'Fastest for quick answers' },
		{ value: 'claude-fable-5-1', displayName: 'Fable', description: 'For your toughest challenges' },
	]);
	assert.deepEqual(
		models.map((model) => [model.id, model.name, model.description, model.contextLength, model.reasoning, model.defaultReasoning, model.listPrice?.input]),
		[
			['claude-code/claude-opus-5-5', 'Claude Opus 5.5', 'Most capable', 200_000, ['off', 'low', 'medium', 'high', 'max'], 'high', 4],
			['claude-code/claude-opus-5-6', 'Claude Opus 5.6', 'Most capable', 200_000, ['off', 'low', 'medium', 'high', 'max'], 'high', 4],
			['claude-code/claude-haiku-4-5', 'Claude Haiku 4.5', 'Fastest', 200_000, [], 'off', 1],
			['claude-code/claude-fable-5-1', 'Claude Fable 5.1', 'For your toughest challenges', 200_000, [], 'off', 10],
		],
	);
});

test('a model Claude Code lists under its 1M name gets 1M of context, and one with fast mode gets a fast variant', () => {
	const models = toModels([
		{
			value: 'opus[1m]',
			resolvedModel: 'claude-opus-5-5[1m]',
			displayName: 'Opus (1M context)',
			description: 'Opus 5.5 with 1M context · Long sessions',
			supportsAdaptiveThinking: true,
			supportedEffortLevels: ['low', 'high'],
			supportsFastMode: true,
		},
		{ value: 'claude-opus-5-5-20260101[1m]', displayName: 'Opus', description: 'Opus 5.5' },
		{ value: 'sonnet', resolvedModel: 'claude-sonnet-5', displayName: 'Sonnet', description: 'Sonnet 5 · Everyday' },
	]);
	assert.deepEqual(
		models.map((model) => [model.id, model.name, model.contextLength, model.listPrice?.input]),
		[
			['claude-code/claude-opus-5-5[1m]', 'Claude Opus 5.5 · 1M', 1_000_000, 4],
			['claude-code/claude-opus-5-5[1m][fast]', 'Claude Opus 5.5 · 1M · Fast', 1_000_000, 24],
			['claude-code/claude-sonnet-5', 'Claude Sonnet 5', 200_000, 2],
		],
	);
	assert.match(models[1].description, /extra usage/);
	assert.deepEqual(
		models.map((model) => model.variant),
		[undefined, { of: 'claude-code/claude-opus-5-5[1m]', context: null, fast: true }, undefined],
		'a plan that serves Opus at 1M alone shows it as the model, with fast mode its variant',
	);
});

test('a model gets the context Claude Code itself serves it at on this account, under its plain name', () => {
	const listed = [
		{ value: 'opus', resolvedModel: 'claude-opus-5-5', displayName: 'Opus', description: 'Opus 5.5 · Most capable', supportsAdaptiveThinking: true, supportedEffortLevels: ['low', 'high'] as const },
		{ value: 'haiku', resolvedModel: 'claude-haiku-4-5', displayName: 'Haiku', description: 'Haiku 4.5 · Fastest' },
		{ value: 'claude-fable-5-1', displayName: 'Fable', description: 'Toughest challenges' },
	];
	const models = toModels(listed as never, 'claude-code', new Map([['opus', 1_000_000], ['haiku', 200_000]]));
	assert.deepEqual(
		models.map((model) => [model.id, model.name, model.contextLength]),
		[
			['claude-code/claude-opus-5-5', 'Claude Opus 5.5', 1_000_000],
			['claude-code/claude-haiku-4-5', 'Claude Haiku 4.5', 200_000],
			['claude-code/claude-fable-5-1', 'Claude Fable 5.1', 200_000],
		],
		'a model Claude Code says nothing for keeps 200K',
	);
	assert.equal(windowOf({ rawMaxTokens: 1_000_000 }), 1_000_000, 'Claude Code answers in camel case');
	assert.equal(windowOf({ raw_max_tokens: 200_000 }), 200_000, 'as the SDK’s types name it');
	assert.equal(windowOf({}), undefined);
	assert.equal(windowOf(null), undefined);
});

test('an alias that names 1M keeps it when its wire id does not', () => {
	const models = toModels([
		{ value: 'sonnet', resolvedModel: 'claude-sonnet-5', displayName: 'Sonnet', description: 'Sonnet 5 · Everyday' },
		{ value: 'sonnet[1m]', resolvedModel: 'claude-sonnet-5', displayName: 'Sonnet (1M context)', description: 'Sonnet 5 with 1M context' },
	]);
	assert.deepEqual(
		models.map((model) => [model.id, model.contextLength, model.variant]),
		[
			['claude-code/claude-sonnet-5', 200_000, undefined],
			['claude-code/claude-sonnet-5[1m]', 1_000_000, { of: 'claude-code/claude-sonnet-5', context: '1m', fast: false }],
		],
	);
});

test('the Claude plan’s limits are read from Claude Code’s usage answer', () => {
	assert.equal(toWindows({ rate_limits_available: false, rate_limits: null }), null, 'an API key has no plan limits');
	assert.deepEqual(
		toWindows({
			rate_limits_available: true,
			rate_limits: {
				five_hour: { utilization: 42.5, resets_at: '2026-10-16T09:00:00Z' },
				seven_day: { utilization: 100, resets_at: '2026-10-20T00:00:00Z' },
				seven_day_opus: { utilization: null, resets_at: null },
				seven_day_sonnet: null,
				model_scoped: [{ display_name: 'Fable', utilization: 7, resets_at: null }],
				extra_usage: { is_enabled: false, monthly_limit: null, used_credits: null, utilization: 50 },
			},
		}),
		[
			{ label: '5 hours', usedPercent: 42.5, resetsAt: '2026-10-16T09:00:00Z', limited: false },
			{ label: 'Week', usedPercent: 100, resetsAt: '2026-10-20T00:00:00Z', limited: true },
			{ label: 'Week · Fable', usedPercent: 7, resetsAt: null, limited: false },
		],
	);
});

test('the Claude plan’s card shows the limits Claude Code reports, once signed in', async () => {
	const fake = fakeRuntime({}, []);
	const windows = [{ label: '5 hours', usedPercent: 12, resetsAt: null, limited: false }];
	fake.runtime.windows = async () => windows;
	setProviders({ sandbox: {} as never, store: {} as never, git: {} as never, models: { name: 'openrouter', list: async () => [] }, subscriptions: [], runtimes: [fake.runtime] });
	assert.deepEqual((await subscriptions.subscriptionsView())[0].windows, windows);
	fake.runtime.status = async () => ({ signedIn: false, email: null, plan: null, version: null, problem: null });
	assert.equal((await subscriptions.subscriptionsView())[0].windows, null);
	subscriptions.resetSubscriptionsForTests();
});

test('a runtime’s OAuth client starts empty on its card, saves to show filled in, and can be removed', async () => {
	const fake = fakeRuntime({}, []);
	let saved: { clientId: string; clientSecret: string } | null = null;
	fake.runtime.oauthClient = { get: async () => saved, set: async (client) => (saved = client) };
	const plain = fakeRuntime({}, []);
	setProviders({ sandbox: {} as never, store: {} as never, git: {} as never, models: { name: 'openrouter', list: async () => [] }, subscriptions: [], runtimes: [fake.runtime] });
	assert.deepEqual((await subscriptions.subscriptionsView())[0].oauthClient, { clientId: '', clientSecret: '' });
	const changed = await subscriptions.setRuntimeClient(fake.runtime.id, { clientId: ' mine.apps.googleusercontent.com ', clientSecret: 'mine-secret' });
	assert.deepEqual(changed.oauthClient, { clientId: 'mine.apps.googleusercontent.com', clientSecret: 'mine-secret' });
	assert.deepEqual((await subscriptions.subscriptionsView())[0].oauthClient, { clientId: 'mine.apps.googleusercontent.com', clientSecret: 'mine-secret' });
	await assert.rejects(subscriptions.setRuntimeClient(fake.runtime.id, { clientId: 'x', clientSecret: ' ' }), /client secret/);
	assert.deepEqual((await subscriptions.setRuntimeClient(fake.runtime.id, { clientId: '', clientSecret: '' })).oauthClient, { clientId: '', clientSecret: '' });
	setProviders({ sandbox: {} as never, store: {} as never, git: {} as never, models: { name: 'openrouter', list: async () => [] }, subscriptions: [], runtimes: [plain.runtime] });
	assert.equal((await subscriptions.subscriptionsView())[0].oauthClient, null);
	await assert.rejects(subscriptions.setRuntimeClient(plain.runtime.id, { clientId: 'x', clientSecret: 'y' }), /no OAuth client/);
	subscriptions.resetSubscriptionsForTests();
});

test('Claude Code gets no keys or tokens from Anton’s environment, and its own config folder', () => {
	const env = childEnv('/data/claude-code', { PATH: '/bin', ANTHROPIC_API_KEY: 'sk', CLAUDE_CODE_OAUTH_TOKEN: 't', ANTHROPIC_BASE_URL: 'x', OPENROUTER_API_KEY: 'o', HTTPS_PROXY: 'p' });
	assert.equal(env.PATH, '/bin');
	assert.equal(env.HTTPS_PROXY, 'p');
	assert.equal(env.CLAUDE_CONFIG_DIR, '/data/claude-code');
	assert.equal(env.HOME, '/data/claude-code');
	for (const name of ['ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'OPENROUTER_API_KEY']) assert.equal(env[name], undefined, name);
});

test('the Claude plan shows what Claude Code says, lists its models when signed in, and cannot be disconnected from Anton', async () => {
	const { appDb } = await import('../src/db/client.ts');
	await (await appDb()).execute("DELETE FROM settings WHERE key LIKE 'subscription%'");
	const listed = toModels([{ value: 'opus', resolvedModel: 'claude-opus-5', displayName: 'Opus', description: 'Opus 5 · Most capable', supportedEffortLevels: ['low', 'high'] }]);
	const fake = fakeRuntime({}, listed);
	const fakeCatalog = { name: 'openrouter', list: async () => [] as ModelInfo[] };
	setProviders({ sandbox: {} as never, store: {} as never, git: {} as never, models: fakeCatalog, subscriptions: [], runtimes: [fake.runtime] });

	assert.ok(subscriptions.onPlan('claude-code/claude-opus-5'));
	assert.equal(subscriptions.runtimeFor('claude-code'), fake.runtime);
	const [model] = await listModels();
	assert.equal(model.id, 'claude-code/claude-opus-5');
	assert.equal(model.subscription, 'Claude');
	assert.equal(model.price.input, 0, 'plan calls count as free unless the plan says otherwise');

	const [view] = await subscriptions.subscriptionsView();
	assert.deepEqual(
		[view.kind, view.state, view.email, view.plan, view.version, view.signIn, view.models.length],
		['runtime', 'connected', 'ada@example.com', 'max', '2.5.0', fake.runtime.signInCommand, 1],
	);
	await assert.rejects(subscriptions.disconnect('claude'), /auth logout/);

	// A list an older Anton saved is not trusted after a start: Claude Code is asked again.
	const listedBefore = fake.calls.list;
	await subscriptions.subscriptionsView();
	assert.equal(fake.calls.list, listedBefore, 'listed once per start, then reused');
	listed[0] = { ...listed[0], name: 'Claude Opus 5 (renamed)' };
	subscriptions.resetSubscriptionsForTests();
	// After a start the saved list is served at once, and Claude Code lists them again behind it.
	assert.equal((await subscriptions.subscriptionsView())[0].models[0].name, 'Claude Opus 5');
	await subscriptions.listingsSettledForTests();
	assert.equal((await subscriptions.subscriptionsView())[0].models[0].name, 'Claude Opus 5 (renamed)');
	await assert.rejects(subscriptions.beginLogin('claude'), /auth login/);

	await subscriptions.noteExtraUsage('claude');
	const noted = (await subscriptions.subscriptionsView())[0].extraUsageAt;
	assert.ok(noted);
	await subscriptions.noteExtraUsage('claude');
	assert.equal((await subscriptions.subscriptionsView())[0].extraUsageAt, noted, 'noted at most once an hour');

	const off = await subscriptions.setSubscriptionOptions('claude', { enabled: false, countAtApiPrices: false });
	assert.equal(off.options.enabled, false);
	assert.deepEqual(await listModels(), []);

	fake.runtime.status = async () => ({ signedIn: false, email: null, plan: null, version: '2.5.0', problem: null });
	const signedOut = await subscriptions.refreshSubscriptionModels('claude');
	assert.equal(signedOut.state, 'signed-out');
	assert.deepEqual(signedOut.models, []);
});

/** `claude auth login` as a child process: what it prints, and what it is sent. */
function fakeLogin() {
	const child = new EventEmitter() as EventEmitter & { stdout: PassThrough; stderr: PassThrough; stdin: PassThrough; kill: () => boolean };
	child.stdout = new PassThrough();
	child.stderr = new PassThrough();
	child.stdin = new PassThrough();
	let sent = '';
	child.stdin.on('data', (chunk: Buffer) => (sent += chunk.toString()));
	child.kill = () => {
		child.emit('exit', null);
		return true;
	};
	const started: { command?: string; args?: string[]; env?: Record<string, string> } = {};
	const start = (command: string, args: string[], env: Record<string, string>) => {
		Object.assign(started, { command, args, env });
		return child as unknown as ChildProcessWithoutNullStreams;
	};
	return { child, start, started, sent: () => sent };
}

const AUTHORIZE = 'https://claude.com/cai/oauth/authorize?code=true&client_id=c&redirect_uri=https%3A%2F%2Fplatform.claude.com%2Foauth%2Fcode%2Fcallback&state=s';

test('signing in runs `claude auth login` with no browser, gives its address, and passes it the code Claude shows', async () => {
	const login = fakeLogin();
	const starting = startSignIn('/opt/claude', '/data/claude-code', login.start);
	login.child.stdout.write('Opening browser to sign in…\n');
	login.child.stdout.write(`If the browser didn't open, visit: \x1b[1m${AUTHORIZE}\x1b[0m\nPaste code here if prompted > `);
	const signIn = await starting;
	assert.equal(signIn.url, AUTHORIZE);
	assert.deepEqual([login.started.command, login.started.args], ['/opt/claude', ['auth', 'login', '--claudeai']]);
	assert.equal(login.started.env?.CLAUDE_CONFIG_DIR, '/data/claude-code');
	assert.equal(login.started.env?.BROWSER, 'true', 'nothing opens on the server');
	assert.equal(login.started.env?.CLAUDE_CODE_OAUTH_TOKEN, undefined);

	const finishing = signIn.complete('  abc#state \n');
	await new Promise((resolve) => setImmediate(resolve));
	assert.equal(login.sent(), 'abc#state\n');
	login.child.stdout.write('Login successful.\n');
	login.child.emit('exit', 0);
	await finishing;
});

test('a refused code reports what Claude Code said, and a sign-in that never gives an address fails', async () => {
	const login = fakeLogin();
	const starting = startSignIn('/opt/claude', '/data/claude-code', login.start);
	login.child.stdout.write(`visit: ${AUTHORIZE}\nPaste code here if prompted > `);
	const signIn = await starting;
	const finishing = signIn.complete('wrong');
	login.child.stdout.write('Login failed: Request failed with status code 400\n');
	login.child.emit('exit', 1);
	await assert.rejects(finishing, /^Error: Login failed: Request failed with status code 400$/);
	await assert.rejects(signIn.complete('again'), /sign-in has ended/);

	const broken = fakeLogin();
	const failing = startSignIn('/opt/claude', '/data/claude-code', broken.start);
	broken.child.stderr.write('error: unknown option --claudeai\n');
	broken.child.emit('exit', 1);
	await assert.rejects(failing, /unknown option --claudeai/);
});

test('the Claude plan signs in and out from Anton when Claude Code can, and a wrong code ends that sign-in', async () => {
	const { appDb } = await import('../src/db/client.ts');
	await (await appDb()).execute("DELETE FROM settings WHERE key LIKE 'subscription%'");
	subscriptions.resetSubscriptionsForTests();
	const fake = fakeRuntime({ signedIn: false, email: null, plan: null });
	let signedIn = false;
	const codes: string[] = [];
	const cancelled: string[] = [];
	fake.runtime.status = async () => ({ signedIn, email: signedIn ? 'ada@example.com' : null, plan: signedIn ? 'max' : null, version: '2.5.0', problem: null });
	fake.runtime.signIn = async () => ({
		url: AUTHORIZE,
		cancel: () => cancelled.push(AUTHORIZE),
		complete: async (code) => {
			codes.push(code);
			if (code !== 'abc#state') throw new Error('Login failed: Request failed with status code 400');
			signedIn = true;
		},
	});
	fake.runtime.signOut = async () => {
		signedIn = false;
	};
	setProviders({ sandbox: {} as never, store: {} as never, git: {} as never, models: { name: 'openrouter', list: async () => [] }, subscriptions: [], runtimes: [fake.runtime] });

	const waiting = await subscriptions.beginLogin('claude');
	assert.equal(waiting.state, 'signed-out');
	assert.equal(waiting.login?.url, AUTHORIZE);
	assert.equal(waiting.login?.redirectUri, 'https://platform.claude.com/oauth/code/callback');

	await assert.rejects(subscriptions.finishLogin('claude', 'wrong'), /Login failed: Request failed with status code 400\. Sign in again for a new code\./);
	assert.equal((await subscriptions.subscriptionsView())[0].login, null, 'a refused code ends the sign-in');
	await assert.rejects(subscriptions.finishLogin('claude', 'abc#state'), /No sign-in is waiting/);

	await subscriptions.beginLogin('claude');
	const cancelledView = await subscriptions.cancelLogin('claude');
	assert.equal(cancelledView.login, null);
	assert.ok(cancelled.length >= 2, 'the ended and cancelled sign-ins stop Claude Code');

	await subscriptions.beginLogin('claude');
	const done = await subscriptions.finishLogin('claude', 'abc#state');
	assert.deepEqual([done.state, done.email, done.login], ['connected', 'ada@example.com', null]);
	assert.deepEqual(codes, ['wrong', 'abc#state']);

	const out = await subscriptions.disconnect('claude');
	assert.deepEqual([out.state, out.models], ['signed-out', []]);
});

test('after a restart the Claude plan’s saved models are offered before Claude Code has started, and a sign-out it finds takes them away', async () => {
	const { appDb } = await import('../src/db/client.ts');
	await (await appDb()).execute("DELETE FROM settings WHERE key LIKE 'subscription%'");
	subscriptions.resetSubscriptionsForTests();
	const listed = toModels([{ value: 'opus', resolvedModel: 'claude-opus-5', displayName: 'Opus', description: 'Opus 5', supportedEffortLevels: ['low', 'high'] }]);
	const fake = fakeRuntime({}, listed);
	setProviders({ sandbox: {} as never, store: {} as never, git: {} as never, models: { name: 'openrouter', list: async () => [] }, subscriptions: [], runtimes: [fake.runtime] });
	assert.deepEqual((await listModels()).map((model) => model.id), ['claude-code/claude-opus-5'], 'the first list ever waits for Claude Code');

	// A restart: Claude Code takes its time to start, and the saved list is served meanwhile.
	subscriptions.resetSubscriptionsForTests();
	let answer = (_signedIn: boolean) => {};
	const starting = new Promise<AgentRuntimeStatus>((resolve) => (answer = (signedIn) => resolve({ signedIn, email: null, plan: null, version: null, problem: null })));
	fake.runtime.status = () => starting;
	let listedAgain = () => {};
	fake.runtime.listModels = () => new Promise((resolve) => (listedAgain = () => resolve(listed)));
	assert.deepEqual((await listModels()).map((model) => model.id), ['claude-code/claude-opus-5']);
	answer(false);
	listedAgain();
	await subscriptions.listingsSettledForTests();
	assert.deepEqual(await listModels(), [], 'signed out, once Claude Code says so');
	subscriptions.resetSubscriptionsForTests();
});

test('Anton marks read-only MCP tools with readOnlyHint and leaves side-effecting tools unmarked', () => {
	const readOnly = ['read', 'web_search', 'web_fetch', 'read_full_result', 'read_review_comments', 'read_ci_log', 'check_preview', 'read_project_file', 'agent_runs', 'connector_tools', 'read_attachment', 'read_skill_resource'];
	const sideEffect = ['bash', 'edit', 'write', 'apply_patch', 'check_job', 'update_todos', 'remember', 'ask', 'propose_plan', 'activate_skill'];
	const defs = mcpToolDefinitions(
		[...readOnly, ...sideEffect].map((name) => ({ name, description: name, inputSchema: { type: 'object', properties: {} } })),
	);
	for (const name of readOnly) {
		assert.equal(READ_ONLY_TOOLS.has(name), true, name);
		assert.deepEqual(defs.find((def) => def.name === name)?.annotations, { readOnlyHint: true }, name);
	}
	for (const name of sideEffect) {
		assert.equal(READ_ONLY_TOOLS.has(name), false, name);
		assert.equal(defs.find((def) => def.name === name)?.annotations, undefined, name);
	}
});

/** A runtime that saves its conversations, as Claude Code does, and can carry one on by its id. */
function resumingRuntime() {
	const fake = fakeRuntime();
	const saved = new Set<string>();
	let next = 0;
	const open = fake.runtime.open.bind(fake.runtime);
	fake.runtime.open = (options) => {
		const resumeId = options.resume ?? `saved-${++next}`;
		saved.add(resumeId);
		return { ...open(options), resumeId };
	};
	fake.runtime.canResume = (id) => saved.has(id);
	return { ...fake, saved };
}

function memoryStore() {
	const rows = new Map<string, import('../src/core/ports.ts').SavedConversation>();
	const store: import('../src/core/ports.ts').RuntimeSessionStore = {
		load: async (gateway, key) => rows.get(`${gateway}/${key}`) ?? null,
		save: async (gateway, key, saved) => void rows.set(`${gateway}/${key}`, saved),
		drop: async (gateway, key) => void rows.delete(`${gateway}/${key}`),
	};
	return { rows, store };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

test('a conversation closed while idle is resumed by its saved id and handed only the new message, not a replay', async () => {
	const fake = resumingRuntime();
	const { models, model } = bridge(fake.runtime, { maxOpen: 1 });
	const first = models.completeSimple(model, { messages: [user('One.')] }, { sessionId: 'r1' });
	await tick();
	fake.opened[0].events.push(...say('First.'));
	const step1 = await first;

	// Another conversation takes the only place.
	const other = models.completeSimple(model, { messages: [user('Elsewhere.')] }, { sessionId: 'r2' });
	await tick();
	fake.opened[1].events.push(...say('ok'));
	await other;
	assert.ok(fake.opened[0].closed);

	const second = models.completeSimple(model, { messages: [user('One.'), step1, user('Two.')] }, { sessionId: 'r1' });
	await tick();
	await tick();
	assert.equal(fake.opened.length, 3);
	assert.equal(fake.opened[2].options.resume, 'saved-1');
	assert.deepEqual(fake.opened[2].sent, [[{ type: 'text', text: 'Two.' }]]);
	fake.opened[2].events.push(...say('Second.'));
	assert.equal((await second).stopReason, 'stop');
});

test('a conversation closed mid-turn, or under other instructions, is replayed instead of resumed', async () => {
	const fake = resumingRuntime();
	const { models, model } = bridge(fake.runtime, { maxOpen: 1 });
	const first = models.completeSimple(model, { messages: [user('One.')] }, { sessionId: 'r3' });
	await tick();
	fake.opened[0].events.push(...say('First.'));
	const step1 = await first;
	const changed = models.completeSimple(model, { systemPrompt: 'New rules.', messages: [user('One.'), step1, user('Two.')] }, { sessionId: 'r3' });
	await tick();
	await tick();
	assert.equal(fake.opened[1].options.resume, undefined, 'other instructions start afresh');
	assert.ok(fake.opened[1].sent[0].some((part) => part.type === 'text' && part.text.includes('<conversation_so_far>')));
	fake.opened[1].events.push(...callTools(['t1', 'read', { path: 'a' }]));
	const step2 = await changed;
	closeClaudeCodeConversations();
	const after = models.completeSimple(model, { systemPrompt: 'New rules.', messages: [user('One.'), step1, user('Two.'), step2, toolResult('t1', 'read', 'A'), user('Three.')] }, { sessionId: 'r3' });
	await tick();
	await tick();
	assert.equal(fake.opened[2].options.resume, undefined, 'a turn that never ended is not resumed');
	fake.opened[2].events.push(...say('ok'));
	await after;
});

test('after a restart a conversation is resumed from the saved note', async () => {
	const { rows, store } = memoryStore();
	const fake = resumingRuntime();
	const before = bridge(fake.runtime, { sessions: store });
	const first = before.models.completeSimple(before.model, { messages: [user('One.')] }, { sessionId: 'r4' });
	await tick();
	fake.opened[0].events.push(...say('First.'));
	const step1 = await first;
	await tick();
	assert.equal(rows.get('claude-code/r4')?.resumeId, 'saved-1');

	closeClaudeCodeConversations();
	const restarted = bridge(fake.runtime, { sessions: store });
	const second = restarted.models.completeSimple(restarted.model, { messages: [user('One.'), step1, user('Two.')] }, { sessionId: 'r4' });
	await tick();
	await tick();
	assert.equal(fake.opened[1].options.resume, 'saved-1');
	assert.deepEqual(fake.opened[1].sent, [[{ type: 'text', text: 'Two.' }]]);
	await tick();
	assert.equal(rows.has('claude-code/r4'), false, 'a turn under way takes the note back until it ends');
	fake.opened[1].events.push(...say('Second.'));
	await second;
	await tick();
	assert.equal(rows.get('claude-code/r4')?.seen.length, 4);
});

test('Claude Code’s saved conversations can be resumed by id for a day, then are swept away', async () => {
	const { claudeCodeRuntime, sweepSavedConversations } = await import('../src/providers/claude-code/runtime.ts');
	const { mkdirSync, utimesSync, writeFileSync, existsSync } = await import('node:fs');
	const configDir = mkdtempSync(path.join(os.tmpdir(), 'anton-claude-saved-'));
	const folder = path.join(configDir, 'projects', '-data-claude-code-work');
	mkdirSync(folder, { recursive: true });
	writeFileSync(path.join(folder, 'fresh.jsonl'), '{}\n');
	writeFileSync(path.join(folder, 'old.jsonl'), '{}\n');
	const twoDaysAgo = (Date.now() - 2 * 24 * 60 * 60_000) / 1000;
	utimesSync(path.join(folder, 'old.jsonl'), twoDaysAgo, twoDaysAgo);
	const runtime = claudeCodeRuntime({ configDir, executable: '/bin/false' });
	assert.equal(runtime.canResume?.('fresh'), true);
	assert.equal(runtime.canResume?.('missing'), false);
	assert.equal(sweepSavedConversations(configDir), 1);
	assert.equal(existsSync(path.join(folder, 'old.jsonl')), false);
	assert.equal(runtime.canResume?.('fresh'), true);
	rmSync(configDir, { recursive: true, force: true });
});
