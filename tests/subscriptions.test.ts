import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, beforeEach, test } from 'node:test';
import type { ModelInfo, SubscriptionCredential, SubscriptionModel, SubscriptionProvider } from '../src/core/ports.ts';

const dir = mkdtempSync(path.join(os.tmpdir(), 'anton-subscriptions-'));
process.env.ANTON_DATA_DIR = dir;

const { chatGptSubscription, CHATGPT_REDIRECT_URI, toSubscriptionModel, toSubscriptionModels } = await import('../src/providers/chatgpt/subscription.ts');
const { linkVariants, parseVariant, sizeTag, variantId } = await import('../src/core/model-variants.ts');
const { chatGptPlanProvider, forChatGptPlan } = await import('../src/flue/subscription-models.ts');
const { setProviders } = await import('../src/providers/index.ts');
const subscriptions = await import('../src/services/models/subscriptions.ts');
const { listModels } = await import('../src/services/models/models.ts');
const { onChange } = await import('../src/core/changes.ts');
const { createModels } = await import('@earendil-works/pi-ai');

after(() => {
	subscriptions.resetSubscriptionsForTests();
	rmSync(dir, { recursive: true, force: true });
});

const realFetch = globalThis.fetch;
/** Answers `fetch` from a table of handlers by URL prefix, recording each request. */
function stubFetch(handlers: Record<string, (request: Request) => Response | Promise<Response>>) {
	const seen: Request[] = [];
	globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
		const request = new Request(input, init);
		seen.push(request.clone());
		const handler = Object.entries(handlers).find(([prefix]) => request.url.startsWith(prefix))?.[1];
		if (!handler) throw new Error(`Unexpected fetch ${request.url}`);
		return handler(request);
	}) as typeof fetch;
	return seen;
}
after(() => {
	globalThis.fetch = realFetch;
});

const idToken = (claims: object) => `x.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.y`;
const tokenResponse = (patch: object = {}) =>
	Response.json({
		access_token: 'access-1',
		refresh_token: 'refresh-1',
		id_token: idToken({ email: 'ada@example.com' }),
		expires_in: 3600,
		scope: 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct',
		...patch,
	});

test('a first sign-in registers Anton; a sign-in again reuses its client and names the account', () => {
	const provider = chatGptSubscription();
	const first = new URL(provider.startLogin('urn:uuid:host').url);
	assert.equal(first.origin + first.pathname, 'https://auth.openai.com/api/accounts/authorize');
	const params = Object.fromEntries(first.searchParams);
	assert.equal(params.client_id, 'dynamic_agent_client');
	assert.equal(params.agent_name_hint, 'Anton');
	assert.equal(params.ext_agent_host_id, 'urn:uuid:host');
	assert.equal(params.redirect_uri, CHATGPT_REDIRECT_URI);
	assert.equal(params.resource, 'https://api.openai.com/v1');
	assert.equal(params.code_challenge_method, 'S256');
	assert.match(params.scope, /chatgpt\.tokens\.use\.direct/);
	assert.ok(params.state && params.nonce && params.code_challenge);

	const again = new URL(provider.startLogin('urn:uuid:host', { clientId: 'oaiapp_1', email: 'ada@example.com' }).url).searchParams;
	assert.equal(again.get('client_id'), 'oaiapp_1');
	assert.equal(again.get('agent_name_hint'), null);
	assert.equal(again.get('login_hint'), 'ada@example.com');
});

test('the address the browser lands on is checked before its code is exchanged for a plan token', async () => {
	const provider = chatGptSubscription();
	const login = provider.startLogin('urn:uuid:host');
	const state = new URL(login.url).searchParams.get('state')!;
	await assert.rejects(login.complete('not a url'), /Paste the whole address/);
	await assert.rejects(login.complete(`http://localhost:1455/auth/callback?state=${state}&code=c`), /Paste the whole address/);
	await assert.rejects(login.complete(`${CHATGPT_REDIRECT_URI}?state=other&code=c&client_id=oaiapp_1`), /different sign-in/);
	await assert.rejects(login.complete(`${CHATGPT_REDIRECT_URI}?state=${state}&error=access_denied`), /cancelled/);
	await assert.rejects(login.complete(`${CHATGPT_REDIRECT_URI}?state=${state}&code=c`), /which client/);

	const seen = stubFetch({ 'https://auth.openai.com/api/accounts/oauth/token': () => tokenResponse() });
	const credential = await login.complete(`${CHATGPT_REDIRECT_URI}?state=${state}&code=the-code&client_id=oaiapp_1`);
	assert.equal(credential.access, 'access-1');
	assert.equal(credential.clientId, 'oaiapp_1');
	assert.equal(credential.email, 'ada@example.com');
	assert.ok(credential.expiresAt > Date.now() && credential.expiresAt < Date.now() + 3600_000);
	const sent = new URLSearchParams(await seen[0].text());
	assert.equal(sent.get('grant_type'), 'authorization_code');
	assert.equal(sent.get('code'), 'the-code');
	assert.equal(sent.get('client_id'), 'oaiapp_1');
	assert.equal(sent.get('redirect_uri'), CHATGPT_REDIRECT_URI);
	assert.ok(sent.get('code_verifier'));

	stubFetch({ 'https://auth.openai.com/api/accounts/oauth/token': () => tokenResponse({ scope: 'openid email' }) });
	const other = provider.startLogin('urn:uuid:host');
	const otherState = new URL(other.url).searchParams.get('state')!;
	await assert.rejects(other.complete(`${CHATGPT_REDIRECT_URI}?state=${otherState}&code=c&client_id=oaiapp_1`), /did not allow Anton to use your plan/);
});

