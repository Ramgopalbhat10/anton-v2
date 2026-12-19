import { useSyncExternalStore } from 'react';
import type { UiSpec } from '../../core/ui-spec';

export type ShowPreview = { toolCallId: string; spec: UiSpec };

const previews = new Map<string, ShowPreview>();
const listeners = new Set<() => void>();

export function setShowPreview(sessionId: string, preview: ShowPreview | null): void {
	if (!preview) {
		if (!previews.has(sessionId)) return;
		previews.delete(sessionId);
	} else {
		previews.set(sessionId, preview);
	}
	for (const listener of listeners) listener();
}

export function clearAllShowPreviews(): void {
	if (previews.size === 0) return;
	previews.clear();
	for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

export function useShowPreview(sessionId: string): ShowPreview | null {
	return useSyncExternalStore(
		subscribe,
		() => previews.get(sessionId) ?? null,
		() => null,
	);
}
