import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { createClient } from '@libsql/client';
import type { ModelInfo, SubscriptionProvider } from '../src/core/ports.ts';

const dir = mkdtempSync(path.join(os.tmpdir(), 'anton-context-'));
process.env.ANTON_DATA_DIR = dir;
after(() => rmSync(dir, { recursive: true, force: true }));

const { agentCompaction, COMPACTION_SUMMARY_EFFORT, compactionFor, compactionReserve, contextView, keptAfterCompaction, measureRequest, recordContext, scaleParts, steadyParts } = await import('../src/services/context/context-usage.ts');
const { backfillLatestInputs, recordLatestInput } = await import('../src/services/tasks/latest-input.ts');
const { planUsage, recordPlanLimit, resetSubscriptionsForTests } = await import('../src/services/models/subscriptions.ts');
const { setProviders } = await import('../src/providers/index.ts');
const { upsertProject } = await import('../src/db/projects.ts');
const { insertSession, getSessionRecord, addSessionUsage } = await import('../src/db/sessions.ts');
const { setSetting } = await import('../src/db/settings.ts');
const { compactionCeilingFor } = await import('../src/services/models/general.ts');

const model = (id: string, contextLength: number, maxOutput: number | null): ModelInfo => ({
	id,
	name: id,
	vendor: 'OpenAI',
	description: '',
	createdAt: 0,
	contextLength,
	maxOutput,
	price: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	vision: false,
	reasoning: [],
	defaultReasoning: 'off',
});

const plan: SubscriptionProvider = {
	id: 'chatgpt',
	name: 'ChatGPT',
	gateway: 'openai',
	startLogin: () => {
		throw new Error('unused');
	},
	refresh: async (credential) => credential,
	listModels: async () => [],
};

setProviders({
	sandbox: {} as never,
	store: {} as never,
	git: {} as never,
	models: { name: 'openrouter', list: async () => [{ ...model('openrouter/openai/gpt-6-luna', 272_000, 128_000), price: { input: 1, output: 4, cacheRead: 0.1, cacheWrite: 0 } }, { ...model('openrouter/acme/x', 1000, null), price: { input: 1, output: 4, cacheRead: 0, cacheWrite: 0 } }, model('antigravity/gemini-4-neon', 1_000_000, 65_536)] },
	subscriptions: [plan],
});

async function task(id: string) {
	const project = await upsertProject('acme/demo', 'main');
	await insertSession({ id, projectId: project.id, title: 'First question', model: 'openai/gpt-6-luna', reasoning: null, branch: 'main', baseBranch: 'main', baseSha: 'abc', planMode: false });
}

test('a request is measured in parts: the skills list apart from the rest of the system prompt, and MCP tools apart from the agent’s own', () => {
	const parts = measureRequest({
		systemPrompt: `You are Anton.\n\n## Available Skills\n\n- **review** — Review code\n\n## Available Agents\n\nexplorer`,
		tools: [{ name: 'read_file' }, { name: 'mcp__web__search' }, { name: 'mcp__web__fetch' }],
		messages: [{ role: 'user', content: 'hello there' }],
	});
	assert.ok(parts.skills > 0 && parts.systemPrompt > 0);
	assert.ok(parts.mcpTools > parts.tools, 'two MCP tools against one of its own');
	assert.ok(parts.messages > 0);
	assert.deepEqual(measureRequest({ systemPrompt: 'Plain', messages: [] }).skills, 0);

	const withImage = measureRequest({
		systemPrompt: 'Plain',
		messages: [{ role: 'user', content: [{ type: 'text', text: 'Look at this' }, { type: 'image', data: 'A'.repeat(400_000), mimeType: 'image/png' }] }],
	});
	assert.ok(withImage.messages > 1_600 && withImage.messages < 2_000, `expected IMAGE_TOKENS instead of base64 chars, got ${withImage.messages}`);

	const alwaysOnly = measureRequest({
		systemPrompt: `You are Anton.\n\n<always_on_skills>\n${'rules '.repeat(80)}\n</always_on_skills>`,
		messages: [],
	});
	assert.ok(alwaysOnly.skills > 100 && alwaysOnly.systemPrompt < 10, `expected always_on_skills under skills, got ${JSON.stringify(alwaysOnly)}`);

	const both = measureRequest({
		systemPrompt: `You are Anton.\n\n## Available Skills\n\n- **review** — Review code\n\n## Available Agents\n\nexplorer\n\n<always_on_skills>\n${'be terse '.repeat(40)}\n</always_on_skills>`,
		messages: [],
	});
	assert.ok(both.skills > alwaysOnly.skills * 0.5 && both.systemPrompt < 20, `expected both sections under skills, got ${JSON.stringify(both)}`);
});

