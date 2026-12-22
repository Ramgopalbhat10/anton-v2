import type { FetchQueryOptions, QueryClient } from '@tanstack/react-query';
import { prefetchWindow } from '@/lib/early-window';
import { taskQueries } from '@/lib/task-queries';

/**
 * What a task page always reads besides the task itself: its conversation and what the composer and thread read. Started
 * from the route's loader, these went out three round trips later, one wave after another, as each component mounted.
 * Its own chunk, so the Home entry does not carry it.
 */
export function prefetchTaskReads(queryClient: QueryClient, id: string) {
	prefetchWindow(`/api/agents/coder/${id}`);
	const reads = [taskQueries.waiting, taskQueries.joins, taskQueries.todos, taskQueries.budget, taskQueries.context] as unknown as Array<(id: string) => FetchQueryOptions>;
	for (const read of reads) void queryClient.prefetchQuery({ ...read(id), staleTime: 15_000 });
}

/** The project's own conversation, which its page opens on. */
export const prefetchProjectReads = (spaceId: string) => prefetchWindow(`/api/agents/coordinator/${spaceId}`);
