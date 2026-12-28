import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { ArrowUpRight, Blocks, ChartColumn, Compass, Download, Layers, MoreVertical, Pin, PinOff, Plus, Sparkles, Trash2 } from '@/lib/icons';
import { memo, useDeferredValue, useMemo, useState } from 'react';
import { AppArtwork, appVisualFor } from '@/components/apps/app-art';
import { TopBar } from '@/components/kit/page-frame';
import { Badge, Btn, EmptyState, Icon, IconBtn, Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger, SearchField, Spinner } from '@/components/kit/signal';
import { api, SAFETY_NET_MS } from '@/lib/api';
import { appsApi, type AppSummary } from '@/lib/api/apps';
import { outputUrl } from '@/lib/api/outputs';
import { nameOf } from '@/lib/artifacts';
import { age, fileSize } from '@/lib/format';
import { cn } from '@/lib/utils';

const STARTERS = [
	{
		title: 'Analytics dashboard',
		description: 'KPI cards, trend charts, and filterable tables.',
		prompt: 'Build an interactive analytics dashboard web app with KPI cards, trend charts, date range filters, and a searchable breakdown table.',
		icon: ChartColumn,
		tint: 'bg-(--accent-soft)',
	},
	{
		title: 'Kanban workspace',
		description: 'Draggable boards with saved state and quick filters.',
		prompt: 'Build a clean Kanban workspace web app with columns, priority tags, quick filtering, and persistent state via window.anton.setState.',
		icon: Layers,
		tint: 'bg-(--info-soft)',
	},
	{
		title: 'Interactive calculator',
		description: 'Live sliders, scenarios, and visual breakdowns.',
		prompt: 'Build an interactive calculator and scenario planner web app with sliders, real-time comparison charts, and shareable saved inputs.',
		icon: Sparkles,
		tint: 'bg-(--ok-soft)',
	},
	{
		title: 'Live API explorer',
		description: 'Query public APIs with instant charts and tables.',
		prompt: 'Build a live API explorer web app that fetches public JSON data via fetch(), visualizes the response, and remembers recent queries.',
		icon: Compass,
		tint: 'bg-(--warn-soft)',
	},
] as const;

function downloadApp(app: AppSummary) {
	const link = document.createElement('a');
	link.href = outputUrl(app.sessionId, app.path);
	link.download = nameOf(app.path);
	link.click();
}

function usePinApp(app: AppSummary) {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: () => appsApi.editApp(app.slug, { pinned: !app.pinned }),
		onMutate: async () => {
			await queryClient.cancelQueries({ queryKey: ['apps'] });
			const prev = queryClient.getQueryData<{ apps: AppSummary[] }>(['apps']);
			queryClient.setQueryData<{ apps: AppSummary[] }>(['apps'], (current) =>
				current
					? {
							apps: current.apps
								.map((item) => (item.slug === app.slug ? { ...item, pinned: !app.pinned } : item))
								.sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.mtimeMs - a.mtimeMs),
						}
					: current,
			);
			return prev;
		},
		onError: (_, __, prev) => {
			if (prev !== undefined) queryClient.setQueryData(['apps'], prev);
		},
		onSettled: () => void queryClient.invalidateQueries({ queryKey: ['apps'] }),
	});
}

function useDeleteApp(app: AppSummary) {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: () => api.deleteOutput(app.sessionId, app.path),
		onMutate: async () => {
			await queryClient.cancelQueries({ queryKey: ['apps'] });
			const prev = queryClient.getQueryData<{ apps: AppSummary[] }>(['apps']);
			queryClient.setQueryData<{ apps: AppSummary[] }>(['apps'], (current) =>
				current ? { apps: current.apps.filter((item) => item.slug !== app.slug) } : current,
			);
			return prev;
		},
		onError: (_, __, prev) => {
			if (prev !== undefined) queryClient.setQueryData(['apps'], prev);
		},
		onSettled: () => {
			void queryClient.invalidateQueries({ queryKey: ['apps'] });
			void queryClient.invalidateQueries({ queryKey: ['artifacts'] });
		},
	});
}

