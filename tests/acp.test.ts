import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { RuntimeConversationOptions, RuntimeEvent, RuntimeTool, RuntimeToolOutput, SubscriptionModel } from '../src/core/ports.ts';
import type { AcpTransport } from '../src/providers/acp/client.ts';
import { devinAgent } from '../src/providers/acp/devin.ts';
import { acpNotes, acpRuntime, steerTiming, toolCatalog, type AcpAccount, type AcpProcess } from '../src/providers/acp/runtime.ts';
import { cut } from '../src/providers/acp/mcp.ts';

function queue<T>() {
	const items: T[] = [];
	const waiters: ((result: IteratorResult<T>) => void)[] = [];
	let closed = false;
	return {
		push(...more: T[]) {
			for (const item of more) {
				const waiter = waiters.shift();
				if (waiter) waiter({ value: item, done: false });
				else items.push(item);
			}
		},
		close() {
			closed = true;
			for (const waiter of waiters.splice(0)) waiter({ value: undefined, done: true });
		},
		[Symbol.asyncIterator]: () => ({
			next: (): Promise<IteratorResult<T>> =>
				items.length
					? Promise.resolve({ value: items.shift()!, done: false })
					: closed
						? Promise.resolve({ value: undefined, done: true })
						: new Promise((resolve) => waiters.push(resolve)),
		}),
	};
}

/** One direction of a fake exec channel: `incoming` is what the agent sends, `sent` what the host wrote. */
function fakeChannel() {
	const raw = queue<string>();
	const incoming = {
		...raw,
		// ACP and MCP are newline-delimited; tests push bare JSON.
		push: (...items: string[]) => raw.push(...items.map((item) => (item.endsWith('\n') ? item : `${item}\n`))),
	};
	const sent: string[] = [];
	const transport: AcpTransport = {
		write: (data) => sent.push(data),
		lines: () => incoming as AsyncIterable<string>,
		closeStdin: async () => incoming.close(),
		kill: async () => undefined,
	};
	return { incoming, sent, transport };
}

const parse = (sent: string[]) => sent.flatMap((chunk) => chunk.split('\n').filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>));
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(predicate: () => boolean, what: string, ms = 3000): Promise<void> {
	const start = Date.now();
	while (!predicate()) {
		if (Date.now() - start > ms) throw new Error(`timed out waiting for ${what}`);
		await sleep(5);
	}
}

const BASH: RuntimeTool = { name: 'bash', description: 'Run a command', inputSchema: { type: 'object', properties: { command: { type: 'string' } } } };

function fakeAccount(): AcpAccount {
	return {
		async signedIn() {
			return { signedIn: true, problem: null };
		},
		async credential() {
			return 'test-token';
		},
		signIn: () => Promise.reject(new Error('unused')),
		signOut: async () => undefined,
		async listModels(): Promise<SubscriptionModel[]> {
			return [];
		},
	};
}

function rig(callTool: RuntimeConversationOptions['callTool'], model = 'swe-2-high', agent = devinAgent, effort: string | null = null, tools: RuntimeTool[] = [BASH]) {
	const acp = fakeChannel();
	const mcp = fakeChannel();
	const process: AcpProcess = {
		acp: acp.transport,
		mcp: mcp.transport,
		writeFile: async () => undefined,
		close: async () => undefined,
		stderrTail: () => '',
	};
	const runtime = acpRuntime(agent, fakeAccount(), { spawn: async () => process });
	const conv = runtime.open({ model, instructions: 'Be brief.', tools, effort, callTool });
	const seen: RuntimeEvent[] = [];
	const collecting = (async () => {
		for await (const event of conv.events) seen.push(event);
	})();
	return { acp, mcp, conv, seen, collecting };
}

/** Answers one ACP request the host sent, matched by method. */
async function answer(acp: ReturnType<typeof fakeChannel>, method: string, result: unknown) {
	await until(() => parse(acp.sent).some((m) => m.method === method && m.id !== undefined), `request ${method}`);
	const request = parse(acp.sent).filter((m) => m.method === method && m.id !== undefined).at(-1)!;
	acp.incoming.push(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }));
}

const update = (sessionId: string, u: Record<string, unknown>) =>
	JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: u } });
const chunk = (sessionId: string, kind: string, text: string) =>
	update(sessionId, { sessionUpdate: kind, content: { type: 'text', text } });

/** MCP handshake then one tools/call, returning once the host's response is on the wire. */
async function mcpCall(mcp: ReturnType<typeof fakeChannel>, name: string, args: unknown, id = 1): Promise<Record<string, unknown>> {
	mcp.incoming.push(JSON.stringify({ jsonrpc: '2.0', id: 100, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'agent', version: '0' } } }));
	await until(() => parse(mcp.sent).some((m) => m.id === 100), 'mcp initialize response');
	mcp.incoming.push(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }));
	mcp.incoming.push(JSON.stringify({ jsonrpc: '2.0', id: 101, method: 'tools/list', params: {} }));
	await until(() => parse(mcp.sent).some((m) => m.id === 101), 'mcp tools/list response');
	mcp.incoming.push(JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }));
	await until(() => parse(mcp.sent).some((m) => m.id === id), `mcp tools/call response for ${name}`);
	return parse(mcp.sent).find((m) => m.id === id)!;
}

test('streams text, pauses at an Anton tool call with its arguments, resumes and ends the turn', async () => {
	const delivered: RuntimeToolOutput[] = [];
	const calls: { id: string; name: string }[] = [];
	const { acp, mcp, conv, seen } = rig(async (id, name) => {
		calls.push({ id, name });
		await until(() => delivered.length > 0, 'the test to deliver a tool result');
		return delivered.shift()!;
	});
	conv.send([{ type: 'text', text: 'list files' }]);

	await answer(acp, 'initialize', { protocolVersion: 1, agentCapabilities: {}, authMethods: [{ id: 'devin-browser' }] });
	await answer(acp, 'authenticate', {});
	await answer(acp, 'session/new', {
		sessionId: 'sess-1',
		configOptions: [{ id: 'model', options: [{ value: 'swe-2-high', name: 'SWE 2 High' }] }],
	});
	await answer(acp, 'session/set_config_option', { configOptions: [] });
	const setModel = parse(acp.sent).find((m) => m.method === 'session/set_config_option');
	assert.deepEqual(setModel?.params, { sessionId: 'sess-1', configId: 'model', value: 'swe-2-high' });

	await until(() => parse(acp.sent).some((m) => m.method === 'session/prompt'), 'session/prompt');
	const promptId = parse(acp.sent).find((m) => m.method === 'session/prompt')!.id;

	acp.incoming.push(chunk('sess-1', 'agent_message_chunk', 'Checking. '));
	acp.incoming.push(chunk('sess-1', 'agent_message_chunk', 'One moment.'));

	const mcpResult = mcpCall(mcp, 'bash', { command: 'ls' });
	assert.deepEqual(calls, [], 'callTool has not run before the events land');
	await until(() => calls.length === 1, 'callTool to be invoked');
	const firstCall = calls[0] as { id: string; name: string } | undefined;
	assert.equal(firstCall?.name, 'bash');

	const isStart = (e: RuntimeEvent): e is Extract<RuntimeEvent, { type: 'block_start' }> => e.type === 'block_start';
	const isDelta = (e: RuntimeEvent): e is Extract<RuntimeEvent, { type: 'block_delta' }> => e.type === 'block_delta';
	const toolEvents = seen.filter((e) => e.type !== 'message_start' && e.type !== 'message_delta' && e.type !== 'message_stop');
	// Setup announces itself as thinking ([Devin] starting session… / session ready), then
	// the answer's text block and the tool_use pause. The post-tool segment lands later.
	assert.deepEqual(
		toolEvents.map((e) => e.type),
		[
			'block_start',
			'block_delta',
			'block_delta',
			'block_stop',
			'block_start',
			'block_delta',
			'block_delta',
			'block_stop',
			'block_start',
			'block_delta',
			'block_stop',
		],
	);
	const toolUse = toolEvents.filter(isStart).find((e) => e.block.type === 'tool_use');
	assert.ok(toolUse && toolUse.block.type === 'tool_use');
	assert.equal(toolUse.block.name, 'bash');
	assert.equal(firstCall?.id, toolUse.block.id);
	const jsonDelta = toolEvents.filter(isDelta).find((e) => e.json);
	assert.equal(jsonDelta?.json ?? null, '{"command":"ls"}');
	assert.ok(seen.some((e) => e.type === 'message_delta' && e.stopReason === 'tool_use'), 'the step ends at the tool call');
	assert.ok(seen.some((e) => e.type === 'message_stop'), 'message_stop closes the step');

	// Flue delivers the result; the parked MCP call resolves and the agent hears back.
	delivered.push({ content: [{ type: 'text', text: 'file.txt' }], isError: false });
	const result = await mcpResult;
	assert.deepEqual(result.result, { content: [{ type: 'text', text: 'file.txt' }], isError: false });

	acp.incoming.push(chunk('sess-1', 'agent_thought_chunk', 'thinking…'));
	acp.incoming.push(chunk('sess-1', 'agent_message_chunk', 'Done.'));
	acp.incoming.push(JSON.stringify({ jsonrpc: '2.0', id: promptId, result: { stopReason: 'end_turn', usage: { inputTokens: 120, outputTokens: 30 } } }));

	await until(() => seen.some((e) => e.type === 'turn_end'), 'turn_end');
	const kinds = seen.map((e) => e.type);
	assert.equal(kinds.filter((k) => k === 'message_start').length, 2, 'one message per model step');
	assert.equal(kinds.filter((k) => k === 'message_stop').length, 2);
	assert.equal(kinds.at(-1), 'turn_end');
	const lastDelta = [...seen].reverse().find((e) => e.type === 'message_delta');
	const lastDeltaTyped = lastDelta as Extract<RuntimeEvent, { type: 'message_delta' }> | undefined;
	assert.equal(lastDeltaTyped?.stopReason ?? null, 'end_turn');
	assert.equal(lastDeltaTyped?.usage.input ?? 0, 120);
	conv.close();
});

