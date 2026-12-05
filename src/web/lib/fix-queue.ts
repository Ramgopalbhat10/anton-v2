import { useSyncExternalStore } from 'react';

/**
 * Findings the user asked to fix while the agent was working, by number, per task. A Fix sent mid-reply would join the
 * reply in flight and change what it is doing; queued instead, they go as one message once the reply ends (`FixQueue`).
 * In memory: a reload drops the queue, which the tray shows plainly, rather than sending it later unseen.
 */
const queues = new Map<string, readonly number[]>();
const listeners = new Set<() => void>();
const NONE: readonly number[] = [];

const changed = () => listeners.forEach((listener) => listener());

export function queuedFixes(sessionId: string): readonly number[] {
	return queues.get(sessionId) ?? NONE;
}

export function toggleQueuedFix(sessionId: string, number: number): void {
	const queue = queuedFixes(sessionId);
	const next = queue.includes(number) ? queue.filter((entry) => entry !== number) : [...queue, number];
	if (next.length) queues.set(sessionId, next);
	else queues.delete(sessionId);
	changed();
}

export function clearQueuedFixes(sessionId: string): void {
	if (!queues.delete(sessionId)) return;
	changed();
}

function subscribe(listener: () => void) {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

export function useQueuedFixes(sessionId: string): readonly number[] {
	return useSyncExternalStore(subscribe, () => queuedFixes(sessionId));
}
