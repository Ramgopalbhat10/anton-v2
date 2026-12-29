import { announce } from '../../core/changes.ts';
import { browserCommand } from '../../core/desktop-look.ts';
import { desktopEnv, desktopLayout, desktopRunning, ENSURE_DESKTOP, SCREEN, selkiesRunning, startDesktop, stopDesktop } from '../../core/desktop.ts';
import { ConflictError, InvalidInputError, NotFoundError } from '../../core/errors.ts';
import { writeMachineFile } from '../../core/machine-fs.ts';
import type { DesktopCapture, DesktopControl, DesktopDriver, DesktopState, DesktopStepInput, Machine } from '../../core/ports.ts';
import { quote, run, text } from '../../core/shell.ts';
import { getSessionRecord } from '../../db/sessions.ts';
import { getProviders } from '../../providers/index.ts';
import { onSessionDeleted } from '../tasks/sessions.ts';
import { browse, browserLiveUrl, browserRunning, BrowserStopError, closeBrowser, type BrowserInput, type BrowserState } from './browser.ts';
import { addressToUrl, screenshotFile } from './browser-step.ts';
import { forgetPages } from './page-memory.ts';
import { forgetVisionSession } from '../models/vision.ts';
import { liveMachine, machineFor } from '../sandbox/workspace.ts';
import { untilAborted } from './step-deadline.ts';
import { forgetScreen, selkiesScreen } from './screen-proxy.ts';

/** Viewing never starts the sandbox; Start computer, the agent, or Resume does. */

export type AgentScreenAction = { action: string; x?: number; y?: number; label?: string; at: number };
export type ComputerTransport = 'novnc' | 'selkies';

export type ComputerView = {
	live: boolean;
	running: boolean;
	browser: boolean;
	screen: { width: number; height: number };
	agentBusy: boolean;
	userControl: boolean;
	lastAction?: AgentScreenAction;
};

/** The address is a credential, so only Anton's own UI gets it. */
export type ComputerConnection = ComputerView & { url: string; transport?: ComputerTransport };

const changed = (id: string) => announce({ kind: 'task', id, what: 'computer' });

async function requireTask(id: string) {
	if (!(await getSessionRecord(id))) throw new NotFoundError('Session not found');
}

export async function isDesktopRunning(machine: Machine, signal?: AbortSignal): Promise<boolean> {
	signal?.throwIfAborted();
	return (await machine.exec(desktopRunning(desktopLayout(machine.root)), { signal })).exitCode === 0;
}

/** Waiters may stop waiting without cancelling it. */
const desktopStarts = new Map<string, Promise<boolean>>();

/** Asking the machine is a command (most of a second on Modal), so a desktop seen this recently is taken as still running. */
const desktopSeen = new Map<string, number>();
const DESKTOP_SEEN_MS = 30_000;
const desktopKey = (machine: Machine) => `${machine.id}:${machine.root}`;

export const forgetDesktop = (machine: Machine) => {
	desktopSeen.delete(desktopKey(machine));
	driverSeen.delete(desktopKey(machine));
};

export async function ensureDesktop(machine: Machine, signal?: AbortSignal): Promise<boolean> {
	signal?.throwIfAborted();
	const key = desktopKey(machine);
	if (Date.now() - (desktopSeen.get(key) ?? 0) < DESKTOP_SEEN_MS) return false;
	let start = desktopStarts.get(key);
	if (!start) {
		start = (async () => {
			if (await isDesktopRunning(machine)) {
				desktopSeen.set(key, Date.now());
				return false;
			}
			await run(machine, ENSURE_DESKTOP, { timeoutMs: 10 * 60_000 });
			await run(machine, startDesktop(desktopLayout(machine.root)), { timeoutMs: 60_000 });
			desktopSeen.set(key, Date.now());
			return true;
		})();
		desktopStarts.set(key, start);
		const current = start;
		void current.finally(() => { if (desktopStarts.get(key) === current) desktopStarts.delete(key); }).catch(() => undefined);
	}
	// The shared startup must not close or otherwise alter a browser after a waiter leaves.
	return untilAborted(start, signal);
}

