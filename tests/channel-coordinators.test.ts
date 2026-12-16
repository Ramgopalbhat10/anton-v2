import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, beforeEach, test } from 'node:test';
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from '@earendil-works/pi-ai';
import { init } from '@flue/runtime';
import { start } from '@flue/runtime/node';
import { createClient } from '@libsql/client';
import type { GitHost, ModelCatalog, ModelInfo } from '../src/core/ports.ts';
import { handoffMessage, parseHandoff } from '../src/core/channel-handoff.ts';
import { quotedFrom } from '../src/core/briefs.ts';

const dir = mkdtempSync(path.join(os.tmpdir(), 'anton-channel-coordinators-'));
process.env.ANTON_DATA_DIR = path.join(dir, 'data');
after(() => rmSync(dir, { recursive: true, force: true }));

const fakeHost = {
	name: 'fake',
	getRepo: async (fullName: string) => ({ fullName, defaultBranch: 'main', private: false }),
	listBranches: async () => ['main'],
	resolveRef: async () => 'sha-main',
	tree: async () => ['README.md'],
	file: async () => new TextEncoder().encode('# demo\n'),
	cloneUrl: () => '',
	gitAuthEnv: () => ({}),
	accountName: async () => 'Ada Lovelace',
	listRepos: async () => ['acme/api'],
	searchRepos: async () => [],
	searchFiles: async () => [],
} as unknown as GitHost;

const model = (id: string): ModelInfo => ({
	id,
	name: id,
	vendor: 'Test',
	description: '',
	createdAt: 0,
	contextLength: 128_000,
	maxOutput: null,
	price: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	vision: false,
	reasoning: ['low', 'high'],
	defaultReasoning: 'high',
});
const faux = fauxProvider({ provider: 'channel-fixture' });
const fauxModel = `${faux.provider.id}/${faux.getModel().id}`;
const fakeCatalog: ModelCatalog = { name: 'fake', list: async () => [model('openrouter/test/cheap'), model('openrouter/test/strong'), model(fauxModel)] };

const { useDatabase, appDb } = await import('../src/db/client.ts');
const { setProviders } = await import('../src/providers/index.ts');
const { diskStore } = await import('../src/providers/disk/store.ts');
const { localSandboxProvider } = await import('../src/providers/local/sandbox.ts');
const { addProject } = await import('../src/services/projects/projects.ts');
const { setAgentDelivery, primeAgent, threadProjectFor } = await import('../src/services/tasks/agent-runner.ts');
const spaces = await import('../src/services/projects/spaces.ts');
const channels = await import('../src/services/projects/channels.ts');
const todos = await import('../src/services/projects/todos.ts');
const reports = await import('../src/services/projects/thread-reports.ts');
const { coordinatorBrief, primeCoordinator, stateBlock } = await import('../src/services/projects/coordinator.ts');
const { recordUsage } = await import('../src/services/models/usage.ts');
const sessions = await import('../src/services/tasks/sessions.ts');
const { updateSession } = await import('../src/db/sessions.ts');
const { readSpaceChannels } = await import('../src/db/space-channels.ts');
const { revokeSpaceClaimedHandoffGrants } = await import('../src/db/space-todos.ts');
const { projectPrompt } = await import('../src/agents/coder/prompts.ts');

/** Set to hold a thread's channel placement at the database, as a slow write would. */
let holdPlacement: Promise<void> | null = null;
const database = createClient({ url: `file:${path.join(dir, 'anton.db')}` });
useDatabase(
	new Proxy(database, {
		get(target, prop) {
			if (prop === 'batch')
				return async (statements: Array<string | { sql: string }>, mode?: 'write' | 'read' | 'deferred') => {
					if (holdPlacement && statements.some((statement) => (typeof statement === 'string' ? statement : statement.sql).includes('space_thread_channels'))) await holdPlacement;
					return target.batch(statements as never, mode);
				};
			const value = Reflect.get(target, prop);
			return typeof value === 'function' ? value.bind(target) : value;
		},
	}),
);
setProviders({ sandbox: localSandboxProvider(path.join(dir, 'data')), store: diskStore(path.join(dir, 'data', 'objects')), git: fakeHost, models: fakeCatalog });