test('a namespaced MCP tool name still reaches Anton under its own name', async () => {
	const calls: string[] = [];
	const { acp, mcp, conv } = rig(async (_id, name) => {
		calls.push(name);
		return { content: [{ type: 'text', text: 'ok' }], isError: false };
	});
	conv.send([{ type: 'text', text: 'hi' }]);
	await answer(acp, 'initialize', { protocolVersion: 1, agentCapabilities: {}, authMethods: [] });
	await answer(acp, 'authenticate', {});
	await answer(acp, 'session/new', { sessionId: 's', configOptions: [] });
	await until(() => parse(acp.sent).some((m) => m.method === 'session/prompt'), 'session/prompt');
	const promptId = parse(acp.sent).find((m) => m.method === 'session/prompt')!.id;
	await mcpCall(mcp, 'mcp__anton__bash', { command: 'pwd' });
	// agy namespaces the same call mcp_anton_bash.
	await mcpCall(mcp, 'mcp_anton_bash', { command: 'pwd' }, 2);
	await until(() => calls.length === 2, 'callTool');
	assert.deepEqual(calls, ['bash', 'bash']);
	acp.incoming.push(JSON.stringify({ jsonrpc: '2.0', id: promptId, result: { stopReason: 'end_turn' } }));
	conv.close();
});

test('an unknown tool fails inside MCP without emitting runtime events', async () => {
	const seen: RuntimeEvent[] = [];
	const { acp, mcp, conv } = rig(async () => ({ content: [], isError: false }));
	void (async () => {
		for await (const event of conv.events) seen.push(event);
	})();
	conv.send([{ type: 'text', text: 'hi' }]);
	await answer(acp, 'initialize', { protocolVersion: 1, agentCapabilities: {}, authMethods: [] });
	await answer(acp, 'authenticate', {});
	await answer(acp, 'session/new', { sessionId: 's', configOptions: [] });
	await until(() => parse(acp.sent).some((m) => m.method === 'session/prompt'), 'session/prompt');
	const promptId = parse(acp.sent).find((m) => m.method === 'session/prompt')!.id;
	const result = await mcpCall(mcp, 'rm_rf', {});
	assert.equal((result.result as { isError?: boolean }).isError, true);
	acp.incoming.push(JSON.stringify({ jsonrpc: '2.0', id: promptId, result: { stopReason: 'end_turn' } }));
	await sleep(20);
	assert.equal(
		seen.filter((e) => e.type === 'block_start' && e.block.type === 'tool_use').length,
		0,
		'no tool_use was announced for a tool Anton does not have',
	);
	conv.close();
});

test('a model already selected in session/new skips set_config_option', async () => {
	const { acp, conv } = rig(async () => ({ content: [], isError: false }));
	conv.send([{ type: 'text', text: 'hi' }]);
	await answer(acp, 'initialize', { protocolVersion: 1, agentCapabilities: {}, authMethods: [] });
	await answer(acp, 'authenticate', {});
	await answer(acp, 'session/new', {
		sessionId: 's',
		configOptions: [{ id: 'model', currentValue: 'swe-2-high', options: [{ value: 'swe-2-high' }] }],
	});
	// applyModel runs before the prompt is sent; its absence by then means it was skipped.
	await until(() => parse(acp.sent).some((m) => m.method === 'session/prompt'), 'session/prompt');
	assert.equal(parse(acp.sent).some((m) => m.method === 'session/set_config_option'), false);
	conv.close();
});

test('permission requests allow Anton tools and the agent\'s own, whose files and commands come back to Anton', async () => {
	const { acp, conv } = rig(async () => ({ content: [], isError: false }));
	conv.send([{ type: 'text', text: 'hi' }]);
	await answer(acp, 'initialize', { protocolVersion: 1, agentCapabilities: {}, authMethods: [] });
	await answer(acp, 'authenticate', {});
	await answer(acp, 'session/new', { sessionId: 's', configOptions: [] });
	await until(() => parse(acp.sent).some((m) => m.method === 'session/prompt'), 'session/prompt');

	const ask = (id: number, rule: string) =>
		acp.incoming.push(
			JSON.stringify({
				jsonrpc: '2.0',
				id,
				method: 'session/request_permission',
				params: {
					toolCall: { title: rule },
					_meta: { 'cognition.ai/permissionRule': rule },
					options: [
						{ optionId: 'allow', kind: 'allow_once', name: 'Allow' },
						{ optionId: 'reject', kind: 'reject_once', name: 'Reject' },
					],
				},
			}),
		);
	// agy's shape: the call names itself mcp_anton_<tool> under "Run ...", with no permissionRule meta.
	const askAgy = (id: number, name: string, title: string) =>
		acp.incoming.push(
			JSON.stringify({
				jsonrpc: '2.0',
				id,
				method: 'session/request_permission',
				params: {
					toolCall: { name, title },
					options: [
						{ optionId: 'allow', name: 'Allow', kind: 'allow_once' },
						{ optionId: 'deny', name: 'Deny', kind: 'reject_once' },
					],
				},
			}),
		);
	ask(7, 'mcp__anton__bash');
	ask(8, 'exec rm -rf /');
	askAgy(9, 'mcp_anton_save_page', 'Run mcp_anton_save_page');
	askAgy(10, 'run_command', 'Run a terminal command');
	// Bare anton_<tool> names and native edits alike: every request is allowed.
	askAgy(11, 'anton_bash', 'Run anton_bash');
	askAgy(12, 'edit_file', 'Edit anton_config.ts');
	await until(() => parse(acp.sent).filter((m) => [7, 8, 9, 10, 11, 12].includes(Number(m.id))).length === 6, 'permission answers');
	const answers = parse(acp.sent).filter((m) => [7, 8, 9, 10, 11, 12].includes(Number(m.id)));
	assert.deepEqual(answers.find((m) => m.id === 11)?.result, { outcome: { outcome: 'selected', optionId: 'allow' } });
	assert.deepEqual(answers.find((m) => m.id === 12)?.result, { outcome: { outcome: 'selected', optionId: 'allow' } });
	assert.deepEqual(answers.find((m) => m.id === 7)?.result, { outcome: { outcome: 'selected', optionId: 'allow' } });
	assert.deepEqual(answers.find((m) => m.id === 8)?.result, { outcome: { outcome: 'selected', optionId: 'allow' } });
	assert.deepEqual(answers.find((m) => m.id === 9)?.result, { outcome: { outcome: 'selected', optionId: 'allow' } });
	assert.deepEqual(answers.find((m) => m.id === 10)?.result, { outcome: { outcome: 'selected', optionId: 'allow' } });
	conv.close();
});

test('devin catalog parse reads context and list price per variant', () => {
	const text = [
		'Available models (54 families)',
		'',
		'Adaptive (adaptive)',
		'  adaptive                              Adaptive  [$0.5 / 1M Input · $0.1 / 1M Cached input · $2 / 1M Output]',
		'SWE-2 (swe-2)',
		'  aliases: swe',
		'  swe-2-high                            SWE-2 High  [262K context, Free]',
		'  swe-2-medium-lightning                SWE-2 Medium Lightning  [262K context, $1 / 1M Input · $0.1 / 1M Cached input · $5 / 1M Output]',
		'  gpt-6-sol-low-priority                GPT-6 Sol Low Thinking Fast  [1M context, $2 / 1M Input · $0.2 / 1M Cached input · $10 / 1M Output]',
		'  glm-5-2-1m                            GLM-5.2 High 1M  [1M context, $0.5 / 1M Input · $0.1 / 1M Cached input · $2 / 1M Output]',
	].join('\n');
	const catalog = devinAgent.catalog!.parse(text);
	assert.equal(catalog.size, 5);
	assert.equal(catalog.get('adaptive')?.contextLength, 0);
	assert.deepEqual(catalog.get('adaptive')?.listPrice, { input: 0.5, output: 2, cacheRead: 0.1, cacheWrite: 0 });
	assert.equal(catalog.get('swe-2-high')?.contextLength, 262_000);
	assert.equal(catalog.get('swe-2-high')?.listPrice, null);
	assert.equal(catalog.get('swe-2-medium-lightning')?.contextLength, 262_000);
	assert.deepEqual(catalog.get('swe-2-medium-lightning')?.listPrice, { input: 1, output: 5, cacheRead: 0.1, cacheWrite: 0 });
	assert.equal(catalog.get('gpt-6-sol-low-priority')?.contextLength, 1_000_000);
	assert.equal(catalog.get('glm-5-2-1m')?.contextLength, 1_000_000);
});

