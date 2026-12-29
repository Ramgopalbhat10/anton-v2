import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ExecOptions, ExecResult, Machine } from '../src/core/ports.ts';
import { browse, takeScreenshot } from '../src/services/browser/browser.ts';
import { quickjsExecute } from '../src/services/browser/browser-run.ts';
import { browserFunctions, formatNetworkFailure, formatNetworkResponse, traceFile } from '../src/services/browser/browser-step.ts';

const { browserRun, antonNodeExecute } = browserFunctions();

function makeMockPage() {
	const viewports: Array<{ width: number; height: number }> = [];
	const layoutReport = {
		viewport: { width: 375, height: 812 },
		horizontalOverflow: 24,
		brokenImages: [{ src: 'http://localhost:3000/missing.png', alt: 'Banner' }],
		clippedControls: [{ tag: 'button', text: 'Submit', left: 340, right: 410 }],
	};
	const page = {
		url: () => 'http://localhost:3000/app',
		title: async () => 'App',
		setViewportSize: async (size: { width: number; height: number }) => {
			viewports.push(size);
		},
		waitForLoadState: async () => {},
		on: () => {},
		off: () => {},
		locator: () => ({
			ariaSnapshot: async () => '- heading "App" [ref=e1]',
			count: async () => 0,
		}),
		evaluate: async (fn: unknown) => {
			const src = String(fn);
			if (src.includes('horizontalOverflow')) return layoutReport;
			return false;
		},
	};
	return { page, viewports, layoutReport };
}

test('traceFile, formatNetworkResponse, and formatNetworkFailure format cleanly and drop noise', () => {
	assert.match(traceFile('Checkout Flow!'), /^traces\/checkout-flow-\d+\.zip$/);
	assert.match(traceFile('   '), /^traces\/trace-\d+\.zip$/);

	assert.equal(formatNetworkResponse(200, 'GET', 'http://localhost:3000/'), null);
	assert.equal(formatNetworkResponse(304, 'GET', 'http://localhost:3000/app.js'), null);
	assert.equal(formatNetworkResponse(404, 'GET', 'http://localhost:3000/favicon.ico'), null);
	assert.equal(formatNetworkResponse(404, 'GET', 'http://localhost:3000/favicon.ico?v=2'), null);
	assert.equal(formatNetworkResponse(404, 'GET', 'http://localhost:3000/api/items'), '404 GET http://localhost:3000/api/items');
	assert.equal(formatNetworkResponse(500, 'POST', 'http://localhost:3000/api/save'), '500 POST http://localhost:3000/api/save');

	assert.equal(formatNetworkFailure('GET', 'http://localhost:3000/x', null), null);
	assert.equal(formatNetworkFailure('GET', 'http://localhost:3000/x', 'net::ERR_ABORTED'), null);
	assert.equal(
		formatNetworkFailure('POST', 'http://localhost:3000/api/pay', 'net::ERR_CONNECTION_REFUSED'),
		'FAILED POST http://localhost:3000/api/pay (net::ERR_CONNECTION_REFUSED)',
	);
});

for (const [where, execute] of [
	['in sandbox Node', antonNodeExecute],
	['in QuickJS VM', quickjsExecute],
] as const) {
	test(`browserRun exposes setViewportSize (clamped) and checkLayout ${where}`, async () => {
		const { page, viewports, layoutReport } = makeMockPage();
		const ran = await browserRun(
			page,
			{
				code: `
await page.setViewportSize({ width: 375, height: 812 });
await page.setViewportSize({ width: 100, height: 5000 });
return await page.checkLayout();`,
			},
			undefined,
			execute,
		);
		assert.equal(ran.problem, null);
		assert.deepEqual(viewports, [
			{ width: 375, height: 812 },
			{ width: 320, height: 2560 },
		]);
		assert.deepEqual(JSON.parse(ran.result ?? 'null'), layoutReport);
	});
}