test('the account lists its models; pi fills in what the list leaves out, and hidden ones are left out', async () => {
	const listed = toSubscriptionModel({ slug: 'gpt-5.5', display_name: 'GPT-5.5', visibility: 'list' }, 'openai')!;
	assert.equal(listed.id, 'openai/gpt-5.5');
	assert.equal(listed.name, 'GPT-5.5');
	assert.equal(listed.contextLength, 272_000);
	assert.equal(listed.vision, true);
	assert.deepEqual(listed.reasoning, ['off', 'low', 'medium', 'high', 'xhigh']);
	assert.equal(listed.defaultReasoning, 'medium');
	assert.equal(listed.listPrice?.output, 30);
	assert.equal(toSubscriptionModel({ slug: 'gpt-5.5', visibility: 'hide' }, 'openai'), null);

	const own = toSubscriptionModel(
		{ slug: 'gpt-6.1-sol', context_window: 400_000, supported_reasoning_levels: [{ effort: 'low' }, { effort: 'high' }], default_reasoning_level: 'high' },
		'openai',
	)!;
	assert.deepEqual(own.reasoning, ['low', 'high']);
	assert.equal(own.defaultReasoning, 'high');
	assert.equal(own.contextLength, 400_000);
	assert.equal(own.listPrice, null);

	const seen = stubFetch({ 'https://api.openai.com/v1/models': () => Response.json({ models: [{ slug: 'gpt-5.5', visibility: 'list' }, { slug: 'internal', visibility: 'hide' }] }) });
	const models = await chatGptSubscription().listModels('access-1');
	assert.deepEqual(models.map((model) => model.id), ['openai/gpt-5.5']);
	assert.equal(seen[0].headers.get('authorization'), 'Bearer access-1');
});

test('a model id names its variant: a larger context by its size, and fast mode', () => {
	assert.deepEqual(parseVariant('gpt-5.5'), { base: 'gpt-5.5', context: null, fast: false });
	assert.deepEqual(parseVariant('claude-opus-5-5[1m][fast]'), { base: 'claude-opus-5-5', context: '1m', fast: true });
	assert.deepEqual(parseVariant('odd[beta]'), { base: 'odd[beta]', context: null, fast: false }, 'a bracket that names no variant stays in the id');
	assert.equal(variantId('gpt-5.5', { context: '1m', fast: true }), 'gpt-5.5[1m][fast]');
	assert.deepEqual([sizeTag(1_048_576), sizeTag(1_050_000), sizeTag(400_000)], ['1m', '1m', '400k']);
});

test('the account’s larger context and fast tier are listed as variants, and their requests name the model and tier', () => {
	const models = toSubscriptionModels(
		{ slug: 'gpt-5.5', visibility: 'list', context_window: 272_000, max_context_window: 1_000_000, service_tiers: [{ id: 'priority', name: 'Fast' }] },
		'openai',
	);
	assert.deepEqual(
		models.map((model) => [model.id, model.name, model.contextLength]),
		[
			['openai/gpt-5.5', 'GPT-5.5', 272_000],
			['openai/gpt-5.5[1m]', 'GPT-5.5 · 1M', 1_000_000],
			['openai/gpt-5.5[fast]', 'GPT-5.5 · Fast', 272_000],
			['openai/gpt-5.5[1m][fast]', 'GPT-5.5 · 1M · Fast', 1_000_000],
		],
	);
	assert.deepEqual(
		linkVariants(models).map((model) => model.variant),
		[
			undefined,
			{ of: 'openai/gpt-5.5', context: '1m', fast: false },
			{ of: 'openai/gpt-5.5', context: null, fast: true },
			{ of: 'openai/gpt-5.5', context: '1m', fast: true },
		],
		'each variant names the model the picker shows it under',
	);
	assert.deepEqual(toSubscriptionModels({ slug: 'gpt-5.5', visibility: 'list', context_window: 272_000, max_context_window: 272_000 }, 'openai').length, 1);
	assert.equal(toSubscriptionModels({ slug: 'gpt-5.5', additional_speed_tiers: ['fast'] }, 'openai').length, 2, 'the older field names fast mode too');

	const fast = forChatGptPlan({ model: 'gpt-5.5[fast]', input: [] }) as Record<string, unknown>;
	assert.deepEqual([fast.model, fast.service_tier], ['gpt-5.5', 'priority']);
	const long = forChatGptPlan({ model: 'gpt-5.5[1m]', input: [] }) as Record<string, unknown>;
	assert.deepEqual([long.model, 'service_tier' in long], ['gpt-5.5', false]);
});

