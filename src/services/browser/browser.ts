import { createHash } from 'node:crypto';
import { config } from '../../config.ts';
import { desktopLayout } from '../../core/desktop.ts';
import { writeMachineFile } from '../../core/machine-fs.ts';
import type { Machine } from '../../core/ports.ts';
import { quote, run } from '../../core/shell.ts';
import { addressToUrl, BROWSER_SOURCE, clipSnapshot, screenshotFile, traceFile } from './browser-step.ts';

/** Sandbox images built since the browser was added already have it. */
const ENSURE_BROWSER = `
command -v node >/dev/null || { echo "The screenshot tool needs Node.js in the sandbox." >&2; exit 3; }
export NODE_PATH="$(npm root -g)"
node -e "require('fs').accessSync(require('playwright').chromium.executablePath())" >/dev/null 2>&1 && exit 0
npm install -g --no-audit --no-fund ${config.browserPackage} >/dev/null
if [ "$(id -u)" = 0 ] && command -v apt-get >/dev/null; then playwright install --with-deps chromium; else playwright install chromium; fi
`;

export type ScreenshotInput = { url: string; name?: string; fullPage?: boolean; width?: number; height?: number };
export type Screenshot = { path: string; title: string; status: number | null; errors: string[]; networkErrors?: string[] };

export async function takeScreenshot(machine: Machine, input: ScreenshotInput): Promise<Screenshot> {
	const file = screenshotFile(input.name || 'shot');
	const answer = await sendServerCommand(
		machine,
		{
			action: 'screenshot',
			url: addressToUrl(input.url),
			out: file,
			width: input.width ?? 1280,
			height: input.height ?? 800,
			fullPage: Boolean(input.fullPage),
		},
	);
	if (answer.problem) throw new Error(answer.problem);
	return {
		path: `../outputs/${file}`,
		title: answer.title ?? '',
		status: answer.status ?? null,
		errors: answer.errors ?? [],
		...(answer.networkErrors?.length ? { networkErrors: answer.networkErrors } : {}),
	};
}

