import { EventEmitter } from 'node:events';
import type { AgentNow } from './agent-now.ts';
import type { Join } from './joins.ts';
import type { UiSpec } from './ui-spec.ts';

export type ShowPreview = { toolCallId: string; spec: UiSpec };

/** What changed, so open pages refetch only that. What an agent is doing this moment comes whole, as it changes too often to fetch. */
export type Change =
	| { kind: 'sessions' }
	| { kind: 'task'; id: string; what: 'state' | 'meta' | 'usage' | 'files' | 'browser' | 'computer' | 'subagents' | 'todos' | 'scripts' | 'joins' | 'mail' | 'approvals' | 'pr-metadata' | 'settled' | 'findings' | 'skills' | 'queue' | 'secrets' }
	| { kind: 'subscriptions' }
	/** A pull request's skill credits were written (Settings › Skills › Usage). */
	| { kind: 'skill-insights' }
	/** A skill's with-and-without replays moved on. */
	| { kind: 'skill-evals'; skill: string }
	| { kind: 'setup' }
	| { kind: 'connectors' }
	| { kind: 'plugins' }
	| { kind: 'models' }
	/** A marketplace's catalog was refreshed behind the copy a page shows. */
	| { kind: 'catalog' }
	| { kind: 'spaces' }
	| { kind: 'space'; id: string; what: 'threads' | 'files' | 'settings' | 'todos' | 'channels' | 'digest' }
	| { kind: 'automations' }
	| { kind: 'notifications' }
	/** The added repos (`/api/projects`): settings, memory, prepared image. */
	| { kind: 'projects' }
	/** General settings (`/api/settings/general`). */
	| { kind: 'general' }
	| { kind: 'advanced' }
	/** `from` is the copy that saved, so it skips its own echo. */
	| { kind: 'page'; id: string; path: string; version: number; from: string }
	| { kind: 'apps' }
	| { kind: 'app-call'; clientId: string; chatSessionId: string; callId: string; op: 'tool' | 'snapshot'; tool?: string; args?: Record<string, unknown> }
	| { kind: 'app-cancel'; clientId: string; callId: string }
	| { kind: 'app-approval'; clientId: string; chatSessionId: string; approval: { id: string; appTitle: string; tool: string; args: Record<string, unknown> } | null }
	| { kind: 'now'; id: string; now: AgentNow | null }
	| { kind: 'join'; id: string; join: Join }
	| { kind: 'show-preview'; id: string; preview: ShowPreview | null };

const bus = new EventEmitter().setMaxListeners(0);

export function announce(change: Change): void {
	bus.emit('change', change);
}

export function onChange(listener: (change: Change) => void): () => void {
	bus.on('change', listener);
	return () => void bus.off('change', listener);
}
