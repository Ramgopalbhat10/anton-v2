import { createHash } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer, type RawData } from 'ws';
import { desktopLayout } from '../../core/desktop.ts';
import type { Machine } from '../../core/ports.ts';
import { liveMachine } from '../sandbox/workspace.ts';
import { isSameOrigin } from '../tasks/terminal.ts';
import { SELKIES_WEB } from './selkies-web.ts';

/**
 * The Computer panel's Selkies screen, served through Anton's own address. A sandbox's ports are reached through the
 * provider's authenticated way in (Modal's connect token), which a page on Anton's origin cannot carry into a
 * cross-site frame: the token rides in a cookie that is SameSite=Lax, so every file the screen loads after its page
 * was refused and the screen stayed blank. Here Anton fetches with the token itself and the browser never sees it.
 *
 * The sandbox is run by the agent, so whatever it serves is untrusted, and on Anton's origin a script from it would
 * control Anton. Only the Selkies client's own files are passed on, and only when their bytes match the pinned
 * release's hashes (selkies-web.ts); the rest of what the screen asks for is its API under `api/`, answered as inert
 * data (a sandboxing CSP, no sniffing, no cookies). The screen's socket is passed through as frames.
 */

const SCREEN = /^\/api\/sessions\/([\w-]+)\/computer\/screen\/(.*)$/;
/** Modal's connect tokens last far longer; a fresh one is asked for well before. */
const UPSTREAM_MS = 10 * 60_000;
const INERT = "sandbox; default-src 'none'";
const NOT_FOUND = { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } };

export const screenAddress = (id: string) => `/api/sessions/${id}/computer/screen/`;

type Upstream = { base: URL; at: number };
const upstreams = new Map<string, Upstream>();
/** A file's verified bytes are the same for every sandbox on the release, so each is fetched once per server. */
const verified = new Map<string, Uint8Array>();

/** The provider's address for the screen's port: `ws(s)://host/?token` becomes the http(s) base the files are under. */
export function screenUpstream(socketUrl: string): URL {
	const base = new URL(socketUrl.replace(/^ws(s?):/, 'http$1:'));
	if (!base.pathname.endsWith('/')) base.pathname += '/';
	return base;
}

/** `path` under the base, keeping the base's own query (the token) and adding the request's. */
export function upstreamUrl(base: URL, path: string, search = ''): URL {
	const url = new URL(path.replace(/^\/+/, ''), base);
	url.search = base.search;
	for (const [key, value] of new URLSearchParams(search)) url.searchParams.append(key, value);
	return url;
}

async function resolve(id: string, machine?: Machine | null): Promise<URL | null> {
	const known = upstreams.get(id);
	if (known && Date.now() - known.at < UPSTREAM_MS) return known.base;
	const found = machine ?? (await liveMachine(id));
	if (!found) return null;
	const socketUrl = await found.socketUrl(desktopLayout(found.root).selkiesPort).catch(() => null);
	if (!socketUrl) return null;
	const base = screenUpstream(socketUrl);
	upstreams.set(id, { base, at: Date.now() });
	return base;
}

export const forgetScreen = (id: string) => void upstreams.delete(id);

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

/** The client file's bytes, only when they are the pinned release's; null for any other bytes or a failed fetch. */
async function clientFile(base: URL, path: string, signal?: AbortSignal): Promise<Uint8Array | null> {
	const file = SELKIES_WEB[path];
	if (!file) return null;
	const known = verified.get(path);
	if (known) return known;
	const response = await fetch(upstreamUrl(base, path === 'index.html' ? '' : path), { signal: signal ?? AbortSignal.timeout(15_000) }).catch(() => null);
	if (!response?.ok) return null;
	const bytes = new Uint8Array(await response.arrayBuffer());
	if (sha256(bytes) !== file.sha256) return null;
	verified.set(path, bytes);
	return bytes;
}

/**
 * Where the panel loads the screen, once its Selkies serves the pinned client; null otherwise (another release, or not
 * answering), and the panel shows the VNC screen.
 */
export async function selkiesScreen(id: string, machine: Machine): Promise<string | null> {
	forgetScreen(id);
	const base = await resolve(id, machine);
	if (!base) return null;
	return (await clientFile(base, 'index.html', AbortSignal.timeout(10_000))) ? screenAddress(id) : null;
}

const FORWARDED = ['accept', 'content-type', 'range', 'if-none-match', 'if-modified-since'];
const RETURNED = ['content-type', 'content-length', 'content-range', 'content-disposition', 'accept-ranges', 'etag', 'last-modified'];