const toThreads: Array<{ id: string; text: string }> = [];
const toCoordinator: Array<{ id: string; text: string }> = [];
setAgentDelivery(async (id, text) => void toThreads.push({ id, text }));
setAgentDelivery(async (id, text) => {
	toCoordinator.push({ id, text });
	return `sub-${toCoordinator.length}`;
}, 'coordinator');
beforeEach(() => {
	toThreads.length = 0;
	toCoordinator.length = 0;
});

const repo = await addProject('acme/api');

async function project(name: string, maxParallel = 3) {
	const space = await spaces.createSpace({ name, repoIds: [repo.id], maxParallel, instructions: 'Keep pull requests small.' });
	const billing = (await channels.createChannel(space.id, { name: 'billing', description: 'Stripe and invoices' })).channel;
	const frontend = (await channels.createChannel(space.id, { name: 'frontend' })).channel;
	return { space, billing, frontend };
}

test("a channel's coordinator settings are checked, and null follows the project again", async () => {
	const { space, billing } = await project('Settings');
	await assert.rejects(() => channels.editChannel(space.id, billing.id, { coordinatorModel: 'openrouter/none/such' }), /Unknown model/);
	await assert.rejects(() => channels.editChannel(space.id, billing.id, { maxParallel: 0 }), /1 to 10/);
	await assert.rejects(() => channels.editChannel(space.id, billing.id, { memory: 'x'.repeat(8_001) }), /memory/);
	const view = await channels.editChannel(space.id, billing.id, {
		instructions: ' Use Stripe test mode only. ',
		memory: 'Plan IDs: price_monthly_v2',
		coordinatorModel: 'openrouter/test/strong',
		coordinatorReasoning: 'high',
		autonomy: 'propose',
		maxParallel: 2,
	});
	const saved = view.channels.find((channel) => channel.id === billing.id)!;
	assert.deepEqual(
		[saved.instructions, saved.memory, saved.coordinatorModel, saved.coordinatorReasoning, saved.autonomy, saved.maxParallel],
		['Use Stripe test mode only.', 'Plan IDs: price_monthly_v2', 'openrouter/test/strong', 'high', 'propose', 2],
	);
	const reset = (await channels.editChannel(space.id, billing.id, { coordinatorModel: null, autonomy: null, maxParallel: null })).channels.find((channel) => channel.id === billing.id)!;
	assert.deepEqual([reset.coordinatorModel, reset.autonomy, reset.maxParallel, reset.instructions], [null, null, null, 'Use Stripe test mode only.']);
});

