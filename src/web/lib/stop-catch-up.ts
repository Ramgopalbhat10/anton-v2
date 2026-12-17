import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { stoppingNow } from '@/lib/now-text';
import { cancelStopTimers, markStopAnswered, markStopped, revertStopped, trackStopTimer } from '@/lib/stopped';
import { readTaskAgain, showStopped } from '@/lib/working';

/**
 * Stop shows at once: the composer and the header leave the running state (`useStopped`) and the task reads as
 * stopped wherever it is listed. Once Stop answers, the reply has settled on the server, so the page reads the task
 * and the conversation again, then once more later: a live stream that fell behind kept the thread on "Waiting on the
 * browser agent" long after the server had stopped.
 */
export const CATCH_UP_MS = [1_000, 5_000] as const;

export function useStopCatchUp(sessionId: string, refresh: () => void) {
	const queryClient = useQueryClient();
	const refreshNow = useRef(refresh);
	const mountedSession = useRef<string | null>(sessionId);
	useLayoutEffect(() => {
		refreshNow.current = refresh;
	}, [refresh]);
	useEffect(() => {
		mountedSession.current = sessionId;
		return () => {
			mountedSession.current = null;
			cancelStopTimers(sessionId);
		};
	}, [sessionId]);
	return useCallback(
		async (stop: () => Promise<void>, replyId?: string | null) => {
			const token = markStopped(queryClient, sessionId, replyId);
			queryClient.setQueryData(['now', sessionId], { now: stoppingNow() });
			void queryClient.cancelQueries({ queryKey: ['waiting', sessionId], exact: true });
			queryClient.setQueryData(['waiting', sessionId], { messages: [] });
			void showStopped(queryClient, sessionId);
			try {
				await stop();
			} catch (error) {
				revertStopped(queryClient, sessionId, token);
				readTaskAgain(queryClient, sessionId);
				void queryClient.invalidateQueries({ queryKey: ['now', sessionId] });
				void queryClient.invalidateQueries({ queryKey: ['waiting', sessionId] });
				throw error;
			}
			const stillStopped = markStopAnswered(queryClient, sessionId, token);
			readTaskAgain(queryClient, sessionId);
			void queryClient.invalidateQueries({ queryKey: ['waiting', sessionId] });
			if (!stillStopped || mountedSession.current !== sessionId) return;
			for (const ms of CATCH_UP_MS) {
				let remove: () => void = () => undefined;
				const timer = setTimeout(() => {
					remove();
					refreshNow.current();
					readTaskAgain(queryClient, sessionId);
					void queryClient.invalidateQueries({ queryKey: ['now', sessionId] });
					void queryClient.invalidateQueries({ queryKey: ['waiting', sessionId] });
					void queryClient.invalidateQueries({ queryKey: ['subagents', sessionId] });
				}, ms);
				remove = trackStopTimer(sessionId, timer);
			}
		},
		[queryClient, sessionId],
	);
}
