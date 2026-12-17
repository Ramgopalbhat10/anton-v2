import { type QueryClient, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { taskQueries } from '@/lib/task-queries';

let nextStopToken = 0;

/** When Stop was pressed on this page, when the server answered it, and which reply was stopped; `active` clears once a new reply starts while `replyId` remains until replaced so the stopped reply is never revived before settling. */
type Stopped = { token: number; active: boolean; at: number; answeredAt: number | null; replyId: string | null } | null;
const NONE: Stopped = null;

const key = (sessionId: string) => ['stopped', sessionId] as const;
const stopTimers = new Map<string, Set<ReturnType<typeof setTimeout>>>();

export function trackStopTimer(sessionId: string, timer: ReturnType<typeof setTimeout>): () => void {
	let set = stopTimers.get(sessionId);
	if (!set) stopTimers.set(sessionId, (set = new Set()));
	set.add(timer);
	return () => {
		set.delete(timer);
		if (set.size === 0 && stopTimers.get(sessionId) === set) stopTimers.delete(sessionId);
	};
}

export function cancelStopTimers(sessionId: string): void {
	const set = stopTimers.get(sessionId);
	if (!set) return;
	for (const timer of set) clearTimeout(timer);
	stopTimers.delete(sessionId);
}

export function markStopped(queryClient: QueryClient, sessionId: string, replyId?: string | null): number {
	cancelStopTimers(sessionId);
	const token = ++nextStopToken;
	queryClient.setQueryData<Stopped>(key(sessionId), () => ({ token, active: true, at: Date.now(), answeredAt: null, replyId: replyId ?? null }));
	return token;
}

export function markStopAnswered(queryClient: QueryClient, sessionId: string, token?: number): boolean {
	let answered = false;
	queryClient.setQueryData<Stopped>(key(sessionId), (stopped) => {
		if (stopped?.active && (token === undefined || stopped.token === token)) {
			answered = true;
			return { ...stopped, answeredAt: Date.now() };
		}
		return stopped ?? NONE;
	});
	return answered;
}

export function revertStopped(queryClient: QueryClient, sessionId: string, token: number): void {
	let reverted = false;
	queryClient.setQueryData<Stopped>(key(sessionId), (stopped) => {
		if (stopped?.active && stopped.token === token) {
			reverted = true;
			return NONE;
		}
		return stopped ?? NONE;
	});
	if (reverted) cancelStopTimers(sessionId);
}

export function clearStopped(queryClient: QueryClient, sessionId: string, forgetReply = false): void {
	cancelStopTimers(sessionId);
	queryClient.setQueryData<Stopped>(key(sessionId), (stopped) => (forgetReply ? NONE : stopped?.replyId ? { ...stopped, active: false } : NONE));
}

/**
 * True from the moment Stop is pressed until a later reply starts, so the composer and the header leave the running
 * state at once instead of waiting for the live stream and the task's next read to catch up. A reply that starts
 * after the stop clears it on the server (`stoppedAt`), so a read of the task made after Stop answered that shows it
 * working with no stop is a new reply; sending a message clears it here first.
 */
export function useStopped(sessionId: string): boolean {
	const queryClient = useQueryClient();
	const stopped = useQuery<Stopped>({ queryKey: key(sessionId), queryFn: () => NONE, enabled: false, staleTime: Infinity, initialData: NONE }).data ?? null;
	const session = useQuery(taskQueries.session(sessionId));
	const restarted = Boolean(stopped?.active && stopped.answeredAt && session.dataUpdatedAt > stopped.answeredAt && session.data?.working && !session.data.stoppedAt);
	useEffect(() => {
		if (restarted) clearStopped(queryClient, sessionId);
	}, [restarted, queryClient, sessionId]);
	return Boolean(stopped?.active && !restarted);
}

export function useStoppedReply(sessionId: string): string | null {
	return useQuery<Stopped>({ queryKey: key(sessionId), queryFn: () => NONE, enabled: false, staleTime: Infinity, initialData: NONE }).data?.replyId ?? null;
}

/** The agent's status with a stop this page made: running reads as idle until a later reply starts. */
export function afterStop<T extends string>(status: T, stopped: boolean): T | 'idle' {
	return stopped && (status === 'submitted' || status === 'streaming') ? 'idle' : status;
}
