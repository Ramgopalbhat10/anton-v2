import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';
import type { MessageQueue } from '../../core/queued-messages';
import { taskQueries } from '@/lib/task-queries';

const EMPTY: MessageQueue = { messages: [], held: null };

/** Messages waiting for the reply in progress to end; the server sends them, so they go with this page closed. */
export function useMessageQueue(sessionId: string): MessageQueue {
	return useQuery(taskQueries.queue(sessionId)).data ?? EMPTY;
}

/** Runs a change to the queue and shows the queue it answers with; one refused is read again, since it moved on. */
export function useQueueChange(sessionId: string) {
	const queryClient = useQueryClient();
	return useCallback(
		async (change: () => Promise<MessageQueue>) => {
			const { queryKey } = taskQueries.queue(sessionId);
			try {
				const next = await change();
				// A read begun before the change would put the old queue back.
				await queryClient.cancelQueries({ queryKey });
				queryClient.setQueryData(queryKey, next);
			} catch (error) {
				void queryClient.invalidateQueries({ queryKey });
				throw error;
			}
		},
		[queryClient, sessionId],
	);
}
