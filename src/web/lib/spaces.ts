import { useQuery } from '@tanstack/react-query';
import { CircleAlert, CircleCheck, Clock, GitMerge, GitPullRequest, type IconComponent, MessageCircleQuestion, Moon } from '@/lib/icons';
import type { Tone } from '@/components/kit/instrument';
import { useCallback, useMemo } from 'react';
import { api, SAFETY_NET_MS } from '@/lib/api';
import type { Session } from '@/lib/api/sessions';
import { type Space, type SpaceTodo, THREAD_STATES, type ThreadState } from '@/lib/api/spaces';
import { threadState } from '../../core/thread-state';

/** Project daily usage is grouped by the UTC prefix of the stored ISO timestamp. */
export function projectUsageDays(now = new Date()) {
	return Array.from({ length: 14 }, (_, index) => new Date(now.getTime() - (13 - index) * 86_400_000).toISOString().slice(0, 10));
}

export function useSpaces() {
	return useQuery({ queryKey: ['spaces'], queryFn: api.spaces, refetchInterval: SAFETY_NET_MS });
}

/** One project's name, for a row that shows it: the row re-renders only when that name changes, not whenever the list refetches. */
export function useSpaceName(id: string | null | undefined): string | undefined {
	const select = useCallback((data: { spaces: Space[] }) => (id ? data.spaces.find((space) => space.id === id)?.name : undefined), [id]);
	return useQuery({ queryKey: ['spaces'], queryFn: api.spaces, refetchInterval: SAFETY_NET_MS, select, enabled: Boolean(id) }).data;
}

export function useSpace(id: string) {
	return useQuery({ queryKey: ['space', id], queryFn: () => api.space(id), refetchInterval: SAFETY_NET_MS });
}

const NO_TODOS: SpaceTodo[] = [];

export function useSpaceTodos(spaceId: string) {
	const query = useQuery({ queryKey: ['space-todos', spaceId], queryFn: () => api.spaceTodos(spaceId), refetchInterval: SAFETY_NET_MS });
	return { todos: query.data?.todos ?? NO_TODOS, isPending: query.isPending, isError: query.isError };
}

const NO_THREADS: Session[] = [];

/** Whether `useThreads` has its list yet, so a thread missing from it is gone (deleted, or moved out), not still loading. */
export const threadsLoaded = (threads: Session[]) => threads !== NO_THREADS;

/** A project's threads, newest first, from the task list every page keeps current; it keeps its identity until the tasks change, so its readers skip renders. */
export function useThreads(spaceId: string) {
	const sessions = useQuery({ queryKey: ['sessions'], queryFn: api.sessions, refetchInterval: SAFETY_NET_MS });
	const all = sessions.data?.sessions;
	const threads = useMemo(() => all?.filter((session) => session.spaceId === spaceId) ?? NO_THREADS, [all, spaceId]);
	return { threads, isPending: sessions.isPending, isError: sessions.isError };
}

export type StateLook = { label: string; short: string; tone: Tone; icon: IconComponent };

/** How each state shows: amber waits on you, blue works, emerald is ready, neutral is quiet. */
export const STATE_LOOK: Record<ThreadState, StateLook> = {
	waiting: { label: 'Waiting on you', short: 'Needs you', tone: 'attention', icon: MessageCircleQuestion },
	working: { label: 'Working', short: 'Working', tone: 'accent', icon: CircleCheck },
	queued: { label: 'Queued', short: 'Queued', tone: 'neutral', icon: Clock },
	review: { label: 'Ready for review', short: 'Review', tone: 'success', icon: GitPullRequest },
	landing: { label: 'Landing', short: 'Landing', tone: 'success', icon: GitMerge },
	idle: { label: 'Idle', short: 'Idle', tone: 'neutral', icon: Moon },
	resolved: { label: 'Done', short: 'Done', tone: 'neutral', icon: CircleCheck },
};

/** A failed thread waits on you too, but says so in red. */
export const failed = (thread: Session) => thread.status === 'error' || thread.pullRequest?.checks === 'failed';

/** As the server says; worked out the same way (src/core/thread-state.ts) when it does not. */
export const stateOf = (thread: Session): ThreadState =>
	thread.threadState ??
	threadState({
		working: thread.working,
		status: thread.status,
		asking: thread.asking ?? null,
		planMode: thread.planMode,
		plan: thread.plan ?? null,
		pullRequest: thread.pullRequest,
		prUrl: thread.prUrl,
		resolvedAt: thread.resolvedAt ?? null,
		brief: thread.brief ?? null,
		stoppedAt: thread.stoppedAt ?? null,
	});