/** Sends the tab as JPEG frames from Chromium's screencast. WebSocket framing is written out, as the sandbox has no WebSocket server package. */
const LIVE_VIEW = `
const viewers = new Set();
let cast = null;
let lastFrame = null;
let lastSize = null;
let casting = Promise.resolve();
let inputs = Promise.resolve();

function frame(opcode, payload) {
	const length = payload.length;
	let head;
	if (length < 126) head = Buffer.from([0x80 | opcode, length]);
	else if (length < 65536) head = Buffer.from([0x80 | opcode, 126, length >> 8, length & 255]);
	else {
		head = Buffer.alloc(10);
		head[0] = 0x80 | opcode;
		head[1] = 127;
		head.writeBigUInt64BE(BigInt(length), 2);
	}
	return Buffer.concat([head, payload]);
}
// A viewer that falls behind misses frames rather than holding the tab's memory.
const send = (viewer, opcode, payload) => !viewer.destroyed && viewer.writableLength < 2 * 1024 * 1024 && viewer.write(frame(opcode, payload));
const tell = (viewer, message) => send(viewer, 1, Buffer.from(JSON.stringify(message)));

async function stopCast() {
	const old = cast;
	cast = null;
	if (old) await old.session.detach().catch(() => {});
}

/** Streams the current tab while anyone watches; follows a new tab, and says when there is none. */
function recast() {
	casting = casting.then(async () => {
		if (!viewers.size || !page || page.isClosed()) {
			await stopCast();
			if (!page) {
				lastFrame = null;
				for (const viewer of viewers) tell(viewer, { type: 'idle' });
			}
			return;
		}
		if (cast && cast.page === page) return;
		await stopCast();
		const target = page;
		const session = await target.context().newCDPSession(target);
		cast = { page: target, session };
		session.on('Page.screencastFrame', ({ data, metadata, sessionId }) => {
			session.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
			if (!cast || cast.session !== session) return;
			const size = { type: 'size', width: Math.round(metadata.deviceWidth), height: Math.round(metadata.deviceHeight) };
			if (!lastSize || lastSize.width !== size.width || lastSize.height !== size.height) {
				lastSize = size;
				for (const viewer of viewers) tell(viewer, size);
			}
			lastFrame = Buffer.from(data, 'base64');
			for (const viewer of viewers) send(viewer, 2, lastFrame);
		});
		const { width, height } = target.viewportSize() || { width: 1280, height: 800 };
		await session.send('Page.startScreencast', { format: 'jpeg', quality: 70, maxWidth: width, maxHeight: height, everyNthFrame: 1 });
	}).catch(() => {});
}

/** One input from a viewer who has taken over, in the tab's own pixels. */
async function input(message) {
	const target = page;
	if (!target || target.isClosed()) return;
	idle();
	const at = () => target.mouse.move(Number(message.x) || 0, Number(message.y) || 0);
	const button = ['left', 'right', 'middle'].includes(message.button) ? message.button : 'left';
	switch (message.type) {
		case 'move': return at();
		case 'down': await at(); return target.mouse.down({ button, clickCount: Number(message.clicks) || 1 });
		case 'up': await at(); return target.mouse.up({ button, clickCount: Number(message.clicks) || 1 });
		case 'wheel': await at(); return target.mouse.wheel(Number(message.dx) || 0, Number(message.dy) || 0);
		// A key Playwright has no name for (an accented letter, say) is typed as text.
		case 'keydown': return target.keyboard.down(String(message.key)).catch(() => String(message.key).length === 1 && target.keyboard.insertText(String(message.key)));
		case 'keyup': return target.keyboard.up(String(message.key)).catch(() => {});
		case 'text': return target.keyboard.insertText(String(message.text || ''));
	}
}

/**
 * A viewer of the live view, or (\`commands\`, or once it sends one) Anton's command connection: commands that carry
 * the token this server wrote at its start run as the Unix socket's do, without a process started per step. A
 * command connection is no viewer, so it never keeps the screencast running.
 */
function join(socket, commands) {
	if (!commands) viewers.add(socket);
	idle();
	socket.setNoDelay(true);
	let pending = Buffer.alloc(0);
	socket.on('data', (chunk) => {
		pending = Buffer.concat([pending, chunk]);
		while (pending.length >= 2) {
			const opcode = pending[0] & 15;
			const masked = (pending[1] & 128) !== 0;
			let length = pending[1] & 127;
			let at = 2;
			if (length === 126) {
				if (pending.length < 4) return;
				length = pending.readUInt16BE(2);
				at = 4;
			} else if (length === 127) {
				if (pending.length < 10) return;
				length = Number(pending.readBigUInt64BE(2));
				at = 10;
			}
			if (pending.length < at + (masked ? 4 : 0) + length) return;
			const mask = masked ? pending.subarray(at, at + 4) : null;
			if (masked) at += 4;
			const body = Buffer.from(pending.subarray(at, at + length));
			pending = pending.subarray(at + length);
			if (mask) for (let i = 0; i < body.length; i++) body[i] ^= mask[i & 3];
			if (opcode === 8) return socket.end(frame(8, Buffer.alloc(0)));
			if (opcode === 9) send(socket, 10, body);
			if (opcode !== 1) continue;
			let message;
			try { message = JSON.parse(body.toString('utf8')); } catch { continue; }
			if (message && message.type === 'command') {
				if (message.token !== commandToken) continue;
				commands = true;
				if (viewers.delete(socket) && !viewers.size) recast();
				idle();
				handle(message.body).then((result) => {
					if (!socket.destroyed) socket.write(frame(1, Buffer.from(JSON.stringify({ type: 'result', id: message.id, body: result }))));
				});
				continue;
			}
			if (commands) continue;
			inputs = inputs.then(() => input(message)).catch(() => {});
		}
	});
	const leave = () => {
		if (viewers.delete(socket) && !viewers.size) recast();
	};
	socket.on('close', leave);
	socket.on('error', leave);
	if (commands) return;
	// What the tab last showed, at once: a page that is not repainting sends no frame of its own.
	if (lastSize) tell(socket, lastSize);
	if (lastFrame && page) send(socket, 2, lastFrame);
	else if (!page) tell(socket, { type: 'idle' });
	recast();
}

/** On every address, where only the provider's authenticated way in reaches it, or on ANTON_SCREEN_BIND (a local machine's own). */
function listenLive(port) {
	const live = http.createServer((request, response) => {
		response.statusCode = 426;
		response.end();
	});
	live.on('upgrade', (request, socket) => {
		const key = request.headers['sec-websocket-key'];
		if (!key) return socket.destroy();
		const accept = crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
		socket.write('HTTP/1.1 101 Switching Protocols\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\nSec-WebSocket-Accept: ' + accept + '\\r\\n\\r\\n');
		join(socket, /[?&]anton=command(&|$)/.test(request.url || ''));
	});
	// A port another machine's browser holds (local machines share this computer) leaves this one without a live view.
	live.on('error', (error) => console.error('Live view: ' + error.message));
	live.listen(port, process.env.ANTON_SCREEN_BIND || '0.0.0.0');
}
`;

