import { queryOptions } from '@tanstack/react-query';
import { api, refreshFor } from '@/lib/api';
import type { Source } from '@/lib/api/workspace';

/**
 * Made here, not inline: the query cache keeps the last reader's `queryFn` for `gcTime`, and an inline arrow kept that
 * component's whole closure (rows, refs, detached DOM) alive. These close over the task's id alone.
 */
const HEAVY_GC_MS = 60_000;
const heavy = <T extends object>(options: T): T & { gcTime: number } => ({ ...options, gcTime: HEAVY_GC_MS });

export const taskQueries = {
	session: (id: string) => queryOptions({ queryKey: ['session', id], queryFn: () => api.session(id) }),
	waiting: (id: string) => queryOptions({ queryKey: ['waiting', id], queryFn: () => api.waiting(id) }),
	joins: (id: string) => queryOptions({ queryKey: ['joins', id], queryFn: () => api.joins(id) }),
	files: (id: string) => queryOptions(heavy({ queryKey: ['files', id], queryFn: () => api.files(id) })),
	file: (id: string, path: string) => heavy({ queryKey: ['file', id, path], queryFn: () => api.file(id, path) }),
	chatSecrets: (id: string) => queryOptions({ queryKey: ['chat-secrets', id], queryFn: () => api.chatSecrets(id) }),
	outputs: (id: string) => queryOptions(heavy({ queryKey: ['outputs', id], queryFn: () => api.outputs(id) })),
	now: (id: string) => queryOptions({ queryKey: ['now', id], queryFn: () => api.now(id) }),
	fallback: (id: string) => queryOptions({ queryKey: ['fallback', id], queryFn: () => api.fallbackModel(id) }),
	scripts: (id: string) => queryOptions(heavy({ queryKey: ['scripts', id], queryFn: () => api.scripts(id) })),
	progressScripts: (id: string) => queryOptions(heavy({ queryKey: ['scripts', id, 'progress'], queryFn: () => api.scripts(id, 'progress') })),
	todos: (id: string) => queryOptions({ queryKey: ['todos', id], queryFn: () => api.todos(id) }),
	subagents: (id: string) => queryOptions(heavy({ queryKey: ['subagents', id], queryFn: () => api.subagents(id) })),
	progressSubagents: (id: string) => queryOptions(heavy({ queryKey: ['subagents', id, 'progress'], queryFn: () => api.subagents(id, 'progress') })),
	subagentSummaries: (id: string) =>
		queryOptions({
			queryKey: ['subagents', id, 'summary'],
			queryFn: () => (typeof api.subagentSummaries === 'function' ? api.subagentSummaries(id) : api.subagents(id)),
		}),
	findings: (id: string) => queryOptions(heavy({ queryKey: ['findings', id], queryFn: () => api.findings(id) })),
	budget: (id: string) => queryOptions({ queryKey: ['budget', id], queryFn: () => api.budget(id) }),
	context: (id: string) => queryOptions({ queryKey: ['context', id], queryFn: () => api.context(id) }),
	checkpoints: (id: string) => queryOptions(heavy({ queryKey: ['checkpoints', id], queryFn: () => api.checkpoints(id) })),
	previews: (id: string) => queryOptions({ queryKey: ['previews', id], queryFn: () => api.previews(id) }),
	pulls: (id: string) => queryOptions(heavy({ queryKey: ['pulls', id], queryFn: () => api.pulls(id) })),
	computer: (id: string) => queryOptions({ queryKey: ['computer', id], queryFn: () => api.computer(id) }),
	browser: (id: string) => queryOptions({ queryKey: ['browser', id], queryFn: () => api.browser(id) }),
	toolApprovals: (id: string) => queryOptions({ queryKey: ['tool-approvals', id], queryFn: () => api.toolApprovals(id) }),
	settled: (id: string, submissionId: string) => queryOptions({ queryKey: ['settled', id, submissionId], queryFn: () => api.settledReply(id, submissionId), staleTime: Infinity }),
	mail: (id: string) => queryOptions({ queryKey: ['mail', id], queryFn: () => api.mailApprovals(id) }),
};

/** Polls often while the listing reads the live sandbox, rarely from a snapshot; made here for the same reason as `taskQueries`. */
export const refreshBySource = (query: { state: { data?: { source?: Source } } }) => refreshFor(query.state.data?.source);
