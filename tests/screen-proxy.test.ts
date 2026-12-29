import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, test } from 'node:test';
import { WebSocket, WebSocketServer } from 'ws';
import { SELKIES_VERSION } from '../src/core/desktop.ts';
import type { Machine } from '../src/core/ports.ts';
import { handleScreenUpgrade, screenUpstream, selkiesScreen, serveScreen, upstreamUrl } from '../src/services/browser/screen-proxy.ts';
import { SELKIES_WEB, SELKIES_WEB_VERSION } from '../src/services/browser/selkies-web.ts';

const servers: Server[] = [];
after(() => servers.forEach((server) => server.close()));

async function listening(server: Server): Promise<number> {
	servers.push(server);
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	return (server.address() as AddressInfo).port;
}

const TOKEN = 'connect-secret';
const SCRIPT = 'console.log("selkies")';
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
// A client file the test can serve the bytes of; the real ones are the pinned release's.
for (const name of ['test-client.js', 'test-client-2.js']) (SELKIES_WEB as Record<string, { sha256: string; type: string }>)[name] = { sha256: sha256(SCRIPT), type: 'text/javascript' };

type Seen = { url: string; method: string; cookie?: string; body: string };

/** A sandbox's Selkies behind a provider's token: refuses any request without it, as Modal does. */
async function sandboxScreen(options: { script?: string } = {}) {
	const seen: Seen[] = [];
	const server = createServer((req, res) => {
		let body = '';
		req.on('data', (chunk) => (body += chunk));
		req.on('end', () => {
			seen.push({ url: req.url ?? '', method: req.method ?? '', cookie: req.headers.cookie, body });
			const url = new URL(req.url ?? '/', 'http://sandbox');
			if (url.searchParams.get('_modal_connect_token') !== TOKEN) return res.writeHead(401).end('no token');
			const cookie = { 'set-cookie': `_modal_connect_token=${TOKEN}; SameSite=Lax` };
			if (url.pathname === '/') return res.writeHead(200, { 'content-type': 'text/html', ...cookie }).end('<html>not the pinned page</html>');
			if (/^\/test-client(-2)?\.js$/.test(url.pathname)) return res.writeHead(200, { 'content-type': 'text/javascript', ...cookie }).end(options.script ?? SCRIPT);
			if (url.pathname === '/api/status') return res.writeHead(200, { 'content-type': 'text/html', ...cookie }).end(`<script>alert(1)</script>${req.method} ${body}`);
			if (url.pathname === '/api/redirect') return res.writeHead(302, { location: 'https://elsewhere.example/' }).end();
			res.writeHead(404).end();
		});
	});
	const sockets = new WebSocketServer({ server });
	sockets.on('connection', (socket, req) => {
		socket.send(`hello ${new URL(req.url ?? '/', 'http://sandbox').searchParams.get('_modal_connect_token') === TOKEN ? 'with token' : 'without token'} ${socket.protocol}`);
		socket.on('message', (data, isBinary) => socket.send(data, { binary: isBinary }));
	});
	const port = await listening(server);
	const machine = { id: 'm1', root: '/workspace', socketUrl: async () => `ws://127.0.0.1:${port}/?_modal_connect_token=${TOKEN}` } as unknown as Machine;
	return { seen, machine };
}

const screenRequest = (id: string, path: string, init: RequestInit = {}) => new Request(`http://anton.test/api/sessions/${id}/computer/screen/${path}`, init);

test('the pinned Selkies client and this file list are the same release', () => {
	assert.equal(SELKIES_WEB_VERSION, SELKIES_VERSION, 'refresh selkies-web.ts with scripts/selkies-web-manifest.ts when Selkies changes');
	assert.ok(SELKIES_WEB['index.html'] && SELKIES_WEB['selkies-core.js']);
});

test("the provider's address keeps its token on every path the screen asks for", () => {
	const base = screenUpstream('wss://sandbox.example/?_modal_connect_token=abc');
	assert.equal(base.href, 'https://sandbox.example/?_modal_connect_token=abc');
	assert.equal(upstreamUrl(base, 'api/websockets', '?role=viewer').href, 'https://sandbox.example/api/websockets?_modal_connect_token=abc&role=viewer');
	assert.equal(upstreamUrl(base, '').href, 'https://sandbox.example/?_modal_connect_token=abc');
});