/** Keeps one tab open between steps over a Unix socket, and quits after a quiet spell. */
const SERVER = `
const http = require('http');
const fs = require('fs');
const crypto = require('crypto');
const { chromium } = require('playwright');
const [socket, outputs, livePort, version] = process.argv.slice(2);
const IDLE_MS = 15 * 60 * 1000;
let browser = null;
let page = null;
const NO_GOOGLE_KEYS = { GOOGLE_API_KEY: 'no', GOOGLE_DEFAULT_CLIENT_ID: 'no', GOOGLE_DEFAULT_CLIENT_SECRET: 'no' };
let errors = [];
let networkErrors = [];
let tracing = false;
let quit = null;
process.on('SIGTERM', () => { void (async () => { await browser?.close().catch(() => {}); process.exit(0); })(); });
// Set when the tab the agent was on went away (its browser quit or crashed, or the page crashed), so the next step says so.
let lost = false;
const idle = () => { clearTimeout(quit); quit = setTimeout(async () => { await browser?.close().catch(() => {}); process.exit(0); }, IDLE_MS); };

function recordNetwork(list, target) {
	target.on('response', (res) => {
		if (res.status() >= 400 && !/\\/favicon\\.ico(\\?|$)/i.test(res.url())) {
			list.push(res.status() + ' ' + res.request().method() + ' ' + res.url().slice(0, 240));
		}
	});
	target.on('requestfailed', (req) => {
		const err = req.failure()?.errorText;
		if (err && err !== 'net::ERR_ABORTED') list.push('FAILED ' + req.method() + ' ' + req.url().slice(0, 240) + ' (' + err + ')');
	});
}

async function ensureBrowser() {
	// A browser that quit or crashed is started again, rather than every later step failing on it.
	if (browser && !browser.isConnected()) {
		browser = null;
		page = null;
		tracing = false;
		lost = true;
	}
	if (!browser) {
		// Headless, so a step never waits for a desktop: the Computer panel shows the tab through its live view below.
		const launched = await chromium.launch({ env: { ...process.env, ...NO_GOOGLE_KEYS } });
		launched.on('disconnected', () => {
			if (browser !== launched) return;
			browser = null;
			page = null;
			tracing = false;
			lost = true;
			recast();
		});
		browser = launched;
	}
	return browser;
}

async function tab(width, height) {
	const current = await ensureBrowser();
	if (!page || page.isClosed()) {
		if (page) lost = true;
		tracing = false;
		const opened = await current.newPage({ viewport: { width, height } });
		opened.on('console', (message) => message.type() === 'error' && errors.push(message.text()));
		opened.on('pageerror', (error) => errors.push(String(error)));
		recordNetwork(networkErrors, opened);
		// A crashed tab answers every later action with an error; the next step opens a new one.
		opened.on('crash', () => {
			if (page !== opened) return;
			page = null;
			tracing = false;
			lost = true;
			opened.close().catch(() => {});
			recast();
		});
		page = opened;
		recast();
	} else if (page.viewportSize()?.width !== width || page.viewportSize()?.height !== height) {
		await page.setViewportSize({ width, height });
	}
	return page;
}

/** Uses an isolated context so screenshots never disturb the live tab or screencast. */
async function captureScreenshot(command) {
	const current = await ensureBrowser();
	const ctx = await current.newContext({ viewport: { width: command.width ?? 1280, height: command.height ?? 800 } });
	const shotErrors = [];
	const shotNet = [];
	try {
		const shotPage = await ctx.newPage();
		shotPage.on('console', (message) => message.type() === 'error' && shotErrors.push(message.text()));
		shotPage.on('pageerror', (error) => shotErrors.push(String(error)));
		recordNetwork(shotNet, shotPage);
		let status = null;
		try {
			status = (await shotPage.goto(command.url, { waitUntil: 'networkidle', timeout: 30000 }))?.status() ?? null;
		} catch (error) {
			shotErrors.push('Navigation: ' + error.message);
		}
		fs.mkdirSync(outputs + '/screenshots', { recursive: true });
		await shotPage.screenshot({ path: outputs + '/' + command.out, fullPage: Boolean(command.fullPage) });
		const title = await shotPage.title();
		return {
			title,
			status,
			errors: shotErrors.slice(0, 20),
			...(shotNet.length ? { networkErrors: shotNet.slice(0, 20) } : {}),
		};
	} finally {
		await ctx.close().catch(() => {});
	}
}

${LIVE_VIEW}

${BROWSER_SOURCE}

/*
 * A run's code asks Anton before a risky click, and Anton's answer comes as another command: the run waits here
 * meanwhile, and its step answers with what it asks (pending). Any other command ends runs left waiting, as their
 * step was given up, so their code stops at its next call.
 */
const runs = new Map();
let runCount = 0;
function dropRuns() {
	for (const run of runs.values()) if (run.answer) run.answer(false);
	runs.clear();
}
function startRun(target, command) {
	const run = { id: String(++runCount), events: [], waiting: [], answer: null };
	const emit = (event) => {
		const waiter = run.waiting.shift();
		if (waiter) waiter(event);
		else run.events.push(event);
	};
	run.next = () => (run.events.length ? Promise.resolve(run.events.shift()) : new Promise((resolve) => run.waiting.push(resolve)));
	const ask = (name) => new Promise((resolve) => {
		run.answer = resolve;
		emit({ ask: name });
	});
	runs.set(run.id, run);
	browserRun(target, command, ask, antonNodeExecute).then((done) => emit({ done }), (error) => emit({ done: failed(error) }));
	return run;
}
async function nextOf(run) {
	const event = await run.next();
	if (event.done) {
		runs.delete(run.id);
		return event.done;
	}
	return { url: page && !page.isClosed() ? page.url() : '', title: '', status: null, problem: null, snapshot: '', pending: { run: run.id, name: event.ask } };
}

async function act(command) {
	if (command.action === 'screenshot') return captureScreenshot(command);
	if (command.action === 'resume') {
		const run = runs.get(String(command.run));
		if (!run) return { ...failed('That run has ended.'), problem: 'That run has ended.' };
		const answer = run.answer;
		run.answer = null;
		if (answer) answer(Boolean(command.allow));
		return finish(command, await nextOf(run));
	}
	dropRuns();
	const page = await tab(command.width ?? 1280, command.height ?? 800);
	if (command.trace === 'start' && !tracing) {
		await page.context().tracing.start({ screenshots: true, snapshots: true, sources: false });
		tracing = true;
	}
	const reopened = lost;
	lost = false;
	const result = command.action === 'run' ? await nextOf(startRun(page, command)) : await browserStep(page, command);
	if (reopened && command.action !== 'open') {
		result.problem = 'The browser had closed or crashed, so this step ran in a new, blank tab. Open the page again.' + (result.problem ? ' ' + result.problem : '');
	}
	return finish(command, result);
}

/** A step's answer with its console/network errors, optional trace, and screenshot once it has ended. */
async function finish(command, result) {
	let screenshot = null;
	if (command.screenshot && !result.pending && page && !page.isClosed()) {
		try {
			fs.mkdirSync(outputs + '/screenshots', { recursive: true });
			await page.screenshot({ path: outputs + '/' + command.screenshot, fullPage: Boolean(command.fullPage) });
			screenshot = command.screenshot;
		} catch (error) {
			result.problem = (result.problem ? result.problem + ' ' : '') + 'No screenshot: ' + String(error.message || error).split('\\n')[0];
		}
	}
	let trace = undefined;
	if (command.trace === 'stop' && tracing && !result.pending && page && !page.isClosed()) {
		try {
			fs.mkdirSync(outputs + '/traces', { recursive: true });
			await page.context().tracing.stop({ path: outputs + '/' + command.tracePath });
			tracing = false;
			trace = command.tracePath;
		} catch (error) {
			tracing = false;
			result.problem = (result.problem ? result.problem + ' ' : '') + 'No trace: ' + String(error.message || error).split('\\n')[0];
		}
	}
	const net = networkErrors.splice(0).slice(0, 20);
	return { ...result, errors: errors.splice(0).slice(0, 20), ...(net.length ? { networkErrors: net } : {}), screenshot, ...(trace ? { trace } : {}) };
}

/** A step that failed before it acted, answered in the same shape as any other. */
const failed = (error) => ({ url: page && !page.isClosed() ? page.url() : '', title: '', status: null, problem: 'The browser failed: ' + String((error && error.message) || error).split('\\n')[0], snapshot: '', errors: [], screenshot: null });

/** Lets the browser go after a failure, so the next try starts a new one. */
async function restart() {
	const old = browser;
	browser = null;
	page = null;
	tracing = false;
	lost = true;
	recast();
	await old?.close().catch(() => {});
}

/** What a command connection on the live view port must show, given only to whoever can run a command here. */
const commandToken = crypto.randomBytes(24).toString('hex');

/** Runs commands one at a time, from the Unix socket or a command connection alike. */
let queue = Promise.resolve();
function handle(command) {
	const done = queue.then(async () => {
		// Which build of this script runs, so a newer Anton replaces one it did not start, and the token for a command connection.
		if (command.action === 'version') return { version, token: commandToken };
		// A failure may have happened after a click; never replay an action of unknown outcome.
		const result = await act(command).catch(async (error) => {
			await restart();
			return failed(error);
		});
		// The page is cut where Anton would cut it anyway, so a long one does not travel whole.
		if (typeof result.snapshot === 'string' && result.snapshot.length > ANTON_MAX_SNAPSHOT + 1) result.snapshot = result.snapshot.slice(0, ANTON_MAX_SNAPSHOT + 1);
		return result;
	});
	queue = done.catch(() => {});
	return done;
}

fs.rmSync(socket, { force: true });
http.createServer((request, response) => {
	idle();
	let body = '';
	request.on('data', (chunk) => (body += chunk));
	request.on('end', () => {
		let command;
		try { command = JSON.parse(body); } catch { return response.end(JSON.stringify(failed('a command that is not JSON'))); }
		handle(command).then((result) => response.end(JSON.stringify(result)));
	});
}).listen(socket, idle);
if (livePort) listenLive(Number(livePort));
`;

