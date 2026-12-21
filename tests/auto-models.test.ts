import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { createClient } from '@libsql/client';
import type { Answer, GitHost, ModelInfo } from '../src/core/ports.ts';
import { advisorOf, AUTO_MODEL, autoModelsOf, autoOverrideOf, autoReady, autoStateOf, freshAutoState, mergeAuto, NO_AUTO_MODELS } from '../src/core/auto-models.ts';
import { readLines, noteReadEvent, printsFiles, startReadLedger, finishReadLedger } from '../src/services/context/read-ledger.ts';
import { transcriptOf } from '../src/services/context/conversation-fork.ts';
import { column, reportText } from '../scripts/harness-report.ts';

const dir = mkdtempSync(path.join(os.tmpdir(), 'anton-auto-'));
process.env.ANTON_DATA_DIR = path.join(dir, 'data');
after(() => rmSync(dir, { recursive: true, force: true }));
const { useDatabase } = await import('../src/db/client.ts');
const { setProviders } = await import('../src/providers/index.ts');
const { diskStore } = await import('../src/providers/disk/store.ts');
const { localSandboxProvider } = await import('../src/providers/local/sandbox.ts');
const { generalSettings, setGeneralSettings, plainDefaultModel } = await import('../src/services/models/general.ts');
const { createSession, editSession, getSession, primeModel, agentModelFor } = await import('../src/services/tasks/sessions.ts');
const { primeAgent, setAgentDelivery } = await import('../src/services/tasks/agent-runner.ts');
const { routeAutoTask, noteStrike, autoTaskFor, escalationNote, requestText } = await import('../src/services/models/auto.ts');
const { createSpace, editSpace, startThread } = await import('../src/services/projects/spaces.ts');
const { finishTrace, startTrace } = await import('../src/services/context/response-trace.ts');

const model = (id: string): ModelInfo => ({ id, name: id, vendor: 'Test', description: '', createdAt: 0, contextLength: 128000, maxOutput: null, price: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 }, vision: true, reasoning: ['low', 'high'], defaultReasoning: 'high' });
const cheap = 'openrouter/test/cheap';
const strong = 'openrouter/test/strong';
const other = 'openrouter/test/other';
const plan = 'claude-code/claude-opus-5-5';
const acp = 'devin/swe-2';
let risky = 0.1;
useDatabase(createClient({ url: `file:${path.join(dir, 'test.db')}` }));
setProviders({
	git: {} as GitHost,
	sandbox: localSandboxProvider(dir),
	store: diskStore(path.join(dir, 'objects')),
	models: { name: 'fake', list: async () => [model(cheap), model(strong), model(other), model(plan), model(acp)] },
	text: { runs: (id) => id.startsWith('openrouter/') || id.startsWith('claude-code/'), write: async () => ({ text: 'PLAN: go', inputTokens: 1, outputTokens: 1, cost: 0 }) },
	decisions: {
		name: 'fake-decisions',
		decide: async () => {
			const answer: Answer = { choice: risky >= 0.5 ? 'risky' : 'contained', probabilities: { easy: 0.1, contained: 0.9 - risky, risky } };
			return { answers: { difficulty: answer }, inputTokens: 1, cost: 0 };
		},
	},
});
setAgentDelivery(async () => undefined);

test('stored Auto settings are read leniently and clamped', () => {
	assert.deepEqual(autoModelsOf(null), NO_AUTO_MODELS);
	const read = autoModelsOf({ everyday: { model: cheap }, strong: { model: '' }, advisorCalls: 99, escalateAfter: 0 });
	assert.deepEqual(read.everyday, { model: cheap, reasoning: null });
	assert.equal(read.strong, null, 'an empty model is no choice');
	assert.equal(read.advisorCalls, 5);
	assert.equal(read.escalateAfter, 1);
	assert.equal(autoReady(read), false);
	assert.deepEqual(autoOverrideOf({ strong: { model: other, reasoning: 'low' }, everyday: null, advisorCalls: 0 }), { strong: { model: other, reasoning: 'low' }, advisorCalls: 0 });
	const merged = mergeAuto({ ...NO_AUTO_MODELS, everyday: { model: cheap, reasoning: null }, strong: { model: strong, reasoning: null } }, { strong: { model: other, reasoning: null }, advisorCalls: 0 });
	assert.equal(merged.everyday?.model, cheap);
	assert.equal(merged.strong?.model, other);
	assert.equal(merged.advisorCalls, 0);
	assert.equal(advisorOf(merged)?.model, other, 'no advisor falls back to the strong writer');
	assert.equal(autoStateOf(null), null);
	assert.deepEqual(autoStateOf({ class: 'weird', writer: 'strong', strikes: -3 }), { class: null, by: null, writer: 'strong', escalation: null, strikes: 0 });
	assert.deepEqual(autoStateOf(freshAutoState()), freshAutoState());
});

