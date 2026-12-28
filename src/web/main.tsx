import { QueryClientProvider } from '@tanstack/react-query';
import {
	RouterProvider,
	createRootRoute,
	createRoute,
	createRouter,
	lazyRouteComponent,
	redirect,
	useRouterState,
} from '@tanstack/react-router';
import { lazy, StrictMode, Suspense, useEffect, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import type { ArtifactsSearch } from '@/components/pages/artifacts-page';
import { connectorViewSearch, sectionSearch, skillViewSearch } from '@/components/settings/routes';
import { openProjectSettings } from '@/lib/project-settings-modal';
import { openSettings } from '@/lib/settings-modal';
import { bootTheme } from '@/lib/theme';
import { closeViewer, useViewer } from '@/lib/viewer';
import { RouteError } from '@/components/kit/error-boundary';
import { AppShell, HomePage } from '@/components/shell/shell';
import { TitleTips } from '@/components/shell/title-tips';
import { TooltipProvider } from '@/components/ui/tooltip';
import { type PanelName, panels } from '@/components/workspace/panels';
import { api } from '@/lib/api';
import { CATEGORIES } from '@/lib/artifacts';
import { installReturnRefetch } from '@/lib/live-updates';
import { persistQueries } from '@/lib/persist';
import { taskQueries } from '@/lib/task-queries';
import { appQueryClient } from '@/lib/task-sync';
import './styles.css';

import { preloadProjectSidebar } from '@/components/projects/project-sidebar';
import { isWorkspaceView, type WorkspaceViewId } from '@/components/projects/workspace-views';

const OutputViewerHost = lazy(() => import('@/components/content/output-viewer').then((module) => ({ default: module.OutputViewerHost })));

function OutputViewerGate() {
	const viewer = useViewer();
	const pathname = useRouterState({ select: (state) => state.location.pathname });
	const lastPath = useRef(pathname);
	useEffect(() => {
		if (lastPath.current === pathname) return;
		lastPath.current = pathname;
		closeViewer();
	}, [pathname]);
	if (!viewer) return null;
	return (
		<Suspense fallback={null}>
			<OutputViewerHost />
		</Suspense>
	);
}

const queryClient = appQueryClient();
installReturnRefetch();
bootTheme();

/* Home is in the first download; a task and every other page load their code on first visit. */
const SessionPage = lazyRouteComponent(() => import('@/components/shell/task-workspace'), 'SessionPage');
const IncognitoPage = lazyRouteComponent(() => import('@/components/pages/incognito'), 'IncognitoPage');
const ProjectsPage = lazyRouteComponent(() => import('@/components/projects/projects-page'), 'ProjectsPage');
const ProjectPage = lazyRouteComponent(() => import('@/components/projects/project-page'), 'ProjectPage');
const ThreadPage = lazyRouteComponent(() => import('@/components/projects/project-page'), 'ThreadPage');
const TasksPage = lazyRouteComponent(() => import('@/components/pages/tasks-page'), 'TasksPage');
const ArtifactsPage = lazyRouteComponent(() => import('@/components/pages/artifacts-page'), 'ArtifactsPage');
const ArtifactView = lazyRouteComponent(() => import('@/components/pages/artifacts-page'), 'ArtifactView');
const AppsPage = lazyRouteComponent(() => import('@/components/apps/apps-page'), 'AppsPage');
const AppViewPage = lazyRouteComponent(() => import('@/components/apps/app-view-page'), 'AppViewPage');
const AppOpenRedirect = lazyRouteComponent(() => import('@/components/apps/app-view-page'), 'AppOpenRedirect');
const ReviewsPage = lazyRouteComponent(() => import('@/components/pages/reviews-page'), 'ReviewsPage');
const InboxPage = lazyRouteComponent(() => import('@/components/pages/inbox-page'), 'InboxPage');
const SettingsLayout = lazyRouteComponent(() => import('@/components/settings/layout'), 'SettingsLayout');
const SectionPage = lazyRouteComponent(() => import('@/components/settings/layout'), 'SectionPage');
const SettingsOverview = lazyRouteComponent(() => import('@/components/settings/overview'), 'SettingsOverview');
const SkillDetailPage = lazyRouteComponent(() => import('@/components/settings/skill-detail'), 'SkillDetailPage');
const ConnectorDetailPage = lazyRouteComponent(() => import('@/components/settings/connectors'), 'ConnectorDetailPage');
const RepoSettingsPage = lazyRouteComponent(() => import('@/components/settings/repo-settings'), 'RepoSettingsPage');

const rootRoute = createRootRoute({
	component: () => (
		<QueryClientProvider client={queryClient}>
			<TooltipProvider>
				<AppShell />
				<OutputViewerGate />
				<TitleTips />
			</TooltipProvider>
		</QueryClientProvider>
	),
});

const indexRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: '/',
	component: HomePage,
});

const incognitoRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: '/incognito',
	component: IncognitoPage,
});

type LoadCause = 'preload' | 'enter' | 'stay';

/**
 * A task page's reads start as its route loads, beside its scripts, rather than each when its component mounts. A link
 * only pointed at (`preload`) reads the task alone: the conversation is the page's largest read, and most links passed
 * over are never opened. Opening one runs its loader again for the rest (`defaultPreloadStaleTime`).
 */
function prefetchTask(id: string, cause: LoadCause) {
	void queryClient.prefetchQuery({ ...taskQueries.session(id), staleTime: 15_000 });
	if (cause === 'preload') return;
	void import('@/lib/early-reads').then((early) => early.prefetchTaskReads(queryClient, id));
}

const sessionRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: '/agents/$sessionId',
	// A fresh page per task, so drafts and panel state never carry over to another task.
	remountDeps: ({ params }) => params.sessionId,
	// `panel` opens one of the workspace panels, such as History from the sidebar's Rewind.
	validateSearch: (search: Record<string, unknown>): { app?: 'code' | 'closed'; panel?: PanelName } => ({
		app: search.app === 'closed' ? 'closed' : 'code',
		panel: panels.find((panel) => panel.name === search.panel)?.name,
	}),
	loader: ({ params, cause }) => prefetchTask(params.sessionId, cause),
	component: SessionPage,
});

const projectsRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: '/projects',
	// `create` opens the New project dialog, as the sidebar's + does.
	validateSearch: (search: Record<string, unknown>): { create?: boolean } => ({ create: search.create === true || search.create === 'true' ? true : undefined }),
	loader: () => {
		void queryClient.prefetchQuery({ queryKey: ['spaces'], queryFn: api.spaces, staleTime: 15_000 });
	},
	component: ProjectsPage,
});

const projectRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: '/projects/$spaceId',
	remountDeps: ({ params }) => params.spaceId,
	// `ask` is a first message for the coordinator, from the New project dialog; `new` opens the New thread form; `view` picks the workspace view.
	validateSearch: (search: Record<string, unknown>): { ask?: string; new?: boolean; view?: WorkspaceViewId; channel?: string } => ({
		ask: typeof search.ask === 'string' && search.ask ? search.ask : undefined,
		new: search.new === true || search.new === 'true' ? true : undefined,
		view: isWorkspaceView(search.view) ? search.view : undefined,
		channel: search.view === 'channels' && typeof search.channel === 'string' ? search.channel : undefined,
	}),
	loader: ({ params, location, cause }) => {
		void preloadProjectSidebar();
		void queryClient.prefetchQuery({ queryKey: ['space', params.spaceId], queryFn: () => api.space(params.spaceId), staleTime: 15_000 });
		void queryClient.prefetchQuery({ queryKey: ['space-todos', params.spaceId], queryFn: () => api.spaceTodos(params.spaceId), staleTime: 15_000 });
		// A channel's own feed opens on that channel's coordinator, which the page picks once its channels are read.
		if (cause !== 'preload' && !(location.search as { channel?: string }).channel) void import('@/lib/early-reads').then((early) => early.prefetchProjectReads(params.spaceId));
	},
	component: ProjectPage,
});

const threadRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: '/projects/$spaceId/threads/$threadId',
	// A fresh page per thread, so each keeps its own draft and panels.
	remountDeps: ({ params }) => params.threadId,
	validateSearch: (search: Record<string, unknown>): { panel?: PanelName } => ({ panel: panels.find((panel) => panel.name === search.panel)?.name }),
	loader: ({ params, cause }) => {
		void preloadProjectSidebar();
		prefetchTask(params.threadId, cause);
		void queryClient.prefetchQuery({ queryKey: ['space', params.spaceId], queryFn: () => api.space(params.spaceId), staleTime: 15_000 });
	},
	component: ThreadPage,
});

/** A project's settings open as a card over its page (ProjectSettingsModal in the shell), not as a page of their own. */
const projectSettingsRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: '/projects/$spaceId/settings',
	beforeLoad: ({ params, preload }) => {
		if (preload) return;
		openProjectSettings(params.spaceId);
		throw redirect({ to: '/projects/$spaceId', params: { spaceId: params.spaceId }, replace: true });
	},
});

const tasksRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: '/tasks',
	loader: () => {
		void queryClient.prefetchQuery({ queryKey: ['sessions'], queryFn: api.sessions, staleTime: 15_000 });
	},
	component: TasksPage,
});

const artifactsRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: '/artifacts',
	// `type` narrows the page to one kind (apps, documents…), `q` searches it.
	validateSearch: (search: Record<string, unknown>): ArtifactsSearch => ({
		type: CATEGORIES.find((category) => category.key === search.type)?.key,
		q: typeof search.q === 'string' && search.q ? search.q : undefined,
	}),
	loader: () => {
		void queryClient.prefetchQuery({ queryKey: ['artifacts'], queryFn: api.artifacts, staleTime: 15_000 });
	},
	component: ArtifactsPage,
});

const artifactRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: '/artifacts/$taskId',
	validateSearch: (search: Record<string, unknown>): { path: string } => ({ path: typeof search.path === 'string' ? search.path : '' }),
	component: ArtifactView,
});

const appsRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: '/apps',
	loader: () => {
		void queryClient.prefetchQuery({ queryKey: ['apps'], queryFn: api.apps, staleTime: 15_000 });
	},
	component: AppsPage,
});

const appOpenRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: '/apps/open',
	validateSearch: (search: Record<string, unknown>): { sessionId: string; path: string } => ({
		sessionId: typeof search.sessionId === 'string' ? search.sessionId : '',
		path: typeof search.path === 'string' ? search.path : '',
	}),
	component: AppOpenRedirect,
});

const appViewRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: '/apps/$slug',
	remountDeps: ({ params }) => params.slug,
	validateSearch: (search: Record<string, unknown>): { chat?: 'open' | 'closed'; mode?: 'preview' | 'code' } => ({
		chat: search.chat === 'open' ? 'open' : search.chat === 'closed' ? 'closed' : undefined,
		mode: search.mode === 'code' ? 'code' : search.mode === 'preview' ? 'preview' : undefined,
	}),
	component: AppViewPage,
});

const reviewsRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: '/reviews',
	component: ReviewsPage,
});

const inboxRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: '/inbox',
	/** `from`: a project's id, which opens the Inbox on that project's rows (the project page links here). */
	validateSearch: (search: Record<string, unknown>): { from?: string } => ({ from: typeof search.from === 'string' && search.from ? search.from.slice(0, 100) : undefined }),
	loader: () => {
		void queryClient.prefetchQuery({ queryKey: ['notifications'], queryFn: api.notifications, staleTime: 15_000 });
	},
	component: InboxPage,
});

/** Settings opens as a card over the page you are on (SettingsModal in the shell); its address opens the card there, or over Home when you arrived by it. */
const settingsRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: '/settings',
	beforeLoad: ({ location, preload }) => {
		if (preload) return;
		openSettings(location.href);
		const from = router.state.resolvedLocation;
		throw redirect({ href: from && !from.pathname.startsWith('/settings') ? from.href : '/', replace: true });
	},
	component: SettingsLayout,
});

const settingsIndexRoute = createRoute({
	getParentRoute: () => settingsRoute,
	path: '/',
	component: SettingsOverview,
});

const settingsSectionRoute = createRoute({
	getParentRoute: () => settingsRoute,
	path: '$section',
	validateSearch: sectionSearch,
	component: SectionPage,
});

const skillRoute = createRoute({
	getParentRoute: () => settingsRoute,
	path: 'skills/view',
	validateSearch: skillViewSearch,
	component: SkillDetailPage,
});

const connectorRoute = createRoute({
	getParentRoute: () => settingsRoute,
	path: 'connectors/view',
	validateSearch: connectorViewSearch,
	component: ConnectorDetailPage,
});

const repoSettingsRoute = createRoute({
	getParentRoute: () => settingsRoute,
	path: 'repos/$projectId',
	component: RepoSettingsPage,
});

/** Repository settings used to live at /repos/:id. */
const oldRepoSettingsRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: '/repos/$projectId',
	beforeLoad: ({ params }) => {
		throw redirect({ to: '/settings/repos/$projectId', params });
	},
});

const routeTree = rootRoute.addChildren([
	indexRoute,
	incognitoRoute,
	sessionRoute,
	tasksRoute,
	projectsRoute,
	projectRoute,
	threadRoute,
	projectSettingsRoute,
	reviewsRoute,
	inboxRoute,
	artifactsRoute,
	artifactRoute,
	appsRoute,
	appOpenRoute,
	appViewRoute,
	oldRepoSettingsRoute,
	settingsRoute.addChildren([settingsIndexRoute, settingsSectionRoute, skillRoute, connectorRoute, repoSettingsRoute]),
]);
// Loaders only fill the query cache, which knows what is fresh, so a link opened after it was pointed at runs its loader again.
const router = createRouter({ routeTree, defaultErrorComponent: RouteError, defaultPreload: 'intent', defaultPreloadDelay: 50, defaultPreloadStaleTime: 0 });

declare module '@tanstack/react-router' {
	interface Register {
		router: typeof router;
	}
}

const el = document.getElementById('root');
if (!el) throw new Error('root missing');
// The lists kept from last time are drawn in the first frame (waiting a moment at most), then read again.
void persistQueries(queryClient).finally(() =>
	createRoot(el).render(
		<StrictMode>
			<RouterProvider router={router} />
		</StrictMode>,
	),
);
