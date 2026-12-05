import { createContext, useSyncExternalStore } from 'react';
import type { PanelName } from '@/components/workspace/panels';
import type { ChangesScope } from '@/lib/api/workspace';

/** Shows one of the task's workspace panels, opening the workspace if it is closed. */
export const ShowPanel = createContext<(name: PanelName) => void>(() => undefined);

export type PullSectionName = 'changes' | 'description' | 'bugs' | 'discussion' | 'commits' | 'checks';
type PullSectionFocus = { section: PullSectionName; at: number };

const pullSections = new Map<string, PullSectionFocus>();
const pullSectionListeners = new Set<() => void>();

function subscribePullSection(listener: () => void) {
	pullSectionListeners.add(listener);
	return () => void pullSectionListeners.delete(listener);
}

/** Asks the PR panel to open one section once; `at` lets the same ask land again. */
export function focusPullSection(sessionId: string, section: PullSectionName): void {
	pullSections.set(sessionId, { section, at: Date.now() });
	for (const listener of pullSectionListeners) listener();
}

export function clearFocusedPullSection(sessionId: string, at: number): void {
	if (pullSections.get(sessionId)?.at !== at) return;
	pullSections.delete(sessionId);
	for (const listener of pullSectionListeners) listener();
}

export function useFocusedPullSection(sessionId: string): PullSectionFocus | null {
	return useSyncExternalStore(subscribePullSection, () => pullSections.get(sessionId) ?? null);
}

/** A place in the task's files a reply points at: a repository file in Files, or a changed file in Changes. */
/** `thread`: the host thread a jump is for, whose card may sit elsewhere than `line`. */
export type FileFocus = { path: string; line?: number; side?: 'old' | 'new' | null; thread?: string; at: number };

const fileFocus = new Map<string, FileFocus>();
const changeFocus = new Map<string, FileFocus>();
const focusListeners = new Set<() => void>();

function subscribeFocus(listener: () => void) {
	focusListeners.add(listener);
	return () => void focusListeners.delete(listener);
}

/** Opens a file in the Files panel at a line; `at` makes asking again for the same place open it again. */
export function focusFile(sessionId: string, path: string, line?: number): void {
	fileFocus.set(sessionId, { path, line, at: Date.now() });
	for (const listener of focusListeners) listener();
}

export function focusChange(sessionId: string, path: string, line?: number, side?: 'old' | 'new' | null, thread?: string): void {
	changeFocus.set(sessionId, { path, line, side, thread, at: Date.now() });
	for (const listener of focusListeners) listener();
}

export function useFocusedFile(sessionId: string): FileFocus | null {
	return useSyncExternalStore(subscribeFocus, () => fileFocus.get(sessionId) ?? null);
}

export function useFocusedChange(sessionId: string | undefined): FileFocus | null {
	return useSyncExternalStore(subscribeFocus, () => (sessionId ? (changeFocus.get(sessionId) ?? null) : null));
}

/** The subagent run the Agents panel shows, per task; null shows the list. */
const focused = new Map<string, string | null>();
const listeners = new Set<() => void>();

export function focusRun(sessionId: string, runId: string | null): void {
	focused.set(sessionId, runId);
	for (const listener of listeners) listener();
}

function subscribeFocusedRun(listener: () => void) {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

export function useFocusedRun(sessionId: string): string | null {
	return useSyncExternalStore(subscribeFocusedRun, () => focused.get(sessionId) ?? null);
}

/** Which changes the Changes panel shows, per task: the unpushed work, or the whole branch. */
const changesScope = new Map<string, ChangesScope>();
const scopeListeners = new Set<() => void>();

export function setChangesScope(sessionId: string, scope: ChangesScope): void {
	changesScope.set(sessionId, scope);
	for (const listener of scopeListeners) listener();
}

function subscribeChangesScope(listener: () => void) {
	scopeListeners.add(listener);
	return () => {
		scopeListeners.delete(listener);
	};
}

export function useChangesScope(sessionId: string): ChangesScope {
	return useSyncExternalStore(subscribeChangesScope, () => changesScope.get(sessionId) ?? 'unpushed');
}
