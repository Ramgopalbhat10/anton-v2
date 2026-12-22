import { type Query, useQueries, useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
import { api } from '@/lib/api';
import { liveStaleTime } from '@/lib/live-updates';
import type { Output } from '@/lib/api/outputs';
import type { Session } from '@/lib/api/sessions';
import type { ViewerItem } from '@/lib/viewer';
import { outputLinkPath } from '../../core/outputs';

/** The threads whose files the project reads, newest first; the Library lists as many. */
export const LISTED_THREADS = 24;

/** A thread's Library without the files you attached, newest first. */
export const madeBy = (outputs: Output[] | undefined): Output[] => (outputs ?? []).filter((output) => !output.path.startsWith('uploads/')).sort((a, b) => b.mtimeMs - a.mtimeMs);

/** One thread's Library, shared with its Library panel's own query. */
export function useThreadOutputs(sessionId: string): Output[] {
	const outputs = useQuery({ queryKey: ['outputs', sessionId], queryFn: () => api.outputs(sessionId), staleTime: 30_000 });
	return useMemo(() => madeBy(outputs.data?.outputs), [outputs.data]);
}

/** A thread's saved Library, read in one request with the others a page asks for at once; events about its files mark it stale. */
export const storedOutputsQuery = (id: string) =>
	({ queryKey: ['stored-outputs', id], queryFn: () => api.storedOutputs(id), staleTime: (query: Query) => liveStaleTime(query, 30_000) }) as const;

/** A thread named by the start of its id, as the coordinator names them. */
const byPrefix = (threads: Session[], id: string) => threads.find((thread) => thread.id === id || (id.length >= 6 && thread.id.startsWith(id)));

/** The thread file a coordinator link names: by thread id (`#thread-1a2b3c4d/outputs/x.png`), or for a copied path (`../outputs/x.png`) the newest thread that saved or named it. */
export function useThreadFileResolver(spaceId: string, threads: Session[]): (href: string) => ViewerItem | null {
	const recent = useMemo(() => [...threads].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, LISTED_THREADS), [threads]);
	const results = useQueries({ queries: recent.map((thread) => storedOutputsQuery(thread.id)) });
	// The task list cuts last replies; a reply ending or a thread starting marks these stale.
	const replies = useQuery({ queryKey: ['space-replies', spaceId], queryFn: () => api.spaceReplies(spaceId), staleTime: (query) => liveStaleTime(query, 30_000) }).data?.replies;
	const whole = useMemo(() => new Map((replies ?? []).map((reply) => [reply.id, reply.lastReply])), [replies]);
	const stamp = results.map((result) => result.dataUpdatedAt).join(',');
	// The results come as a new array each render; their update times say when one changed.
	const owners = useMemo(() => {
		const map = new Map<string, string>();
		recent.forEach((thread, index) => {
			for (const output of results[index]?.data?.outputs ?? []) if (!map.has(output.path)) map.set(output.path, thread.id);
		});
		return map;
	}, [recent, stamp]);
	return useMemo(
		() => (href: string) => {
			const named = /^#thread-([\w-]+)\/(.+)$/.exec(href.trim());
			if (named) {
				const thread = byPrefix(threads, named[1]);
				const path = outputLinkPath(named[2]);
				return thread && path ? { sessionId: thread.id, path } : null;
			}
			const path = outputLinkPath(href);
			if (!path) return null;
			const owner = owners.get(path) ?? recent.find((thread) => (whole.get(thread.id) ?? thread.lastReply)?.includes(path))?.id;
			return owner ? { sessionId: owner, path } : null;
		},
		[threads, recent, owners, whole],
	);
}