test("the screen's page is offered only when the sandbox serves the pinned release; client files pass only with their pinned bytes", async () => {
	const { seen, machine } = await sandboxScreen();
	assert.equal(await selkiesScreen('task-a', machine), null, 'a page other than the pinned one falls back to VNC');
	assert.ok(seen.some((s) => s.url === `/?_modal_connect_token=${TOKEN}`), 'Anton fetched it with the token itself');

	const served = await serveScreen('task-a', 'test-client.js', screenRequest('task-a', 'test-client.js'));
	assert.equal(served.status, 200);
	assert.equal(await served.text(), SCRIPT);
	assert.equal(served.headers.get('content-type'), 'text/javascript');
	assert.equal(served.headers.get('set-cookie'), null, "the provider's token cookie never reaches the browser");

	assert.equal((await serveScreen('task-a', 'index.html', screenRequest('task-a', ''))).status, 502, 'a page that is not the pinned one is not served');
	assert.equal((await serveScreen('task-a', 'other.js', screenRequest('task-a', 'other.js'))).status, 404, 'files outside the list and the API are not served');
	assert.equal((await serveScreen('task-b', '', screenRequest('task-b', ''))).status, 404, 'a task with no running sandbox has no screen');
});

test('a client file with other bytes than the pinned ones is refused', async () => {
	const { machine } = await sandboxScreen({ script: 'alert(document.cookie)' });
	await selkiesScreen('task-c', machine);
	assert.equal((await serveScreen('task-c', 'test-client-2.js', screenRequest('task-c', 'test-client-2.js'))).status, 502);
});

test("the screen's API answers pass through as inert data, with the request's method, body and query", async () => {
	const { seen, machine } = await sandboxScreen();
	await selkiesScreen('task-d', machine);
	const answer = await serveScreen('task-d', 'api/status', screenRequest('task-d', 'api/status?x=1', { method: 'POST', body: 'hi', headers: { cookie: 'anton=owner' } }));
	assert.equal(answer.status, 200);
	assert.equal(answer.headers.get('content-security-policy'), "sandbox; default-src 'none'", 'HTML from the sandbox cannot run on Anton');
	assert.equal(answer.headers.get('x-content-type-options'), 'nosniff');
	assert.equal(answer.headers.get('set-cookie'), null);
	assert.match(await answer.text(), /POST hi$/);
	const call = seen.find((s) => s.url.startsWith('/api/status'));
	assert.equal(call?.url, `/api/status?_modal_connect_token=${TOKEN}&x=1`);
	assert.equal(call?.cookie, undefined, "Anton's cookies stay with Anton");
	assert.equal((await serveScreen('task-d', 'api/redirect', screenRequest('task-d', 'api/redirect'))).status, 502, 'redirects are not followed or passed on');
});

test("the screen's socket is passed through frame for frame, only for Anton's own pages", async () => {
	const { machine } = await sandboxScreen();
	await selkiesScreen('task-e', machine);
	const anton = createServer((_req, res) => res.end());
	anton.on('upgrade', (req, socket, head) => {
		if (!handleScreenUpgrade(req, socket, head)) socket.end('HTTP/1.1 404 Not Found\r\n\r\n');
	});
	const port = await listening(anton);
	const url = `ws://127.0.0.1:${port}/api/sessions/task-e/computer/screen/api/websockets`;

	const socket = new WebSocket(url, ['selkies'], { origin: `http://127.0.0.1:${port}` });
	const messages: string[] = [];
	await new Promise<void>((resolve, reject) => {
		socket.on('message', (data) => {
			messages.push(String(data));
			if (messages.length === 1) socket.send('ping');
			else resolve();
		});
		socket.on('error', reject);
	});
	assert.deepEqual(messages, ['hello with token selkies', 'ping']);
	assert.equal(socket.protocol, 'selkies');
	socket.close();

	const refused = await new Promise<number>((resolve) => {
		const other = new WebSocket(url, { origin: 'https://evil.example' });
		other.on('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0));
		other.on('error', () => undefined);
	});
	assert.equal(refused, 403, 'another site cannot open the screen');
});