/** Exits 4 when no browser is running. */
const CLIENT = `
const http = require('http');
const [socket, command] = process.argv.slice(2);
const request = http.request({ socketPath: socket, method: 'POST' }, (response) => {
	let body = '';
	response.on('data', (chunk) => (body += chunk));
	response.on('end', () => console.log(body));
});
request.on('error', (error) => {
	console.error(error.message);
	process.exit(error.code === 'ECONNREFUSED' || error.code === 'ENOENT' ? 4 : 1);
});
request.end(command);
`;

export type BrowserAction = 'open' | 'click' | 'type' | 'select' | 'press' | 'hover' | 'scroll' | 'back' | 'wait' | 'look' | 'run';

export type BrowserInput = {
	action: BrowserAction;
	url?: string;
	target?: string;
	code?: string;
	/** Never sent anywhere: it stays with the caller. */
	ask?: (name: string) => Promise<boolean>;
	text?: string;
	submit?: boolean;
	key?: string;
	amount?: number;
	ms?: number;
	screenshot?: string;
	fullPage?: boolean;
	width?: number;
	height?: number;
	trace?: 'start' | 'stop';
	traceName?: string;
};

export type BrowserState = {
	url: string;
	title: string;
	status: number | null;
	problem: string | null;
	notice?: string;
	errors: string[];
	networkErrors?: string[];
	screenshot: string | null;
	trace?: string;
	snapshot: string;
	view?: string;
	result?: string;
	logs?: string[];
};

