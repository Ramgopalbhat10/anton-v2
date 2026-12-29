import type { DesktopControl, DesktopDriver, DesktopState, DesktopStepInput, DesktopWindow, Machine } from '../../core/ports.ts';

export type SelkiesOptions = {
	baseUrl: string;
	token?: string;
	pelorusToken?: string;
	timeoutMs?: number;
};

type PelorusDesktop = {
	windows?: Array<{ id?: string | number; title?: string; app?: string; active?: boolean; x?: number; y?: number; width?: number; height?: number }>;
};

type PelorusTreeNode = {
	ref?: string;
	id?: string | number;
	role?: string;
	name?: string;
	x?: number;
	y?: number;
	width?: number;
	height?: number;
	bounds?: { x?: number; y?: number; width?: number; height?: number };
	states?: string[];
	value?: string;
	children?: PelorusTreeNode[];
};

const DEFAULT_TIMEOUT_MS = 15_000;

function trimBase(url: string): string {
	return url.replace(/\/+$/, '');
}

function authHeader(token?: string): Record<string, string> {
	return token ? { Authorization: `Bearer ${token}` } : {};
}

function flattenTree(node: PelorusTreeNode | undefined, out: DesktopControl[] = [], max = 120): DesktopControl[] {
	if (!node || out.length >= max) return out;
	const ref = node.ref ?? (node.id !== undefined ? String(node.id) : '');
	const box = node.bounds ?? node;
	const w = Number(box.width ?? 0);
	const h = Number(box.height ?? 0);
	const x = Number(box.x ?? 0);
	const y = Number(box.y ?? 0);
	if (ref && node.role && (w > 0 || h > 0 || node.name)) {
		out.push({
			ref,
			role: node.role,
			name: node.name ?? '',
			x: Math.round(x + w / 2),
			y: Math.round(y + h / 2),
			width: Math.round(w),
			height: Math.round(h),
			...(node.states?.length ? { states: node.states } : {}),
			...(node.value ? { value: node.value } : {}),
		});
	}
	for (const child of node.children ?? []) {
		if (out.length >= max) break;
		flattenTree(child, out, max);
	}
	return out;
}

function formatError(prefix: string, status: number, body: string, token?: string): Error {
	const safe = token ? body.split(token).join('[redacted]') : body;
	return new Error(`${prefix} (${status}): ${safe.slice(0, 240)}`);
}