export const displayOf = (machine: Machine): string => desktopLayout(machine.root).display;

// ---- Who drives ----

const userControl = new Set<string>();
// A takeover waits for the active step before the panel gives the user input.
const takingControl = new Set<string>();
// If cancellation cannot confirm the browser stopped, never hand the screen to another driver.
const unsafeScreens = new Set<string>();

const BUSY_MS = 8_000;
const agentSteps = new Map<string, { running: number; at: number; quiet?: ReturnType<typeof setTimeout> }>();

export function agentBusy(id: string): boolean {
	const step = agentSteps.get(id);
	return Boolean(step && (step.running > 0 || Date.now() - step.at < BUSY_MS));
}

export const userHasControl = (id: string): boolean => userControl.has(id) || takingControl.has(id) || unsafeScreens.has(id);

const queues = new Map<string, Promise<unknown>>();

/** One step at a time in call order: a model may call several at once, and their clicks and keystrokes must not interleave. */
export async function asAgentStep<T>(id: string, work: () => Promise<T>): Promise<T> {
	const step = agentSteps.get(id) ?? { running: 0, at: 0 };
	clearTimeout(step.quiet);
	const wasBusy = agentBusy(id);
	step.running += 1;
	agentSteps.set(id, step);
	if (!wasBusy) changed(id);
	const previous = queues.get(id) ?? Promise.resolve();
	const turn = previous.catch(() => undefined).then(work);
	queues.set(id, turn);
	try {
		return await turn;
	} finally {
		if (queues.get(id) === turn) queues.delete(id);
		step.running -= 1;
		step.at = Date.now();
		if (step.running === 0) {
			step.quiet = setTimeout(() => {
				agentSteps.delete(id);
				changed(id);
			}, BUSY_MS + 100);
			step.quiet.unref?.();
		}
	}
}

const browsing = new Set<string>();

const MAX_CONTROL_TASKS = 32;
const desktopControls = new Map<string, DesktopControl[]>();

export function rememberDesktopControls(id: string, controls: DesktopControl[]): void {
	desktopControls.delete(id);
	desktopControls.set(id, controls);
	while (desktopControls.size > MAX_CONTROL_TASKS) {
		const oldest = desktopControls.keys().next().value;
		if (oldest === undefined) break;
		desktopControls.delete(oldest);
	}
}

export function lastDesktopControls(id: string): DesktopControl[] {
	return desktopControls.get(id) ?? [];
}

const MAX_AGENT_ACTIONS = 64;
const lastAgentActions = new Map<string, AgentScreenAction>();

export function noteAgentAction(id: string, info: Omit<AgentScreenAction, 'at'>): void {
	lastAgentActions.delete(id);
	lastAgentActions.set(id, { ...info, at: Date.now() });
	while (lastAgentActions.size > MAX_AGENT_ACTIONS) {
		const oldest = lastAgentActions.keys().next().value;
		if (oldest === undefined) break;
		lastAgentActions.delete(oldest);
	}
	changed(id);
}

onSessionDeleted((id) => {
	forgetScreen(id);
	userControl.delete(id);
	takingControl.delete(id);
	unsafeScreens.delete(id);
	const step = agentSteps.get(id);
	if (step?.quiet) clearTimeout(step.quiet);
	agentSteps.delete(id);
	queues.delete(id);
	browsing.delete(id);
	desktopControls.delete(id);
	lastAgentActions.delete(id);
	forgetPages(`${id}:desktop`);
	forgetVisionSession(id);
});

