import { useSyncExternalStore } from 'react';

/**
 * The newest version of each page the thread has shown a card for. A page's frames load it under this version, so one
 * already open beside the chat, or as a thumbnail, reloads when the agent saves the page again.
 */
const revisions = new Map<string, number>();
const listeners = new Set<() => void>();

const keyOf = (sessionId: string, path: string) => `${sessionId}\n${path}`;

export function notePageRevision(sessionId: string, path: string, version: number): void {
	const key = keyOf(sessionId, path);
	if (!(version > (revisions.get(key) ?? 0))) return;
	revisions.set(key, version);
	for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

export function usePageRevision(sessionId: string, path: string): number {
	const key = keyOf(sessionId, path);
	return useSyncExternalStore(
		subscribe,
		() => revisions.get(key) ?? 0,
		() => 0,
	);
}