/** Under /tmp, as a socket path must be short; named by the machine, as local machines share /tmp. */
function browserFiles(machine: Machine) {
	const base = `/tmp/anton-browser-${createHash('sha256').update(machine.root).digest('hex').slice(0, 10)}`;
	return { socket: `${base}.sock`, pid: `${base}.pid`, log: `${base}.log`, server: `${base}-server.cjs`, client: `${base}-client.cjs` };
}

/** A thousand above the desktop's socket, so it is named by the machine the same way. */
export const browserLivePort = (machine: Machine): number => desktopLayout(machine.root).socketPort + 1000;

export function browserRunning(machine: Machine): string {
	const { socket, pid } = browserFiles(machine);
	return `[ -S ${socket} ] && [ -f ${pid} ] && kill -0 "$(cat ${pid})" 2>/dev/null`;
}

export async function browserLiveUrl(machine: Machine): Promise<string | null> {
	if ((await machine.exec(browserRunning(machine))).exitCode !== 0) return null;
	return machine.socketUrl(browserLivePort(machine));
}

/** The browser could not be stopped, so nobody else may safely drive its screen yet. */
export class BrowserStopError extends Error {}

export async function closeBrowser(machine: Machine): Promise<void> {
	const { pid, socket } = browserFiles(machine);
	servers.delete(machineKey(machine));
	dropChannel(machineKey(machine));
	const result = await machine.exec(`
if [ -f ${pid} ]; then
  p=$(cat ${pid})
  alive() { state=$(ps -o stat= -p "$p" 2>/dev/null | tr -d ' '); case "$state" in ''|Z*) return 1;; *) return 0;; esac; }
  kill "$p" 2>/dev/null || true
  for i in $(seq 1 30); do alive || break; sleep 0.1; done
  if alive; then kill -KILL -- "-$p" 2>/dev/null || kill -KILL "$p" 2>/dev/null || true; fi
  for i in $(seq 1 30); do alive || break; sleep 0.1; done
  if alive; then echo 'Browser did not stop' >&2; exit 1; fi
  rm -f ${pid}
fi
rm -f ${socket}`);
	if (result.exitCode !== 0) throw new BrowserStopError(result.stderr.trim() || 'The sandbox browser did not stop.');
}

