import { queryOptions, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';
import type { MessageQueue } from '../../core/queued-messages';
import { queueApi } from '@/lib/api/queue';

const EMPTY: MessageQueue = { messages: [], held: null };

export const queueQuery = (id: string) => queryOptions({ queryKey: ['queue', id], queryFn: () => queueApi.queue(id) });

/** Messages waiting for the reply in progress to end; the server sends them, so they go with this page closed. */
export function useMessageQueue(sessionId: string): MessageQueue {
	return useQuery(queueQuery(sessionId)).data ?? EMPTY;
}

/**
 * Runs a change to the queue, then reads the queue again. What the change answered with is never shown: the server may have
 * sent a message, or another page changed the queue, while that answer was on its way.
 */
export function useQueueChange(sessionId: string) {
	const queryClient = useQueryClient();
	return useCallback(
		async (change: () => Promise<unknown>) => {
			const { queryKey } = queueQuery(sessionId);
			try {
				await change();
			} catch (error) {
				// Not waited for: the draft goes back at once, even with no connection.
				void queryClient.invalidateQueries({ queryKey });
				throw error;
			}
			// Drops a read begun before the change, which would put the old queue back.
			await queryClient.invalidateQueries({ queryKey });
		},
		[queryClient, sessionId],
	);
}
