import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { isPreviewUpgrade } from './preview-proxy.ts';

export type UpgradeHandler = (request: IncomingMessage, socket: Duplex, head: Buffer) => void;

/**
 * The HTTP server is loaded outside the app's module graph (Vite's SSR loader in dev, the built bundle in production),
 * so the app publishes its WebSocket handler here and sockets share the app's one copy of its state.
 */
const SLOT = Symbol.for('anton.upgrade-handler');
const slot = globalThis as { [SLOT]?: UpgradeHandler };

export function publishUpgradeHandler(handler: UpgradeHandler): void {
	slot[SLOT] = handler;
}

/** The terminal (`/vm/:id/pty`) and the Computer screen's socket (`/api/sessions/:id/computer/screen/api/…`). */
export const SOCKET_PREFIXES = ['/vm/', '/api/sessions/'];

/** Other upgrades, such as Vite's HMR, are left alone. */
export function routeUpgrades(server: Server, prefixes: string[]): void {
	server.on('upgrade', (request: IncomingMessage, socket: Duplex, head: Buffer) => {
		if (!prefixes.some((prefix) => request.url?.startsWith(prefix)) || isPreviewUpgrade(request)) return;
		const handler = slot[SLOT];
		if (handler) handler(request, socket, head);
		else socket.end('HTTP/1.1 503 Service Unavailable\r\n\r\n');
	});
}
