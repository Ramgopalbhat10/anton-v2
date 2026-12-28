import { json, post, request } from './http';

export type AppToolSummary = {
	name: string;
	title?: string;
	description: string;
	readOnly?: boolean;
	consequential?: boolean;
};

export type AppSummary = {
	slug: string;
	sessionId: string;
	path: string;
	title: string;
	revision: number;
	pinned: boolean;
	size: number;
	mtimeMs: number;
	tools: AppToolSummary[];
	task: { title: string; spaceId: string | null; chat: boolean };
	added?: boolean;
};

export const appOpenUrl = (sessionId: string, path: string) =>
	`/apps/open?sessionId=${encodeURIComponent(sessionId)}&path=${encodeURIComponent(path)}`;

export const appsApi = {
	apps: () => json<{ apps: AppSummary[] }>('/api/apps'),
	app: (slug: string) => json<AppSummary>(`/api/apps/${encodeURIComponent(slug)}`),
	resolveApp: (sessionId: string, path: string) => post<{ slug: string }>('/api/apps/resolve', { sessionId, path }),
	editApp: async (slug: string, patch: { title?: string; pinned?: boolean }) =>
		(await request(`/api/apps/${encodeURIComponent(slug)}`, { method: 'PATCH', body: JSON.stringify(patch) })).json() as Promise<AppSummary>,
};
