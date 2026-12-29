import { desktopEnv, desktopLayout } from '../../core/desktop.ts';
import { browserCommand } from '../../core/desktop-look.ts';
import type { DesktopControl, DesktopDriver, DesktopState, DesktopStepInput, DesktopWindow, Machine } from '../../core/ports.ts';
import { quote, run, text } from '../../core/shell.ts';
import { addressToUrl } from '../../services/browser/browser-step.ts';

export type SelkiesOptions = {
	baseUrl?: string;
	token?: string;
	pelorusToken?: string;
	timeoutMs?: number;
};

type ResolvedTarget = {
	baseUrl: string;
	cuToken: string;
	pelorusToken?: string;
};

type PelorusWindow = {
	id?: number | string;
	title?: string;
	app_id?: string;
	rect?: [number, number, number, number];
	focused?: boolean;
};

type PelorusDesktop = {
	wm?: boolean;
	focus?: number | null;
	windows?: PelorusWindow[];
};

type PelorusToolResponse = {
	text?: string;
	failed?: boolean;
	image?: string | null;
};

type ComputerUseResponse = {
	data?: string;
	image?: string;
	change_counter?: number;
	error?: string;
};

const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_CACHED_TARGETS = 32;
const MAX_CONTROLS = 120;
const OUTLINE_REF_RE = /^\s*\[(e\d+)\]\s+(\S+)(?:\s+"([^"]*)")?(.*)$/;
const KNOWN_STATES = ['focused', 'checked', 'disabled', 'selected'] as const;
const OPEN_POLL_MS = 150;
const OPEN_STEADY_MS = 400;
const OPEN_WAIT_MS = 3_000;
/** No window had focus: the browser is starting, which takes seconds more. */
const OPEN_COLD_WAIT_MS = 5_000;
/** Chrome's name for a tab whose page has no title yet. */
const PAGE_LOADING = /^untitled\b/i;

function pause(ms: number, signal?: AbortSignal): Promise<void> {
	return new Promise((resolve, reject) => {
		if (signal?.aborted) return reject(signal.reason);
		const timer = setTimeout(() => {
			signal?.removeEventListener('abort', stop);
			resolve();
		}, ms);
		const stop = () => {
			clearTimeout(timer);
			reject(signal?.reason);
		};
		signal?.addEventListener('abort', stop, { once: true });
	});
}

function authHeader(token?: string): Record<string, string> {
	return token ? { Authorization: `Bearer ${token}` } : {};
}

function endpointUrl(baseUrl: string, apiPath: string): string {
	const url = new URL(baseUrl);
	const prefix = url.pathname.replace(/\/+$/, '');
	url.pathname = `${prefix}${apiPath}`;
	return url.toString();
}