test('a plan request drops the fields OpenAI rejects for plan tokens, and sends system text as developer', () => {
	const request = forChatGptPlan({
		model: 'gpt-5.5',
		store: true,
		max_output_tokens: 32_000,
		temperature: 0.2,
		prompt_cache_retention: '24h',
		prompt_cache_key: 'task-1',
		input: [
			{ role: 'system', content: 'Be brief.' },
			{ role: 'user', content: 'Hi' },
		],
	}) as Record<string, unknown>;
	assert.equal(request.store, false);
	assert.equal(request.stream, true);
	for (const field of ['max_output_tokens', 'temperature', 'prompt_cache_retention']) assert.equal(field in request, false, field);
	assert.equal(request.prompt_cache_key, 'task-1');
	assert.deepEqual(request.input, [
		{ role: 'developer', content: 'Be brief.' },
		{ role: 'user', content: 'Hi' },
	]);
});

const SSE = [
	{ type: 'response.created', response: { id: 'resp_1', status: 'in_progress', output: [] } },
	{ type: 'response.output_item.added', output_index: 0, item: { type: 'message', id: 'msg_1', role: 'assistant', status: 'in_progress', content: [] } },
	{ type: 'response.content_part.added', item_id: 'msg_1', output_index: 0, content_index: 0, part: { type: 'output_text', text: '', annotations: [] } },
	{ type: 'response.output_text.delta', item_id: 'msg_1', output_index: 0, content_index: 0, delta: 'ready' },
	{ type: 'response.output_text.done', item_id: 'msg_1', output_index: 0, content_index: 0, text: 'ready' },
	{
		type: 'response.output_item.done',
		output_index: 0,
		item: { type: 'message', id: 'msg_1', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'ready', annotations: [] }] },
	},
	{
		type: 'response.completed',
		response: { id: 'resp_1', status: 'completed', output: [], usage: { input_tokens: 10, output_tokens: 2, total_tokens: 12, input_tokens_details: { cached_tokens: 0 } } },
	},
];

test('a plan model call through pi sends the fresh token, no output cap and a developer system prompt', async () => {
	const info: ModelInfo = {
		id: 'openai/gpt-5.5',
		name: 'GPT-5.5',
		vendor: 'OpenAI',
		description: '',
		createdAt: 0,
		contextLength: 272_000,
		maxOutput: 128_000,
		price: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		vision: true,
		reasoning: ['off', 'low', 'medium', 'high'],
		defaultReasoning: 'medium',
		subscription: 'ChatGPT',
	};
	const live = [info, { ...info, id: 'openrouter/openai/gpt-5.5' }];
	const models = createModels();
	models.setProvider(chatGptPlanProvider(() => live, async () => 'plan-token'));
	const model = models.getModel('openai', 'gpt-5.5');
	assert.ok(model, 'the plan model resolves under openai/');
	assert.equal(models.getModel('openai', 'openai/gpt-5.5'), undefined, 'gateway models stay with their gateway');

	const seen = stubFetch({
		'https://api.openai.com/v1/responses': () =>
			new Response(SSE.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''), { headers: { 'Content-Type': 'text/event-stream' } }),
	});
	const reply = await models.completeSimple(model, { systemPrompt: 'Be brief.', messages: [{ role: 'user', content: 'Say ready.', timestamp: Date.now() }] }, { reasoning: 'low' });
	assert.equal(reply.stopReason, 'stop', reply.errorMessage);
	assert.equal(reply.usage.cost.total, 0);
	assert.equal(seen[0].headers.get('authorization'), 'Bearer plan-token');
	const body = (await seen[0].json()) as Record<string, unknown>;
	assert.equal(body.store, false);
	assert.equal(body.stream, true);
	assert.equal('max_output_tokens' in body, false);
	assert.deepEqual(body.reasoning, { effort: 'low', summary: 'auto' });
	assert.equal((body.input as Array<{ role?: string }>)[0].role, 'developer');
});