/** Selkies 2.3 adapter speaking Pelorus (`/api/pelorus/*`) for semantic refs and Computer Use (`/api/computer-use`) for HID/screenshots. */
export function selkiesDesktopDriver(options: SelkiesOptions): DesktopDriver {
	const base = trimBase(options.baseUrl);
	const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
	const pelorusAuth = () => authHeader(options.pelorusToken ?? options.token);
	const cuAuth = () => authHeader(options.token);

	async function requestJson<T>(path: string, init: RequestInit, auth: Record<string, string>, token?: string, signal?: AbortSignal): Promise<T> {
		const timeout = AbortSignal.timeout(timeoutMs);
		const response = await fetch(`${base}${path}`, {
			...init,
			signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
			headers: {
				'Content-Type': 'application/json',
				...auth,
				...(init.headers as Record<string, string> | undefined),
			},
		});
		if (!response.ok) {
			throw formatError(`Selkies ${path}`, response.status, await response.text().catch(() => ''), token);
		}
		return (await response.json()) as T;
	}

	async function inspect(signal?: AbortSignal): Promise<{ window: string | null; windows: DesktopWindow[]; outline: string; controls: DesktopControl[] }> {
		const desktop = await requestJson<PelorusDesktop>('/api/pelorus/desktop', { method: 'GET' }, pelorusAuth(), options.pelorusToken ?? options.token, signal);
		const windows: DesktopWindow[] = (desktop.windows ?? []).map((w) => ({
			id: String(w.id ?? ''),
			title: String(w.title ?? ''),
			...(w.app ? { app: String(w.app) } : {}),
			active: Boolean(w.active),
			x: Number(w.x ?? 0),
			y: Number(w.y ?? 0),
			width: Number(w.width ?? 0),
			height: Number(w.height ?? 0),
		}));
		const active = windows.find((w) => w.active) ?? windows[0];
		if (!active?.id) {
			return { window: active?.title ?? null, windows, outline: `Window: ${active?.title ?? 'none'}`, controls: [] };
		}
		const [outlineRes, treeRes] = await Promise.all([
			fetch(`${base}/api/pelorus/window/${encodeURIComponent(active.id)}/outline`, {
				headers: pelorusAuth(),
				signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs),
			}).then(async (r) => (r.ok ? r.text() : '')).catch(() => ''),
			requestJson<PelorusTreeNode>(`/api/pelorus/window/${encodeURIComponent(active.id)}/tree`, { method: 'GET' }, pelorusAuth(), options.pelorusToken ?? options.token, signal).catch(() => undefined),
		]);
		const controls = flattenTree(treeRes);
		const outline = outlineRes.trim() || `Window: ${active.title}`;
		return { window: active.title || null, windows, outline, controls };
	}

	async function runStep(step: DesktopStepInput, signal?: AbortSignal): Promise<void> {
		if (step.action === 'look') return;
		if (step.action === 'wait') {
			const ms = Math.min(Math.max(step.ms ?? 500, 0), 15_000);
			if (ms > 0) await new Promise((resolve) => setTimeout(resolve, ms));
			return;
		}
		// Semantic ref actions go through Pelorus; coordinate/raw HID actions go through Computer Use.
		if (step.ref) {
			await requestJson(
				'/api/pelorus/tool',
				{
					method: 'POST',
					body: JSON.stringify({
						tool: step.action,
						arguments: {
							ref: step.ref,
							...(step.text !== undefined ? { text: step.text } : {}),
							...(step.keys !== undefined ? { keys: step.keys } : {}),
							...(step.direction !== undefined ? { direction: step.direction } : {}),
							...(step.amount !== undefined ? { amount: step.amount } : {}),
						},
					}),
				},
				pelorusAuth(),
				options.pelorusToken ?? options.token,
				signal,
			);
			return;
		}
		if (step.action === 'launch' || step.action === 'open') {
			await requestJson(
				'/api/pelorus/tool',
				{
					method: 'POST',
					body: JSON.stringify({
						tool: 'launch',
						arguments: { command: step.action === 'open' ? step.url : step.command },
					}),
				},
				pelorusAuth(),
				options.pelorusToken ?? options.token,
				signal,
			);
			return;
		}
		await requestJson(
			'/api/computer-use',
			{
				method: 'POST',
				body: JSON.stringify({
					action: step.action,
					...(step.x !== undefined ? { x: Math.round(step.x) } : {}),
					...(step.y !== undefined ? { y: Math.round(step.y) } : {}),
					...(step.toX !== undefined ? { to_x: Math.round(step.toX) } : {}),
					...(step.toY !== undefined ? { to_y: Math.round(step.toY) } : {}),
					...(step.text !== undefined ? { text: step.text } : {}),
					...(step.keys !== undefined ? { keys: step.keys } : {}),
					...(step.direction !== undefined ? { direction: step.direction } : {}),
					...(step.amount !== undefined ? { amount: step.amount } : {}),
				}),
			},
			cuAuth(),
			options.token,
			signal,
		);
	}

	async function screenshot(_machine: Machine, format: 'png' | 'jpeg', signal?: AbortSignal): Promise<Uint8Array> {
		const res = await requestJson<{ image?: string; data?: string }>(
			'/api/computer-use',
			{ method: 'POST', body: JSON.stringify({ action: 'screenshot', format }) },
			cuAuth(),
			options.token,
			signal,
		);
		const b64 = res.image ?? res.data;
		if (!b64) throw new Error('Selkies screenshot returned no image data');
		return new Uint8Array(Buffer.from(b64, 'base64'));
	}

	return {
		name: 'selkies',
		async available(_machine, signal) {
			try {
				await requestJson('/api/pelorus/desktop', { method: 'GET' }, pelorusAuth(), options.pelorusToken ?? options.token, signal);
				return true;
			} catch {
				return false;
			}
		},
		async act(machine, steps, opts = {}): Promise<DesktopState> {
			for (const step of steps) {
				opts.signal?.throwIfAborted();
				await runStep(step, opts.signal);
			}
			const capture = opts.capture ?? 'jpeg';
			const [info, shot] = await Promise.all([
				opts.inspect === false ? Promise.resolve({ window: null, windows: [] as DesktopWindow[], outline: '', controls: [] as DesktopControl[] }) : inspect(opts.signal),
				capture === 'none' ? Promise.resolve(undefined) : screenshot(machine, capture, opts.signal),
			]);
			return {
				...info,
				changed: steps.some((s) => s.action !== 'look' && s.action !== 'wait'),
				...(capture === 'png' && shot ? { png: shot } : {}),
				...(capture === 'jpeg' && shot ? { jpeg: shot } : {}),
			};
		},
		screenshot,
	};
}