/** Same queue as computer steps, so taking over stops both. The browser is headless and needs no desktop. */
export function browseOnComputer(
	id: string,
	getMachine: () => Promise<Machine>,
	command: BrowserInput,
	stopped: () => boolean,
	browser: typeof browse = browse,
	signal?: AbortSignal,
): Promise<BrowserState> {
	return asAgentStep(id, async () => {
		const held = (): BrowserState => ({ url: command.url ?? '', title: '', status: null, problem: 'The user has taken over the computer or the browser step was stopped. Stop and report; continue after the computer is handed back.', errors: [], screenshot: null, snapshot: '' });
		if (stopped() || userHasControl(id)) return held();
		const machine = await untilAborted(getMachine(), signal);
		if (stopped() || signal?.aborted || userHasControl(id)) return held();
		try {
			const result = await browser(machine, command, signal);
			if (!browsing.has(id)) {
				browsing.add(id);
				changed(id);
			}
			return result;
		} catch (error) {
			if (error instanceof BrowserStopError) unsafeScreens.add(id);
			throw error;
		}
	});
}

// ---- What the routes call ----

async function screens(machine: Machine): Promise<{ running: boolean; browser: boolean }> {
	const result = await machine.exec(`(${desktopRunning(desktopLayout(machine.root))}) && printf desktop; (${browserRunning(machine)}) && printf browser; true`);
	const said = text(result.stdout);
	return { running: said.includes('desktop'), browser: said.includes('browser') };
}

async function viewOf(id: string, machine: Machine | null): Promise<ComputerView> {
	const { running, browser } = machine ? await screens(machine).catch(() => ({ running: false, browser: false })) : { running: false, browser: false };
	const busy = agentBusy(id);
	const userHas = userControl.has(id);
	const recent = lastAgentActions.get(id);
	const lastAction = busy && !userHas && recent && Date.now() - recent.at < BUSY_MS ? recent : undefined;
	return { live: Boolean(machine), running, browser, screen: { ...SCREEN }, agentBusy: busy, userControl: userHas, ...(lastAction ? { lastAction } : {}) };
}

/** Never starts the sandbox or the desktop. */
export async function computerView(id: string): Promise<ComputerView> {
	await requireTask(id);
	return viewOf(id, await liveMachine(id));
}

async function connection(id: string, machine: Machine): Promise<ComputerConnection> {
	await ensureDesktop(machine);
	const layout = desktopLayout(machine.root);
	const backend = process.env.ANTON_DESKTOP_BACKEND;
	if (backend !== 'legacy' && backend !== 'off') {
		const running = await machine.exec(selkiesRunning(layout), { plain: true, timeoutMs: 5_000 }).catch(() => null);
		const url = running?.exitCode === 0 ? await selkiesScreen(id, machine).catch(() => null) : null;
		if (url) {
			changed(id);
			return { ...(await viewOf(id, machine)), url, transport: 'selkies' };
		}
	}
	const url = await machine.socketUrl(layout.socketPort);
	if (!url) throw new ConflictError('This sandbox provider has no way to show its screen');
	changed(id);
	return { ...(await viewOf(id, machine)), url, transport: 'novnc' };
}

export async function startComputer(id: string): Promise<ComputerConnection> {
	await requireTask(id);
	return connection(id, await machineFor(id));
}

export async function connectComputer(id: string): Promise<ComputerConnection> {
	await requireTask(id);
	const machine = await liveMachine(id);
	if (!machine) throw new ConflictError('The sandbox is not running. Start the computer first.');
	return connection(id, machine);
}

/** Never starts anything. */
export async function connectBrowser(id: string): Promise<ComputerConnection> {
	await requireTask(id);
	const machine = await liveMachine(id);
	if (!machine) throw new ConflictError('The sandbox is not running.');
	const url = await browserLiveUrl(machine);
	if (!url) throw new ConflictError("The sandbox browser is not running. It starts with the agent's next browser step.");
	return { ...(await viewOf(id, machine)), url };
}