/** A plan whose sign-in and model list Anton drives, with every call to the vendor recorded. */
function fakePlan() {
	const calls = { refresh: 0, list: 0 };
	let refreshFails: Error | null = null;
	const credential = (n: number): SubscriptionCredential => ({
		access: `access-${n}`,
		refresh: `refresh-${n}`,
		expiresAt: Date.now() + 3600_000,
		clientId: 'oaiapp_1',
		scopes: ['chatgpt.tokens.use.direct'],
		email: 'ada@example.com',
	});
	const model: SubscriptionModel = {
		id: 'openai/gpt-5.5',
		name: 'GPT-5.5',
		vendor: 'OpenAI',
		description: '',
		createdAt: 0,
		contextLength: 272_000,
		maxOutput: null,
		vision: true,
		reasoning: ['low', 'medium'],
		defaultReasoning: 'medium',
		listPrice: { input: 5, output: 30, cacheRead: 0.5, cacheWrite: 0 },
	};
	const provider: SubscriptionProvider = {
		id: 'chatgpt',
		name: 'ChatGPT',
		gateway: 'openai',
		startLogin: (hostId, previous) => ({
			url: `https://auth.example/authorize?host=${hostId}&client=${previous?.clientId ?? 'new'}`,
			redirectUri: 'http://127.0.0.1:1/auth/callback',
			complete: async (callbackUrl) => {
				if (!callbackUrl.includes('code=ok')) throw new Error('No code');
				return credential(1);
			},
		}),
		refresh: async (current) => {
			calls.refresh += 1;
			await new Promise((resolve) => setTimeout(resolve, 10));
			if (refreshFails) throw refreshFails;
			return { ...credential(calls.refresh + 1), email: current.email };
		},
		listModels: async () => {
			calls.list += 1;
			return [model];
		},
	};
	return { provider, calls, failRefresh: (error: Error | null) => (refreshFails = error) };
}

const fakeCatalog = { name: 'openrouter', list: async () => [] as ModelInfo[] };

beforeEach(async () => {
	subscriptions.resetSubscriptionsForTests();
	const { appDb } = await import('../src/db/client.ts');
	await (await appDb()).execute("DELETE FROM settings WHERE key LIKE 'subscription%'");
});

test('signing in by pasting the return address connects the plan, offers its models free, and announces it', async () => {
	const plan = fakePlan();
	setProviders({ sandbox: {} as never, store: {} as never, git: {} as never, models: fakeCatalog, subscriptions: [plan.provider] });
	const changes: unknown[] = [];
	const stop = onChange((change) => changes.push(change));
	try {
		assert.equal((await subscriptions.subscriptionsView())[0].state, 'signed-out');
		await assert.rejects(subscriptions.finishLogin('chatgpt', 'http://127.0.0.1:1/auth/callback?code=ok'), /No sign-in is waiting/);

		const started = await subscriptions.beginLogin('chatgpt');
		assert.match(started.login!.url, /host=urn:uuid:[0-9a-f-]{36}&client=new/);
		await assert.rejects(subscriptions.finishLogin('chatgpt', 'http://127.0.0.1:1/auth/callback'), /No code/);
		const done = await subscriptions.finishLogin('chatgpt', 'http://127.0.0.1:1/auth/callback?code=ok');
		assert.equal(done.state, 'connected');
		assert.equal(done.email, 'ada@example.com');
		assert.equal(done.login, null);
		assert.deepEqual(
			done.models.map((model) => [model.id, model.name, model.reasoning, model.tokens]),
			[['openai/gpt-5.5', 'GPT-5.5', ['low', 'medium'], 0]],
		);
		assert.ok(done.expiresAt);
		assert.ok(changes.some((change) => (change as { kind: string }).kind === 'subscriptions'));

		// A task's calls on the plan model show as that model's tokens this month.
		const { upsertProject } = await import('../src/db/projects.ts');
		const { insertSession, addSessionUsage } = await import('../src/db/sessions.ts');
		const project = await upsertProject('acme/plan', 'main');
		await insertSession({ id: 'on-plan', projectId: project.id, title: 'On plan', model: 'openai/gpt-5.5', reasoning: null, branch: 'main', baseBranch: 'main', baseSha: 'abc', planMode: false });
		await addSessionUsage('on-plan', { inputTokens: 900, outputTokens: 100, cost: 0 }, new Date(), 'openai/gpt-5.5', 'turn-1');
		const [withUsage] = await subscriptions.subscriptionsView();
		assert.equal(withUsage.models[0].tokens, 1000);
		assert.equal(withUsage.models[0].enabled, false);
		assert.equal(withUsage.monthTokens, 1000);
		assert.deepEqual(await subscriptions.enabledPickerModels(), [], 'all subscription models are off in the picker by default');

		const [listed] = await listModels();
		assert.equal(listed.id, 'openai/gpt-5.5');
		assert.equal(listed.subscription, 'ChatGPT');
		assert.deepEqual(listed.price, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });

		await subscriptions.setSubscriptionOptions('chatgpt', { enabled: true, countAtApiPrices: true });
		assert.equal((await listModels())[0].price.output, 30);
		await subscriptions.setSubscriptionOptions('chatgpt', { enabled: false, countAtApiPrices: true });
		assert.deepEqual(await listModels(), []);
		assert.equal(plan.calls.list, 1, 'the list is reused within the hour');

		// A list kept from before a change to how Anton lists models is listed again at once, not served for its hour.
		const { getSetting, setSetting } = await import('../src/db/settings.ts');
		const { modelsVersion: _, ...older } = await getSetting<Record<string, unknown>>('subscription.chatgpt', {});
		await setSetting('subscription.chatgpt', { ...older, enabled: true });
		subscriptions.resetSubscriptionsForTests();
		assert.equal((await listModels())[0].id, 'openai/gpt-5.5');
		assert.equal(plan.calls.list, 2);
		await listModels();
		assert.equal(plan.calls.list, 2, 'and then reused within the hour');

		// Signing in again reuses the client the first sign-in registered.
		assert.match((await subscriptions.beginLogin('chatgpt')).login!.url, /client=oaiapp_1/);
		await subscriptions.cancelLogin('chatgpt');
	} finally {
		stop();
	}
});

