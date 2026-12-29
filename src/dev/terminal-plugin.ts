import type { Server } from 'node:http';
import type { Plugin } from 'vite';
import { routeUpgrades, SOCKET_PREFIXES } from '../core/upgrades.ts';

export function terminalPlugin(): Plugin {
	return {
		name: 'anton-terminal',
		configureServer(server) {
			if (server.httpServer) routeUpgrades(server.httpServer as Server, SOCKET_PREFIXES);
		},
	};
}