test('the parts are scaled to the count the provider gave, in whole tokens that add up exactly', () => {
	const parts = scaleParts({ messages: 300, tools: 100, systemPrompt: 50, skills: 25, mcpTools: 25 }, 10_001);
	assert.equal(parts.reduce((sum, part) => sum + part.tokens, 0), 10_001);
	assert.equal(parts.find((part) => part.key === 'tools')?.tokens, 2000);
	assert.deepEqual(scaleParts({ messages: 0, tools: 0, systemPrompt: 0, skills: 0, mcpTools: 0 }, 50)[0], { key: 'messages', tokens: 50 });
});

test('the unchanging parts keep the tokens they were first given while their key holds', () => {
	const estimates = { messages: 100, tools: 100, systemPrompt: 100, skills: 50, mcpTools: 50 };
	const first = steadyParts(estimates, 400, 'k', null);
	const later = steadyParts({ ...estimates, messages: 1000 }, 2000, 'k', first.held);
	assert.deepEqual(
		later.parts.filter((part) => part.key !== 'messages'),
		first.parts.filter((part) => part.key !== 'messages'),
	);
	assert.equal(later.parts.find((part) => part.key === 'messages')?.tokens, 2000 - 300);
	assert.notDeepEqual(steadyParts(estimates, 2000, 'other', first.held).held, first.held, 'a changed prompt or model is scaled afresh');
	assert.equal(steadyParts(estimates, 100, 'k', first.held).parts.reduce((sum, part) => sum + part.tokens, 0), 100, 'and so is a count smaller than they were given');
});

test('room is kept for the next reply as the runtime does: up to 20K, no more than the model writes, a third of a small window', () => {
	assert.equal(compactionReserve(272_000, 128_000), 20_000);
	assert.equal(compactionReserve(272_000, 8_000), 8_000);
	assert.equal(compactionReserve(8_000, 4_096), 2_666);
	assert.equal(compactionReserve(200_000, null), 20_000);
});

test('a ceiling compacts a large window sooner, and leaves a window that fills first alone', () => {
	assert.equal(compactionReserve(1_000_000, 384_000, 200_000), 800_000, 'a 1M model compacts at 200K');
	assert.equal(compactionReserve(200_000, null, 200_000), 20_000, 'a 200K window still keeps room for the reply');
	assert.equal(compactionReserve(128_000, 16_000, 400_000), 16_000);
	assert.equal(compactionReserve(1_000_000, 384_000, null), 20_000, 'no ceiling waits for the window');

	const models = [model('opencode-go/deepseek-v4-pro', 1_000_000, 384_000), model('openai/gpt-6-luna', 200_000, 128_000), model('cursor/grok-4.7', 0, null)];
	const low = { reasoning: COMPACTION_SUMMARY_EFFORT };
	assert.deepEqual(compactionFor('opencode-go/deepseek-v4-pro', 200_000, models), { reserveTokens: 800_000, keepRecentTokens: 40_000, ...low });
	assert.deepEqual(compactionFor('opencode-go/deepseek-v4-pro#sort=price', 400_000, models), { reserveTokens: 600_000, keepRecentTokens: 40_000, ...low }, 'a route is no model of its own');
	assert.deepEqual(compactionFor('opencode-go/deepseek-v4-pro', null, models), { keepRecentTokens: 40_000, ...low }, 'the runtime keeps its own point');
	assert.deepEqual(compactionFor('openai/gpt-6-luna', 200_000, models), { keepRecentTokens: 36_000, ...low }, 'the window fills first');
	assert.deepEqual(compactionFor('cursor/grok-4.7', 200_000, models), low, 'an unknown window leaves the point to the runtime');
	assert.deepEqual(compactionFor('openrouter/unlisted', 200_000, models), low);
});