/** The sandbox runs on and stops itself after its idle minutes. Not while the agent is using the computer. */
export async function stopComputer(id: string): Promise<ComputerView> {
	await requireTask(id);
	const machine = await liveMachine(id);
	if (!machine) return viewOf(id, null);
	if (agentBusy(id)) throw new ConflictError('The agent is using the computer. Stop the task, or wait until it is done.');
	userControl.delete(id);
	// The sandbox's browser too; it opens again at the agent's next step.
	await closeBrowser(machine);
	await getProviders().desktop?.close?.(machine).catch(() => undefined);
	browsing.delete(id);
	desktopControls.delete(id);
	lastAgentActions.delete(id);
	forgetPages(`${id}:desktop`);
	forgetVisionSession(id);
	forgetDesktop(machine);
	forgetScreen(id);
	await run(machine, stopDesktop(desktopLayout(machine.root)), { timeoutMs: 30_000 });
	unsafeScreens.delete(id);
	changed(id);
	return viewOf(id, machine);
}

export async function setComputerControl(id: string, driver: 'user' | 'agent', maxWaitMs = 15_000): Promise<ComputerView> {
	await requireTask(id);
	if (driver === 'user') {
		if (unsafeScreens.has(id)) throw new ConflictError('The browser could not be stopped. Turn off the computer before taking over.');
		takingControl.add(id);
		// New queued steps see takingControl; do not grant input until the in-flight step is quiescent.
		let timer: ReturnType<typeof setTimeout> | undefined;
		try {
			await Promise.race([
				queues.get(id)?.catch(() => undefined),
				new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new ConflictError('The agent is still stopping its computer step. Try Take over again shortly.')), maxWaitMs); }),
			]);
			if (unsafeScreens.has(id)) throw new ConflictError('The browser could not be stopped. Turn off the computer before taking over.');
			if (takingControl.delete(id)) {
				userControl.add(id);
				lastAgentActions.delete(id);
			}
		} catch (error) {
			takingControl.delete(id);
			throw error;
		} finally { clearTimeout(timer); }
	} else {
		takingControl.delete(id);
		userControl.delete(id);
	}
	changed(id);
	return viewOf(id, await liveMachine(id));
}

export async function computerScreenshot(id: string): Promise<{ data: string; width: number; height: number }> {
	await requireTask(id);
	const machine = await liveMachine(id);
	if (!machine || !(await isDesktopRunning(machine))) throw new ConflictError('The computer is not running');
	const png = await captureFastScreen(machine, 'png');
	return { data: Buffer.from(png).toString('base64'), ...SCREEN };
}

// ---- The agent's hands ----

export const COMPUTER_ACTIONS = ['look', 'open', 'click', 'double_click', 'right_click', 'move', 'drag', 'type', 'key', 'scroll', 'wait', 'launch'] as const;
export type ComputerAction = (typeof COMPUTER_ACTIONS)[number];

export type ComputerInput = {
	action: ComputerAction;
	x?: number;
	y?: number;
	toX?: number;
	toY?: number;
	text?: string;
	/** xdotool key names joined by +, such as ctrl+s, Return or alt+F4. */
	keys?: string;
	direction?: 'up' | 'down' | 'left' | 'right';
	amount?: number;
	ms?: number;
	url?: string;
	command?: string;
};

const openPage = (machine: Machine, url: string) => `${quote(browserCommand(desktopLayout(machine.root)))} ${quote(url)}`;

const within = (value: number, max: number) => Math.min(max - 1, Math.max(0, Math.round(value)));

function point(input: ComputerInput, x = input.x, y = input.y): string {
	if (x === undefined || y === undefined) throw new InvalidInputError(`${input.action} needs a position on the screen`);
	return `${within(x, SCREEN.width)} ${within(y, SCREEN.height)}`;
}

const WHEEL = { up: 4, down: 5, left: 6, right: 7 } as const;