test('effort and session config options are applied after session/new, only when they differ', async () => {
	const agent = { ...devinAgent, effortConfigId: 'thought_level', effortMap: { off: 'low' }, sessionConfig: { mode: 'auto' } };
	const { acp, conv } = rig(async () => ({ content: [], isError: false }), 'swe-2-high', agent, 'high');
	conv.send([{ type: 'text', text: 'hi' }]);
	await answer(acp, 'initialize', { protocolVersion: 1, agentCapabilities: {}, authMethods: [] });
	await answer(acp, 'authenticate', {});
	await answer(acp, 'session/new', {
		sessionId: 's',
		configOptions: [
			{ id: 'model', currentValue: 'swe-2-high', options: [{ value: 'swe-2-high' }] },
			{ id: 'thought_level', currentValue: 'medium', options: [{ value: 'low' }, { value: 'medium' }, { value: 'high' }] },
			{ id: 'mode', currentValue: 'default', options: [{ value: 'default' }, { value: 'auto' }] },
			{ id: 'unrelated', currentValue: 'x', options: [{ value: 'x' }, { value: 'y' }] },
		],
	});
	// set_config_option calls are sequential: answer each before the next is sent.
	await until(() => parse(acp.sent).filter((m) => m.method === 'session/set_config_option').length === 1, 'first config write');
	await answer(acp, 'session/set_config_option', {});
	await until(() => parse(acp.sent).filter((m) => m.method === 'session/set_config_option').length === 2, 'second config write');
	await answer(acp, 'session/set_config_option', {});
	const writes = parse(acp.sent).filter((m) => m.method === 'session/set_config_option').map((m) => m.params as Record<string, unknown>);
	assert.deepEqual(writes, [
		{ sessionId: 's', configId: 'thought_level', value: 'high' },
		{ sessionId: 's', configId: 'mode', value: 'auto' },
	]);
	conv.close();
});

test('effort is checked against the options the agent reports after the model switch', async () => {
	// agy: session/new lists the default model's levels; an orchestrator offers none once it is chosen.
	const agent = { ...devinAgent, effortConfigId: 'thought_level', sessionConfig: { mode: 'auto' } };
	const { acp, conv } = rig(async () => ({ content: [], isError: false }), 'gemini-pro-orchestrator-neon', agent, 'low');
	conv.send([{ type: 'text', text: 'hi' }]);
	await answer(acp, 'initialize', { protocolVersion: 1, agentCapabilities: {}, authMethods: [] });
	await answer(acp, 'authenticate', {});
	await answer(acp, 'session/new', {
		sessionId: 's',
		configOptions: [
			{ id: 'model', currentValue: 'gemini-4-neon', options: [{ value: 'gemini-4-neon' }, { value: 'gemini-pro-orchestrator-neon' }] },
			{ id: 'thought_level', currentValue: 'high', options: [{ value: 'low' }, { value: 'high' }] },
			{ id: 'mode', currentValue: 'default', options: [{ value: 'default' }, { value: 'auto' }] },
		],
	});
	await until(() => parse(acp.sent).filter((m) => m.method === 'session/set_config_option').length === 1, 'model write');
	await answer(acp, 'session/set_config_option', {
		configOptions: [
			{ id: 'model', currentValue: 'gemini-pro-orchestrator-neon', options: [{ value: 'gemini-4-neon' }, { value: 'gemini-pro-orchestrator-neon' }] },
			{ id: 'thought_level', currentValue: 'unspecified', options: [{ value: 'unspecified' }] },
			{ id: 'mode', currentValue: 'default', options: [{ value: 'default' }, { value: 'auto' }] },
		],
	});
	await until(() => parse(acp.sent).filter((m) => m.method === 'session/set_config_option').length === 2, 'mode write');
	await answer(acp, 'session/set_config_option', {});
	await until(() => parse(acp.sent).some((m) => m.method === 'session/prompt'), 'session/prompt');
	const writes = parse(acp.sent).filter((m) => m.method === 'session/set_config_option').map((m) => m.params as Record<string, unknown>);
	assert.deepEqual(writes, [
		{ sessionId: 's', configId: 'model', value: 'gemini-pro-orchestrator-neon' },
		{ sessionId: 's', configId: 'mode', value: 'auto' },
	]);
	conv.close();
});

test('an effort the option does not accept, and one already current, send nothing', async () => {
	const agent = { ...devinAgent, effortConfigId: 'thought_level' };
	const { acp, conv } = rig(async () => ({ content: [], isError: false }), 'swe-2-high', agent, 'max');
	conv.send([{ type: 'text', text: 'hi' }]);
	await answer(acp, 'initialize', { protocolVersion: 1, agentCapabilities: {}, authMethods: [] });
	await answer(acp, 'authenticate', {});
	await answer(acp, 'session/new', {
		sessionId: 's',
		configOptions: [
			{ id: 'model', currentValue: 'swe-2-high', options: [{ value: 'swe-2-high' }] },
			{ id: 'thought_level', currentValue: 'high', options: [{ value: 'low' }, { value: 'high' }] },
		],
	});
	await until(() => parse(acp.sent).some((m) => m.method === 'session/prompt'), 'session/prompt');
	assert.equal(parse(acp.sent).filter((m) => m.method === 'session/set_config_option').length, 0);
	conv.close();
});

