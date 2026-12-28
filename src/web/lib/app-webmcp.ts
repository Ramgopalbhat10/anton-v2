import { useCallback, useEffect, useRef, useState } from 'react';

export type WebMcpAnnotations = {
	readOnlyHint?: boolean;
	consequentialHint?: boolean;
	untrustedContentHint?: boolean;
	debugging?: boolean;
};

export type WebMcpToolDescriptor = {
	name: string;
	title?: string;
	description: string;
	inputSchema: Record<string, unknown> | null;
	outputSchema?: Record<string, unknown> | null;
	annotations?: WebMcpAnnotations | null;
	kind?: 'imperative' | 'declarative';
};

export type AppSnapshot = {
	title: string;
	state: unknown;
	fields: Record<string, string | boolean>;
	storageKeys: string[];
	headings: string[];
	visibleText: string;
	tools: WebMcpToolDescriptor[];
};

type NativeModelContext = {
	registerTool?: (
		def: {
			name: string;
			title?: string;
			description: string;
			inputSchema?: Record<string, unknown> | null;
			outputSchema?: Record<string, unknown> | null;
			annotations?: WebMcpAnnotations | null;
			execute: (input: Record<string, unknown>, context: { signal?: AbortSignal }) => Promise<unknown>;
		},
		options?: { signal?: AbortSignal },
	) => Promise<void> | void;
};

function nativeModelContext(): NativeModelContext | null {
	if (typeof document === 'undefined') return null;
	const mc = (document as unknown as { modelContext?: NativeModelContext }).modelContext;
	return mc && typeof mc.registerTool === 'function' ? mc : null;
}

const DEFAULT_CALL_TIMEOUT_MS = 25_000;

/**
 * Connects `/apps/$slug` to the WebMCP shim inside the sandboxed app iframe and
 * mirrors every registered tool onto the top-level same-origin `document.modelContext`
 * (when supported by the browser, e.g. Chrome 149+ / Gemini in Chrome / DevTools).
 */