test('the first message is read from what the SDK posts and from older shapes', () => {
	assert.equal(requestText({ kind: 'user', body: 'Fix it' }), 'Fix it');
	assert.equal(requestText({ message: { kind: 'user', body: 'Wrapped' } }), 'Wrapped');
	assert.equal(requestText({ message: 'Plain' }), 'Plain');
	assert.equal(requestText({ kind: 'user', parts: [{ type: 'text', text: 'a' }, { type: 'file' }, { type: 'text', text: 'b' }] }), 'a\n\nb');
	assert.equal(requestText(null), '');
});

test('the read ledger counts lines read again, by the writer and after a subagent', () => {
	assert.deepEqual(readLines('==> src/a.ts <==\n1→one\n2→two\n==> b.ts <==\n7→seven\nnot a line', ['src/a.ts']), [
		{ path: 'src/a.ts', line: 1, text: 'one' },
		{ path: 'src/a.ts', line: 2, text: 'two' },
		{ path: 'b.ts', line: 7, text: 'seven' },
	]);
	const id = 'ledger';
	startReadLedger(id);
	const read = (call: string, file: string, text: string, taskId?: string) => {
		noteReadEvent({ type: 'tool_start', instanceId: id, taskId, toolName: 'read', toolCallId: call, args: { path: file } });
		noteReadEvent({ type: 'tool', instanceId: id, taskId, toolName: 'read', toolCallId: call, result: { content: [{ type: 'text', text }] } });
	};
	read('h1', '/workspace/repo/a.ts', '1→one\n2→two', 'helper-task');
	read('m1', 'a.ts', '1→one\n2→two\n3→three');
	read('m2', 'a.ts', '1→one');
	noteReadEvent({ type: 'tool_start', instanceId: id, toolName: 'edit', toolCallId: 'e1', args: { path: 'a.ts' } });
	read('m3', 'a.ts', '1→one');
	assert.deepEqual(finishReadLedger(id), { main: { lines: 5, repeated: 1, fromHelpers: 2 }, helpers: { lines: 2, repeated: 0, fromHelpers: 0 } });
	startReadLedger(id);
	assert.equal(finishReadLedger(id), null, 'a reply that read nothing reports nothing');

	// A model that reads with the shell: lines are known by their text, short ones are left out, and a line the read tool printed counts too.
	assert.equal(printsFiles("cd /app && sed -n '1,80p' lib/a.js && cat lib/b.js"), true);
	assert.equal(printsFiles("cd /app && cat > lib/a.js <<'EOF'\nx\nEOF"), false);
	assert.equal(printsFiles('cd /app && node -e "console.log(1)"'), false);
	assert.equal(printsFiles('git status --short'), false);
	startReadLedger(id);
	const shell = (call: string, command: string, output: string) => {
		noteReadEvent({ type: 'tool_start', instanceId: id, toolName: 'bash', toolCallId: call, args: { command } });
		noteReadEvent({ type: 'tool', instanceId: id, toolName: 'bash', toolCallId: call, result: { content: [{ type: 'text', text: output }] } });
	};
	read('r1', 'lib/a.js', '1→export function parse(input) {\n2→}');
	shell('s1', "sed -n '1,2p' lib/a.js", 'export function parse(input) {\n}');
	shell('s2', 'cat lib/b.js', 'const answer = compute(42);');
	shell('s3', 'cat lib/b.js', 'const answer = compute(42);');
	shell('s4', 'npm test', 'const answer = compute(42);');
	assert.deepEqual(finishReadLedger(id)?.main, { lines: 5, repeated: 2, fromHelpers: 0 });
});