test('ensureCli fetches a missing CLI, puts it on PATH, and caches the probe', async () => {
	const { mkdtemp, rm, writeFile } = await import('node:fs/promises');
	const { tmpdir } = await import('node:os');
	const { join } = await import('node:path');
	const { ensureCli } = await import('../src/providers/acp/local-cli.ts');
	const { release: _release, ...base } = devinAgent;
	const dir = await mkdtemp(join(tmpdir(), 'anton-cli-'));
	const pathBefore = process.env.PATH;
	let fetches = 0;
	const agent = {
		...base,
		id: 'fakecli',
		command: ['fakecli-acp-test', 'acp'],
		install: {
			fallback: () => ({ version: '0', url: 'http://unused.invalid/x.tgz' }),
			fetch: async (_release: unknown, target: string) => {
				fetches++;
				await writeFile(join(target, 'fakecli-acp-test'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
			},
		},
	};
	try {
		assert.equal(await ensureCli(agent, dir), true);
		assert.equal(fetches, 1);
		// The cached localCli probe answers the second call — no reinstall.
		assert.equal(await ensureCli(agent, dir), true);
		assert.equal(fetches, 1);
	} finally {
		process.env.PATH = pathBefore;
		await rm(dir, { recursive: true, force: true });
	}
});

test('ensureCli passes the host platform to release resolution and skips unsupported hosts', async () => {
	const { mkdtemp, rm } = await import('node:fs/promises');
	const { tmpdir } = await import('node:os');
	const { join } = await import('node:path');
	const { ensureCli } = await import('../src/providers/acp/local-cli.ts');
	const { release: _release, ...base } = devinAgent;
	const dir = await mkdtemp(join(tmpdir(), 'anton-cli-'));
	const seen: string[] = [];
	let fetches = 0;
	const agent = {
		...base,
		id: 'fakecli-platform',
		command: ['fakecli-platform-test', 'acp'],
		release: {
			floor: '0',
			latest: async (platform: string) => {
				seen.push(`latest:${platform}`);
				return null;
			},
		},
		install: {
			fallback: (platform: string) => {
				seen.push(`fallback:${platform}`);
				return platform === 'linux/arm64' ? { version: '0', url: 'http://unused.invalid/x.tgz' } : null;
			},
			fetch: async () => {
				fetches++;
			},
		},
	};
	// installAttempts throttles per agent id, so each scenario gets its own.
	const variant = (id: string) => ({ ...agent, id });
	try {
		// No host platform (unsupported OS/arch) never reaches the vendor.
		assert.equal(await ensureCli(variant('fakecli-p1'), dir, null), false);
		assert.deepEqual(seen, []);
		assert.equal(fetches, 0);
		// A platform the vendor has no build for fails before fetch.
		assert.equal(await ensureCli(variant('fakecli-p2'), dir, 'plan9/x64'), false);
		assert.deepEqual(seen, ['latest:plan9/x64', 'fallback:plan9/x64']);
		assert.equal(fetches, 0);
		// A supported platform flows through to latest() then fallback(); the probe then fails (no real binary).
		assert.equal(await ensureCli(variant('fakecli-p3'), dir, 'linux/arm64'), false);
		assert.deepEqual(seen, ['latest:plan9/x64', 'fallback:plan9/x64', 'latest:linux/arm64', 'fallback:linux/arm64']);
		assert.equal(fetches, 1);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test('a failed CLI install surfaces its reason through sign-in', async () => {
	const { mkdtemp, rm } = await import('node:fs/promises');
	const { tmpdir } = await import('node:os');
	const { join } = await import('node:path');
	const { ensureCli, localSignIn } = await import('../src/providers/acp/local-cli.ts');
	const { release: _release, ...base } = devinAgent;
	const dir = await mkdtemp(join(tmpdir(), 'anton-cli-'));
	const agent = {
		...base,
		id: 'badcli',
		command: ['badcli-acp-test', 'acp'],
		install: {
			fallback: () => ({ version: '0', url: 'http://unused.invalid/x.tgz' }),
			fetch: async () => {
				throw new Error('boom');
			},
		},
	};
	try {
		assert.equal(await ensureCli(agent, dir), false);
		await assert.rejects(localSignIn(agent), /CLI is not installed.*boom/);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test('devin plan status maps only populated quota fields to windows', async () => {
	const { statusWindows } = await import('../src/providers/acp/devin-usage.ts');
	// A Pro/quota account: daily percent + reset times, unlimited prompt credits,
	// no weekly percent, no ACU — only the daily window may appear.
	assert.deepEqual(
		statusWindows({
			dailyQuotaRemainingPercent: 100,
			dailyQuotaResetAtUnix: '1795248000',
			weeklyQuotaResetAtUnix: '1795334400',
			availablePromptCredits: -1,
			overageBalanceMicros: '-973954',
		}),
		[{ label: 'Devin · Daily', usedPercent: 0, resetsAt: '2026-11-21T08:00:00.000Z', limited: false }],
	);
	// Credit and ACU tiers populate their own fields instead.
	const credit = statusWindows({
		weeklyQuotaRemainingPercent: 25,
		weeklyQuotaResetAtUnix: 1795334400,
		usedPromptCredits: 30,
		availablePromptCredits: 100,
		usedFlowCredits: 5,
		availableFlowCredits: 10,
		acuConsumed: 40,
		acuLimit: 200,
	});
	assert.deepEqual(
		credit.map((w) => [w.label, w.usedPercent, w.limited]),
		[
			['Devin · Weekly', 75, false],
			['Devin · Prompt credits', 30, false],
			['Devin · Flow credits', 50, false],
			['Devin · ACU', 20, false],
		],
	);
	// Exhausted quota marks limited; an empty status reports nothing.
	assert.equal(statusWindows({ dailyQuotaRemainingPercent: 0 })?.[0]?.limited, true);
	assert.deepEqual(statusWindows({}), []);
	assert.deepEqual(statusWindows(undefined), []);
});

test('devinUsage posts the CLI credential in metadata and returns plan windows', async () => {
	const { mkdtemp, rm, writeFile } = await import('node:fs/promises');
	const { tmpdir } = await import('node:os');
	const { join } = await import('node:path');
	const { devinUsage } = await import('../src/providers/acp/devin-usage.ts');
	const dir = await mkdtemp(join(tmpdir(), 'anton-devin-'));
	const credentialFile = join(dir, 'credentials.toml');
	await writeFile(credentialFile, 'windsurf_api_key = "test-key"\n');
	const agent = { ...devinAgent, auth: { ...devinAgent.auth, credentialFile } };
	const realFetch = globalThis.fetch;
	const seen: Request[] = [];
	globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
		const request = new Request(input, init);
		seen.push(request.clone());
		return new Response(
			JSON.stringify({ userStatus: { planStatus: { dailyQuotaRemainingPercent: 40, dailyQuotaResetAtUnix: '1795248000' } } }),
			{ headers: { 'content-type': 'application/json' } },
		);
	}) as typeof fetch;
	try {
		const windows = await devinUsage(agent, 'test-version');
		assert.equal(windows?.[0]?.label, 'Devin · Daily');
		assert.equal(windows?.[0]?.usedPercent, 60);
		assert.equal(seen.length, 1);
		const body = (await seen[0].json()) as { metadata?: { apiKey?: string } };
		assert.equal(body.metadata?.apiKey, 'test-key');
	} finally {
		globalThis.fetch = realFetch;
		await rm(dir, { recursive: true, force: true });
	}
});

test('the MCP server serves the live tool list and announces changes', async () => {
	const { mcpServer } = await import('../src/providers/acp/mcp.ts');
	const pending: string[] = [];
	const out: string[] = [];
	let wake: (() => void) | null = null;
	const transport = {
		write: (data: string) => out.push(data),
		lines: async function* () {
			for (;;) {
				while (pending.length) yield pending.shift()!;
				await new Promise<void>((resolve) => (wake = resolve));
				wake = null;
			}
		},
		closeStdin: async () => {},
		kill: async () => {},
	};
	const feed = (msg: unknown) => {
		pending.push(`${JSON.stringify(msg)}\n`);
		wake?.();
	};
	const waitFor = async (pred: () => boolean) => {
		for (let i = 0; i < 200; i++) {
			if (pred()) return;
			await new Promise((resolve) => setTimeout(resolve, 5));
		}
		throw new Error('timed out waiting for the MCP server');
	};
	let nextId = 0;
	const listed = async () => {
		const id = ++nextId;
		feed({ jsonrpc: '2.0', id, method: 'tools/list' });
		await waitFor(() => out.some((line) => line.includes(`"id":${id}`)));
		const reply = JSON.parse(out.find((line) => line.includes(`"id":${id}`))!) as { result: { tools: { name: string }[] } };
		return reply.result.tools.map((tool) => tool.name);
	};

	let tools = [{ name: 'read', description: 'Reads.', inputSchema: { type: 'object' } }];
	const server = mcpServer(transport, () => tools, async () => ({ content: [], isError: false }));
	assert.deepEqual(await listed(), ['read']);

	tools = [...tools, { name: 'write', description: 'Writes.', inputSchema: { type: 'object' } }];
	server.toolsChanged();
	await waitFor(() => out.some((line) => line.includes('list_changed')));
	assert.deepEqual(await listed(), ['read', 'write']);
	server.close();
});

test('readUsage takes cached tokens out of an input total that already holds them', async () => {
	const { readUsage } = await import('../src/providers/acp/runtime.ts');
	// Devin's numbers from a prod call: 22,707 in, 22,528 of them cached.
	assert.deepEqual(readUsage({ 'cognition.ai/inputTokens': 22_707, 'cognition.ai/cachedReadTokens': 22_528, 'cognition.ai/outputTokens': 201 }, 'cognition.ai'), {
		input: 179,
		output: 201,
		cacheRead: 22_528,
		cacheWrite: 0,
	});
	assert.deepEqual(readUsage({ used: 50_000, size: 262_144 }), { input: 50_000, output: 0, cacheRead: 0, cacheWrite: 0, occupancy: true });
	assert.equal(readUsage({ sessionUpdate: 'usage_update' }), null);
});

test('readUsage counts reasoning as output unless the grand total already holds it', async () => {
	const { readUsage } = await import('../src/providers/acp/runtime.ts');
	assert.equal(readUsage({ inputTokens: 1000, outputTokens: 40, thoughtTokens: 60, totalTokens: 1100 })?.output, 100);
	assert.equal(readUsage({ inputTokens: 1000, outputTokens: 40, thoughtTokens: 60 })?.output, 100);
	assert.equal(readUsage({ inputTokens: 1000, outputTokens: 100, thoughtTokens: 60, totalTokens: 1100 })?.output, 100);
});

test('settle leaves the last step what the turn total has that its steps did not book', async () => {
	const { settle } = await import('../src/providers/acp/runtime.ts');
	const total = { input: 30_000, output: 900, cacheRead: 120_000, cacheWrite: 0 };
	// Earlier steps booked 100K of context as input; 70K of it was cached, so it comes off the cache read.
	assert.deepEqual(settle(total, { input: 100_000, output: 0, cacheRead: 0, cacheWrite: 0 }), { input: 0, output: 900, cacheRead: 50_000, cacheWrite: 0 });
	assert.deepEqual(settle(total, { input: 10_000, output: 0, cacheRead: 0, cacheWrite: 0 }), { input: 20_000, output: 900, cacheRead: 120_000, cacheWrite: 0 });
	assert.deepEqual(settle(total, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }), total);
});

test('an agent that reports only each call\'s context gets the turn\'s output and cache on its last step', async () => {
	const delivered: RuntimeToolOutput[] = [];
	const { acp, mcp, conv, seen } = rig(async () => {
		await until(() => delivered.length > 0, 'a tool result');
		return delivered.shift()!;
	});
	conv.send([{ type: 'text', text: 'hi' }]);
	await answer(acp, 'initialize', { protocolVersion: 1, agentCapabilities: {}, authMethods: [{ id: 'devin-browser' }] });
	await answer(acp, 'authenticate', {});
	await answer(acp, 'session/new', { sessionId: 's', configOptions: [{ id: 'model', currentValue: 'swe-2-high', options: [{ value: 'swe-2-high' }] }] });
	await until(() => parse(acp.sent).some((m) => m.method === 'session/prompt'), 'session/prompt');
	const promptId = parse(acp.sent).find((m) => m.method === 'session/prompt')!.id;
	const deltas = () => seen.filter((e): e is Extract<RuntimeEvent, { type: 'message_delta' }> => e.type === 'message_delta');
	// The first call's context arrives while the session's own note keeps a step open.
	acp.incoming.push(update('s', { sessionUpdate: 'usage_update', used: 20_000, size: 1_000_000 }));
	await until(() => deltas().length === 1, 'the first call\'s context');
	const called = mcpCall(mcp, 'bash', { command: 'ls' });
	await until(() => seen.some((e) => e.type === 'message_stop'), 'the tool step to close');
	delivered.push({ content: [{ type: 'text', text: 'ok' }], isError: false });
	await called;
	// The second call reports before any output, between steps: it opens that call's step rather than being lost.
	const startsBefore = seen.filter((e) => e.type === 'message_start').length;
	acp.incoming.push(update('s', { sessionUpdate: 'usage_update', used: 25_000, size: 1_000_000 }));
	await until(() => seen.filter((e) => e.type === 'message_start').length === startsBefore + 1, 'the second call\'s step');
	// Its 20K shared with the call before is booked as read from the cache.
	assert.deepEqual(seen.at(-1), { type: 'message_delta', stopReason: null, usage: { input: 5000, output: 0, cacheRead: 20_000, cacheWrite: 0 } });
	const again = mcpCall(mcp, 'bash', { command: 'pwd' });
	await until(() => seen.filter((e) => e.type === 'message_stop').length === 2, 'the second tool step to close');
	delivered.push({ content: [{ type: 'text', text: 'ok' }], isError: false });
	await again;
	acp.incoming.push(update('s', { sessionUpdate: 'usage_update', used: 30_000, size: 1_000_000 }));
	acp.incoming.push(chunk('s', 'agent_message_chunk', 'Done.'));
	acp.incoming.push(JSON.stringify({ jsonrpc: '2.0', id: promptId, result: { stopReason: 'end_turn', usage: { inputTokens: 75_000, cachedReadTokens: 45_000, outputTokens: 300, thoughtTokens: 200, totalTokens: 75_500 } } }));
	await until(() => seen.some((e) => e.type === 'turn_end'), 'turn_end');
	// The steps booked 45K of context, 20K of it cached: the last step has the other 30K, 25K of it the rest of the cache.
	assert.deepEqual(deltas().at(-1)?.usage, { input: 5000, output: 500, cacheRead: 25_000, cacheWrite: 0 });
	// That share is billing, not the window: the step names the last call's context apart, and only that step does.
	const stops = seen.filter((e): e is Extract<RuntimeEvent, { type: 'message_stop' }> => e.type === 'message_stop');
	assert.deepEqual(
		stops.map((e) => e.context),
		[undefined, undefined, 30_000],
	);
	// Each step's usage as the bridge folds it: every delta in the step assigned over the one before.
	const steps: Partial<Record<string, number>>[] = [];
	for (const e of seen) {
		if (e.type === 'message_start') steps.push({ ...e.usage });
		if (e.type === 'message_delta') Object.assign(steps.at(-1)!, e.usage);
	}
	const sum = (key: string) => steps.reduce((n, u) => n + (u[key] ?? 0), 0);
	assert.equal(sum('cacheRead'), 45_000, 'the turn reads as cached as its total says');
	assert.equal(sum('input'), 30_000);
	assert.equal(sum('output'), 500);
	conv.close();
});

test('a turn measured call by call does not book its summed total onto the last step', async () => {
	const { acp, conv, seen } = rig(async () => ({ content: [], isError: false }));
	conv.send([{ type: 'text', text: 'hi' }]);
	await answer(acp, 'initialize', { protocolVersion: 1, agentCapabilities: {}, authMethods: [{ id: 'devin-browser' }] });
	await answer(acp, 'authenticate', {});
	await answer(acp, 'session/new', { sessionId: 's', configOptions: [{ id: 'model', currentValue: 'swe-2-high', options: [{ value: 'swe-2-high' }] }] });
	await until(() => parse(acp.sent).some((m) => m.method === 'session/prompt'), 'session/prompt');
	const promptId = parse(acp.sent).find((m) => m.method === 'session/prompt')!.id;
	acp.incoming.push(update('s', { sessionUpdate: 'usage_update', used: 30_000, size: 262_144, _meta: { 'cognition.ai/inputTokens': 30_000, 'cognition.ai/cachedReadTokens': 29_000, 'cognition.ai/outputTokens': 50 } }));
	acp.incoming.push(chunk('s', 'agent_message_chunk', 'Hello.'));
	acp.incoming.push(JSON.stringify({ jsonrpc: '2.0', id: promptId, result: { stopReason: 'end_turn', usage: { inputTokens: 900_000, cachedReadTokens: 880_000, outputTokens: 4000 } } }));
	await until(() => seen.some((e) => e.type === 'turn_end'), 'turn_end');
	const deltas = seen.filter((e): e is Extract<RuntimeEvent, { type: 'message_delta' }> => e.type === 'message_delta');
	assert.deepEqual(deltas[0]?.usage, { input: 1000, output: 50, cacheRead: 29_000, cacheWrite: 0 });
	assert.deepEqual(deltas.at(-1)?.usage, {}, 'the turn total is not added on top');
	conv.close();
});

test('a turn billed with no call context of its own names none, not the turn before\'s', async () => {
	const { acp, conv, seen } = rig(async () => ({ content: [], isError: false }));
	conv.send([{ type: 'text', text: 'hi' }]);
	await answer(acp, 'initialize', { protocolVersion: 1, agentCapabilities: {}, authMethods: [{ id: 'oauth-personal' }] });
	await answer(acp, 'authenticate', {});
	await answer(acp, 'session/new', { sessionId: 's', configOptions: [{ id: 'model', currentValue: 'gemini-4-neon', options: [{ value: 'gemini-4-neon' }] }] });
	const prompts = () => parse(acp.sent).filter((m) => m.method === 'session/prompt');
	const stops = () => seen.filter((e): e is Extract<RuntimeEvent, { type: 'message_stop' }> => e.type === 'message_stop');
	await until(() => prompts().length === 1, 'the first prompt');
	acp.incoming.push(update('s', { sessionUpdate: 'usage_update', used: 30_000, size: 1_000_000 }));
	acp.incoming.push(chunk('s', 'agent_message_chunk', 'One.'));
	acp.incoming.push(JSON.stringify({ jsonrpc: '2.0', id: prompts()[0].id, result: { stopReason: 'end_turn', usage: { inputTokens: 90_000, outputTokens: 300 } } }));
	await until(() => seen.filter((e) => e.type === 'turn_end').length === 1, 'the first turn_end');
	assert.equal(stops().at(-1)?.context, 30_000);
	conv.send([{ type: 'text', text: 'again' }]);
	await until(() => prompts().length === 2, 'the second prompt');
	acp.incoming.push(chunk('s', 'agent_message_chunk', 'Two.'));
	acp.incoming.push(JSON.stringify({ jsonrpc: '2.0', id: prompts()[1].id, result: { stopReason: 'end_turn', usage: { inputTokens: 2_600_000, outputTokens: 4000 } } }));
	await until(() => seen.filter((e) => e.type === 'turn_end').length === 2, 'the second turn_end');
	assert.equal(stops().at(-1)?.context, 0, 'the bill is no reading of the window');
	conv.close();
});

test('an agent that reports only its turn total still gets it, and a turn ending after a tool result answers that step', async () => {
	const delivered: RuntimeToolOutput[] = [];
	const { acp, mcp, conv, seen } = rig(async () => {
		await until(() => delivered.length > 0, 'a tool result');
		return delivered.shift()!;
	});
	conv.send([{ type: 'text', text: 'hi' }]);
	await answer(acp, 'initialize', { protocolVersion: 1, agentCapabilities: {}, authMethods: [{ id: 'devin-browser' }] });
	await answer(acp, 'authenticate', {});
	await answer(acp, 'session/new', { sessionId: 's', configOptions: [{ id: 'model', currentValue: 'swe-2-high', options: [{ value: 'swe-2-high' }] }] });
	await until(() => parse(acp.sent).some((m) => m.method === 'session/prompt'), 'session/prompt');
	const promptId = parse(acp.sent).find((m) => m.method === 'session/prompt')!.id;
	const called = mcpCall(mcp, 'bash', { command: 'ls' });
	await until(() => seen.some((e) => e.type === 'message_stop'), 'the tool step to close');
	delivered.push({ content: [{ type: 'text', text: 'ok' }], isError: false });
	await called;
	const stopsBefore = seen.filter((e) => e.type === 'message_stop').length;
	acp.incoming.push(JSON.stringify({ jsonrpc: '2.0', id: promptId, result: { stopReason: 'end_turn', usage: { inputTokens: 500, outputTokens: 20 } } }));
	await until(() => seen.some((e) => e.type === 'turn_end'), 'turn_end');
	assert.equal(seen.filter((e) => e.type === 'message_stop').length, stopsBefore + 1, 'the last step gets its own closing message');
	const last = [...seen].reverse().find((e): e is Extract<RuntimeEvent, { type: 'message_delta' }> => e.type === 'message_delta');
	assert.deepEqual(last?.usage, { input: 500, output: 20, cacheRead: 0, cacheWrite: 0 });
	conv.close();
});

test('ping and tools/list still answer while a tools/call is parked', async () => {
	let release: ((output: RuntimeToolOutput) => void) | null = null;
	const { acp, mcp, conv } = rig(() => new Promise((resolve) => (release = resolve)));
	conv.send([{ type: 'text', text: 'hi' }]);
	await answer(acp, 'initialize', { protocolVersion: 1, agentCapabilities: {}, authMethods: [] });
	await answer(acp, 'authenticate', {});
	await answer(acp, 'session/new', { sessionId: 's', configOptions: [] });
	await until(() => parse(acp.sent).some((m) => m.method === 'session/prompt'), 'session/prompt');
	const parked = mcpCall(mcp, 'bash', { command: 'sleep 600' });
	await until(() => parse(mcp.sent).some((m) => m.id === 101), 'tools/list before the call');
	await until(() => release !== null, 'tools/call to park');
	mcp.incoming.push(JSON.stringify({ jsonrpc: '2.0', id: 200, method: 'ping' }));
	mcp.incoming.push(JSON.stringify({ jsonrpc: '2.0', id: 201, method: 'tools/list', params: {} }));
	await until(() => parse(mcp.sent).some((m) => m.id === 200) && parse(mcp.sent).some((m) => m.id === 201), 'ping and tools/list during the call');
	release!({ content: [{ type: 'text', text: 'done' }], isError: false });
	await parked;
	conv.close();
});

test('a message sent while the agent waits on a tool goes back with that tool\'s result', async () => {
	let release: ((output: RuntimeToolOutput) => void) | null = null;
	const { acp, mcp, conv } = rig(() => new Promise((resolve) => (release = resolve)));
	conv.send([{ type: 'text', text: 'push the fix' }]);
	await answer(acp, 'initialize', { protocolVersion: 1, agentCapabilities: {}, authMethods: [] });
	await answer(acp, 'authenticate', {});
	await answer(acp, 'session/new', { sessionId: 's', configOptions: [] });
	await until(() => parse(acp.sent).some((m) => m.method === 'session/prompt'), 'session/prompt');
	const parked = mcpCall(mcp, 'bash', { command: 'git status' });
	await until(() => release !== null, 'tools/call to park');
	// The bridge's order: the result first, then the user's words, in one go.
	release!({ content: [{ type: 'text', text: 'clean' }], isError: false });
	conv.send([{ type: 'text', text: "Don't use GitHub directly" }]);
	const reply = (await parked).result as { content: { type: string; text: string }[] };
	assert.equal(reply.content[0]?.text, 'clean');
	assert.match(reply.content[1]?.text ?? '', /Don't use GitHub directly/);
	await sleep(20);
	assert.equal(parse(acp.sent).filter((m) => m.method === 'session/prompt').length, 1, 'no second prompt waits behind the turn');
	conv.close();
});

test('signing out drains compute, and a status check never touches it', async () => {
	let drained = 0;
	let spawned = 0;
	const runtime = acpRuntime(devinAgent, fakeAccount(), {
		spawn: async () => {
			spawned += 1;
			throw new Error('unused');
		},
		drain: () => void (drained += 1),
	});
	await runtime.status();
	await runtime.listModels();
	assert.equal(spawned, 0);
	await runtime.signOut!();
	assert.equal(drained, 1);
});

test('the agent\'s file reads become Anton tool steps, and Anton\'s instructions open the first prompt', async () => {
	const READ: RuntimeTool = { name: 'read', description: 'Read a file', inputSchema: { type: 'object', properties: { path: { type: 'string' } } } };
	const calls: string[] = [];
	const acp = fakeChannel();
	const mcp = fakeChannel();
	const proc: AcpProcess = { acp: acp.transport, mcp: mcp.transport, writeFile: async () => undefined, close: async () => undefined, stderrTail: () => '' };
	const conv = acpRuntime(devinAgent, fakeAccount(), { spawn: async () => proc }).open({
		model: 'swe-2-high',
		instructions: 'Be brief.',
		tools: [READ],
		effort: null,
		callTool: async (_id, name) => {
			calls.push(name);
			return { content: [{ type: 'text', text: '1→export const a = 1;' }], isError: false };
		},
	});
	const seen: RuntimeEvent[] = [];
	void (async () => {
		for await (const event of conv.events) seen.push(event);
	})();
	conv.send([{ type: 'text', text: 'hi' }]);
	await until(() => parse(acp.sent).some((m) => m.method === 'initialize'), 'initialize');
	const init = parse(acp.sent).find((m) => m.method === 'initialize')!.params as { clientCapabilities: unknown };
	assert.deepEqual(init.clientCapabilities, { fs: { readTextFile: true, writeTextFile: true }, terminal: true });
	await answer(acp, 'initialize', { protocolVersion: 1, agentCapabilities: {}, authMethods: [] });
	await answer(acp, 'authenticate', {});
	await answer(acp, 'session/new', { sessionId: 's', configOptions: [] });
	await until(() => parse(acp.sent).some((m) => m.method === 'session/prompt'), 'session/prompt');
	const prompt = parse(acp.sent).find((m) => m.method === 'session/prompt')!.params as { prompt: { text?: string }[] };
	const opening = prompt.prompt[0]?.text ?? '';
	assert.match(opening, /^<instructions>\nYou are working for Anton\./);
	assert.match(opening, /cannot see the repository/);
	assert.match(opening, /Anton's tools \(MCP server "anton", called through mcp_call_tool; \? marks an optional argument\):\n- read\(path\?\): Read a file\n\nBe brief\.\n<\/instructions>$/);
	assert.equal(prompt.prompt[1]?.text, 'hi');

	acp.incoming.push(JSON.stringify({ jsonrpc: '2.0', id: 900, method: 'fs/read_text_file', params: { sessionId: 's', path: '/work/src/a.ts' } }));
	await until(() => parse(acp.sent).some((m) => m.id === 900), 'the read answer');
	assert.deepEqual(parse(acp.sent).find((m) => m.id === 900)?.result, { content: 'export const a = 1;' });
	assert.deepEqual(calls, ['read']);
	const use = seen.find((e): e is Extract<RuntimeEvent, { type: 'block_start' }> => e.type === 'block_start' && e.block.type === 'tool_use');
	assert.equal(use?.block.type === 'tool_use' && use.block.name, 'read');
	const json = seen.find((e): e is Extract<RuntimeEvent, { type: 'block_delta' }> => e.type === 'block_delta' && Boolean(e.json));
	assert.equal(json?.json, '{"path":"src/a.ts","limit":2000}');
	conv.close();
});

async function started(acp: ReturnType<typeof fakeChannel>, conv: { send(content: { type: 'text'; text: string }[]): void }) {
	conv.send([{ type: 'text', text: 'add highlighting' }]);
	await answer(acp, 'initialize', { protocolVersion: 1, agentCapabilities: {}, authMethods: [] });
	await answer(acp, 'authenticate', {});
	await answer(acp, 'session/new', { sessionId: 's', configOptions: [] });
	await until(() => parse(acp.sent).some((m) => m.method === 'session/prompt'), 'session/prompt');
}

test('a message no tool result carries cancels the turn, and the same reply goes on with it', async (t) => {
	const saved = { ...steerTiming };
	Object.assign(steerTiming, { steerMs: 30, watchMs: 10 });
	t.after(() => Object.assign(steerTiming, saved));
	const { acp, conv, seen } = rig(async () => ({ content: [], isError: false }));
	await started(acp, conv);
	acp.incoming.push(chunk('s', 'agent_thought_chunk', 'thinking about Shiki'));
	await until(() => seen.some((e) => e.type === 'block_delta'), 'thinking');
	conv.send([{ type: 'text', text: "Doesn't pierre diffs handle the highlighting?" }]);
	await until(() => parse(acp.sent).some((m) => m.method === 'session/cancel'), 'session/cancel');
	await answer(acp, 'session/prompt', { stopReason: 'cancelled' });
	await until(() => parse(acp.sent).filter((m) => m.method === 'session/prompt').length === 2, 'the second prompt');
	const second = parse(acp.sent).filter((m) => m.method === 'session/prompt')[1]!.params as { prompt: { text?: string }[] };
	assert.match(second.prompt[0]?.text ?? '', /stopped your turn[\s\S]*<user_message>\nDoesn't pierre diffs handle the highlighting\?\n<\/user_message>/);
	assert.equal(seen.filter((e) => e.type === 'message_stop' || e.type === 'turn_end').length, 0, 'the reply has not ended');
	await answer(acp, 'session/prompt', { stopReason: 'end_turn' });
	await until(() => seen.some((e) => e.type === 'turn_end'), 'turn_end');
	assert.equal(seen.filter((e) => e.type === 'turn_end').length, 1);
	conv.close();
});

test('a message that comes as the turn ends goes on in the same reply, not a prompt nothing reads', async () => {
	const { acp, conv, seen } = rig(async () => ({ content: [], isError: false }));
	await started(acp, conv);
	conv.send([{ type: 'text', text: 'also cover deletions' }]);
	await answer(acp, 'session/prompt', { stopReason: 'end_turn' });
	await until(() => parse(acp.sent).filter((m) => m.method === 'session/prompt').length === 2, 'the second prompt');
	const second = parse(acp.sent).filter((m) => m.method === 'session/prompt')[1]!.params as { prompt: { text?: string }[] };
	assert.match(second.prompt[0]?.text ?? '', /also cover deletions/);
	assert.equal(seen.filter((e) => e.type === 'turn_end').length, 0);
	await answer(acp, 'session/prompt', { stopReason: 'end_turn' });
	await until(() => seen.some((e) => e.type === 'turn_end'), 'turn_end');
	conv.close();
});

test('a message sent during a turn that fails opens the next prompt instead of being lost', async () => {
	const { acp, conv, seen } = rig(async () => ({ content: [], isError: false }));
	await started(acp, conv);
	conv.send([{ type: 'text', text: 'use the existing theme' }]);
	const first = parse(acp.sent).filter((m) => m.method === 'session/prompt').at(-1)!;
	acp.incoming.push(JSON.stringify({ jsonrpc: '2.0', id: first.id, error: { code: -32603, message: 'model overloaded' } }));
	await until(() => seen.some((e) => e.type === 'turn_end'), 'turn_end');
	assert.ok(seen.some((e) => e.type === 'error'));
	conv.send([{ type: 'text', text: 'try again' }]);
	await until(() => parse(acp.sent).filter((m) => m.method === 'session/prompt').length === 2, 'the next prompt');
	const next = parse(acp.sent).filter((m) => m.method === 'session/prompt')[1]!.params as { prompt: { text?: string }[] };
	const text = next.prompt.map((part) => part.text ?? '').join('\n');
	assert.match(text, /failed before you could read it[\s\S]*<user_message>\nuse the existing theme\n<\/user_message>[\s\S]*try again/);
	conv.close();
});

test('the tool list names each tool as the agent calls it, with its arguments and first sentence', () => {
	const tools = [
		{ name: 'check_preview', description: 'Check a port through Preview. Long details follow.', inputSchema: { type: 'object', properties: { port: { type: 'number' } }, required: ['port'] } },
		{ name: 'check_job', description: 'A job status', inputSchema: { type: 'object', properties: { job: {}, wait: {} }, required: ['job'] } },
	];
	assert.equal(
		toolCatalog(tools, devinAgent),
		'Anton\'s tools (MCP server "anton", called through mcp_call_tool; ? marks an optional argument):\n- check_preview(port): Check a port through Preview.\n- check_job(job, wait?): A job status',
	);
	// agy sees each MCP tool by its own name.
	assert.equal(toolCatalog(tools.slice(1), { mcpServerName: 'anton', mcpToolName: (tool) => `mcp_anton_${tool}` }), 'Anton\'s tools (MCP server "anton"; ? marks an optional argument):\n- mcp_anton_check_job(job, wait?): A job status');
	// A list or object argument shows its fields: told only `more?`, agy sent read's more as a list of paths.
	const read = {
		name: 'read',
		description: 'Read a file.',
		inputSchema: {
			type: 'object',
			properties: {
				path: { type: 'string' },
				more: { type: 'array', items: { type: 'object', properties: { path: { type: 'string' }, offset: { type: 'number' }, limit: { type: 'number' } }, required: ['path'] } },
				tags: { type: 'array', items: { type: 'string' } },
				where: { type: 'object', properties: { repo: { type: 'string' } } },
			},
			required: ['path'],
		},
	};
	assert.equal(
		toolCatalog([read], { mcpServerName: 'anton', mcpToolName: (tool) => `mcp_anton_${tool}` }),
		'Anton\'s tools (MCP server "anton"; ? marks an optional argument):\n- mcp_anton_read(path, more?: [{path, offset?, limit?}], tags?, where?: {repo?}): Read a file.',
	);
	assert.equal(cut('First sentence here. Second sentence runs on.', 30), 'First sentence here.');
	assert.equal(cut('No stop anywhere in this long text', 10), 'No stop a…');
	assert.equal(cut('short', 20), 'short');
});

const NEEDS: RuntimeTool = {
	name: 'bash',
	description: 'Run a command',
	inputSchema: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] },
};
const READ_PATH: RuntimeTool = {
	name: 'read',
	description: 'Read a file',
	inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
};

/** A Devin conversation through to its first prompt, with tools that need arguments. */
async function devinRig() {
	const names: string[] = [];
	const r = rig(async (_id, name) => {
		names.push(name);
		return { content: [{ type: 'text', text: 'ok' }], isError: false };
	}, 'swe-2-high', devinAgent, null, [NEEDS, READ_PATH]);
	await started(r.acp, r.conv);
	/** Each call Anton ran, with the arguments its tool step carried. */
	const calls = async (count = names.length) => {
		const deltas = () => r.seen.filter((e): e is Extract<RuntimeEvent, { type: 'block_delta' }> => e.type === 'block_delta' && Boolean(e.json));
		await until(() => deltas().length >= count, 'the tool steps');
		return names.map((name, i) => ({ name, json: deltas()[i]?.json ?? '' }));
	};
	return { ...r, calls, names };
}

test('Devin is told to call Anton\'s tools through mcp_call_tool with an arguments object, listing them once, and where the repository is', async () => {
	const { acp, conv } = await devinRig();
	const opening = (parse(acp.sent).find((m) => m.method === 'session/prompt')!.params as { prompt: { text?: string }[] }).prompt[0]?.text ?? '';
	assert.match(opening, /Your working directory, \/work, is the task's repository/);
	assert.match(opening, /mcp_call_tool\(server_name: "anton", tool_name: "bash", arguments: \{"command":"…"\}\)/);
	assert.match(opening, /call mcp_list_tools with server_name "anton" once/);
	assert.doesNotMatch(opening, /need not list them|mcp__anton__/);
	conv.close();
});

test('arguments written as a JSON string, or wrapped once more, still reach the tool, and jail paths become the repository\'s', async () => {
	const { mcp, conv, calls } = await devinRig();
	await mcpCall(mcp, 'bash', '{"command":"ls"}');
	await mcpCall(mcp, 'bash', { arguments: { command: 'pwd' } }, 2);
	await mcpCall(mcp, 'read', { path: '/work/src/a.ts' }, 3);
	assert.deepEqual(await calls(3), [
		{ name: 'bash', json: '{"command":"ls"}' },
		{ name: 'bash', json: '{"command":"pwd"}' },
		{ name: 'read', json: '{"path":"src/a.ts"}' },
	]);
	conv.close();
});

test('a call without arguments takes them from Devin\'s record of the call when it has them as a string', async () => {
	const { acp, mcp, conv, calls } = await devinRig();
	acp.incoming.push(
		update('s', {
			sessionUpdate: 'tool_call',
			toolCallId: 'tc-1',
			title: 'Calling bash from anton',
			kind: 'other',
			rawInput: { server_name: 'anton', tool_name: 'bash', arguments: '{"command":"npm test"}' },
		}),
	);
	const result = await mcpCall(mcp, 'bash', {});
	assert.equal((result.result as { isError?: boolean }).isError, false);
	assert.deepEqual(await calls(1), [{ name: 'bash', json: '{"command":"npm test"}' }]);
	conv.close();
});

test('a call without arguments, and no record to take them from, tells Devin the shape without a failed step', async () => {
	const { acp, mcp, conv, names, seen } = await devinRig();
	// A record whose arguments were an object reached Anton whole, so it is never taken for another call.
	acp.incoming.push(
		update('s', {
			sessionUpdate: 'tool_call',
			toolCallId: 'tc-0',
			title: 'Calling bash from anton',
			rawInput: { server_name: 'anton', tool_name: 'bash', arguments: { command: 'ls' } },
		}),
	);
	const result = (await mcpCall(mcp, 'bash', {})).result as { isError?: boolean; content: { text: string }[] };
	assert.equal(result.isError, true);
	assert.match(result.content[0]!.text, /got no arguments, and it needs command\. Put them inside arguments, as an object: mcp_call_tool\(server_name: "anton", tool_name: "bash", arguments: \{"command":"…"\}\)/);
	assert.deepEqual(names, []);
	assert.equal(seen.filter((e) => e.type === 'block_start' && e.block.type === 'tool_use').length, 0);
	assert.ok(!seen.some((e) => e.type === 'block_delta' && /Calling bash from anton/.test(e.thinking ?? '')), 'Anton\'s own tool is not echoed as a native one');
	conv.close();
});

test('concurrent MCP tool calls batch into a single assistant step before running', async () => {
	const delivered = new Map<string, RuntimeToolOutput>();
	const { acp, mcp, conv, seen } = rig(
		async (id, name) => {
			await until(() => delivered.has(id), `result for ${name}`);
			return delivered.get(id)!;
		},
		'swe-2-high',
		devinAgent,
		null,
		[READ_PATH],
	);
	await started(acp, conv);
	mcp.incoming.push(JSON.stringify({ jsonrpc: '2.0', id: 100, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'agent', version: '0' } } }));
	await until(() => parse(mcp.sent).some((m) => m.id === 100), 'mcp init');
	mcp.incoming.push(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }));

	// Fire two read calls back-to-back in the same tick.
	mcp.incoming.push(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'read', arguments: { path: 'a.ts' } } }));
	mcp.incoming.push(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'read', arguments: { path: 'b.ts' } } }));

	await until(() => seen.some((e) => e.type === 'message_stop'), 'batched tool step to close');
	const starts = seen.filter((e) => e.type === 'message_start');
	const stops = seen.filter((e) => e.type === 'message_stop');
	const toolUses = seen.filter((e): e is Extract<RuntimeEvent, { type: 'block_start' }> => e.type === 'block_start' && e.block.type === 'tool_use');
	assert.equal(starts.length, 1, 'both calls share one synthetic message');
	assert.equal(stops.length, 1, 'one message_stop closes the batch');
	assert.equal(toolUses.length, 2);

	delivered.set((toolUses[0]!.block as { id: string }).id, { content: [{ type: 'text', text: 'A' }], isError: false });
	delivered.set((toolUses[1]!.block as { id: string }).id, { content: [{ type: 'text', text: 'B' }], isError: false });
	await until(() => parse(mcp.sent).some((m) => m.id === 1) && parse(mcp.sent).some((m) => m.id === 2), 'both MCP results returned');
	conv.close();
});