test('with no compaction model the task’s own model writes the summary at low effort, and nothing else changes', () => {
	assert.equal(COMPACTION_SUMMARY_EFFORT, 'low');
	const models = [model('opencode-go/deepseek-v4-pro', 1_000_000, 384_000), model('openai/gpt-6-luna', 200_000, 128_000), model('claude-code/claude-opus-5-5', 1_000_000, 128_000)];
	for (const [id, ceiling] of [['opencode-go/deepseek-v4-pro', 200_000], ['opencode-go/deepseek-v4-pro', null], ['openai/gpt-6-luna', 200_000], ['claude-code/claude-opus-5-5', 200_000]] as const) {
		const own = compactionFor(id, ceiling, models, null, null);
		// No model is named: Flue's patched summary call then uses the conversation's own model with this effort.
		assert.equal(own.model, undefined, id);
		assert.equal(own.reasoning, 'low', id);
		// When and how much is kept word for word is what it was, chosen model or not.
		const chosen = compactionFor(id, ceiling, models, 'openrouter/fast', 'medium');
		assert.deepEqual({ reserveTokens: own.reserveTokens, keepRecentTokens: own.keepRecentTokens }, { reserveTokens: chosen.reserveTokens, keepRecentTokens: chosen.keepRecentTokens }, id);
	}
	// An effort with no model chosen is never stored (`backgroundReasoning` answers null), but would not displace the default either.
	assert.equal(compactionFor('openai/gpt-6-luna', 200_000, models, null, 'high').reasoning, 'low');
});

test('Claude Code’s models compact at their own point, and a compaction model brings the effort picked with it', () => {
	const models = [model('claude-code/claude-opus-5-5', 1_000_000, 128_000), model('opencode-go/deepseek-v4-pro', 1_000_000, 384_000)];
	const settings = { compactAt: 400_000 as const, claudeCodeCompactAt: 200_000 as const };
	assert.equal(compactionCeilingFor('claude-code/claude-opus-5-5', settings), 200_000);
	assert.equal(compactionCeilingFor('opencode-go/deepseek-v4-pro', settings), 400_000, 'other models keep Compact at');
	assert.deepEqual(compactionFor('claude-code/claude-opus-5-5', compactionCeilingFor('claude-code/claude-opus-5-5', settings), models, null, null), {
		reserveTokens: 800_000,
		keepRecentTokens: 40_000,
		reasoning: COMPACTION_SUMMARY_EFFORT,
	});
	// A compaction model chosen is used exactly as before, with its effort or with none (the runtime's high).
	assert.deepEqual(compactionFor('opencode-go/deepseek-v4-pro', 400_000, models, 'openrouter/fast', 'low'), {
		reserveTokens: 600_000,
		keepRecentTokens: 40_000,
		model: 'openrouter/fast',
		reasoning: 'low',
	});
	assert.deepEqual(compactionFor('opencode-go/deepseek-v4-pro', 400_000, models, 'openrouter/fast', null), { reserveTokens: 600_000, keepRecentTokens: 40_000, model: 'openrouter/fast' });
});

test('a compaction keeps a fifth of the context it compacts at, between the runtime’s 8K and 40K', () => {
	assert.equal(keptAfterCompaction(100_000), 20_000);
	assert.equal(keptAfterCompaction(180_000), 36_000);
	assert.equal(keptAfterCompaction(800_000), 40_000);
	assert.equal(keptAfterCompaction(20_000), 8_000);
});

test('the main conversation’s last call sets the task’s context; subagents, the reviewer and compaction leave it alone', async () => {
	await task('ctx');
	assert.deepEqual(await contextView('ctx'), { model: null, window: 0, used: 0, autocompactAt: 0, parts: [], at: null, task: { calls: 0, tokens: 0 } });
	const request = { providerId: 'openrouter', requestedModel: 'openai/gpt-6-luna', input: { systemPrompt: 'You are Anton.', tools: [{ name: 'read_file' }], messages: [{ role: 'user', content: 'hi' }] } };
	const base = { instanceId: 'ctx', agentName: 'Coder', session: 'default', purpose: 'agent', turnId: 't1' };
	await recordContext({ type: 'turn_request', ...base, request });
	await recordContext({ type: 'turn', ...base, request, response: { usage: { input: 9000, output: 1000, cacheRead: 2000, cacheWrite: 0, totalTokens: 12_000 } } });
	const view = await contextView('ctx');
	assert.equal(view.model, 'openrouter/openai/gpt-6-luna');
	assert.equal(view.used, 12_000);
	assert.equal(view.window, 272_000);
	assert.equal(view.autocompactAt, 200_000, 'the ceiling from Settings › General comes before the window less its reserve');
	assert.equal(view.parts.reduce((sum, part) => sum + part.tokens, 0), 12_000);
	assert.ok(view.parts.find((part) => part.key === 'messages')!.tokens >= 1000, 'the reply counts with the messages');

	for (const other of [
		{ ...base, session: 'task:default:sub-1', turnId: 't2' },
		{ ...base, taskId: 'sub-1', turnId: 't3' },
		{ ...base, agentName: 'Reviewer', turnId: 't4' },
		{ ...base, purpose: 'compaction', turnId: 't5' },
	]) {
		await recordContext({ type: 'turn_request', ...other, request });
		await recordContext({ type: 'turn', ...other, request, response: { usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2 } } });
	}
	assert.equal((await contextView('ctx')).used, 12_000);
});