test('an expired token is renewed once for concurrent calls, and a revoked sign-in says to sign in again', async () => {
	const plan = fakePlan();
	setProviders({ sandbox: {} as never, store: {} as never, git: {} as never, models: fakeCatalog, subscriptions: [plan.provider] });
	await assert.rejects(subscriptions.gatewayToken('openai'), /not signed in/);
	await assert.rejects(subscriptions.gatewayToken('anthropic'), /No subscription serves/);

	await subscriptions.importLogin('chatgpt', JSON.stringify({ openai: { type: 'oauth', access: 'a', refresh: 'r', expires: 0, clientId: 'oaiapp_1' } }));
	assert.equal(plan.calls.refresh, 1, 'importing renews at once, which checks it and takes it over');
	assert.equal(await subscriptions.gatewayToken('openai'), 'access-2');

	const { appDb } = await import('../src/db/client.ts');
	const db = await appDb();
	const stored = JSON.parse(String((await db.execute("SELECT value FROM settings WHERE key = 'subscription.chatgpt'")).rows[0].value));
	await db.execute({ sql: "UPDATE settings SET value = ? WHERE key = 'subscription.chatgpt'", args: [JSON.stringify({ ...stored, credential: { ...stored.credential, expiresAt: 0 } })] });
	subscriptions.resetSubscriptionsForTests();
	const tokens = await Promise.all([subscriptions.gatewayToken('openai'), subscriptions.gatewayToken('openai'), subscriptions.accessToken('chatgpt')]);
	assert.deepEqual(new Set(tokens), new Set(['access-3']));
	assert.equal(plan.calls.refresh, 2);

	await db.execute({ sql: "UPDATE settings SET value = ? WHERE key = 'subscription.chatgpt'", args: [JSON.stringify({ ...stored, credential: { ...stored.credential, expiresAt: 0 } })] });
	subscriptions.resetSubscriptionsForTests();
	plan.failRefresh(new Error('ChatGPT sign-in failed (400): invalid_grant'));
	await assert.rejects(subscriptions.gatewayToken('openai'), /Could not renew/);
	const [view] = await subscriptions.subscriptionsView();
	assert.equal(view.state, 'expired');
	await assert.rejects(subscriptions.gatewayToken('openai'), /Sign in again/);

	const out = await subscriptions.disconnect('chatgpt');
	assert.equal(out.state, 'signed-out');
	assert.deepEqual(out.models, []);
});

test('a sign-in from another computer is read from pi’s auth.json or OpenAI’s saved record', () => {
	assert.deepEqual(subscriptions.parseImported(JSON.stringify({ type: 'oauth', access: 'a', refresh: 'r', expires: 1, clientId: 'oaiapp_1' })), {
		refresh: 'r',
		clientId: 'oaiapp_1',
		access: 'a',
		scopes: [],
		email: null,
	});
	assert.equal(subscriptions.parseImported(JSON.stringify({ client_id: 'oaiapp_2', refresh_token: 'r2', access_token: 'a2', scopes: ['x'] })).clientId, 'oaiapp_2');
	assert.throws(() => subscriptions.parseImported('nope'), /as JSON/);
	assert.throws(() => subscriptions.parseImported('{"openai":{"type":"api_key","key":"sk"}}'), /no refresh token/);
});