test("the advisor's transcript keeps the request and the newest results whole", () => {
	const big = 'x'.repeat(70_000);
	const messages = [
		{ role: 'user', content: 'Fix the parser', timestamp: 0 },
		{ role: 'assistant', content: [{ type: 'toolCall', id: '1', name: 'read', arguments: { path: 'a.ts' } }], timestamp: 0 },
		{ role: 'toolResult', toolCallId: '1', toolName: 'read', content: [{ type: 'text', text: big }], isError: false, timestamp: 0 },
		{ role: 'toolResult', toolCallId: '2', toolName: 'read', content: [{ type: 'text', text: 'newest' }], isError: false, timestamp: 0 },
	] as unknown as Parameters<typeof transcriptOf>[0];
	const text = transcriptOf(messages);
	assert.match(text, /^\[user \/ anton\]\nFix the parser/);
	assert.match(text, /→ read\(\{"path":"a.ts"\}\)/);
	assert.match(text, /\[read result\]\nnewest/);
	assert.ok(text.length > 70_000, 'the newest 60k characters stay whole');
	const older = transcriptOf([...messages.slice(0, 3), { ...messages[2] }, { ...messages[3] }] as typeof messages);
	assert.match(older, /characters cut/, 'an older result past the budget is cut');
	const tight = transcriptOf(messages, 100);
	assert.match(tight, /^\[user \/ anton\]\nFix the parser/);
	assert.match(tight, /earlier messages left out/);
});

test('the harness report adds up per task', () => {
	const runs = column('after', [
		[
			{ usage: { cost: 0.2, inputTokens: 1000, cachedTokens: 900, outputTokens: 100 }, usageParts: { main: { calls: 4 } }, durationMs: 60_000, harness: { reads: { main: { lines: 100, repeated: 10, fromHelpers: 5 }, helpers: { lines: 50, repeated: 0, fromHelpers: 0 } }, consults: { calls: 1, cost: 0.05, failed: 0, handOver: false }, auto: { class: 'easy', writer: 'everyday', escalation: null } } },
		],
		[{ usage: { cost: 0.4 }, sendBacks: [{ gate: 'check' }], harness: { auto: { class: 'risky', writer: 'strong', escalation: { to: strong, reason: 'r' } } } }],
	]);
	assert.equal(runs.tasks, 2);
	assert.equal(runs.escalations, 1);
	assert.equal(runs.consultCost, 0.05);
	assert.deepEqual(runs.classes, { easy: 1, risky: 1 });
	const text = reportText([runs]);
	assert.match(text, /cost per task\s+\$0\.300/);
	assert.match(text, /cached share of input\s+90\.0%/);
	assert.match(text, /read again \(own\)\s+10\.0%/);
	assert.match(text, /read again \(a subagent had\)\s+5\.0%/);
	assert.equal(reportText([]), 'No tasks read.');
});

