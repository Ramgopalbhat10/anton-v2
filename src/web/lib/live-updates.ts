import { focusManager, type Query, type QueryClient, type QueryKey, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import type { AgentNow, Join, Session } from '@/lib/api/sessions';
import { clearAllShowPreviews, setShowPreview, type ShowPreview } from '@/lib/show-preview';
import { taskQueries } from '@/lib/task-queries';

type Change =
	| { kind: 'sessions' }
	| { kind: 'task'; id: string; what: 'state' | 'usage' | 'files' | 'browser' | 'computer' | 'subagents' | 'todos' | 'scripts' | 'joins' | 'mail' | 'approvals' | 'pr-metadata' | 'settled' | 'findings' | 'meta' | 'skills' | 'queue' | 'secrets' }
	| { kind: 'subscriptions' }
	| { kind: 'skill-insights' }
	| { kind: 'skill-evals'; skill: string }
	| { kind: 'setup' }
	| { kind: 'connectors' }
	| { kind: 'plugins' }
	| { kind: 'models' }
	| { kind: 'catalog' }
	| { kind: 'spaces' }
	| { kind: 'space'; id: string; what: 'threads' | 'files' | 'settings' | 'todos' | 'channels' | 'digest' }
	| { kind: 'automations' }
	| { kind: 'notifications' }
	| { kind: 'projects' }
	| { kind: 'general' }
	| { kind: 'advanced' }
	| PageChange
	| { kind: 'apps' }
	| AppBridgeEvent
	/** What a task's agent is doing this moment, sent whole as it changes too often to refetch. */
	| { kind: 'now'; id: string; now: AgentNow | null }
	/** Where a mid-reply message was read, pushed at once so the page places it before the continuation streams. */
	| { kind: 'join'; id: string; join: Join }
	/** Live streaming components of a `show` card while the model is still writing its tool call. */
	| { kind: 'show-preview'; id: string; preview: ShowPreview | null };

export type AppBridgeEvent =
	| { kind: 'app-call'; clientId: string; chatSessionId: string; callId: string; op: 'tool' | 'snapshot'; tool?: string; args?: Record<string, unknown> }
	| { kind: 'app-cancel'; clientId: string; callId: string }
	| { kind: 'app-approval'; clientId: string; chatSessionId: string; approval: { id: string; appTitle: string; tool: string; args: Record<string, unknown> } | null };

const appBridgeListeners = new Set<(event: AppBridgeEvent) => void>();

export function onAppBridgeEvent(listener: (event: AppBridgeEvent) => void): () => void {
	appBridgeListeners.add(listener);
	return () => void appBridgeListeners.delete(listener);
}

export type PageChange = { kind: 'page'; id: string; path: string; version: number; from: string };

const pageListeners = new Set<(change: PageChange) => void>();

export function onPageChange(listener: (change: PageChange) => void): () => void {
	pageListeners.add(listener);
	return () => void pageListeners.delete(listener);
}

/** What of a task is one read of its own, under the same name. */
const ONE_READ = new Set<string>(['browser', 'computer', 'subagents', 'scripts', 'todos', 'queue', 'joins', 'mail', 'pr-metadata', 'settled']);

/** The queries each change makes stale. Keys match by prefix, so ['file', id] covers every open file. */
export function staleFor(change: Exclude<Change, { kind: 'now' | 'join' | 'show-preview' | 'app-call' | 'app-cancel' | 'app-approval' }>): QueryKey[] {
	// The pages themselves fetch their state; only the Artifacts and Apps pages move.
	if (change.kind === 'page') return [['artifacts'], ['apps'], ['app']];
	if (change.kind === 'apps') return [['apps'], ['app'], ['artifacts']];
	// A sign-in finishing, or a plan's models changing, changes what the model picker offers.
	if (change.kind === 'subscriptions') return [['subscriptions'], ['models'], ['image-models'], ['setup'], ['connections'], ['health']];
	if (change.kind === 'setup') return [['setup'], ['connections'], ['subscriptions'], ['models'], ['image-models'], ['health'], ['compute']];
	if (change.kind === 'models') return [['models'], ['image-models']];
	if (change.kind === 'catalog') return [['catalog']];
	if (change.kind === 'notifications') return [['notifications'], ['recap']];
	if (change.kind === 'projects') return [['projects']];
	if (change.kind === 'general') return [['general-settings'], ['models']];
	if (change.kind === 'advanced') return [['advanced-settings']];
	if (change.kind === 'connectors') return [['connectors'], ['connections'], ['sealed-secrets'], ['mcp-tools']];
	if (change.kind === 'plugins') return [['plugins'], ['plugin-preview'], ['skills']];
	if (change.kind === 'automations') return [['automations'], ['space-automations']];
	// Projects count their threads by state, and Reviews lists tasks by their pull request, so a change to any task can move them.
	if (change.kind === 'sessions') return [['sessions'], ['budget'], ['usage'], ['compute'], ['spaces'], ['space'], ['space-todos'], ['space-replies'], ['artifacts'], ['apps'], ['app'], ['reviews']];
	if (change.kind === 'spaces') return [['spaces'], ['space']];
	if (change.kind === 'space' && change.what === 'files') return [['space-files', change.id]];
	if (change.kind === 'space' && change.what === 'todos') return [['space-todos', change.id]];
	if (change.kind === 'space' && change.what === 'channels') return [['space-channels', change.id]];
	if (change.kind === 'space' && change.what === 'digest') return [['space-digest', change.id], ['space-usage', change.id]];
	if (change.kind === 'space' && change.what === 'settings') return [['spaces'], ['space', change.id], ['space-automations', change.id]];
	// A to-do's state follows its threads, so a change to them can move it.
	if (change.kind === 'space') return [['spaces'], ['space', change.id], ['sessions'], ['space-usage', change.id], ['space-todos', change.id], ['space-replies', change.id]];
	if (change.kind === 'task' && ONE_READ.has(change.what)) return [[change.what, change.id]];
	if (change.kind === 'task' && change.what === 'approvals') return [['tool-approvals', change.id]];
	if (change.kind === 'task' && change.what === 'skills') return [['skill-usage', change.id]];
	if (change.kind === 'task' && change.what === 'secrets') return [['chat-secrets', change.id]];
	if (change.kind === 'skill-insights') return [['skill-insights'], ['skill-detail']];
	if (change.kind === 'skill-evals') return [['skill-evals', change.skill]];
	// Reviews counts each pull request's open findings.
	if (change.kind === 'task' && change.what === 'findings') return [['findings', change.id], ['reviews']];
	// A title or pin shows on the project board too, which reads its threads with the project (`['space', id]`).
	if (change.kind === 'task' && change.what === 'meta') return [['session', change.id], ['space']];
	// A model turn ended: the context meter, and what the task and the day have spent, moved. Its tool calls send their own `files`.
	// The task's row in the list is read again on its own (`rowsFor`): a reply makes a model turn every few seconds.
	if (change.kind === 'task' && change.what === 'usage') return [['context', change.id], ['session', change.id], ['budget'], ['usage'], ['space-usage']];
	const files: QueryKey[] = [['changes', change.id], ['files', change.id], ['file', change.id], ['outputs', change.id], ['stored-outputs', change.id], ['previews', change.id], ['artifacts'], ['apps'], ['app']];
	if (change.what === 'files') return files;
	return [
		['sessions'],
		['spaces'],
		['space'],
		// A reply ending writes its last reply, which the project page reads whole.
		['space-replies'],
		['budget'],
		['usage'],
		// A reply's spend: which project it counts toward is the server's to know.
		['space-usage'],
		['compute'],
		['reviews'],
		['session', change.id],
		// A reply starting or ending reads the messages waiting for it, or drops them on a Stop.
		['waiting', change.id],
		// Why the queue waits follows the reply: stopped, failed, or ended on a question.
		['queue', change.id],
		['context', change.id],
		['checkpoints', change.id],
		['pull-request', change.id],
		['pulls', change.id],
		['pull', change.id],
		// The sandbox starting or stopping starts or ends its desktop.
		['computer', change.id],
		...files,
	];
}

/** Tasks whose row in the list a change moves, read alone and written into the list rather than reading the whole list again. */
export function rowsFor(change: Exclude<Change, { kind: 'now' | 'join' | 'show-preview' | 'app-call' | 'app-cancel' | 'app-approval' }>): string[] {
	return change.kind === 'task' && (change.what === 'usage' || change.what === 'meta') ? [change.id] : [];
}

/** Changes that land together refetch once. */
const SETTLE_MS = 300;

export function refetcher(queryClient: QueryClient) {
	const pending = new Map<string, QueryKey>();
	const rows = new Set<string>();
	let timer: ReturnType<typeof setTimeout> | null = null;
	const schedule = (keys: QueryKey[], ids: string[] = []) => {
		for (const key of keys) pending.set(JSON.stringify(key), key);
		for (const id of ids) rows.add(id);
		timer ??= setTimeout(() => {
			timer = null;
			for (const key of pending.values()) void queryClient.invalidateQueries({ queryKey: key });
			pending.clear();
			const list = queryClient.getQueryData<{ sessions: Session[] }>(['sessions']);
			// Joins a read the invalidation above started for an open task; `keepTasksInStep` writes the answer into the list.
			for (const id of rows) if (list?.sessions.some((session) => session.id === id)) void queryClient.fetchQuery({ ...taskQueries.session(id), staleTime: 0 }).catch(() => undefined);
			rows.clear();
		}, SETTLE_MS);
	};
	const cancel = () => {
		if (timer !== null) {
			clearTimeout(timer);
			timer = null;
		}
		pending.clear();
		rows.clear();
	};
	return Object.assign(schedule, { cancel });
}

/** Back from this long away, a page reads again what it shows: a phone may have frozen the page and its stream meanwhile. */
export const AWAY_REFETCH_MS = 60_000;

/** `openedAt`: when the event stream last connected, or when the page came back from long enough away to doubt it. */
const stream = { open: false, openedAt: 0, hiddenAt: 0 };

/**
 * Reads the event stream keeps current: everything that changes them on the server sends an event, which marks them
 * stale at once. While the stream is up, a page that shows one reads the copy already here instead of asking again.
 * Data the server can change without an event (GitHub, the sandbox's files, the model catalog) is not in it.
 */
export const LIVE_KEYS: ReadonlySet<string> = new Set([
	'sessions',
	'session',
	'spaces',
	'space',
	'space-todos',
	'space-channels',
	'space-digest',
	'space-usage',
	'space-files',
	'space-replies',
	'budget',
	'usage',
	'notifications',
	'recap',
	'setup',
	'connectors',
	'sealed-secrets',
	'subscriptions',
	'automations',
	'space-automations',
	'artifacts',
	'apps',
	'projects',
	'general-settings',
	'advanced-settings',
	'health',
	'context',
	'waiting',
	'queue',
	'checkpoints',
	'joins',
	'todos',
	'subagents',
	'scripts',
	'mail',
	'tool-approvals',
	'settled',
	'findings',
	// What a task saved (its checkpoint and kept files) changes only by its own writes, each sending `files` or `state`.
	'stored-outputs',
]);

/** A safety net for a change that sends no event (a day ending, a limit set on another device): kept reads are read again after this long. */
export const LIVE_FRESH_MS = 5 * 60_000;

/**
 * How long a read stays fresh. One the stream keeps current, read since it connected, stays fresh for `LIVE_FRESH_MS`
 * while the stream is up; anything else for `fallback`. An event, or the stream dropping, still reads it again.
 */
export function liveStaleTime(query: Pick<Query, 'queryKey' | 'state'>, fallback: number): number {
	const root = query.queryKey[0];
	if (!stream.open || typeof root !== 'string' || !LIVE_KEYS.has(root)) return fallback;
	return query.state.dataUpdatedAt >= stream.openedAt ? LIVE_FRESH_MS : fallback;
}

/** For tests: the stream as `useLiveUpdates` last saw it. */
export function setStreamForTest(open: boolean, openedAt = Date.now()) {
	stream.open = open;
	stream.openedAt = openedAt;
}

/** Coming back to the tab refetches only when changes may have been missed; while the stream is up its events kept the page current. */
export function refetchOnReturn(awayMs: number, streamOpen: boolean): boolean {
	return !streamOpen || awayMs >= AWAY_REFETCH_MS;
}

/** Replaces TanStack's refetch on every return to the tab. */
export function installReturnRefetch(): void {
	focusManager.setEventListener((handleFocus) => {
		const changed = () => {
			if (document.visibilityState === 'hidden') {
				stream.hiddenAt = Date.now();
				return;
			}
			if (refetchOnReturn(stream.hiddenAt ? Date.now() - stream.hiddenAt : 0, stream.open)) {
				// The stream may have been frozen with the page: what it kept current is read again, not trusted.
				stream.openedAt = Date.now();
				handleFocus();
			}
			stream.hiddenAt = 0;
		};
		document.addEventListener('visibilitychange', changed);
		return () => document.removeEventListener('visibilitychange', changed);
	});
}

export function applyJoinUpdate(queryClient: QueryClient, id: string, join: Join): void {
	queryClient.setQueryData<{ joins: Join[] }>(['joins', id], (current) => {
		// Only update an already-loaded cache so an unopened task still fetches its persisted joins from the server.
		if (!current) return current;
		if (current.joins.some((item) => item.at === join.at && item.text === join.text && item.afterTool === join.afterTool && item.hostSubmissionId === join.hostSubmissionId)) return current;
		return { joins: [...current.joins, join].slice(-50) };
	});
}

/** Refetches just what the server says changed; after a dropped connection everything is refetched, since changes may have been missed. */
export function useLiveUpdates() {
	const queryClient = useQueryClient();
	useEffect(() => {
		const refetch = refetcher(queryClient);
		const events = new EventSource('/api/events');
		let dropped = false;
		events.onmessage = (event) => {
			const change = JSON.parse(event.data) as Change;
			if (change.kind === 'now') {
				queryClient.setQueryData(['now', change.id], { now: change.now });
				if (change.now === null) setShowPreview(change.id, null);
				return;
			}
			if (change.kind === 'join') {
				applyJoinUpdate(queryClient, change.id, change.join);
				return;
			}
			if (change.kind === 'show-preview') {
				setShowPreview(change.id, change.preview);
				return;
			}
			if (change.kind === 'app-call' || change.kind === 'app-cancel' || change.kind === 'app-approval') {
				for (const listener of appBridgeListeners) listener(change);
				return;
			}
			if (change.kind === 'page') for (const listener of pageListeners) listener(change);
			refetch(staleFor(change), rowsFor(change));
		};
		events.onerror = () => {
			dropped = true;
			stream.open = false;
			clearAllShowPreviews();
		};
		events.onopen = () => {
			if (dropped) {
				clearAllShowPreviews();
				void queryClient.invalidateQueries();
			}
			dropped = false;
			stream.open = true;
			// Reads from before now may predate the events this stream will carry, so they are not kept on its word.
			stream.openedAt = Date.now();
		};
		return () => {
			stream.open = false;
			clearAllShowPreviews();
			refetch.cancel();
			events.close();
		};
	}, [queryClient]);
}