test('per-model picker toggles default off, serialize concurrent updates, survive refreshes, and respect plan enabled state', async () => {
	const modelA: SubscriptionModel = {
		id: 'openai/gpt-6-a',
		name: 'GPT-6 A',
		vendor: 'OpenAI',
		description: '',
		createdAt: 0,
		contextLength: 200_000,
		maxOutput: null,
		vision: true,
		reasoning: ['low', 'medium'],
		defaultReasoning: 'medium',
		listPrice: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
	};
	const modelB: SubscriptionModel = { ...modelA, id: 'openai/gpt-6-b', name: 'GPT-6 B' };
	const plan = fakePlan();
	plan.provider.listModels = async () => [modelA, modelB];
	const runtime: import('../src/core/ports.ts').AgentRuntime = {
		id: 'antigravity',
		name: 'Antigravity',
		gateway: 'antigravity',
		signInCommand: 'agy auth login',
		status: async () => ({ signedIn: true, email: 'user@example.com', plan: 'Pro', version: '1.0', problem: null }),
		listModels: async () => [
			{ ...modelA, id: 'antigravity/gemini-4-neon', name: 'Gemini 4 Neon', vendor: 'Google' },
		],
		open: (() => {
			throw new Error('unused');
		}) as never,
	};
	const keyPlan: import('../src/core/ports.ts').KeyPlan = {
		id: 'opencode-go',
		name: 'OpenCode Go',
		gateway: 'opencode-go',
		keyPage: 'https://opencode.ai/auth',
		check: async () => ({ email: 'go@example.com' }),
		listModels: async () => [{ ...modelA, id: 'opencode-go/glm-5', name: 'GLM 5', vendor: 'Zhipu' }],
	};
	setProviders({
		sandbox: {} as never,
		store: {} as never,
		git: {} as never,
		models: fakeCatalog,
		subscriptions: [plan.provider],
		runtimes: [runtime],
		keyPlans: [keyPlan],
	});

	await subscriptions.beginLogin('chatgpt');
	await subscriptions.finishLogin('chatgpt', 'http://127.0.0.1:1/auth/callback?code=ok');
	await subscriptions.connectKey('opencode-go', 'sk-go-1');

	// Legacy setting without enabledModels defaults all models to false.
	const { getSetting, setSetting } = await import('../src/db/settings.ts');
	const legacy = await getSetting<Record<string, unknown>>('subscription.chatgpt', {});
	delete legacy.enabledModels;
	await setSetting('subscription.chatgpt', legacy);
	subscriptions.resetSubscriptionsForTests();

	const initialViews = await subscriptions.subscriptionsView();
	for (const view of initialViews) {
		assert.ok(view.models.length > 0);
		assert.ok(view.models.every((entry) => entry.enabled === false));
	}
	assert.deepEqual(await subscriptions.enabledPickerModels(), []);
	assert.equal((await listModels()).length, 4, 'listModels still keeps the full active catalog');

	// Unknown subscription or wrong gateway model is rejected.
	await assert.rejects(subscriptions.setSubscriptionModelEnabled('missing', 'openai/gpt-6-a', true), /No subscription/);
	await assert.rejects(subscriptions.setSubscriptionModelEnabled('chatgpt', 'antigravity/gemini-4-neon', true), /does not belong/);

	const changes: unknown[] = [];
	const stop = onChange((change) => changes.push(change));
	try {
		// Concurrent toggles on the same subscription do not overwrite each other.
		const [resA, resB] = await Promise.all([
			subscriptions.setSubscriptionModelEnabled('chatgpt', 'openai/gpt-6-a', true),
			subscriptions.setSubscriptionModelEnabled('chatgpt', 'openai/gpt-6-b', true),
		]);
		assert.equal(resA.models.find((m) => m.id === 'openai/gpt-6-a')?.enabled, true);
		assert.equal(resB.models.find((m) => m.id === 'openai/gpt-6-b')?.enabled, true);
		assert.ok(changes.some((change) => (change as { kind: string }).kind === 'subscriptions'));

		await subscriptions.setSubscriptionModelEnabled('antigravity', 'antigravity/gemini-4-neon', true);
		await subscriptions.setSubscriptionModelEnabled('opencode-go', 'opencode-go/glm-5', true);
		assert.deepEqual((await subscriptions.enabledPickerModels()).sort(), [
			'antigravity/gemini-4-neon',
			'openai/gpt-6-a',
			'openai/gpt-6-b',
			'opencode-go/glm-5',
		]);

		// Persists across cache reset and model refresh.
		subscriptions.resetSubscriptionsForTests();
		await subscriptions.refreshSubscriptionModels('chatgpt');
		const afterRefresh = (await subscriptions.subscriptionsView()).find((view) => view.id === 'chatgpt')!;
		assert.equal(afterRefresh.models.every((entry) => entry.enabled), true);

		// Toggling one off and disabling the whole plan both filter enabledPickerModels().
		await subscriptions.setSubscriptionModelEnabled('chatgpt', 'openai/gpt-6-b', false);
		await subscriptions.setSubscriptionOptions('opencode-go', { enabled: false, countAtApiPrices: false });
		assert.deepEqual((await subscriptions.enabledPickerModels()).sort(), [
			'antigravity/gemini-4-neon',
			'openai/gpt-6-a',
		]);

		await subscriptions.setSubscriptionOptions('opencode-go', { enabled: true, countAtApiPrices: false });
		assert.deepEqual((await subscriptions.enabledPickerModels()).sort(), [
			'antigravity/gemini-4-neon',
			'openai/gpt-6-a',
			'opencode-go/glm-5',
		]);

		// Route checks: /api/models, PUT /api/subscriptions/:id/models, and mobile /models.
		const { Hono } = await import('hono');
		const { statusOf } = await import('../src/core/errors.ts');
		const { modelRoutes } = await import('../src/routes/models.ts');
		const { mobileApi } = await import('../src/routes/mobile.ts');
		const router = new Hono();
		router.onError((error, c) => c.json({ error: error.message }, statusOf(error) as 400));
		router.route('/', modelRoutes);

		const bad = await router.request('/api/subscriptions/chatgpt/models', {
			method: 'PUT',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ model: '', enabled: true }),
		});
		assert.equal(bad.status, 400);

		const toggleRes = await router.request('/api/subscriptions/chatgpt/models', {
			method: 'PUT',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ model: 'openai/gpt-6-b', enabled: true }),
		});
		assert.equal(toggleRes.status, 200);
		const toggledView = (await toggleRes.json()) as { models: Array<{ id: string; enabled: boolean }> };
		assert.equal(toggledView.models.find((m) => m.id === 'openai/gpt-6-b')?.enabled, true);

		const apiModels = (await (await router.request('/api/models')).json()) as { models: ModelInfo[]; enabled: string[] };
		assert.equal(apiModels.models.length, 4);
		assert.deepEqual(apiModels.enabled.sort(), [
			'antigravity/gemini-4-neon',
			'openai/gpt-6-a',
			'openai/gpt-6-b',
			'opencode-go/glm-5',
		]);

		const mobileModels = (await (await mobileApi({} as never).request('/models')).json()) as { enabled: string[] };
		assert.deepEqual(mobileModels.enabled.sort(), apiModels.enabled.sort());
	} finally {
		stop();
	}
});