test('a task on Auto starts on the everyday writer, routes a risky request and escalates in place', async () => {
	const before = await generalSettings();
	try {
		await assert.rejects(() => createSession({ title: 'Too soon', model: AUTO_MODEL }), /everyday and a strong writer/);
		await assert.rejects(() => setGeneralSettings({ ...before, model: AUTO_MODEL }), /Auto/);
		const autoModels = { ...NO_AUTO_MODELS, everyday: { model: cheap, reasoning: 'low' as const }, strong: { model: strong, reasoning: 'high' as const }, escalateAfter: 2 };
		await setGeneralSettings({ ...before, autoModels });
		assert.deepEqual((await generalSettings()).autoModels, autoModels);

		risky = 0.1;
		const calm = await createSession({ title: 'Calm', model: AUTO_MODEL });
		assert.deepEqual([calm.model, calm.reasoning, calm.auto], [cheap, 'low', freshAutoState()]);
		assert.equal((await routeAutoTask(calm.id, 'Rename a variable'))?.class, 'contained');
		assert.equal((await getSession(calm.id)).model, cheap, 'a contained request stays on the everyday writer');

		risky = 0.6;
		const hard = await createSession({ title: 'Hard', model: AUTO_MODEL });
		const routed = await routeAutoTask(hard.id, 'Migrate the database');
		assert.deepEqual([routed?.class, routed?.writer], ['risky', 'strong']);
		assert.deepEqual([(await getSession(hard.id)).model, (await getSession(hard.id)).reasoning], [strong, 'high']);
		risky = 0.1;
		assert.equal((await routeAutoTask(hard.id, 'Now something small'))?.class, 'risky', 'a request is classed once a task');

		// The routing call waits for the reply it held up, whose trace names the writer that ran it and why.
		await primeAgent(hard.id, { warm: false });
		startTrace(hard.id);
		const trace = finishTrace(hard.id);
		const routing = trace?.spans.find((span) => span.kind === 'model' && span.purpose === 'route');
		assert.ok(routing?.kind === 'model');
		assert.equal(routing.model, 'fake-decisions');
		assert.equal(routing.added[0]?.text, 'Migrate the database');
		assert.match(routing.output.text, /^Classed risky \(risky 60%, contained 30%, easy 10%\)\.\nA risky request starts on the strong writer/);
		assert.deepEqual(trace?.auto, { class: 'risky', by: 'model', writer: 'strong', everyday: cheap, strong, advisor: strong, escalation: null });

		// Two send-backs move the everyday writer's task to the strong writer, in the same conversation.
		await primeAgent(calm.id, { warm: false });
		await primeModel(calm.id);
		assert.equal(agentModelFor(calm.id).model, cheap);
		assert.equal(await noteStrike(calm.id, 'check'), null);
		assert.equal(autoTaskFor(calm.id)?.state.strikes, 1);
		const note = await noteStrike(calm.id, 'completion');
		assert.equal(note, escalationNote(strong, 'the work was sent back as unfinished 2 times'));
		const moved = await getSession(calm.id);
		assert.deepEqual([moved.model, moved.auto?.writer, moved.auto?.escalation?.from], [strong, 'strong', cheap]);
		assert.equal(agentModelFor(calm.id).model, strong, 'the next model call runs on the strong writer');
		assert.equal(await noteStrike(calm.id, 'check'), null, 'a task on the strong writer never escalates again');

		// Picking a model by hand takes a task off Auto; picking Auto puts it back on the everyday writer.
		const manual = await editSession(calm.id, { model: other });
		assert.deepEqual([manual.model, manual.auto], [other, null]);
		const back = await editSession(calm.id, { model: AUTO_MODEL });
		assert.deepEqual([back.model, back.auto?.writer, back.auto?.class], [cheap, 'everyday', null]);
		assert.equal((await editSession(calm.id, { reasoning: 'high' })).auto?.writer, 'everyday', 'changing the effort keeps Auto');

		// A plan model advises like a background check; a strong writer that cannot advise leaves Auto without an advisor.
		await setGeneralSettings({ ...before, autoModels: { ...autoModels, strong: { model: plan, reasoning: 'high' } } });
		await setGeneralSettings({ ...before, autoModels: { ...autoModels, advisor: { model: plan, reasoning: null } } });
		await setGeneralSettings({ ...before, autoModels: { ...autoModels, strong: { model: acp, reasoning: null } } });
		await assert.rejects(() => setGeneralSettings({ ...before, autoModels: { ...autoModels, advisor: { model: acp, reasoning: null } } }), /cannot advise/);

		// Auto as the default: new tasks start on it, and the coordinator runs on the everyday writer instead.
		await setGeneralSettings({ ...before, autoModels, model: AUTO_MODEL });
		assert.equal((await createSession({ title: 'Default' })).auto?.writer, 'everyday');
		assert.equal(await plainDefaultModel(), cheap);

		// A project's own roles win over Settings › General's.
		const space = await createSpace({ name: 'Auto project' });
		await editSpace(space.id, { threadModel: AUTO_MODEL, autoModels: { everyday: { model: other, reasoning: null } } });
		const thread = await startThread(space.id, { title: 'Thread', brief: 'Work' });
		assert.deepEqual([thread.model, thread.auto?.writer], [other, 'everyday']);
		await assert.rejects(() => editSpace(space.id, { autoModels: { strong: { model: 'openrouter/test/missing', reasoning: null } } }), /Unknown model/);
	} finally {
		await setGeneralSettings(before);
	}
});

test("a to-do can ask for Auto once the project's writers are set", async () => {
	const { createTodo, editTodo } = await import('../src/services/projects/todos.ts');
	const before = await generalSettings();
	try {
		await setGeneralSettings({ ...before, autoModels: NO_AUTO_MODELS });
		const space = await createSpace({ name: 'Auto to-dos' });
		const onAuto = { model: AUTO_MODEL, reasoning: null };
		await assert.rejects(() => createTodo(space.id, { title: 'Too soon', threadModel: onAuto }), /everyday and a strong writer/);
		const todo = await createTodo(space.id, { title: 'Later' });
		await assert.rejects(() => editTodo(space.id, todo.id, { threadModel: onAuto }), /everyday and a strong writer/);
		await editSpace(space.id, { autoModels: { everyday: { model: cheap, reasoning: 'low' }, strong: { model: strong, reasoning: 'high' } } });
		assert.deepEqual((await createTodo(space.id, { title: 'Now', threadModel: onAuto })).threadModel, onAuto);
		assert.deepEqual((await editTodo(space.id, todo.id, { threadModel: onAuto })).threadModel, onAuto);
	} finally {
		await setGeneralSettings(before);
	}
});
