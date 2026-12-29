import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

const dir = mkdtempSync(path.join(os.tmpdir(), 'anton-vision-session-'));
process.env.ANTON_DATA_DIR = dir;

const { setProviders } = await import('../src/providers/index.ts');
const { diskStore } = await import('../src/providers/disk/store.ts');
const { localSandboxProvider } = await import('../src/providers/local/sandbox.ts');
const { insertSession } = await import('../src/db/sessions.ts');
const { deleteSession } = await import('../src/services/tasks/sessions.ts');
const { desktopLayout, selkiesRunning, startDesktop } = await import('../src/core/desktop.ts');
const { buildSessionMessages, forgetVisionSession, locateTarget, describeScreen } = await import('../src/services/models/vision.ts');
const { openRouterVision } = await import('../src/providers/openrouter/vision.ts');
const { riskyLabelForStep } = await import('../src/agents/coder/tools/computer.ts');
const { asAgentStep, computerView, lastDesktopControls, noteAgentAction, rememberDesktopControls } = await import('../src/services/browser/computer.ts');

const local = localSandboxProvider(path.join(dir, 'data'));

const sessionCalls: Array<Array<{ role: string; text?: string; hasImage: boolean }>> = [];
const vision = {
	runs: (model: string) => model.startsWith('openrouter/'),
	look: async () => ({ text: 'single', inputTokens: 10, outputTokens: 5, cost: 0.0001 }),
	lookSession: async ({ messages }: { model: string; messages: Array<{ role: string; text?: string; image?: Uint8Array }> }) => {
		sessionCalls.push(messages.map((m) => ({ role: m.role, text: m.text, hasImage: Boolean(m.image) })));
		if (messages.at(-1)?.text?.includes('Find')) {
			return { text: '{"found": true, "x": 120, "y": 240, "note": "found"}', inputTokens: 50, outputTokens: 12, cost: 0.0002 };
		}
		return { text: `Screen summary turn ${sessionCalls.length}`, inputTokens: 60, outputTokens: 14, cost: 0.0003 };
	},
};

setProviders({ sandbox: local, store: diskStore(path.join(dir, 'objects')), git: {} as never, models: { name: 'x', list: async () => [] }, vision });

after(() => {
	rmSync(dir, { recursive: true, force: true });
});

test('desktopLayout selkiesPort never collides with vncPort, socketPort, or browserLivePort', () => {
	for (const root of ['/workspace', '/tmp/a', '/tmp/b', '/data/machines/task-123']) {
		const layout = desktopLayout(root);
		const browserLivePort = layout.socketPort + 1000;
		assert.notEqual(layout.selkiesPort, layout.vncPort);
		assert.notEqual(layout.selkiesPort, layout.socketPort);
		assert.notEqual(layout.selkiesPort, browserLivePort);
		assert.ok(layout.selkiesPort >= 8010 && layout.selkiesPort < 8410);
	}
});

test('riskyLabelForStep catches risky targets, refs, and Return on focused risky control', () => {
	const controls = [
		{ ref: 'e1', role: 'button', name: 'Delete account', x: 100, y: 100, width: 80, height: 30, states: ['focused'] },
		{ ref: 'e2', role: 'button', name: 'Next', x: 200, y: 100, width: 80, height: 30 },
	];
	assert.equal(riskyLabelForStep({ action: 'click', ref: 'e1' }, controls), 'Delete account');
	assert.equal(riskyLabelForStep({ action: 'click', ref: 'e2' }, controls), null);
	assert.equal(riskyLabelForStep({ action: 'click', target: 'Buy now' }, controls), 'Buy now');
	assert.equal(riskyLabelForStep({ action: 'key', keys: 'Return' }, controls), 'Delete account');
	assert.equal(riskyLabelForStep({ action: 'key', keys: 'Escape' }, controls), null);
});