test("a channel's coordinator runs on its own settings and sees its own work; the project's lists the channels", async () => {
	const { space, billing, frontend } = await project('Scopes');
	await spaces.editSpace(space.id, { coordinatorModel: 'openrouter/test/cheap', state: 'paused' });
	await channels.editChannel(space.id, billing.id, { coordinatorModel: 'openrouter/test/strong', autonomy: 'propose', instructions: 'Use Stripe test mode only.', memory: 'Plan IDs: v2' });
	const stripe = await spaces.startThread(space.id, { title: 'Stripe plans', brief: 'Add plans', channelId: billing.id });
	const login = await spaces.startThread(space.id, { title: 'Login test', brief: 'Fix it', channelId: frontend.id });
	const loose = await spaces.startThread(space.id, { title: 'README badges', brief: 'Update badges' });

	await primeCoordinator(billing.id);
	const brief = coordinatorBrief(billing.id);
	assert.deepEqual([brief.spaceId, brief.channelId, brief.channelName, brief.model, brief.propose], [space.id, billing.id, 'billing', 'openrouter/test/strong', true]);
	assert.match(brief.state, /Channel: #billing, whose coordinator you are\. Stripe and invoices/);
	assert.match(brief.state, /Project instructions from the user:\nKeep pull requests small\./);
	assert.match(brief.state, /Channel instructions from the user \(they add to the project's\):\nUse Stripe test mode only\./);
	assert.match(brief.state, /Channel memory[^\n]*\nPlan IDs: v2/);
	assert.ok(brief.state.includes('"Stripe plans"'));
	assert.ok(!brief.state.includes('"Login test"') && !brief.state.includes('"README badges"'), 'only its own threads');
	assert.match(brief.state, /other channels[^\n]*\n- #frontend · 1 open thread/);

	await primeCoordinator(frontend.id);
	assert.deepEqual([coordinatorBrief(frontend.id).model, coordinatorBrief(frontend.id).propose], ['openrouter/test/cheap', false], 'unset settings follow the project');

	await primeCoordinator(space.id);
	const projectState = coordinatorBrief(space.id).state;
	assert.equal(coordinatorBrief(space.id).channelId, null);
	assert.ok(projectState.includes(`[${stripe.id.slice(0, 8)}] "Stripe plans" · #billing`));
	assert.ok(projectState.includes(`[${login.id.slice(0, 8)}] "Login test" · #frontend`));
	assert.ok(projectState.includes(`[${loose.id.slice(0, 8)}] "README badges" · acme/api`));
	assert.match(projectState, new RegExp(`hand_to_channel\\):\\n- \\[${billing.id}\\] #billing · Stripe and invoices · 1 open thread`));
	assert.equal(await stateBlock(space.id, 'ch_missing'), '');
});

test("each thread reports to its channel's coordinator; one in no channel or an archived one, to the project's", async () => {
	const { space, billing, frontend } = await project('Reports', 10);
	const archived = (await channels.createChannel(space.id, { name: 'old' })).channel;
	const started = await Promise.all(
		[
			['Stripe plans', billing.id],
			['Invoices', billing.id],
			['Login test', frontend.id],
			['Badges', null],
			['Legacy', archived.id],
		].map(([title, channelId]) => spaces.startThread(space.id, { title: title!, brief: `Do ${title}`, channelId })),
	);
	await channels.editChannel(space.id, archived.id, { archived: true });
	for (const thread of started) await reports.threadFinished(thread.id, `Finished ${thread.title}.`);
	await reports.flushReports();
	const mine = toCoordinator.filter((sent) => [space.id, billing.id, frontend.id, archived.id].includes(sent.id));
	const by = (id: string) => mine.filter((sent) => sent.id === id);
	assert.equal(by(billing.id).length, 1, 'one batch for the channel');
	assert.match(by(billing.id)[0].text, /title="Stripe plans"[\s\S]*title="Invoices"/);
	assert.match(by(frontend.id)[0].text, /title="Login test"/);
	assert.equal(by(space.id).length, 1);
	assert.match(by(space.id)[0].text, /title="Badges"[\s\S]*title="Legacy"|title="Legacy"[\s\S]*title="Badges"/);
	assert.equal(by(archived.id).length, 0);
	assert.ok(!by(space.id)[0].text.includes('Stripe plans'), 'the project coordinator no longer hears channel threads');
});

test("a channel's limit holds its queued threads while other channels' start", async () => {
	const { space, billing, frontend } = await project('Caps', 3);
	await channels.editChannel(space.id, billing.id, { maxParallel: 1 });
	const one = await spaces.startThread(space.id, { title: 'Plans', brief: 'Add plans', channelId: billing.id });
	const two = await spaces.startThread(space.id, { title: 'Invoices', brief: 'Add invoices', channelId: billing.id });
	const three = await spaces.startThread(space.id, { title: 'Login', brief: 'Fix login', channelId: frontend.id });
	assert.deepEqual(
		toThreads.map((sent) => sent.text),
		['Add plans', 'Fix login'],
	);
	assert.equal((await sessions.getSession(two.id)).threadState, 'queued');
	assert.equal((await readSpaceChannels(space.id)).threads[two.id], billing.id, 'placed before it queued');
	assert.ok([one, three].every((thread) => thread.threadState !== 'queued'));

	// Raising the limit starts it at once; so would the first finishing.
	await channels.editChannel(space.id, billing.id, { maxParallel: 2 });
	assert.deepEqual(toThreads.at(-1), { id: two.id, text: 'Add invoices' });
});

test("moving a queued thread out of a full channel, or deleting the channel, starts it at once", async () => {
	const { space, billing } = await project('Freed', 3);
	await channels.editChannel(space.id, billing.id, { maxParallel: 1 });
	await spaces.startThread(space.id, { title: 'Plans', brief: 'Add plans', channelId: billing.id });
	const moved = await spaces.startThread(space.id, { title: 'Invoices', brief: 'Add invoices', channelId: billing.id });
	const left = await spaces.startThread(space.id, { title: 'Refunds', brief: 'Add refunds', channelId: billing.id });
	assert.equal((await sessions.getSession(moved.id)).threadState, 'queued');

	await channels.assignToChannel(space.id, null, { threads: [moved.id] });
	assert.deepEqual(toThreads.at(-1), { id: moved.id, text: 'Add invoices' });
	assert.equal((await sessions.getSession(left.id)).threadState, 'queued', '#billing is still full');

	await channels.removeChannel(space.id, billing.id);
	assert.deepEqual(toThreads.at(-1), { id: left.id, text: 'Add refunds' });
});

test('a queue drain meanwhile never claims a new thread before it is in its channel', async () => {
	const { space, billing } = await project('Placement race', 3);
	await channels.editChannel(space.id, billing.id, { maxParallel: 1 });
	await spaces.startThread(space.id, { title: 'Plans', brief: 'Add plans', channelId: billing.id });
	let release = () => {};
	holdPlacement = new Promise<void>((resolve) => (release = resolve));
	const starting = spaces.startThread(space.id, { title: 'Invoices', brief: 'Add invoices', channelId: billing.id });
	try {
		// The thread exists, unplaced, while its placement is held; a drain from elsewhere (a thread finishing) runs now.
		while (!(await sessions.listThreads(space.id)).some((thread) => thread.title === 'Invoices')) await new Promise((resolve) => setTimeout(resolve, 5));
		const drained = spaces.drainQueue(space.id);
		await new Promise((resolve) => setTimeout(resolve, 50));
		assert.ok(!toThreads.some((sent) => sent.text === 'Add invoices'), "#billing is full: its new thread waits, not claimed as Unassigned");
		holdPlacement = null;
		release();
		await Promise.all([drained, starting]);
	} finally {
		holdPlacement = null;
		release();
	}
	const invoices = (await sessions.listThreads(space.id)).find((thread) => thread.title === 'Invoices')!;
	assert.equal(invoices.threadState, 'queued');
	assert.equal((await readSpaceChannels(space.id)).threads[invoices.id], billing.id);
});

test("a channel's threads read its instructions and memory after the project's", async () => {
	const { space, billing } = await project('Thread prompts');
	await channels.editChannel(space.id, billing.id, { instructions: 'Use Stripe test mode only.', memory: '- Plans are v2' });
	const thread = await spaces.startThread(space.id, { title: 'Plans', brief: 'Add plans', channelId: billing.id });
	await primeAgent(thread.id, { warm: false });
	const prompt = projectPrompt(threadProjectFor(thread.id), true);
	assert.match(prompt, /Project instructions:\nKeep pull requests small\.[\s\S]*in the project's #billing channel[\s\S]*#billing instructions:\nUse Stripe test mode only\.[\s\S]*#billing memory[^\n]*\n- Plans are v2/);
});

test("a channel coordinator's spend counts toward its project, under its own name", async () => {
	const { space, billing } = await project('Spend');
	await recordUsage(billing.id, { inputTokens: 100, outputTokens: 10, cost: 0.25 }, 'openrouter/test/cheap', 'turn-1');
	const usage = await spaces.spaceUsage(space.id);
	assert.deepEqual(usage.byThread.map((row) => [row.title, row.cost]), [['#billing coordinator', 0.25]]);
});

test("a coordinator's fallback revoke leaves another channel's claimed grants alone", async () => {
	const { space, billing } = await project('Grants');
	const inBilling = await todos.createTodo(space.id, { title: 'Billing work', channelId: billing.id });
	const loose = await todos.createTodo(space.id, { title: 'Loose work' });
	const db = await appDb();
	const now = new Date().toISOString();
	for (const [id, todo] of [['grant_b', inBilling], ['grant_l', loose]] as const) {
		await db.execute({
			sql: "INSERT INTO space_todo_handoffs (id, space_id, todo_id, run_on, body_hash, created_at, claimed_at) VALUES (?, ?, ?, 'host', 'h', ?, ?)",
			args: [id, space.id, todo.id, now, now],
		});
	}
	const revoked = async () => (await db.execute({ sql: 'SELECT id FROM space_todo_handoffs WHERE space_id = ? AND revoked_at IS NOT NULL ORDER BY id', args: [space.id] })).rows.map((row) => String(row.id));
	await revokeSpaceClaimedHandoffGrants(space.id, null);
	assert.deepEqual(await revoked(), ['grant_l'], "the project's coordinator revokes only work outside channels");
	await revokeSpaceClaimedHandoffGrants(space.id, billing.id);
	assert.deepEqual(await revoked(), ['grant_b', 'grant_l']);
});

test("a to-do started with Anton goes to its channel's coordinator", async () => {
	const { space, billing } = await project('Todo routing');
	const inBilling = await todos.createTodo(space.id, { title: 'Proration', channelId: billing.id });
	const loose = await todos.createTodo(space.id, { title: 'Archive flags' });
	assert.equal((await todos.startTodo(space.id, inBilling.id, 'coordinator')).coordinatorId, billing.id);
	assert.equal((await todos.startTodo(space.id, loose.id, 'coordinator')).coordinatorId, space.id);
	assert.deepEqual(toCoordinator.map((sent) => sent.id), [billing.id, space.id]);
});

test('a handoff keeps the user’s words as written, so the channel can quote them', () => {
	const text = handoffMessage({ request: 'Add a <coupon> field & tests', context: 'Pricing is v2.' });
	assert.deepEqual(parseHandoff(text), { request: 'Add a <coupon> field & tests', context: 'Pricing is v2.' });
	assert.ok(quotedFrom('Add a <coupon> field & tests', text));
	assert.deepEqual(parseHandoff(handoffMessage({ request: 'Just this' })), { request: 'Just this', context: '' });
	assert.equal(parseHandoff('Add a coupon field'), null);
});

test('the real coordinator tools: the project hands work to a channel, whose coordinator starts it there and keeps to its own threads', async () => {
	const { Coordinator } = await import('../src/agents/coordinator.ts');
	const { space, billing, frontend } = await project('Agent tools');
	const old = (await channels.createChannel(space.id, { name: 'old' })).channel;
	await channels.editChannel(space.id, old.id, { archived: true });
	await spaces.editSpace(space.id, { coordinatorModel: fauxModel, state: 'paused' });
	const login = await spaces.startThread(space.id, { title: 'Login test', brief: 'Fix it', channelId: frontend.id });
	const safari = await todos.createTodo(space.id, { title: 'Safari login', channelId: frontend.id });
	const runtime = await start({ agents: [Coordinator], providers: [faux.provider] });
	const errors = new Map<string, string>();
	let handoffResult: unknown;
	const onEvent = (event: { type: string; toolCallId?: string; errorText?: string; output?: unknown }) => {
		if (event.type === 'tool-output-error') errors.set(event.toolCallId!, event.errorText!);
		if (event.type === 'tool-output' && event.toolCallId === 'hand-ok') handoffResult = event.output;
	};
	try {
		await primeCoordinator(space.id);
		const projectAgent = init(Coordinator, { id: space.id });
		faux.setResponses([
			fauxAssistantMessage(
				[
					fauxToolCall('hand_to_channel', { channel: '#billing', request: 'Add a coupon field to checkout', context: 'Plans are v2.' }, { id: 'hand-ok' }),
					fauxToolCall('hand_to_channel', { channel: 'billing', request: 'Rewrite all of billing' }, { id: 'hand-unquoted' }),
					fauxToolCall('hand_to_channel', { channel: old.id, request: 'Add a coupon field to checkout' }, { id: 'hand-archived' }),
					fauxToolCall('message_thread', { thread: login.id, message: 'Also check Safari' }, { id: 'message-channel-thread' }),
				],
				{ stopReason: 'toolUse' },
			),
			fauxAssistantMessage([fauxText('Handed to #billing.')]),
		]);
		await projectAgent.read(await projectAgent.dispatch('Add a coupon field to checkout'), { signal: AbortSignal.timeout(5000), onEvent });
		assert.ok(!errors.has('hand-ok'), errors.get('hand-ok'));
		assert.equal(handoffResult, `[channel:${billing.id}] Handed to #billing; its coordinator takes it from here and reports in its channel.`);
		assert.match(errors.get('hand-unquoted') ?? '', /not the user's words/);
		assert.match(errors.get('hand-archived') ?? '', /archived/);
		assert.match(errors.get('message-channel-thread') ?? '', /in #frontend: pass the message on with hand_to_channel/);
		const handed = toCoordinator.filter((sent) => sent.id === billing.id);
		assert.equal(handed.length, 1);
		assert.deepEqual(parseHandoff(handed[0].text), { request: 'Add a coupon field to checkout', context: 'Plans are v2.' });

		// The channel's coordinator starts the work in its channel, quoting the handoff, and remembers to its own memory.
		await primeCoordinator(billing.id);
		const channelAgent = init(Coordinator, { id: billing.id });
		faux.setResponses([
			fauxAssistantMessage(
				[
					fauxToolCall('start_thread', { title: 'Coupon field', request: 'Add a coupon field to checkout' }, { id: 'start' }),
					fauxToolCall('read_thread', { thread: login.id }, { id: 'read-other' }),
					fauxToolCall('remember', { note: 'Coupons apply before tax' }, { id: 'remember' }),
					fauxToolCall('hand_to_channel', { channel: 'frontend', request: 'Add a coupon field to checkout' }, { id: 'no-handoffs-here' }),
					fauxToolCall('start_thread', { title: 'Safari', request: 'Add a coupon field to checkout', todo_id: safari.id }, { id: 'other-todo' }),
				],
				{ stopReason: 'toolUse' },
			),
			fauxAssistantMessage([fauxText('Started it.')]),
		]);
		await channelAgent.read(await channelAgent.dispatch(handed[0].text), { signal: AbortSignal.timeout(5000), onEvent });
		assert.ok(!errors.has('start'), errors.get('start'));
		assert.match(errors.get('read-other') ?? '', /in #frontend, not this one/);
		assert.ok(errors.has('no-handoffs-here'), 'only the project coordinator hands work over');
		assert.match(errors.get('other-todo') ?? '', /in #frontend, not this one/);
		assert.ok(!(await sessions.listThreads(space.id)).some((thread) => thread.title === 'Safari'), "#frontend's to-do is not started from #billing");
		const coupon = (await sessions.listThreads(space.id)).find((thread) => thread.title === 'Coupon field');
		assert.ok(coupon);
		const view = await readSpaceChannels(space.id);
		assert.equal(view.threads[coupon.id], billing.id);
		assert.equal(view.channels.find((channel) => channel.id === billing.id)?.memory, '- Coupons apply before tax');
		assert.equal((await spaces.spaceView(space.id)).memory, '', 'not the project memory');
	} finally {
		await runtime.stop();
	}
});

test('a thread started from a channel that is archived meanwhile still starts, Unassigned', async () => {
	const { space, billing } = await project('Placement');
	await channels.editChannel(space.id, billing.id, { archived: true });
	const thread = await spaces.startThread(space.id, { title: 'Late', brief: 'Do it', channelId: billing.id });
	assert.equal((await readSpaceChannels(space.id)).threads[thread.id], undefined);
	await updateSession(thread.id, { resolvedAt: new Date().toISOString() });
});