/** Checking is a command in the machine (a second or more on Modal), so a step after the first sends its command alone. */
const prepared = new Set<string>();
/** Checked on the first step, and again after it starts anew. */
const servers = new Map<string, string>();

/** Through the live view's port: a step costs a message there, not a process started in the machine. */
type Channel = { request: (body: Record<string, unknown>, signal?: AbortSignal) => Promise<unknown>; close: () => void };
const channels = new Map<string, Promise<Channel | null>>();
/** So it is safe to send another way. */
class NotSent extends Error {}

function dropChannel(key: string) {
	const open = channels.get(key);
	channels.delete(key);
	void open?.then((channel) => channel?.close()).catch(() => undefined);
}

async function connectChannel(machine: Machine, token: string): Promise<Channel | null> {
	const base = await machine.socketUrl?.(browserLivePort(machine)).catch(() => null);
	if (!base) return null;
	const url = new URL(base);
	url.searchParams.set('anton', 'command');
	const socket = new WebSocket(url.toString());
	const opened = await new Promise<boolean>((resolve) => {
		const timer = setTimeout(() => resolve(false), 5_000);
		socket.addEventListener('open', () => (clearTimeout(timer), resolve(true)), { once: true });
		socket.addEventListener('error', () => (clearTimeout(timer), resolve(false)), { once: true });
	});
	if (!opened) {
		socket.close();
		return null;
	}
	const waiting = new Map<number, { resolve: (body: unknown) => void; reject: (error: Error) => void }>();
	let next = 0;
	socket.addEventListener('message', (event) => {
		if (typeof event.data !== 'string') return;
		let message: { type?: string; id?: number; body?: unknown };
		try {
			message = JSON.parse(event.data);
		} catch {
			return;
		}
		if (message.type !== 'result' || typeof message.id !== 'number') return;
		waiting.get(message.id)?.resolve(message.body);
		waiting.delete(message.id);
	});
	socket.addEventListener('close', () => {
		for (const { reject } of waiting.values()) reject(new Error('The connection to the sandbox browser dropped during the step, so it may or may not have acted. Look before trying it again.'));
		waiting.clear();
	});
	return {
		request(body, signal) {
			if (socket.readyState !== WebSocket.OPEN) return Promise.reject(new NotSent('not connected'));
			const id = ++next;
			return new Promise((resolve, reject) => {
				const timer = setTimeout(() => {
					waiting.delete(id);
					reject(new Error('The sandbox browser did not answer within 2 minutes.'));
				}, 120_000);
				const abort = () => {
					waiting.delete(id);
					reject(signal?.reason ?? new Error('The step was stopped.'));
				};
				signal?.addEventListener('abort', abort, { once: true });
				waiting.set(id, {
					resolve: (value) => (clearTimeout(timer), signal?.removeEventListener('abort', abort), resolve(value)),
					reject: (error) => (clearTimeout(timer), signal?.removeEventListener('abort', abort), reject(error)),
				});
				socket.send(JSON.stringify({ type: 'command', token, id, body }));
			});
		},
		close: () => socket.close(),
	};
}
const SERVER_VERSION = createHash('sha256').update(SERVER).digest('hex').slice(0, 12);
const machineKey = (machine: Machine) => `${machine.id}:${machine.root}`;