function AppMenu({ app }: { app: AppSummary }) {
	const navigate = useNavigate();
	const [confirming, setConfirming] = useState(false);
	const pin = usePinApp(app);
	const remove = useDeleteApp(app);
	return (
		<Menu onOpenChange={(open) => !open && setConfirming(false)}>
			<MenuTrigger asChild>
				<IconBtn icon={MoreVertical} size="xs" label={`Actions for ${app.title}`} className="relative z-10 shrink-0" />
			</MenuTrigger>
			<MenuContent align="end" sideOffset={4}>
				<MenuItem icon={ArrowUpRight} onSelect={() => void navigate({ to: '/apps/$slug', params: { slug: app.slug } })}>
					Open app
				</MenuItem>
				<MenuItem icon={app.pinned ? PinOff : Pin} onSelect={() => pin.mutate()}>
					{app.pinned ? 'Unpin' : 'Pin to top'}
				</MenuItem>
				<MenuItem icon={Download} onSelect={() => downloadApp(app)}>
					Download HTML
				</MenuItem>
				{app.added ? null : (
					<MenuItem
						icon={ArrowUpRight}
						onSelect={() =>
							app.task.spaceId
								? void navigate({ to: '/projects/$spaceId/threads/$threadId', params: { spaceId: app.task.spaceId, threadId: app.sessionId } })
								: void navigate({ to: '/agents/$sessionId', params: { sessionId: app.sessionId }, search: { app: 'code' } })
						}
					>
						Go to builder task
					</MenuItem>
				)}
				<MenuSeparator />
				<MenuItem
					icon={Trash2}
					className="sg-menu-item--destructive"
					disabled={remove.isPending}
					onSelect={(event) => {
						event.preventDefault();
						if (!confirming) return setConfirming(true);
						remove.mutate();
					}}
				>
					{remove.isPending ? 'Deleting…' : confirming ? 'Click again to delete' : 'Delete'}
				</MenuItem>
			</MenuContent>
		</Menu>
	);
}

const FeaturedAppHero = memo(function FeaturedAppHero({ app }: { app: AppSummary }) {
	const visual = appVisualFor(app.slug);
	const taskLink = app.task.spaceId
		? { to: '/projects/$spaceId/threads/$threadId' as const, params: { spaceId: app.task.spaceId, threadId: app.sessionId } }
		: { to: '/agents/$sessionId' as const, params: { sessionId: app.sessionId }, search: { app: 'code' as const } };
	return (
		<section aria-label="Featured app" className={cn('in-card @container group relative grid min-h-[248px] overflow-hidden md:grid-cols-[1.05fr_1fr]', visual.tint)}>
			<div className="relative z-10 flex flex-col justify-center gap-3 p-6 md:p-8">
				<div className="flex flex-wrap items-center gap-2">
					{app.pinned ? (
						<Badge tone="accent">
							<Icon icon={Pin} size={10} />
							Pinned
						</Badge>
					) : (
						<Badge>Latest app</Badge>
					)}
					{app.revision > 1 ? <span className="in-num text-micro text-(--text-3)">v{app.revision}</span> : null}
					{app.tools.length > 0 ? (
						<Badge tone="success">
							<Icon icon={Blocks} size={10} />
							{app.tools.length} {app.tools.length === 1 ? 'tool' : 'tools'}
						</Badge>
					) : null}
				</div>
				<h2 className="m-0 text-h2 leading-tight font-semibold tracking-tight text-balance text-(--text)">{app.title}</h2>
				<p className="m-0 text-body leading-5 text-(--text-2)">
					Built in {app.task.title} · updated {age(new Date(app.mtimeMs).toISOString())}
				</p>
				<div className="mt-2 flex flex-wrap items-center gap-2">
					<Link to="/apps/$slug" params={{ slug: app.slug }} className="sg-btn sg-btn--inverse no-underline">
						Open app
						<Icon icon={ArrowUpRight} size={14} />
					</Link>
					{app.added ? null : (
						<Link {...taskLink} className="sg-btn sg-btn--secondary no-underline">
							View builder task
						</Link>
					)}
				</div>
			</div>
			<div
				aria-hidden
				className="pointer-events-none relative hidden min-h-[220px] overflow-hidden motion-safe:transition-transform motion-safe:duration-(--t-slow) motion-safe:ease-(--ease) motion-safe:group-hover:-translate-y-1 md:block"
			>
				<AppArtwork visual={visual} large />
			</div>
		</section>
	);
});

