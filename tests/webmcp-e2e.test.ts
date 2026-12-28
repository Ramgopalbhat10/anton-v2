import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Window } from 'happy-dom';

const { injectBootstrap, PAGE_CSP, renderFrame } = await import('../src/services/artifacts/renders.ts');
const { WEBMCP_BOOTSTRAP } = await import('../src/services/apps/webmcp-bootstrap.ts');

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test('WEBMCP_BOOTSTRAP E2E: imperative registerTool, AbortSignal unregistration, cancellation, declarative forms, and snapshot', async () => {
	// Verify FRAME_SCRIPT allowlists anton/webmcp/* while preserving strict PAGE_CSP.
	const frame = renderFrame('s1', 'renders/demo.html', 'Demo');
	assert.match(frame.html, /anton\/webmcp\/tools-changed/);
	assert.match(frame.html, /anton\/webmcp\/result/);
	assert.match(frame.html, /anton\/webmcp\/snapshot-result/);
	assert.match(PAGE_CSP, /sandbox allow-scripts allow-forms/);
	assert.match(PAGE_CSP, /connect-src 'none'/);

	// Render a real page through injectBootstrap so we exercise the exact HTML Anton serves.
	const rendered = injectBootstrap(
		`<!doctype html><html><head><title>Chart Board</title></head><body>
			<h1>NSE Live Board</h1>
			<form toolname="filter_symbol" tooldescription="Filter chart by ticker" toolautosubmit>
				<label for="sym">Ticker symbol</label>
				<input id="sym" name="symbol" type="text" required />
				<select name="range" toolparamdescription="Time range">
					<option value="1D">One day</option>
					<option value="1W">One week</option>
				</select>
				<button type="submit">Apply</button>
			</form>
		</body></html>`,
		{ state: { active: 'INFY' }, fields: {}, storage: {}, version: 2 },
	);
	assert.ok(rendered.includes(WEBMCP_BOOTSTRAP));
	assert.ok(rendered.includes('data-anton-tool-active'));

	const win = new Window({
		url: 'https://anton.local/api/sessions/s1/render?path=renders/demo.html',
		settings: { enableJavaScriptEvaluation: true, suppressInsecureJavaScriptEnvironmentWarning: true },
	});
	const posted: Array<{ jsonrpc: string; method: string; params: Record<string, unknown> }> = [];
	const fakeParent = {
		postMessage(message: { jsonrpc: string; method: string; params: Record<string, unknown> }) {
			posted.push(message);
		},
	};
	Object.defineProperty(win, 'parent', { value: fakeParent, configurable: true });

	// Execute all injected scripts inside happy-dom.
	win.document.write(rendered);
	// Attach declarative submit handler using agentInvoked + respondWith.
	const form = win.document.querySelector('form')!;
	form.addEventListener('submit', (event) => {
		event.preventDefault();
		const ev = event as unknown as { agentInvoked?: boolean; respondWith?: (p: Promise<unknown>) => void };
		assert.equal(ev.agentInvoked, true);
		const symbol = (win.document.getElementById('sym') as unknown as { value: string }).value;
		ev.respondWith?.(Promise.resolve({ filtered: symbol }));
	});

	// Allow init() + debounced pushToolsNow() to fire.
	await sleep(80);

	const mc = (win.document as unknown as {
		modelContext: {
			registerTool: (def: Record<string, unknown>, opts?: { signal?: AbortSignal }) => Promise<void>;
			getTools: () => Promise<Array<{ name: string; inputSchema: Record<string, unknown>; annotations: Record<string, unknown> | null }>>;
			executeTool: (name: string, args?: Record<string, unknown>, opts?: { signal?: AbortSignal }) => Promise<unknown>;
		};
	}).modelContext;
	assert.ok(mc, 'document.modelContext should be installed');

	const norm = (value: unknown) => JSON.parse(JSON.stringify(value));

	// Verify declarative form schema synthesis.
	const initialTools = await mc.getTools();
	assert.equal(initialTools.length, 1);
	assert.equal(initialTools[0]!.name, 'filter_symbol');
	assert.deepEqual(norm(initialTools[0]!.inputSchema.required), ['symbol']);
	const props = initialTools[0]!.inputSchema.properties as Record<string, Record<string, unknown>>;
	assert.equal(props.symbol!.description, 'Ticker symbol');
	assert.deepEqual(norm(props.range!.enum), ['1D', '1W']);
	assert.equal(props.range!.description, 'Time range');

	// Register an imperative tool with AbortSignal unregistration and cancellation support.
	const regController = new AbortController();
	let releaseSlow!: () => void;
	await mc.registerTool(
		{
			name: 'get_quote',
			description: 'Fetch latest quote',
			inputSchema: { type: 'object', properties: { symbol: { type: 'string' } }, required: ['symbol'] },
			annotations: { readOnlyHint: true, untrustedContentHint: true },
			execute: async (input: { symbol: string }, ctx: { signal?: AbortSignal }) => {
				if (input.symbol === 'SLOW') {
					await new Promise<void>((resolve, reject) => {
						releaseSlow = resolve;
						ctx.signal?.addEventListener('abort', () => reject(new Error('cancelled-by-signal')));
					});
					return { symbol: 'SLOW', price: 100 };
				}
				return { symbol: input.symbol, price: 1520.5 };
			},
		},
		{ signal: regController.signal },
	);
	await sleep(80);

	// Parent received tools-changed containing both tools.
	const toolPushes = posted.filter((msg) => msg.method === 'anton/webmcp/tools-changed');
	assert.ok(toolPushes.length >= 1);
	const latestTools = (toolPushes[toolPushes.length - 1]!.params.tools as Array<{ name: string }>).map((t) => t.name);
	assert.deepEqual(norm(latestTools), ['filter_symbol', 'get_quote']);

	// Invoke declarative tool via postMessage RPC.
	win.dispatchEvent(
		new win.MessageEvent('message', {
			source: fakeParent as unknown as Window,
			data: { jsonrpc: '2.0', method: 'anton/webmcp/call', params: { callId: 'c-form', name: 'filter_symbol', arguments: { symbol: 'TCS', range: '1W' } } },
		}),
	);
	await sleep(20);
	const formResult = posted.find((msg) => msg.method === 'anton/webmcp/result' && msg.params.callId === 'c-form');
	assert.ok(formResult);
	assert.equal(formResult.params.isError, false);
	assert.deepEqual(norm(formResult.params.result), { filtered: 'TCS' });

	// Invoke imperative tool, then unregister while in flight: in-flight call must still finish!
	win.dispatchEvent(
		new win.MessageEvent('message', {
			source: fakeParent as unknown as Window,
			data: { jsonrpc: '2.0', method: 'anton/webmcp/call', params: { callId: 'c-inflight', name: 'get_quote', arguments: { symbol: 'SLOW' } } },
		}),
	);
	await sleep(20);
	regController.abort();
	await sleep(80);
	const afterUnreg = (await mc.getTools()).map((t) => t.name);
	assert.deepEqual(norm(afterUnreg), ['filter_symbol']);
	releaseSlow();
	await sleep(20);
	const inflightResult = posted.find((msg) => msg.method === 'anton/webmcp/result' && msg.params.callId === 'c-inflight');
	assert.ok(inflightResult);
	assert.deepEqual(norm(inflightResult.params.result), { symbol: 'SLOW', price: 100 });

	// Request cancellation aborts an active execution.
	await mc.registerTool({
		name: 'wait_forever',
		description: 'Waits until aborted',
		inputSchema: { type: 'object', properties: {} },
		execute: (_args: unknown, ctx: { signal?: AbortSignal }) =>
			new Promise((_, reject) => ctx.signal?.addEventListener('abort', () => reject(new Error('aborted')))),
	});
	win.dispatchEvent(
		new win.MessageEvent('message', {
			source: fakeParent as unknown as Window,
			data: { jsonrpc: '2.0', method: 'anton/webmcp/call', params: { callId: 'c-abort', name: 'wait_forever', arguments: {} } },
		}),
	);
	await sleep(20);
	win.dispatchEvent(
		new win.MessageEvent('message', {
			source: fakeParent as unknown as Window,
			data: { jsonrpc: '2.0', method: 'anton/webmcp/cancel', params: { callId: 'c-abort' } },
		}),
	);
	await sleep(20);
	const abortedResult = posted.find((msg) => msg.method === 'anton/webmcp/result' && msg.params.callId === 'c-abort');
	assert.ok(abortedResult);
	assert.equal(abortedResult.params.isError, true);

	// Snapshot works with live state, headings, visible text, and tools.
	win.dispatchEvent(
		new win.MessageEvent('message', {
			source: fakeParent as unknown as Window,
			data: { jsonrpc: '2.0', method: 'anton/webmcp/snapshot', params: { id: 'snap-1' } },
		}),
	);
	await sleep(20);
	const snapMsg = posted.find((msg) => msg.method === 'anton/webmcp/snapshot-result' && msg.params.id === 'snap-1');
	assert.ok(snapMsg);
	const snapshot = snapMsg.params.snapshot as { title: string; state: unknown; headings: string[]; visibleText: string };
	assert.equal(snapshot.title, 'Chart Board');
	assert.deepEqual(norm(snapshot.state), { active: 'INFY' });
	assert.deepEqual(norm(snapshot.headings), ['NSE Live Board']);
	assert.match(snapshot.visibleText, /NSE Live Board/);

	await win.close();
});