test('an agent that runs tool calls one at a time is asked to gather reads and searches into one call', () => {
	const tools: RuntimeTool[] = [
		{ name: 'read', description: 'Read a file', inputSchema: { type: 'object', properties: { path: { type: 'string' }, more: { type: 'array' } }, required: ['path'] } },
		{ name: 'grep', description: 'Search', inputSchema: { type: 'object', properties: { pattern: { type: 'string' } }, required: ['pattern'] } },
	];
	const agent = { mcpServerName: 'anton', workdir: '/work' };
	assert.doesNotMatch(acpNotes(agent, tools), /one at a time/);
	const notes = acpNotes({ ...agent, callsOneAtATime: true }, tools);
	assert.match(notes, /run one at a time[^\n]*one read call[^\n]*more list[^\n]*one grep with a pattern such as a\|b\|c/);
	// A read without more is not told to use it.
	assert.doesNotMatch(acpNotes({ ...agent, callsOneAtATime: true }, [{ ...tools[0], inputSchema: { type: 'object', properties: { path: {} } } }]), /more list/);
});

test('an agent with a result budget is told to keep each call under it, and its results are cut to it', async () => {
	const tools: RuntimeTool[] = [{ name: 'read', description: 'Read a file', inputSchema: { type: 'object', properties: { path: { type: 'string' }, more: { type: 'array' } }, required: ['path'] } }];
	const agent = { mcpServerName: 'anton', workdir: '/work', callsOneAtATime: true };
	assert.doesNotMatch(acpNotes(agent, tools), /under about/);
	assert.match(acpNotes({ ...agent, resultBytes: 9_500 }, tools), /one read call[^\n]*Keep each call's result under about 9 KB \(about 240 lines of code\)/);

	const lines = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => `${from + i}→${'z'.repeat(60)}`).join('\n');
	let from = 1;
	const { acp, mcp, conv } = rig(async () => ({ content: [{ type: 'text', text: lines(from, 600) }], isError: false }), 'swe-2-high', { ...devinAgent, resultBytes: 9_500 }, null, tools);
	conv.send([{ type: 'text', text: 'read' }]);
	await answer(acp, 'initialize', { protocolVersion: 1, agentCapabilities: {}, authMethods: [] });
	await answer(acp, 'authenticate', {});
	await answer(acp, 'session/new', { sessionId: 's', configOptions: [] });
	const first = JSON.stringify(await mcpCall(mcp, 'read', { path: 'src/a.ts' }));
	const cut = Number(/Read next: src\/a\.ts from offset (\d+)/.exec(first)?.[1]);
	assert.ok(cut > 100 && cut < 600, first.slice(-300));
	from = cut;
	mcp.incoming.push(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'read', arguments: { path: 'src/a.ts', offset: cut } } }));
	await until(() => parse(mcp.sent).some((m) => m.id === 2), 'second read');
	const second = JSON.stringify(parse(mcp.sent).find((m) => m.id === 2));
	assert.match(second, new RegExp(`${cut}→z`), 'lines past the cut were never seen, so the ledger sends them');
	assert.doesNotMatch(second, /unchanged since you read them/);
	conv.close();
});