test('the task keeps its latest input, trimmed and cut to what a card shows', async () => {
	await task('latest');
	await recordLatestInput('latest', '  Is the app using SQLite?  ', new Date('2026-10-09T03:07:53Z'));
	await recordLatestInput('latest', '   ');
	let record = await getSessionRecord('latest');
	assert.equal(record?.lastInput, 'Is the app using SQLite?');
	assert.equal(record?.lastInputAt, '2026-10-09T03:07:53.000Z');
	assert.equal(record?.title, 'First question');
	await recordLatestInput('latest', 'x'.repeat(3000));
	record = await getSessionRecord('latest');
	assert.equal(record?.lastInput?.length, 2000);
});

test('tasks from before inputs were kept get theirs from the runtime’s accepted messages, the coder’s main conversation only', async () => {
	await task('older');
	await task('kept');
	await recordLatestInput('kept', 'Already kept');
	const file = path.join(dir, 'flue-fixture.db');
	const flue = createClient({ url: `file:${file}` });
	await flue.execute('CREATE TABLE flue_agent_submissions (sequence INTEGER PRIMARY KEY, session_key TEXT, kind TEXT, payload TEXT, accepted_at INTEGER)');
	const add = (sequence: number, key: unknown[], message: unknown, at: string) =>
		flue.execute({
			sql: 'INSERT INTO flue_agent_submissions VALUES (?, ?, ?, ?, ?)',
			args: [sequence, `agent-session:${JSON.stringify(key)}`, 'direct', JSON.stringify({ kind: 'direct', message }), Date.parse(at)],
		});
	await add(1, ['Coder', 'older', 'default', 'default'], { kind: 'user', body: 'What is this project about?' }, '2026-10-09T02:11:15Z');
	await add(2, ['Coder', 'older', 'default', 'default'], { kind: 'user', body: 'Is it using SQLite?' }, '2026-10-09T03:07:53Z');
	await add(3, ['Reviewer', 'older', 'default', 'default'], 'Review the pull request', '2026-10-09T04:00:00Z');
	await add(4, ['Coder', 'kept', 'default', 'default'], { kind: 'user', body: 'Older message' }, '2026-10-09T01:00:00Z');
	flue.close();

	assert.equal(await backfillLatestInputs(file), 1);
	assert.equal((await getSessionRecord('older'))?.lastInput, 'Is it using SQLite?');
	assert.equal((await getSessionRecord('older'))?.lastInputAt, '2026-10-09T03:07:53.000Z');
	assert.equal((await getSessionRecord('kept'))?.lastInput, 'Already kept');
	assert.equal(await backfillLatestInputs(path.join(dir, 'missing.db')), 0);
});

test('a plan’s use is counted in tokens by day, priced at OpenRouter’s price when the vendor lists none (cached input at its own price), and its limit noted', async () => {
	resetSubscriptionsForTests();
	await setSetting('subscription.chatgpt', {
		enabled: true,
		countAtApiPrices: false,
		credential: { access: 'a', refresh: 'r', expiresAt: Date.now() + 3600_000, clientId: 'oaiapp_1', scopes: [], email: null },
		connectedAt: new Date().toISOString(),
		models: [],
		modelsAt: Date.now(),
		problem: null,
		limitHitAt: null,
	});
	await task('planned');
	await addSessionUsage('planned', { inputTokens: 900_000, outputTokens: 100_000, cost: 0, cachedTokens: 500_000 }, new Date(), 'openai/gpt-6-luna', 'p1');
	await addSessionUsage('planned', { inputTokens: 1000, outputTokens: 0, cost: 0.01 }, new Date(), 'openrouter/acme/x', 'p2');
	let [usage] = await planUsage();
	assert.deepEqual(usage.tokens, { today: 1_000_000, week: 1_000_000, month: 1_000_000 });
	assert.equal(usage.calls, 1);
	// 400K fresh input at $1, 500K cached at $0.10 and 100K output at $4 per million.
	assert.equal(usage.apiValue?.toFixed(4), '0.8500');
	assert.equal((await getSessionRecord('planned'))?.usage.cachedTokens, 500_000);
	assert.equal(usage.daily.length, 1);
	assert.equal(usage.usagePage, 'https://chatgpt.com/settings/usage');

	await recordPlanLimit({ type: 'turn', request: { providerId: 'openrouter' }, response: { error: { message: 'subscription_sharing_usage_limit_exceeded' } } });
	assert.equal((await planUsage())[0].limitHitAt, null, 'another gateway’s error is not the plan’s');
	await recordPlanLimit({ type: 'turn', request: { providerId: 'openai' }, response: { error: { message: 'Error: subscription_sharing_usage_limit_exceeded' } } });
	[usage] = await planUsage();
	assert.ok(usage.limitHitAt);
});