export function groupByState(threads: Session[]): Array<{ state: ThreadState; threads: Session[] }> {
	const buckets = new Map<ThreadState, Session[]>();
	for (const thread of threads) {
		const state = stateOf(thread);
		let list = buckets.get(state);
		if (!list) {
			list = [];
			buckets.set(state, list);
		}
		list.push(thread);
	}
	const result: Array<{ state: ThreadState; threads: Session[] }> = [];
	for (const state of THREAD_STATES) {
		const list = buckets.get(state);
		if (list?.length) result.push({ state, threads: list });
	}
	return result;
}

export function threadActiveAt(thread: Session): string {
	let best = thread.createdAt;
	if (thread.checkpointAt && thread.checkpointAt > best) best = thread.checkpointAt;
	if (thread.lastInputAt && thread.lastInputAt > best) best = thread.lastInputAt;
	return best;
}

export const STOPPED_LINE = 'You stopped it before it finished.';

/** One line about the thread: its question when it waits on you, else its last words, else its brief. */
export function threadLine(thread: Session, markdown = false): string {
	if (thread.status === 'error') return thread.errorMessage ?? 'The thread failed.';
	// A resolved thread is done: a question left from before it closed is not its line any more.
	if (thread.asking && !thread.resolvedAt) return thread.asking;
	if (thread.stoppedAt && !thread.resolvedAt && !thread.working) return STOPPED_LINE;
	const text = thread.lastReply ?? thread.brief ?? thread.handingBrief ?? thread.lastInput ?? '';
	// A heading only names what follows, so the first line of prose is preferred.
	const lines = text.split('\n').filter((entry) => entry.trim() && !/^\s*(?:---+|\|)/.test(entry));
	const plain = (entry: string) => {
		const line = entry.replace(/^\s*(?:[-*+]|\d+\.)\s+/, '').replace(/^#+\s*/, '').trim();
		return markdown ? line : line.replace(/[*_`]+/g, '');
	};
	const prose = lines.find((entry) => !/^\s*#/.test(entry));
	return plain(prose ?? lines[0] ?? '');
}

/** Each thread keeps its own open panels, in the browser. */
const panelsKey = (threadId: string) => `anton.thread-panels.${threadId}`;

export type ThreadPanels<Name extends string> = { tabs: Name[]; active: Name | null; open: boolean };

export function readThreadPanels<Name extends string>(threadId: string, fallback: ThreadPanels<Name>): ThreadPanels<Name> {
	try {
		const saved = JSON.parse(localStorage.getItem(panelsKey(threadId)) ?? 'null') as ThreadPanels<Name> | null;
		return saved && Array.isArray(saved.tabs) ? { ...fallback, ...saved } : fallback;
	} catch {
		return fallback;
	}
}

export function saveThreadPanels<Name extends string>(threadId: string, panels: ThreadPanels<Name>): void {
	try {
		localStorage.setItem(panelsKey(threadId), JSON.stringify(panels));
	} catch {
		// Storage is a convenience; panels still work without it.
	}
}

/** One thread's line in a coordinator report; `started` says who started it just now, when the coordinator did not. */
export type Report = { id: string; title: string; state: ThreadState; text: string; started: 'you' | 'routine' | null; brief?: string; pr?: string; refresh?: boolean };

export function parseReports(text: string): Report[] | null {
	const match = /^\s*<thread-reports>([\s\S]*)<\/thread-reports>\s*$/.exec(text);
	if (!match) return null;
	const unescape = (value: string) => value.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
	const reports: Report[] = [];
	for (const line of match[1].matchAll(/<thread ([^>]*?)(?:\/>|>([\s\S]*?)<\/thread>)/g)) {
		const attrs = Object.fromEntries([...line[1].matchAll(/(\w+)="([^"]*)"/g)].map(([, key, value]) => [key, unescape(value)]));
		const state = (THREAD_STATES as readonly string[]).includes(attrs.state) ? (attrs.state as ThreadState) : 'idle';
		const pr = attrs.pr?.match(/^#\d+\b/)?.[0];
		reports.push({
			id: attrs.id ?? '', title: attrs.title ?? 'A thread', state, text: unescape(line[2] ?? attrs.asks ?? '').trim(),
			started: attrs.started === 'you' || attrs.started === 'routine' ? attrs.started : null,
			...(attrs.brief ? { brief: attrs.brief } : {}), ...(pr ? { pr } : {}), ...(attrs.refresh === 'true' ? { refresh: true } : {}),
		});
	}
	return reports;
}