const AppCard = memo(function AppCard({ app }: { app: AppSummary }) {
	const visual = appVisualFor(app.slug);
	return (
		<article
			data-app-slug={app.slug}
			className="in-card cv-card group relative flex flex-col overflow-hidden transition-shadow duration-(--t-fast) hover:shadow-[inset_0_0_0_1px_var(--line-strong)] has-[:focus-visible]:shadow-(--focus)"
		>
			<div aria-hidden className={cn('relative aspect-[16/10] overflow-hidden border-b border-(--line)', visual.tint)}>
				<span className="absolute inset-0 motion-safe:transition-transform motion-safe:duration-(--t-slow) motion-safe:ease-(--ease) motion-safe:group-hover:-translate-y-1">
					<AppArtwork visual={visual} />
				</span>
				{app.pinned ? (
					<span className="absolute top-2.5 left-2.5 inline-flex items-center gap-1 rounded-full bg-(--bg-overlay) px-2 py-0.5 text-micro font-medium text-(--text) shadow-(--sh-1)">
						<Icon icon={Pin} size={10} className="text-(--accent-text)" />
						Pinned
					</span>
				) : null}
				{app.tools.length > 0 ? (
					<span className="absolute right-2.5 bottom-2.5 inline-flex items-center gap-1 rounded-full bg-(--bg-overlay) px-2 py-0.5 text-micro font-medium text-(--text) shadow-(--sh-1)">
						<Icon icon={Blocks} size={10} className="text-(--ok)" />
						{app.tools.length} {app.tools.length === 1 ? 'tool' : 'tools'}
					</span>
				) : null}
			</div>
			<div className="flex min-w-0 items-start gap-2 p-3.5">
				<div className="flex min-w-0 flex-1 flex-col gap-0.5">
					<h3 className="m-0 truncate text-body-lg leading-[20px] font-semibold text-(--text)" title={app.title}>
						{app.title}
					</h3>
					<span className="truncate text-small leading-4 text-(--text-3)">{app.task.title}</span>
					<span className="in-num mt-0.5 truncate text-micro leading-4 text-(--text-4)">
						{fileSize(app.size)} · {age(new Date(app.mtimeMs).toISOString())}
						{app.revision > 1 ? ` · v${app.revision}` : ''}
					</span>
				</div>
				<div className="relative z-10 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 has-data-[state=open]:opacity-100 pointer-coarse:opacity-100">
					<AppMenu app={app} />
				</div>
			</div>
			<Link
				to="/apps/$slug"
				params={{ slug: app.slug }}
				aria-label={`Open ${app.title}`}
				className="absolute inset-0 outline-none"
			/>
		</article>
	);
});

