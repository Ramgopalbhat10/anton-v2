import { Hash, type IconComponent, List, Workflow } from '@/lib/icons';

/** Ways to work in one project. A view only changes what the page shows; it never starts, moves or copies work. */
export const WORKSPACE_VIEWS = [
	{ id: 'classic', label: 'Classic', description: 'Delegate through one conversation', icon: Workflow },
	{ id: 'list', label: 'List', description: 'Filter work and act on several at once', icon: List },
	{ id: 'channels', label: 'Channels', description: 'Talk to a coordinator beside its work', icon: Hash },
] as const satisfies ReadonlyArray<{ id: string; label: string; description: string; icon: IconComponent }>;

export type WorkspaceViewId = (typeof WORKSPACE_VIEWS)[number]['id'];
export type WorkspaceView = (typeof WORKSPACE_VIEWS)[number];

export const isWorkspaceView = (value: unknown): value is WorkspaceViewId => WORKSPACE_VIEWS.some((view) => view.id === value);

export const workspaceView = (id: WorkspaceViewId): WorkspaceView => WORKSPACE_VIEWS.find((view) => view.id === id)!;

/** Versioned, so a later shape can read this one rather than throwing it away. */
type SavedPreference = { version: 1; defaultView: WorkspaceViewId };

const preferenceKey = (spaceId: string) => `anton.project-workspace.${spaceId}`;
/** The view a tab last showed in a project, so leaving a thread goes back to it rather than to the default. */
const originKey = (spaceId: string) => `anton.project-origin.${spaceId}`;

export function readDefaultView(spaceId: string): WorkspaceViewId {
	try {
		const saved = JSON.parse(localStorage.getItem(preferenceKey(spaceId)) ?? 'null') as Partial<SavedPreference> | null;
		return saved?.version === 1 && isWorkspaceView(saved.defaultView) ? saved.defaultView : 'classic';
	} catch {
		return 'classic';
	}
}

export function saveDefaultView(spaceId: string, view: WorkspaceViewId): void {
	try {
		localStorage.setItem(preferenceKey(spaceId), JSON.stringify({ version: 1, defaultView: view } satisfies SavedPreference));
	} catch {
		// Storage is a convenience; the view still opens from its link.
	}
}

/** A view named in the address wins; a bare project address opens your default for that project. */
export function resolveView(fromUrl: unknown, spaceId: string): WorkspaceViewId {
	return isWorkspaceView(fromUrl) ? fromUrl : readDefaultView(spaceId);
}

export function rememberOrigin(spaceId: string, view: WorkspaceViewId, channel?: string): void {
	try {
		sessionStorage.setItem(originKey(spaceId), view);
		if (view === 'channels' && channel) sessionStorage.setItem(`${originKey(spaceId)}.channel`, channel);
		else sessionStorage.removeItem(`${originKey(spaceId)}.channel`);
	} catch {
		// Without storage, leaving a thread opens the default view.
	}
}

export function readOriginChannel(spaceId: string): string | undefined {
	try {
		return sessionStorage.getItem(`${originKey(spaceId)}.channel`) ?? undefined;
	} catch {
		return undefined;
	}
}

export function readOrigin(spaceId: string): WorkspaceViewId | undefined {
	try {
		const saved = sessionStorage.getItem(originKey(spaceId));
		return isWorkspaceView(saved) ? saved : undefined;
	} catch {
		return undefined;
	}
}

declare module '@tanstack/history' {
	interface HistoryState {
		/** Set on a project page entry that is a return: from a thread's back link or Escape, or Back to a page already shown. */
		projectReturn?: boolean;
	}
}

/** History state for going back to a project: it keeps the resource tab you left open there, where a link would show the view's work. */
export const RETURN_FROM_THREAD = { projectReturn: true } as const;