test('concurrent model toggles and subscription options serialize without overwriting, and failed DB writes do not poison cache', async () => {
	const modelA: SubscriptionModel = {
		id: 'openai/gpt-6-a',
		name: 'GPT-6 A',
		vendor: 'OpenAI',
		description: '',
		createdAt: 0,
		contextLength: 200_000,
		maxOutput: null,
		vision: true,
		reasoning: ['low', 'medium'],
		defaultReasoning: 'medium',
		listPrice: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
	};
	const modelB: SubscriptionModel = { ...modelA, id: 'openai/gpt-6-b', name: 'GPT-6 B' };
	const plan = fakePlan();
	plan.provider.listModels = async () => [modelA, modelB];
	setProviders({
		sandbox: {} as never,
		store: {} as never,
		git: {} as never,
		models: fakeCatalog,
		subscriptions: [plan.provider],
	});

	await subscriptions.beginLogin('chatgpt');
	await subscriptions.finishLogin('chatgpt', 'http://127.0.0.1:1/auth/callback?code=ok');

	const { appDb } = await import('../src/db/client.ts');
	const db = await appDb();
	const originalExecute = db.execute.bind(db);
	const isSubWrite = (stmt: unknown) =>
		typeof stmt === 'object' &&
		stmt !== null &&
		'sql' in stmt &&
		typeof stmt.sql === 'string' &&
		stmt.sql.includes('INSERT INTO settings') &&
		'args' in stmt &&
		Array.isArray(stmt.args) &&
		stmt.args[0] === 'subscription.chatgpt';

	try {
		// Delay the first write so toggle + options overlap deterministically.
		let delayNext = true;
		db.execute = (async (stmt: Parameters<typeof db.execute>[0], ...rest: unknown[]) => {
			if (delayNext && isSubWrite(stmt)) {
				delayNext = false;
				await new Promise((resolve) => setTimeout(resolve, 20));
			}
			return (originalExecute as (...args: unknown[]) => ReturnType<typeof db.execute>)(stmt, ...rest);
		}) as typeof db.execute;

		await Promise.all([
			subscriptions.setSubscriptionModelEnabled('chatgpt', 'openai/gpt-6-a', true),
			subscriptions.setSubscriptionOptions('chatgpt', { enabled: true, countAtApiPrices: true }),
		]);

		let view = (await subscriptions.subscriptionsView()).find((item) => item.id === 'chatgpt')!;
		assert.equal(view.options.countAtApiPrices, true);
		assert.equal(view.models.find((m) => m.id === 'openai/gpt-6-a')?.enabled, true);
		assert.deepEqual(await subscriptions.enabledPickerModels(), ['openai/gpt-6-a']);

		subscriptions.resetSubscriptionsForTests();
		view = (await subscriptions.subscriptionsView()).find((item) => item.id === 'chatgpt')!;
		assert.equal(view.options.countAtApiPrices, true);
		assert.deepEqual(await subscriptions.enabledPickerModels(), ['openai/gpt-6-a']);

		// Reverse order: options write starts first while model toggle is queued behind it.
		delayNext = true;
		await Promise.all([
			subscriptions.setSubscriptionOptions('chatgpt', { enabled: true, countAtApiPrices: false }),
			subscriptions.setSubscriptionModelEnabled('chatgpt', 'openai/gpt-6-b', true),
		]);

		subscriptions.resetSubscriptionsForTests();
		view = (await subscriptions.subscriptionsView()).find((item) => item.id === 'chatgpt')!;
		assert.equal(view.options.countAtApiPrices, false);
		assert.deepEqual((await subscriptions.enabledPickerModels()).sort(), ['openai/gpt-6-a', 'openai/gpt-6-b']);

		// Failed DB write must reject, leave cache unchanged, emit no change event, and leave queue healthy.
		let failNext = true;
		db.execute = (async (stmt: Parameters<typeof db.execute>[0], ...rest: unknown[]) => {
			if (failNext && isSubWrite(stmt)) {
				failNext = false;
				throw new Error('disk full');
			}
			return (originalExecute as (...args: unknown[]) => ReturnType<typeof db.execute>)(stmt, ...rest);
		}) as typeof db.execute;

		const changes: unknown[] = [];
		const stop = onChange((change) => changes.push(change));
		try {
			await assert.rejects(subscriptions.setSubscriptionModelEnabled('chatgpt', 'openai/gpt-6-b', false), /disk full/);
			assert.deepEqual((await subscriptions.enabledPickerModels()).sort(), ['openai/gpt-6-a', 'openai/gpt-6-b']);
			view = (await subscriptions.subscriptionsView()).find((item) => item.id === 'chatgpt')!;
			assert.equal(view.models.find((m) => m.id === 'openai/gpt-6-b')?.enabled, true);
			assert.equal(changes.filter((change) => (change as { kind: string }).kind === 'subscriptions').length, 0);

			// Subsequent write succeeds and updates both memory and SQLite.
			await subscriptions.setSubscriptionModelEnabled('chatgpt', 'openai/gpt-6-b', false);
			assert.deepEqual(await subscriptions.enabledPickerModels(), ['openai/gpt-6-a']);
			subscriptions.resetSubscriptionsForTests();
			assert.deepEqual(await subscriptions.enabledPickerModels(), ['openai/gpt-6-a']);
		} finally {
			stop();
		}
	} finally {
		db.execute = originalExecute;
	}
});