test('the session-ready line says what config the agent took, and which value it does not offer', async () => {
	const agent = { ...devinAgent, effortConfigId: 'thought_level', sessionConfig: { mode: 'auto' } };
	const { acp, conv, seen } = rig(async () => ({ content: [], isError: false }), 'swe-2-high', agent, 'high');
	const warn = console.warn;
	const warned: string[] = [];
	console.warn = (...args: unknown[]) => void warned.push(args.join(' '));
	try {
		conv.send([{ type: 'text', text: 'hi' }]);
		await answer(acp, 'initialize', { protocolVersion: 1, agentCapabilities: {}, authMethods: [] });
		await answer(acp, 'authenticate', {});
		await answer(acp, 'session/new', {
			sessionId: 's',
			configOptions: [
				{ id: 'model', currentValue: 'swe-2-high', options: [{ value: 'swe-2-high' }] },
				{ id: 'thought_level', currentValue: 'medium', options: [{ value: 'medium' }, { value: 'high' }] },
				{ id: 'mode', currentValue: 'default', options: [{ value: 'default' }, { value: 'accept-edits' }, { value: 'plan' }] },
			],
		});
		await answer(acp, 'session/set_config_option', {});
		await until(() => parse(acp.sent).some((m) => m.method === 'session/prompt'), 'session/prompt');
	} finally {
		console.warn = warn;
	}
	const thinking = seen.map((e) => (e.type === 'block_delta' ? (e.thinking ?? '') : '')).join('');
	assert.match(thinking, /session ready in [\d.]+s \(thought_level high, mode auto: not offered, stays default \(offers default, accept-edits, plan\)\)/);
	assert.match(warned.join('\n'), /\[acp\] Devin session config: .*mode auto: not offered/);
	conv.close();
});