export function AppsPage() {
	const navigate = useNavigate();
	const [query, setQuery] = useState('');
	const deferredQuery = useDeferredValue(query.trim().toLowerCase());
	const appsQuery = useQuery({ queryKey: ['apps'], queryFn: appsApi.apps, refetchInterval: SAFETY_NET_MS });
	const all = appsQuery.data?.apps ?? [];
	const filtered = useMemo(() => {
		if (!deferredQuery) return all;
		return all.filter((app) => `${app.title} ${app.task.title} ${app.slug}`.toLowerCase().includes(deferredQuery));
	}, [all, deferredQuery]);
	const featured = !deferredQuery && filtered.length > 0 ? filtered[0] : null;
	const gridApps = featured ? filtered.slice(1) : filtered;
	const pinnedApps = useMemo(() => gridApps.filter((app) => app.pinned), [gridApps]);
	const otherApps = useMemo(() => gridApps.filter((app) => !app.pinned), [gridApps]);

	return (
		<div className="flex min-h-0 flex-1 flex-col">
			<TopBar crumbs={['Apps']}>
				<SearchField value={query} onChange={setQuery} placeholder="Search apps" className="w-[180px] sm:w-[240px]" />
				<Btn size="sm" variant="primary" icon={Plus} onClick={() => void navigate({ to: '/' })}>
					<span className="hidden sm:inline">Build an app</span>
				</Btn>
			</TopBar>
			<div className="min-h-0 flex-1 overflow-y-auto px-4 py-6 md:px-8">
				<div className="mx-auto flex max-w-[1160px] flex-col gap-8">
					{appsQuery.isPending ? (
						<div className="flex items-center gap-2 py-12 text-body text-(--text-3)">
							<Spinner size={14} />
							Loading apps
						</div>
					) : appsQuery.isError ? (
						<EmptyState title="Apps unavailable" body={appsQuery.error.message} />
					) : all.length === 0 ? (
						<EmptyState
							title="No apps built yet"
							body="Ask Anton to build a dashboard, tracker, calculator, or interactive visualizer. Every HTML app you build appears here as a launchable app with its own temporary chat sidebar."
						>
							<Btn variant="primary" icon={Plus} onClick={() => void navigate({ to: '/' })}>
								Build your first app
							</Btn>
						</EmptyState>
					) : filtered.length === 0 ? (
						<EmptyState title="No apps match" body="Try a different search term or clear the filter." />
					) : (
						<>
							{featured ? <FeaturedAppHero app={featured} /> : null}
							{pinnedApps.length > 0 ? (
								<section className="flex flex-col gap-3">
									<div className="flex items-baseline gap-2">
										<h2 className="m-0 text-body-lg font-semibold text-(--text)">Pinned</h2>
										<span className="in-num text-small text-(--text-4)">{pinnedApps.length}</span>
									</div>
									<div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
										{pinnedApps.map((app) => (
											<AppCard key={app.slug} app={app} />
										))}
									</div>
								</section>
							) : null}
							{otherApps.length > 0 ? (
								<section className="flex flex-col gap-3">
									<div className="flex items-baseline gap-2">
										<h2 className="m-0 text-body-lg font-semibold text-(--text)">{featured || pinnedApps.length ? 'All apps' : 'Results'}</h2>
										<span className="in-num text-small text-(--text-4)">{otherApps.length}</span>
									</div>
									<div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
										{otherApps.map((app) => (
											<AppCard key={app.slug} app={app} />
										))}
									</div>
								</section>
							) : null}
						</>
					)}

					<section className="flex flex-col gap-3 border-t border-(--line) pt-6">
						<div className="flex items-baseline justify-between gap-2">
							<h2 className="m-0 text-body-lg font-semibold text-(--text)">Build something new</h2>
							<Link to="/" className="inline-flex items-center gap-1 text-small text-(--text-3) hover:text-(--text)">
								Open launcher
								<Icon icon={ArrowUpRight} size={13} />
							</Link>
						</div>
						<div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
							{STARTERS.map((starter) => (
								<Link
									key={starter.title}
									to="/"
									className={cn(
										'in-card group flex flex-col gap-2 p-4 no-underline outline-none transition-shadow duration-(--t-fast) hover:shadow-[inset_0_0_0_1px_var(--line-strong)] focus-visible:shadow-(--focus)',
										starter.tint,
									)}
								>
									<span className="inline-flex size-8 items-center justify-center rounded-control bg-(--bg-overlay) text-(--text) shadow-(--sh-1)">
										<Icon icon={starter.icon} size={15} />
									</span>
									<span className="text-body font-semibold text-(--text)">{starter.title}</span>
									<span className="text-small leading-4 text-(--text-2)">{starter.description}</span>
								</Link>
							))}
						</div>
					</section>
				</div>
			</div>
		</div>
	);
}