test('a failing runtime source does not turn /api/models or mobile /models into a 500 when another gateway works', async () => {
	const openRouterModel: ModelInfo = {
		id: 'openrouter/acme/fast',
		name: 'Fast',
		vendor: 'Acme',
		description: '',
		createdAt: 0,
		contextLength: 128_000,
		maxOutput: null,
		price: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
		vision: false,
		reasoning: ['low', 'high'],
		defaultReasoning: 'low',
	};
	const gatewayAccount: import('../src/core/ports.ts').GatewayAccount = {
		id: 'openrouter',
		name: 'OpenRouter',
		gateway: 'openrouter',
		keyPage: 'https://openrouter.ai/settings/keys',
		envVar: 'OPENROUTER_API_KEY',
		check: async () => ({ email: null }),
	};
	const brokenRuntime: import('../src/core/ports.ts').AgentRuntime = {
		id: 'claude-code',
		name: 'Claude Code',
		gateway: 'claude-code',
		signInCommand: 'claude auth login',
		status: async () => {
			throw new Error('runtime crashed');
		},
		listModels: async () => [],
		open: (() => {
			throw new Error('unused');
		}) as never,
	};
	setProviders({
		sandbox: {} as never,
		store: {} as never,
		git: {} as never,
		models: { name: 'openrouter', list: async () => [openRouterModel] },
		gatewayAccount,
		runtimes: [brokenRuntime],
	});

	await subscriptions.connectKey('openrouter', 'sk-or-test');
	await subscriptions.setSubscriptionModelEnabled('openrouter', openRouterModel.id, true);

	const { Hono } = await import('hono');
	const { modelRoutes } = await import('../src/routes/models.ts');
	const { mobileApi } = await import('../src/routes/mobile.ts');
	const router = new Hono();
	router.route('/', modelRoutes);

	const apiRes = await router.request('/api/models');
	assert.equal(apiRes.status, 200);
	const apiBody = (await apiRes.json()) as { models: ModelInfo[]; enabled: string[] };
	assert.deepEqual(apiBody.models.map((m) => m.id), [openRouterModel.id]);
	assert.deepEqual(apiBody.enabled, [openRouterModel.id]);

	const mobileRes = await mobileApi({} as never).request('/models');
	assert.equal(mobileRes.status, 200);
	const mobileBody = (await mobileRes.json()) as { models: ModelInfo[]; enabled: string[] };
	assert.deepEqual(mobileBody.models.map((m) => m.id), [openRouterModel.id]);
	assert.deepEqual(mobileBody.enabled, [openRouterModel.id]);
});
