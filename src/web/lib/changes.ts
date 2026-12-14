import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo } from 'react';
import { api, refreshFor } from '@/lib/api';
import type { ChangeFileSummary, ChangesPayload, ChangesScope } from '@/lib/api/workspace';
import { type FileDiff, parsePatch } from '@/lib/diff';

const parsedPatches = new WeakMap<ChangesPayload, FileDiff[]>();

function parseChangesFiles(data: ChangesPayload): FileDiff[] {
	let cached = parsedPatches.get(data);
	if (!cached) {
		cached = parsePatch(data.patch);
		parsedPatches.set(data, cached);
	}
	return cached;
}

/** One query per scope, so the tab count and the panel agree. The count is always the unpushed work, so it reads 0 once a pull request has it all. */
export function useChanges(sessionId: string, scope: ChangesScope = 'unpushed', options?: { enabled?: boolean }) {
	const changes = useQuery({
		queryKey: ['changes', sessionId, scope],
		queryFn: () => api.changes(sessionId, scope),
		enabled: options?.enabled ?? true,
		refetchInterval: (query) => refreshFor(query.state.data?.source),
	});
	const files = useMemo(() => (changes.data ? parseChangesFiles(changes.data) : []), [changes.data]);
	return { changes, files };
}

/** Lightweight per-file change counts for badges and drawers without fetching full unified diff text. */
export function useChangesSummary(sessionId: string, scope: ChangesScope = 'unpushed', options?: { enabled?: boolean }) {
	const queryClient = useQueryClient();
	const enabled = options?.enabled ?? true;
	const cachedFull = queryClient.getQueryData<ChangesPayload>(['changes', sessionId, scope]);
	const summary = useQuery({
		queryKey: ['changes', sessionId, 'summary', scope],
		queryFn: async () => {
			if (typeof api.changesSummary === 'function') return api.changesSummary(sessionId, scope);
			const full = await api.changes(sessionId, scope);
			return {
				source: full.source,
				at: full.at,
				branch: full.branch,
				baseBranch: full.baseBranch,
				scope: full.scope,
				pushedSha: full.pushedSha,
				files: parseChangesFiles(full).map(({ path, status, added, removed }) => ({ path, status, added, removed })),
			};
		},
		enabled,
		refetchInterval: (query) => refreshFor(query.state.data?.source),
	});
	const files: ChangeFileSummary[] = useMemo(() => {
		if (summary.data) return summary.data.files;
		if (cachedFull) return parseChangesFiles(cachedFull).map(({ path, status, added, removed }) => ({ path, status, added, removed }));
		return [];
	}, [summary.data, cachedFull]);
	return { changes: summary, files };
}