test('an ACP turn’s summed usage on its last step does not read as the context, nor Anton’s ceiling as where that agent compacts', async () => {
	const { noteCallContext } = await import('../src/core/call-context.ts');
	await task('acp');
	const request = { providerId: 'antigravity', requestedModel: 'gemini-4-neon', input: { systemPrompt: 'You are Anton.', messages: [{ role: 'user', content: 'hi' }] } };
	const base = { instanceId: 'acp', agentName: 'Coder', session: 'default', purpose: 'agent', turnId: 'a1' };
	noteCallContext('acp-1234-7', 180_000);
	await recordContext({ type: 'turn_request', ...base, request });
	await recordContext({ type: 'turn', ...base, request, response: { responseId: 'acp-1234-7', usage: { input: 100_000, output: 4000, cacheRead: 2_500_000, cacheWrite: 0, totalTokens: 2_604_000 } } });
	const view = await contextView('acp');
	assert.equal(view.used, 180_000);
	assert.equal(view.window, 1_000_000);
	assert.equal(view.autocompactAt, 980_000, 'the window less its reserve, not Compact at');

	// A turn billed with no call context measured keeps the last reading rather than showing the bill.
	noteCallContext('acp-1234-9', 0);
	const next = { ...base, turnId: 'a2' };
	await recordContext({ type: 'turn_request', ...next, request });
	await recordContext({ type: 'turn', ...next, request, response: { responseId: 'acp-1234-9', usage: { input: 2_600_000, output: 4000, cacheRead: 0, cacheWrite: 0, totalTokens: 2_604_000 } } });
	assert.equal((await contextView('acp')).used, 180_000);
});

test('agents that keep their own context get no threshold compaction', () => {
	assert.equal(agentCompaction('devin/swe-2-flash-medium'), false);
	assert.equal(agentCompaction('antigravity/gemini-4-neon'), false);
	assert.notEqual(agentCompaction('openrouter/deepseek/deepseek-v4'), false);
});

test('planUsage fetches the model list once across plans and prefers a vendor listPrice over OpenRouter', async () => {
	const { getProviders } = await import('../src/providers/index.ts');
	const orig = getProviders();
	let listCalls = 0;
	setProviders({
		...orig,
		models: {
			...orig.models,
			list: async () => {
				listCalls++;
				return orig.models.list();
			},
		},
	});
	try {
		await setSetting('subscription.chatgpt', {
			enabled: true,
			countAtApiPrices: false,
			credential: { access: 'a', refresh: 'r', expiresAt: Date.now() + 3600_000, clientId: 'oaiapp_1', scopes: [], email: null },
			connectedAt: new Date().toISOString(),
			models: [
				{
					...model('openai/gpt-6-luna', 272_000, 128_000),
					listPrice: { input: 2, output: 8, cacheRead: 0, cacheWrite: 0 },
				},
			],
			modelsAt: Date.now(),
			problem: null,
			limitHitAt: null,
		});
		await task('own-price');
		await addSessionUsage('own-price', { inputTokens: 1_000_000, outputTokens: 0, cost: 0, cachedTokens: 500_000 }, new Date(), 'openai/gpt-6-luna', 'own-1');
		const list = await planUsage();
		assert.equal(listCalls, 1, 'models.list() is hoisted once per planUsage call');
		const gpt = list.find((item) => item.id === 'chatgpt')!;
		assert.ok(gpt.apiValue !== null && gpt.apiValue > 0);
	} finally {
		setProviders(orig);
	}
});