async function prepare(machine: Machine, signal?: AbortSignal): Promise<void> {
	if (prepared.has(machineKey(machine))) return;
	await run(machine, ENSURE_BROWSER, { timeoutMs: 10 * 60_000, signal });
	signal?.throwIfAborted();
	await writeMachineFile(machine, browserFiles(machine).client, new TextEncoder().encode(CLIENT));
	prepared.add(machineKey(machine));
}

type ServerAnswer = Partial<BrowserState> & { pending?: { run: string; name: string }; version?: string; token?: string };

async function sendServerCommand(machine: Machine, body: Record<string, unknown>, signal?: AbortSignal): Promise<ServerAnswer> {
	signal?.throwIfAborted();
	await prepare(machine, signal);
	signal?.throwIfAborted();
	const outputs = `${machine.root}/outputs`;
	const files = browserFiles(machine);
	const start = async () => {
		await writeMachineFile(machine, files.server, new TextEncoder().encode(SERVER));
		signal?.throwIfAborted();
		await run(
			machine,
			`env -u DISPLAY NODE_PATH="$(npm root -g)" setsid nohup node ${files.server} ${files.socket} ${quote(outputs)} ${browserLivePort(machine)} ${SERVER_VERSION} < /dev/null > ${files.log} 2>&1 & echo $! > ${files.pid}; ` +
				`for i in $(seq 1 50); do [ -S ${files.socket} ] && exit 0; sleep 0.2; done; cat ${files.log} >&2; exit 1`,
			{ signal },
		);
		signal?.throwIfAborted();
	};
	const key = machineKey(machine);
	const sendOnce = (payload: Record<string, unknown>) => machine.exec(`node ${files.client} ${files.socket} ${quote(JSON.stringify(payload))}`, { timeoutMs: 120_000, signal });
	const viaExec = async (payload: Record<string, unknown>): Promise<ServerAnswer> => {
		let result = await sendOnce(payload);
		signal?.throwIfAborted();
		// The client went (a machine's /tmp cleared, say): set the machine up again and send once more.
		if (result.exitCode !== 0 && result.exitCode !== 4 && /Cannot find module/.test(result.stderr)) {
			prepared.delete(key);
			await prepare(machine, signal);
			signal?.throwIfAborted();
			result = await sendOnce(payload);
			signal?.throwIfAborted();
		}
		if (result.exitCode === 4) {
			// A new server has a new token: its command connection is opened again after the next check.
			servers.delete(key);
			dropChannel(key);
			await start();
			result = await sendOnce(payload);
		}
		if (result.exitCode !== 0) throw new Error(`The browser failed: ${result.stderr.trim() || 'no answer'}`);
		return JSON.parse(new TextDecoder().decode(result.stdout).trim()) as ServerAnswer;
	};
	// A browser server an older Anton started knows no run: it is stopped, and this build's starts in its place.
	if (!servers.has(key)) {
		let running = await viaExec({ action: 'version' });
		if (running.version !== SERVER_VERSION) {
			await closeBrowser(machine);
			signal?.throwIfAborted();
			running = await viaExec({ action: 'version' });
		}
		// Checked once either way: a server that still answers otherwise is used as it is, without a command connection.
		servers.set(key, running.version === SERVER_VERSION ? (running.token ?? '') : '');
	}
	const token = servers.get(key);
	if (token) {
		if (!channels.has(key)) channels.set(key, connectChannel(machine, token).catch(() => null));
		const channel = await channels.get(key);
		if (channel) {
			try {
				return (await channel.request(body, signal)) as ServerAnswer;
			} catch (error) {
				dropChannel(key);
				if (!(error instanceof NotSent)) throw error;
			}
		}
	}
	return viaExec(body);
}