export function inputCommand(input: ComputerInput): string | null {
	switch (input.action) {
		case 'look':
		case 'wait':
		case 'open':
			return null;
		case 'move':
			return `xdotool mousemove ${point(input)}`;
		case 'click':
			return `xdotool mousemove ${point(input)} click 1`;
		case 'double_click':
			return `xdotool mousemove ${point(input)} click --repeat 2 --delay 80 1`;
		case 'right_click':
			return `xdotool mousemove ${point(input)} click 3`;
		case 'drag':
			return `xdotool mousemove ${point(input)} mousedown 1 sleep 0.2 mousemove ${point(input, input.toX, input.toY)} sleep 0.2 mouseup 1`;
		case 'type':
			if (!input.text) throw new InvalidInputError('type needs text');
			return `xdotool type --delay 15 -- ${quote(input.text)}`;
		case 'key':
			if (!input.keys?.trim()) throw new InvalidInputError('key needs keys, such as ctrl+s or Return');
			return `xdotool key -- ${input.keys.trim().split(/\s+/).map(quote).join(' ')}`;
		case 'scroll': {
			const clicks = Math.min(25, Math.max(1, Math.round(input.amount ?? 5)));
			const at = input.x !== undefined && input.y !== undefined ? `mousemove ${point(input)} ` : '';
			return `xdotool ${at}click --repeat ${clicks} --delay 30 ${WHEEL[input.direction ?? 'down']}`;
		}
		case 'launch':
			if (!input.command?.trim()) throw new InvalidInputError('launch needs a command');
			return null;
	}
}

function programOf(machine: Machine, input: ComputerInput): string | null {
	if (input.action === 'open') {
		if (!input.url?.trim()) throw new InvalidInputError('open needs a url');
		return openPage(machine, addressToUrl(input.url));
	}
	return input.action === 'launch' ? (input.command ?? null) : null;
}

export async function captureScreen(machine: Machine, signal?: AbortSignal): Promise<Uint8Array> {
	signal?.throwIfAborted();
	const result = await machine.exec(`import -silent -window root -display ${displayOf(machine)} png:-`, { timeoutMs: 30_000, signal });
	if (result.exitCode !== 0 || result.stdout.length === 0) throw new Error(`Could not capture the screen: ${result.stderr.trim() || `exit ${result.exitCode}`}`);
	return result.stdout;
}

/** Asking the driver is a request to the sandbox; its answer holds as long as a desktop seen running does. */
const driverSeen = new Map<string, { at: number; ok: boolean }>();

async function activeDriver(machine: Machine, signal?: AbortSignal): Promise<DesktopDriver | null> {
	const configured = getProviders().desktop;
	if (!configured) return null;
	const key = desktopKey(machine);
	const seen = driverSeen.get(key);
	if (seen && Date.now() - seen.at < DESKTOP_SEEN_MS) return seen.ok ? configured : null;
	const ok = await configured.available(machine, signal).catch(() => false);
	driverSeen.set(key, { at: Date.now(), ok });
	return ok ? configured : null;
}

export async function captureFastScreen(machine: Machine, format: 'png' | 'jpeg', signal?: AbortSignal): Promise<Uint8Array> {
	signal?.throwIfAborted();
	const driver = await activeDriver(machine, signal);
	if (driver) {
		try {
			return await driver.screenshot(machine, format, signal);
		} catch {
			// Fall back to shell import if the driver drops transiently.
			driverSeen.delete(desktopKey(machine));
		}
	}
	if (format === 'jpeg') {
		const result = await machine.exec(`import -silent -window root -display ${displayOf(machine)} -quality 75 jpeg:-`, { timeoutMs: 30_000, signal });
		if (result.exitCode === 0 && result.stdout.length > 0) return result.stdout;
	}
	return captureScreen(machine, signal);
}

export async function focusedWindow(machine: Machine): Promise<string | null> {
	const result = await machine.exec(`DISPLAY=${displayOf(machine)} xdotool getactivewindow getwindowname 2>/dev/null`);
	return result.exitCode === 0 ? text(result.stdout).trim() || null : null;
}