test('vision session folds older images to text and cleans up on forget/delete', async () => {
	const id = 'vision-sess-1';
	await insertSession({ id, projectId: null, title: 'Vision', model: 'x', reasoning: null, branch: '', baseBranch: '', baseSha: '', planMode: false });
	sessionCalls.length = 0;

	const img1 = new Uint8Array([1, 2, 3]);
	const img2 = new Uint8Array([4, 5, 6]);
	const img3 = new Uint8Array([7, 8, 9]);

	const loc = await locateTarget(id, 'Save', img1, 'image/jpeg');
	assert.deepEqual(loc.at, { x: 120, y: 240 });
	assert.equal(sessionCalls[0]!.length, 1);
	assert.equal(sessionCalls[0]![0]!.hasImage, true);

	await describeScreen(id, img2, 'image/jpeg', 'check dialog');
	assert.equal(sessionCalls[1]!.length, 3);
	assert.equal(sessionCalls[1]![0]!.hasImage, false, 'previous turn image must be folded to text');
	assert.equal(sessionCalls[1]![1]!.role, 'assistant');
	assert.equal(sessionCalls[1]![2]!.hasImage, true, 'current turn carries the new image');

	const built = buildSessionMessages(
		[
			{ userText: 'u1', assistantText: 'a1', image: img1, mimeType: 'image/png' },
			{ userText: 'u2', assistantText: 'a2', image: img2, mimeType: 'image/jpeg' },
		],
		'u3',
		img3,
		'image/jpeg',
	);
	assert.equal(built.filter((m) => Boolean(m.image)).length, 1);
	assert.equal(built.at(-1)?.image, img3);

	rememberDesktopControls(id, [{ ref: 'e1', role: 'button', name: 'OK', x: 10, y: 20, width: 40, height: 20 }]);
	assert.equal(lastDesktopControls(id).length, 1);

	forgetVisionSession(id);
	await describeScreen(id, img3, 'image/jpeg', null);
	assert.equal(sessionCalls[2]!.length, 1, 'forgetting session resets history');

	await deleteSession(id);
	assert.equal(lastDesktopControls(id).length, 0, 'deleting session clears cached desktop controls');
});

test('openRouterVision.lookSession serializes multi-turn text + image messages', async (t) => {
	let received: { messages?: Array<{ role: string; content: unknown }> } = {};
	const server = createServer((req, res) => {
		let body = '';
		req.on('data', (chunk) => (body += chunk));
		req.on('end', () => {
			received = JSON.parse(body);
			res.setHeader('content-type', 'application/json');
			res.end(JSON.stringify({ choices: [{ message: { content: 'Updated view' } }], usage: { prompt_tokens: 120, completion_tokens: 8, cost: 0.0001 } }));
		});
	});
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	t.after(() => server.close());
	const { port } = server.address() as { port: number };
	const model = openRouterVision({ apiUrl: `http://127.0.0.1:${port}`, apiKey: 'k' });
	const res = await model.lookSession!({
		model: 'openrouter/anthropic/claude-haiku-5.5',
		messages: [
			{ role: 'user', text: 'Previous look' },
			{ role: 'assistant', text: 'Saw login form' },
			{ role: 'user', text: 'Now?', image: new Uint8Array([9, 8, 7]), mimeType: 'image/jpeg' },
		],
	});
	assert.equal(res.text, 'Updated view');
	assert.equal(received.messages?.length, 3);
	assert.equal(typeof received.messages?.[0]?.content, 'string');
	assert.equal(typeof received.messages?.[1]?.content, 'string');
	assert.ok(Array.isArray(received.messages?.[2]?.content));
});

test('startDesktop enables chromeless Selkies iframe embedding and selkiesRunning checks selkiesPort', () => {
	const layout = desktopLayout('/workspace/selkies-check');
	const script = startDesktop(layout);
	assert.match(script, /--ui-show-sidebar=false --frame-ancestors=\* --allowed-origins=\*/);
	const probe = selkiesRunning(layout);
	assert.ok(probe.includes(String(layout.selkiesPort)));
	assert.ok(probe.includes(`${layout.files}-selkies.pid`));
});

test('noteAgentAction appears in computerView while busy and clears on deleteSession', async () => {
	const id = 'agent-action-sess-1';
	await insertSession({ id, projectId: null, title: 'Overlay', model: 'x', reasoning: null, branch: '', baseBranch: '', baseSha: '', planMode: false });

	noteAgentAction(id, { action: 'click', x: 320, y: 200, label: 'Save' });
	assert.equal((await computerView(id)).lastAction, undefined, 'hidden when agent is not busy');

	await asAgentStep(id, async () => {
		const view = await computerView(id);
		assert.equal(view.agentBusy, true);
		assert.equal(view.lastAction?.action, 'click');
		assert.equal(view.lastAction?.x, 320);
		assert.equal(view.lastAction?.y, 200);
		assert.equal(view.lastAction?.label, 'Save');
	});

	await deleteSession(id);
});