export async function browse(machine: Machine, input: BrowserInput, signal?: AbortSignal): Promise<BrowserState> {
	signal?.throwIfAborted();
	try {
		const payload: Record<string, unknown> = {
			...input,
			ask: undefined,
			url: input.url && addressToUrl(input.url),
			screenshot: input.screenshot && screenshotFile(input.screenshot),
			...(input.trace === 'stop' ? { tracePath: traceFile(input.traceName || 'trace') } : {}),
		};
		let state = await sendServerCommand(machine, payload, signal);
		// A run asks before a risky click; its answer goes back as a resume, until the run ends.
		while (state.pending) {
			const allow = input.ask ? await input.ask(state.pending.name) : true;
			signal?.throwIfAborted();
			state = await sendServerCommand(machine, { action: 'resume', run: state.pending.run, allow }, signal);
		}
		// Every field filled, whatever the server answered, so a failed step reads as a problem rather than breaking the tool.
		return {
			url: state.url ?? input.url ?? '',
			title: state.title ?? '',
			status: state.status ?? null,
			problem: state.problem ?? null,
			errors: state.errors ?? [],
			...(state.networkErrors?.length ? { networkErrors: state.networkErrors } : {}),
			screenshot: state.screenshot ? `../outputs/${state.screenshot}` : null,
			...(state.trace ? { trace: `../outputs/${state.trace}` } : {}),
			snapshot: clipSnapshot(state.snapshot ?? ''),
			view: state.view,
			...(input.action === 'run' ? { result: state.result ?? '', logs: state.logs ?? [] } : {}),
		};
	} finally {
		// The detached browser can still be handling a request after its client is aborted.
		// Close it before the shared Computer queue is released.
		if (signal?.aborted) {
			try { await closeBrowser(machine); }
			catch (error) { throw new BrowserStopError(`Could not stop the sandbox browser: ${error instanceof Error ? error.message : String(error)}`); }
		}
	}
}