function formatError(prefix: string, status: number, body: string, secrets: Array<string | undefined>): Error {
	let safe = body.replace(/(_modal_connect_token=)[^&\s"']+/g, '$1[redacted]');
	for (const secret of secrets) {
		if (secret) safe = safe.split(secret).join('[redacted]');
	}
	return new Error(`${prefix} (${status}): ${safe.slice(0, 240)}`);
}

function parseOutlineControls(outline: string): DesktopControl[] {
	const controls: DesktopControl[] = [];
	for (const line of outline.split('\n')) {
		if (controls.length >= MAX_CONTROLS) break;
		const match = OUTLINE_REF_RE.exec(line);
		if (!match) continue;
		const [, ref, role, rawName, rest] = match;
		if (!ref || !role) continue;
		const tail = rest ?? '';
		const states = KNOWN_STATES.filter((state) => new RegExp(`\\b${state}\\b`, 'i').test(tail));
		controls.push({
			ref,
			role,
			name: rawName ?? '',
			// Pelorus resolves ref coordinates server-side.
			x: 0,
			y: 0,
			width: 0,
			height: 0,
			...(states.length ? { states } : {}),
		});
	}
	return controls;
}

function mapWindows(desktop: PelorusDesktop): DesktopWindow[] {
	return (desktop.windows ?? []).map((w) => {
		const [x = 0, y = 0, width = 0, height = 0] = w.rect ?? [];
		const id = String(w.id ?? '');
		const active = Boolean(w.focused || (desktop.focus != null && id === String(desktop.focus)));
		return {
			id,
			title: String(w.title ?? ''),
			...(w.app_id ? { app: String(w.app_id) } : {}),
			active,
			x: Number(x),
			y: Number(y),
			width: Number(width),
			height: Number(height),
		};
	});
}

function combineSignal(signal: AbortSignal | undefined, timeoutMs: number): AbortSignal {
	const timeout = AbortSignal.timeout(timeoutMs);
	return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

function lruSet<K, V>(map: Map<K, V>, key: K, value: V, max: number): void {
	map.delete(key);
	map.set(key, value);
	while (map.size > max) {
		const oldest = map.keys().next().value;
		if (oldest === undefined) break;
		map.delete(oldest);
	}
}

/** Selkies 2.3.2 adapter speaking Pelorus (`/api/pelorus/*`) for semantic refs and Computer Use (`/api/computer-use`) for HID/screenshots. */
export function selkiesDesktopDriver(options: SelkiesOptions = {}): DesktopDriver {
	const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
	const cachedTargets = new Map<string, ResolvedTarget>();
	const targetKey = (machine: Machine) => `${machine.id}:${machine.root}`;

	async function resolveTarget(machine: Machine, signal?: AbortSignal): Promise<ResolvedTarget | null> {
		if (options.baseUrl) {
			return {
				baseUrl: options.baseUrl,
				cuToken: options.token ?? '',
				pelorusToken: options.pelorusToken ?? options.token,
			};
		}
		const key = targetKey(machine);
		const existing = cachedTargets.get(key);
		if (existing) {
			lruSet(cachedTargets, key, existing, MAX_CACHED_TARGETS);
			return existing;
		}
		const layout = desktopLayout(machine.root);
		const tokenFile = `${layout.files}-selkies.token`;
		const tokenRes = await machine.exec(`cat ${quote(tokenFile)} 2>/dev/null`, { plain: true, signal, timeoutMs: 5_000 });
		const cuToken = text(tokenRes.stdout).trim();
		if (tokenRes.exitCode !== 0 || !cuToken) return null;
		const wsUrl = await machine.socketUrl?.(layout.selkiesPort).catch(() => null);
		if (!wsUrl) return null;
		const resolved: ResolvedTarget = {
			baseUrl: wsUrl.replace(/^ws(s?):/, 'http$1:'),
			cuToken,
			pelorusToken: options.pelorusToken,
		};
		lruSet(cachedTargets, key, resolved, MAX_CACHED_TARGETS);
		return resolved;
	}

	async function requestJson<T>(
		target: ResolvedTarget,
		apiPath: string,
		init: RequestInit,
		auth: Record<string, string>,
		signal?: AbortSignal,
	): Promise<T> {
		const response = await fetch(endpointUrl(target.baseUrl, apiPath), {
			...init,
			signal: combineSignal(signal, timeoutMs),
			headers: {
				'Content-Type': 'application/json',
				...auth,
				...(init.headers as Record<string, string> | undefined),
			},
		});
		if (!response.ok) {
			throw formatError(`Selkies ${apiPath}`, response.status, await response.text().catch(() => ''), [target.cuToken, target.pelorusToken]);
		}
		return (await response.json()) as T;
	}

	async function pelorusTool(target: ResolvedTarget, name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<PelorusToolResponse> {
		const res = await requestJson<PelorusToolResponse>(
			target,
			'/api/pelorus/tool',
			{ method: 'POST', body: JSON.stringify({ name, arguments: args }) },
			authHeader(target.pelorusToken),
			signal,
		);
		if (res.failed) throw new Error(res.text || `Pelorus tool ${name} failed`);
		return res;
	}

	async function computerUse(target: ResolvedTarget, body: Record<string, unknown>, signal?: AbortSignal): Promise<ComputerUseResponse> {
		const res = await requestJson<ComputerUseResponse>(
			target,
			'/api/computer-use',
			{ method: 'POST', body: JSON.stringify(body) },
			authHeader(target.cuToken),
			signal,
		);
		if (res.error) throw new Error(res.error);
		return res;
	}

	async function inspect(target: ResolvedTarget, signal?: AbortSignal): Promise<{ window: string | null; windows: DesktopWindow[]; outline: string; controls: DesktopControl[] }> {
		const desktop = await requestJson<PelorusDesktop>(target, '/api/pelorus/desktop', { method: 'GET' }, authHeader(target.pelorusToken), signal);
		const windows = mapWindows(desktop);
		const active = windows.find((w) => w.active) ?? windows[0];
		if (desktop.wm === false || !active?.id || !/^\d+$/.test(active.id)) {
			return { window: active?.title ?? null, windows, outline: `Window: ${active?.title ?? 'none'}`, controls: [] };
		}
		const looked = await pelorusTool(target, 'look', { window: Number(active.id) }, signal).catch(() => null);
		const outline = looked?.text?.trim() || `Window: ${active.title}`;
		const controls = looked?.text ? parseOutlineControls(looked.text) : [];
		return { window: active.title || null, windows, outline, controls };
	}

	async function screenshotRaw(target: ResolvedTarget, signal?: AbortSignal): Promise<{ png: Uint8Array; changeCounter?: number }> {
		const res = await computerUse(target, { action: 'screenshot' }, signal);
		const b64 = res.data ?? res.image;
		if (!b64) throw new Error('Selkies screenshot returned no image data');
		return {
			png: new Uint8Array(Buffer.from(b64, 'base64')),
			...(res.change_counter !== undefined ? { changeCounter: res.change_counter } : {}),
		};
	}

	async function focusedTitle(target: ResolvedTarget, signal?: AbortSignal): Promise<string | null> {
		const desktop = await requestJson<PelorusDesktop>(target, '/api/pelorus/desktop', { method: 'GET' }, authHeader(target.pelorusToken), signal);
		return mapWindows(desktop).find((w) => w.active)?.title || null;
	}

	/**
	 * Until the browser's window names a page other than the one before and the name has held a moment: a fixed wait
	 * either outlasts a page that is already there or ends before a browser starting cold has drawn one.
	 */
	async function pageShown(target: ResolvedTarget, before: string | null, signal?: AbortSignal): Promise<void> {
		const started = Date.now();
		const limit = before ? OPEN_WAIT_MS : OPEN_COLD_WAIT_MS;
		let seen = before;
		let since = started;
		while (Date.now() - started < limit) {
			await pause(OPEN_POLL_MS, signal);
			const now = await focusedTitle(target, signal).catch(() => undefined);
			if (now === undefined) continue;
			if (now !== seen) {
				[seen, since] = [now, Date.now()];
				continue;
			}
			if (now && now !== before && !PAGE_LOADING.test(now) && Date.now() - since >= OPEN_STEADY_MS) return;
		}
	}

	async function runStep(machine: Machine, target: ResolvedTarget, step: DesktopStepInput, signal?: AbortSignal): Promise<void> {
		if (step.action === 'look') return;
		if (step.action === 'wait') {
			const ms = Math.min(Math.max(step.ms ?? 500, 0), 15_000);
			if (ms > 0) await new Promise((resolve) => setTimeout(resolve, ms));
			return;
		}
		if (step.action === 'open' || step.action === 'launch') {
			const layout = desktopLayout(machine.root);
			const program =
				step.action === 'open'
					? `${quote(browserCommand(layout))} ${quote(addressToUrl(step.url ?? ''))}`
					: step.command ?? '';
			if (!program.trim()) throw new Error(`${step.action} needs a ${step.action === 'open' ? 'url' : 'command'}`);
			const [before] = await Promise.all([
				step.action === 'open' ? focusedTitle(target, signal).catch(() => undefined) : undefined,
				run(machine, `cd ${quote(machine.root)} && ${desktopEnv(layout)} env -u ANTON_EXEC setsid nohup bash -lc ${quote(program)} > /tmp/anton-launch.log 2>&1 < /dev/null &`, { signal }),
			]);
			if (step.action === 'open' && before !== undefined) await pageShown(target, before, signal);
			else await pause(step.action === 'open' ? 2500 : 2000, signal);
			return;
		}
		// Semantic ref actions go through Pelorus; raw coordinate/HID actions go through Computer Use.
		if (step.ref) {
			switch (step.action) {
				case 'click':
					await pelorusTool(target, 'click', { ref: step.ref, button: 'left', count: 1 }, signal);
					return;
				case 'double_click':
					await pelorusTool(target, 'click', { ref: step.ref, button: 'left', count: 2 }, signal);
					return;
				case 'right_click':
					await pelorusTool(target, 'click', { ref: step.ref, button: 'right', count: 1 }, signal);
					return;
				case 'type':
					await pelorusTool(target, 'type', { ref: step.ref, text: step.text ?? '' }, signal);
					return;
				case 'scroll':
					await pelorusTool(target, 'scroll', { ref: step.ref, direction: step.direction ?? 'down', amount: step.amount ?? 3 }, signal);
					return;
				default:
					throw new Error(`Pelorus ref is not supported for action "${step.action}"`);
			}
		}
		switch (step.action) {
			case 'click':
				await computerUse(target, { action: 'left_click', coordinate: [Math.round(step.x!), Math.round(step.y!)] }, signal);
				return;
			case 'double_click':
				await computerUse(target, { action: 'double_click', coordinate: [Math.round(step.x!), Math.round(step.y!)] }, signal);
				return;
			case 'right_click':
				await computerUse(target, { action: 'right_click', coordinate: [Math.round(step.x!), Math.round(step.y!)] }, signal);
				return;
			case 'move':
				await computerUse(target, { action: 'mouse_move', coordinate: [Math.round(step.x!), Math.round(step.y!)] }, signal);
				return;
			case 'drag':
				await computerUse(
					target,
					{
						action: 'left_click_drag',
						start_coordinate: [Math.round(step.x!), Math.round(step.y!)],
						coordinate: [Math.round(step.toX!), Math.round(step.toY!)],
					},
					signal,
				);
				return;
			case 'type':
				await computerUse(target, { action: 'type', text: step.text ?? '' }, signal);
				return;
			case 'key':
				// pixelflux's Computer Use schema expects `text` for key chords, not `keys`.
				await computerUse(target, { action: 'key', text: step.keys ?? '' }, signal);
				return;
			case 'scroll':
				await computerUse(
					target,
					{
						action: 'scroll',
						...(step.x !== undefined && step.y !== undefined ? { coordinate: [Math.round(step.x), Math.round(step.y)] } : {}),
						scroll_direction: step.direction ?? 'down',
						scroll_amount: step.amount ?? 5,
					},
					signal,
				);
				return;
		}
	}

	return {
		name: 'selkies',
		async available(machine, signal) {
			try {
				const target = await resolveTarget(machine, signal);
				if (!target) return false;
				await requestJson(target, '/api/pelorus/desktop', { method: 'GET' }, authHeader(target.pelorusToken), signal);
				return true;
			} catch {
				if (!options.baseUrl) cachedTargets.delete(targetKey(machine));
				return false;
			}
		},
		async act(machine, steps, opts = {}): Promise<DesktopState> {
			const target = await resolveTarget(machine, opts.signal);
			if (!target) throw new Error('Selkies unavailable');
			for (const step of steps) {
				opts.signal?.throwIfAborted();
				await runStep(machine, target, step, opts.signal);
			}
			const capture = opts.capture ?? 'png';
			// Started beside the outline, so a step that needs the picture waits for neither in turn.
			const shooting = capture === 'none' ? Promise.resolve(undefined) : screenshotRaw(target, opts.signal);
			shooting.catch(() => undefined);
			const info =
				opts.inspect === false
					? { window: null, windows: [] as DesktopWindow[], outline: '', controls: [] as DesktopControl[] }
					: await inspect(target, opts.signal);
			const shot = capture === 'auto' && info.controls.length > 0 ? undefined : await shooting;
			return {
				...info,
				changed: steps.some((s) => s.action !== 'look' && s.action !== 'wait'),
				...(shot?.changeCounter !== undefined ? { frameHash: String(shot.changeCounter) } : {}),
				...(shot ? { png: shot.png } : {}),
			};
		},
		async screenshot(machine, _format, signal) {
			const target = await resolveTarget(machine, signal);
			if (!target) throw new Error('Selkies unavailable');
			return (await screenshotRaw(target, signal)).png;
		},
		async close(machine) {
			cachedTargets.delete(targetKey(machine));
		},
	};
}