const SETTLE_MS = { open: 3000, launch: 2500, type: 300, key: 600 } as Partial<Record<ComputerAction, number>>;

function toStepInput(input: ComputerInput | DesktopStepInput): DesktopStepInput {
	return {
		...input,
		...(input.action === 'open' && input.url ? { url: addressToUrl(input.url) } : {}),
	};
}

export async function actBatch(
	machine: Machine,
	steps: DesktopStepInput[],
	options: { capture?: DesktopCapture; inspect?: boolean; waitForChangeMs?: number; signal?: AbortSignal } = {},
): Promise<DesktopState> {
	const signal = options.signal;
	await ensureDesktop(machine, signal);
	signal?.throwIfAborted();
	const normalized = steps.map(toStepInput);
	const driver = await activeDriver(machine, signal);
	if (driver) {
		try {
			return await driver.act(machine, normalized, options);
		} catch (error) {
			if (signal?.aborted) throw error;
			// Only fall back on transport/availability errors before assuming a tool call failed.
			if (!(error instanceof Error) || !/fetch failed|ECONNREFUSED|unavailable/i.test(error.message)) throw error;
			driverSeen.delete(desktopKey(machine));
		}
	}
	// Fallback: sequential shell xdotool + import.
	for (const step of normalized) {
		const display = displayOf(machine);
		const command = inputCommand(step);
		const program = programOf(machine, step);
		if (command) await run(machine, `DISPLAY=${display} ${command}`, { timeoutMs: 60_000, signal });
		signal?.throwIfAborted();
		if (program) {
			await run(machine, `cd ${quote(machine.root)} && ${desktopEnv(desktopLayout(machine.root))} env -u ANTON_EXEC setsid nohup bash -lc ${quote(program)} > /tmp/anton-launch.log 2>&1 < /dev/null &`, { signal });
		}
		const settle = step.action === 'wait' ? Math.min(Math.max(step.ms ?? 1000, 0), 15_000) : step.action === 'look' ? 0 : (SETTLE_MS[step.action] ?? 400);
		if (settle) await new Promise((resolve) => setTimeout(resolve, settle));
		signal?.throwIfAborted();
	}
	const capture = options.capture === 'auto' ? 'jpeg' : (options.capture ?? 'png');
	const [shot, window] = await Promise.all([
		capture === 'none' ? Promise.resolve(undefined) : capture === 'jpeg' ? captureFastScreen(machine, 'jpeg', signal) : captureScreen(machine, signal),
		focusedWindow(machine),
	]);
	return {
		window,
		windows: window ? [{ id: '', title: window, active: true, x: 0, y: 0, width: SCREEN.width, height: SCREEN.height }] : [],
		outline: `Window: ${window ?? 'none'}`,
		controls: [],
		changed: normalized.some((s) => s.action !== 'look' && s.action !== 'wait'),
		...(capture === 'png' && shot ? { png: shot } : {}),
		...(capture === 'jpeg' && shot ? { jpeg: shot } : {}),
	};
}

export async function act(
	machine: Machine,
	input: ComputerInput,
	signal?: AbortSignal,
): Promise<{ png: Uint8Array; window: string | null; outline?: string; controls?: DesktopControl[]; changed?: boolean; jpeg?: Uint8Array }> {
	const state = await actBatch(machine, [input], { capture: 'png', inspect: true, signal });
	const png = state.png ?? (await captureScreen(machine, signal));
	return { png, window: state.window, outline: state.outline, controls: state.controls, changed: state.changed, jpeg: state.jpeg };
}

export async function saveScreen(machine: Machine, name: string, png: Uint8Array): Promise<string> {
	const file = screenshotFile(name);
	await machine.exec(`mkdir -p ${quote(`${machine.root}/outputs/screenshots`)}`);
	await writeMachineFile(machine, `${machine.root}/outputs/${file}`, png);
	return `../outputs/${file}`;
}