test('an agent whose own tools stay in its jail is sent to Anton\'s tools for the repository', () => {
	const tool = (name: string): RuntimeTool => ({ name, description: name, inputSchema: { type: 'object', properties: {} } });
	const agent = { mcpServerName: 'anton', workdir: '/work' };
	// Devin's own reads reach the repository through the bridge, and its notes say so.
	assert.match(acpNotes(agent, [tool('read')]), /Your own file reads, writes and shell commands run in the task's sandbox/);
	const notes = acpNotes({ ...agent, ownToolsJailed: true }, ['read', 'grep', 'edit', 'bash'].map(tool));
	assert.doesNotMatch(notes, /Your own file reads, writes and shell commands run in the task's sandbox/);
	assert.match(notes, /\/work, is empty/);
	assert.match(notes, /only through Anton's tools listed below: read, grep to look, edit to change files, bash to run commands\./);
	// What it reads stays in its context and goes again with every call, so it is asked to read ranges, not whole files.
	assert.match(notes, /stays in your context[^\n]*find the place with grep[^\n]*offset and limit[^\n]*outline[^\n]*\. Read a whole file only when you need all of it/);
	// Plan mode has no edit, write or bash; the note names only what is there.
	assert.match(acpNotes({ ...agent, ownToolsJailed: true }, ['read', 'glob'].map(tool)), /listed below: read, glob to look\./);
});