/** One HTTP request the screen makes, under `/api/sessions/:id/computer/screen/`. */
export async function serveScreen(id: string, path: string, request: Request): Promise<Response> {
	const base = await resolve(id);
	if (!base) return new Response('The sandbox is not running.', NOT_FOUND);
	const name = path === '' ? 'index.html' : path;
	if (SELKIES_WEB[name]) {
		if (request.method !== 'GET' && request.method !== 'HEAD') return new Response(null, { status: 405, headers: { allow: 'GET, HEAD' } });
		const bytes = await clientFile(base, name, request.signal);
		if (!bytes) return new Response("The sandbox's screen did not serve the expected Selkies files.", { ...NOT_FOUND, status: 502 });
		const tag = `"${SELKIES_WEB[name]!.sha256.slice(0, 32)}"`;
		const headers: Record<string, string> = {
			'content-type': SELKIES_WEB[name]!.type,
			'cache-control': 'private, no-cache',
			etag: tag,
			'x-content-type-options': 'nosniff',
			...(name === 'index.html' ? { 'content-security-policy': "frame-ancestors 'self'" } : {}),
		};
		if (request.headers.get('if-none-match')?.includes(tag)) return new Response(null, { status: 304, headers });
		return new Response(request.method === 'HEAD' ? null : (bytes as Uint8Array<ArrayBuffer>), { status: 200, headers });
	}
	if (!path.startsWith('api/')) return new Response('Not found', NOT_FOUND);
	const headers = new Headers();
	for (const name of FORWARDED) {
		const value = request.headers.get(name);
		if (value) headers.set(name, value);
	}
	const hasBody = request.method !== 'GET' && request.method !== 'HEAD';
	const response = await fetch(upstreamUrl(base, path, new URL(request.url).search), {
		method: request.method,
		headers,
		redirect: 'manual',
		signal: request.signal,
		...(hasBody ? { body: request.body, duplex: 'half' } : {}),
	} as RequestInit).catch(() => null);
	if (!response) return new Response("The sandbox's screen did not answer.", { ...NOT_FOUND, status: 502 });
	if (response.status === 401 || response.status === 403) forgetScreen(id);
	const returned = new Headers({ 'content-security-policy': INERT, 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' });
	for (const name of RETURNED) {
		const value = response.headers.get(name);
		if (value) returned.set(name, value);
	}
	// fetch has decoded the body, so its length and encoding no longer apply.
	if (response.headers.get('content-encoding')) returned.delete('content-length');
	return new Response(response.status === 304 || response.status === 204 ? null : response.body, { status: response.status >= 300 && response.status < 400 && response.status !== 304 ? 502 : response.status, headers: returned });
}

const wss = new WebSocketServer({ noServer: true });

/** The screen's own socket (`…/computer/screen/api/websockets`), passed through frame for frame. False for other paths. */
export function handleScreenUpgrade(request: IncomingMessage, socket: Duplex, head: Buffer): boolean {
	const url = new URL(request.url ?? '/', 'http://localhost');
	const match = SCREEN.exec(url.pathname);
	if (!match || !match[2]!.startsWith('api/')) return false;
	socket.on('error', () => undefined);
	if (!isSameOrigin(request)) {
		socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
		return true;
	}
	const [, id, path] = match as unknown as [string, string, string];
	const protocols = (request.headers['sec-websocket-protocol'] ?? '')
		.split(',')
		.map((value) => value.trim())
		.filter(Boolean);
	void resolve(id).then((base) => {
		if (!base) return socket.end('HTTP/1.1 404 Not Found\r\n\r\n');
		const target = upstreamUrl(base, path, url.search);
		target.protocol = target.protocol === 'https:' ? 'wss:' : 'ws:';
		const upstream = new WebSocket(target, protocols, { perMessageDeflate: false, handshakeTimeout: 15_000 });
		const fail = () => {
			upstream.terminate();
			if (!socket.destroyed) socket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n');
		};
		upstream.once('error', fail);
		upstream.once('unexpected-response', (_request, response) => {
			if (response.statusCode === 401 || response.statusCode === 403) forgetScreen(id);
			fail();
		});
		socket.once('close', () => upstream.terminate());
		upstream.once('open', () => {
			upstream.off('error', fail);
			if (socket.destroyed) return upstream.terminate();
			wss.handleUpgrade(request, socket, head, (browser) => bridge(browser, upstream));
		});
	});
	return true;
}

function bridge(browser: WebSocket, upstream: WebSocket): void {
	const pass = (to: WebSocket) => (data: RawData, isBinary: boolean) => {
		if (to.readyState === to.OPEN) to.send(data, { binary: isBinary });
	};
	browser.on('message', pass(upstream));
	upstream.on('message', pass(browser));
	// A close code the browser may not send (1005, 1006) is passed on as a plain close.
	const close = (to: WebSocket) => (code: number, reason: Buffer) => {
		if (to.readyState === to.OPEN || to.readyState === to.CONNECTING) {
			if (code >= 3000 || code === 1000 || (code >= 1001 && code <= 1003) || (code >= 1007 && code <= 1014)) to.close(code, reason);
			else to.close();
		}
	};
	browser.on('close', close(upstream));
	upstream.on('close', close(browser));
	browser.on('error', () => upstream.terminate());
	upstream.on('error', () => browser.terminate());
}