test('takeScreenshot reuses persistent browser server and surfaces networkErrors when present', async () => {
	const commands: string[] = [];
	const payloads: Array<Record<string, unknown>> = [];
	let reply: Record<string, unknown> = { title: 'Home', status: 200, errors: [], networkErrors: ['500 GET http://localhost:3000/api'] };

	const exec = async (command: string, _options?: ExecOptions): Promise<ExecResult> => {
		commands.push(command);
		if (command.startsWith('node ')) {
			const rawJson = command.slice(command.indexOf("'{") + 1, command.lastIndexOf("'")).replaceAll("'\\''", "'");
			payloads.push(JSON.parse(rawJson) as Record<string, unknown>);
			return { stdout: new TextEncoder().encode(JSON.stringify(reply)), stderr: '', exitCode: 0 };
		}
		return { stdout: new Uint8Array(), stderr: '', exitCode: 0 };
	};
	const machine = { id: 'm-phase2-shot', root: '/w/shot', exec } as unknown as Machine;

	const first = await takeScreenshot(machine, { url: 'localhost:3000', name: 'Hero', width: 800, height: 600 });
	assert.match(first.path, /^\.\.\/outputs\/screenshots\/hero-\d+\.png$/);
	assert.equal(first.title, 'Home');
	assert.equal(first.status, 200);
	assert.deepEqual(first.networkErrors, ['500 GET http://localhost:3000/api']);
	assert.ok(!commands.some((c) => c.includes('anton-screenshot-')), 'must not write a cold-launch temp script');
	const shotPayload = payloads.find((p) => p.action === 'screenshot');
	assert.ok(shotPayload);
	assert.equal(shotPayload.url, 'http://localhost:3000');
	assert.equal(shotPayload.width, 800);
	assert.equal(shotPayload.height, 600);

	reply = { title: 'Clean', status: 200, errors: [] };
	const second = await takeScreenshot(machine, { url: 'data:text/html;base64,PGgxPkhpPC9oMT4=', name: 'Data' });
	assert.equal('networkErrors' in second, false, 'omit networkErrors when empty');
	const dataPayload = payloads.at(-1);
	assert.equal(dataPayload?.url, 'data:text/html;base64,PGgxPkhpPC9oMT4=');
});

test('browse forwards trace start/stop with generated tracePath and returns trace + networkErrors', async () => {
	const payloads: Array<Record<string, unknown>> = [];
	const exec = async (command: string, _options?: ExecOptions): Promise<ExecResult> => {
		if (command.startsWith('node ')) {
			const rawJson = command.slice(command.indexOf("'{") + 1, command.lastIndexOf("'")).replaceAll("'\\''", "'");
			const body = JSON.parse(rawJson) as Record<string, unknown>;
			payloads.push(body);
			const answer: Record<string, unknown> = {
				url: 'http://localhost:3000/',
				title: 'App',
				status: 200,
				problem: null,
				snapshot: '- button "Go"',
				...(body.trace === 'stop'
					? { trace: body.tracePath, networkErrors: ['404 GET http://localhost:3000/missing'] }
					: {}),
			};
			return { stdout: new TextEncoder().encode(JSON.stringify(answer)), stderr: '', exitCode: 0 };
		}
		return { stdout: new Uint8Array(), stderr: '', exitCode: 0 };
	};
	const machine = { id: 'm-phase2-trace', root: '/w/trace', exec } as unknown as Machine;

	const started = await browse(machine, { action: 'open', url: 'http://localhost:3000', trace: 'start' });
	assert.equal('trace' in started, false);
	assert.equal('networkErrors' in started, false);
	assert.equal(payloads.find((p) => p.action === 'open')?.trace, 'start');

	const stopped = await browse(machine, { action: 'look', trace: 'stop', traceName: 'Login Flow' });
	const stopPayload = payloads.find((p) => p.action === 'look');
	assert.equal(stopPayload?.trace, 'stop');
	assert.match(String(stopPayload?.tracePath ?? ''), /^traces\/login-flow-\d+\.zip$/);
	assert.equal(stopped.trace, `../outputs/${String(stopPayload?.tracePath)}`);
	assert.deepEqual(stopped.networkErrors, ['404 GET http://localhost:3000/missing']);
});