export function useAppWebMcp(frame: HTMLIFrameElement | null, { slug, title }: { slug: string; title: string }) {
	const [tools, setTools] = useState<WebMcpToolDescriptor[]>([]);
	const [runningTool, setRunningTool] = useState<string | null>(null);
	const frameRef = useRef<HTMLIFrameElement | null>(frame);
	const pendingCalls = useRef(
		new Map<string, { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout>; name: string }>(),
	);
	const pendingSnapshots = useRef(
		new Map<string, { resolve: (value: AppSnapshot | null) => void; timer: ReturnType<typeof setTimeout> }>(),
	);
	const mirrors = useRef(new Map<string, { sig: string; controller: AbortController }>());

	useEffect(() => {
		frameRef.current = frame;
		if (!frame) {
			setTools([]);
			setRunningTool(null);
			for (const entry of mirrors.current.values()) entry.controller.abort();
			mirrors.current.clear();
		}
	}, [frame]);

	const callTool = useCallback((name: string, args: Record<string, unknown> = {}, signal?: AbortSignal): Promise<unknown> => {
		const target = frameRef.current?.contentWindow;
		if (!target) return Promise.reject(new Error('App frame is not ready.'));
		if (signal?.aborted) return Promise.reject(new DOMException('Tool execution aborted.', 'AbortError'));
		const callId = `wmcp_${Math.random().toString(36).slice(2)}_${Date.now().toString(36)}`;
		setRunningTool(name);
		return new Promise((resolve, reject) => {
			const cleanup = () => {
				const existing = pendingCalls.current.get(callId);
				if (existing) {
					clearTimeout(existing.timer);
					pendingCalls.current.delete(callId);
				}
				if (signal) signal.removeEventListener('abort', onAbort);
				const next = pendingCalls.current.values().next().value;
				setRunningTool(next ? next.name : null);
			};
			const onAbort = () => {
				try {
					target.postMessage({ jsonrpc: '2.0', method: 'anton/webmcp/cancel', params: { callId } }, window.location.origin);
				} catch {
					// Frame may already be unloaded.
				}
				cleanup();
				reject(new DOMException('Tool execution aborted.', 'AbortError'));
			};
			const timer = setTimeout(() => {
				try {
					target.postMessage({ jsonrpc: '2.0', method: 'anton/webmcp/cancel', params: { callId } }, window.location.origin);
				} catch {
					// Ignore.
				}
				cleanup();
				reject(new Error(`Tool "${name}" timed out after ${DEFAULT_CALL_TIMEOUT_MS / 1000}s.`));
			}, DEFAULT_CALL_TIMEOUT_MS);
			pendingCalls.current.set(callId, {
				name,
				timer,
				resolve: (value) => {
					cleanup();
					resolve(value);
				},
				reject: (error) => {
					cleanup();
					reject(error);
				},
			});
			if (signal) signal.addEventListener('abort', onAbort, { once: true });
			target.postMessage({ jsonrpc: '2.0', method: 'anton/webmcp/call', params: { callId, name, arguments: args } }, window.location.origin);
		});
	}, []);

	const readSnapshot = useCallback((timeoutMs = 1_500): Promise<AppSnapshot | null> => {
		const target = frameRef.current?.contentWindow;
		if (!target) return Promise.resolve(null);
		const id = `snap_${Math.random().toString(36).slice(2)}_${Date.now().toString(36)}`;
		return new Promise((resolve) => {
			const timer = setTimeout(() => {
				pendingSnapshots.current.delete(id);
				resolve(null);
			}, timeoutMs);
			pendingSnapshots.current.set(id, {
				timer,
				resolve: (snapshot) => {
					clearTimeout(timer);
					pendingSnapshots.current.delete(id);
					resolve(snapshot);
				},
			});
			try {
				target.postMessage({ jsonrpc: '2.0', method: 'anton/webmcp/snapshot', params: { id } }, window.location.origin);
			} catch {
				clearTimeout(timer);
				pendingSnapshots.current.delete(id);
				resolve(null);
			}
		});
	}, []);

	// Sync top-level native document.modelContext whenever tools change.
	useEffect(() => {
		const mc = nativeModelContext();
		if (!mc?.registerTool) return;
		const active = new Set<string>();
		for (const tool of tools) {
			if (tool.annotations?.debugging) continue;
			active.add(tool.name);
			const sig = JSON.stringify({
				title: tool.title ?? '',
				description: tool.description,
				inputSchema: tool.inputSchema ?? null,
				outputSchema: tool.outputSchema ?? null,
				annotations: tool.annotations ?? null,
			});
			const prev = mirrors.current.get(tool.name);
			if (prev?.sig === sig) continue;
			if (prev) prev.controller.abort();
			const controller = new AbortController();
			mirrors.current.set(tool.name, { sig, controller });
			void Promise.resolve(
				mc.registerTool(
					{
						name: tool.name,
						title: tool.title || `${title}: ${tool.name}`,
						description: tool.description,
						inputSchema: tool.inputSchema ?? { type: 'object', properties: {} },
						...(tool.outputSchema ? { outputSchema: tool.outputSchema } : {}),
						...(tool.annotations ? { annotations: tool.annotations } : {}),
						execute: (args, ctx) => callTool(tool.name, args ?? {}, ctx?.signal),
					},
					{ signal: controller.signal },
				),
			).catch(() => undefined);
		}
		for (const [name, entry] of mirrors.current.entries()) {
			if (!active.has(name)) {
				entry.controller.abort();
				mirrors.current.delete(name);
			}
		}
	}, [callTool, slug, title, tools]);

	// Receive relayed WebMCP messages from the outer frame.
	useEffect(() => {
		const onMessage = (event: MessageEvent) => {
			if (!frameRef.current?.contentWindow || event.source !== frameRef.current.contentWindow || event.origin !== window.location.origin) return;
			const data = event.data as { jsonrpc?: string; method?: string; params?: Record<string, unknown> } | null;
			if (!data || data.jsonrpc !== '2.0' || typeof data.method !== 'string') return;
			const params = data.params ?? {};
			if (data.method === 'anton/webmcp/tools-changed' && Array.isArray(params.tools)) {
				const next = params.tools
					.filter((item): item is WebMcpToolDescriptor => Boolean(item && typeof item === 'object' && typeof (item as { name?: unknown }).name === 'string'));
				setTools(next);
			} else if (data.method === 'anton/webmcp/result' && typeof params.callId === 'string') {
				const pending = pendingCalls.current.get(params.callId);
				if (!pending) return;
				if (params.isError) pending.reject(new Error(typeof params.error === 'string' ? params.error : 'Tool failed.'));
				else pending.resolve(params.result);
			} else if (data.method === 'anton/webmcp/snapshot-result' && typeof params.id === 'string') {
				const pending = pendingSnapshots.current.get(params.id);
				if (!pending) return;
				pending.resolve(params.snapshot && typeof params.snapshot === 'object' ? (params.snapshot as AppSnapshot) : null);
			}
		};
		window.addEventListener('message', onMessage);
		return () => window.removeEventListener('message', onMessage);
	}, []);

	// Clean up all pending calls and native mirrors on unmount.
	useEffect(
		() => () => {
			for (const entry of mirrors.current.values()) entry.controller.abort();
			mirrors.current.clear();
			for (const pending of pendingCalls.current.values()) {
				clearTimeout(pending.timer);
				pending.reject(new Error('App closed.'));
			}
			pendingCalls.current.clear();
			for (const pending of pendingSnapshots.current.values()) {
				clearTimeout(pending.timer);
				pending.resolve(null);
			}
			pendingSnapshots.current.clear();
		},
		[],
	);

	return { tools, runningTool, callTool, readSnapshot };
}
