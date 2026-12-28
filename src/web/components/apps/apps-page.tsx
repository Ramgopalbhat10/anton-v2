import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import {
	ArrowUpRight,
	Blocks,
	ChartColumn,
	ChevronDown,
	Compass,
	Download,
	Layers,
	LayoutDashboard,
	LayoutGrid,
	MoreVertical,
	Pin,
	PinOff,
	Plus,
	Rows3,
	Sparkles,
	Trash2,
} from '@/lib/icons';
import { memo, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { AppArtwork, appVisualFor } from '@/components/apps/app-art';
import { Segmented, SegmentedItem } from '@/components/kit/instrument';
import { TopBar } from '@/components/kit/page-frame';
import {
	Badge,
	Btn,
	EmptyState,
	FilterChip,
	Icon,
	IconBtn,
	Kbd,
	Menu,
	MenuContent,
	MenuItem,
	MenuSeparator,
	MenuTrigger,
	SearchField,
	Spinner,
} from '@/components/kit/signal';
import { useStoredState } from '@/components/kit/split-pane';
import { api, SAFETY_NET_MS } from '@/lib/api';
import { appsApi, type AppSummary } from '@/lib/api/apps';
import { outputUrl } from '@/lib/api/outputs';
import { nameOf } from '@/lib/artifacts';
import { age, fileSize } from '@/lib/format';
import { setPendingPrompt } from '@/lib/pending-prompt';
import { cn } from '@/lib/utils';

type AppsFilter = 'all' | 'pinned' | 'tools';
type AppsView = 'large' | 'small' | 'list';

const SORTS = [
	{ id: 'newest', label: 'Newest first' },
	{ id: 'oldest', label: 'Oldest first' },
	{ id: 'name', label: 'Name A–Z' },
	{ id: 'largest', label: 'Largest first' },
] as const;
type AppsSort = (typeof SORTS)[number]['id'];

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

function normalizeView(value: unknown): AppsView {
	return value === 'small' || value === 'list' ? value : 'large';
}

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

function SortMenu({ sort, onPick }: { sort: AppsSort; onPick: (sort: AppsSort) => void }) {
	const label = SORTS.find((entry) => entry.id === sort)?.label ?? 'Newest first';
	return (
		<Menu>
			<MenuTrigger asChild>
				<button
					type="button"
					className="inline-flex h-6 shrink-0 items-center gap-1.5 rounded-control px-2 text-small text-(--text-3) outline-none transition-colors duration-(--t-fast) hover:bg-(--bg-hover) hover:text-(--text) focus-visible:shadow-(--focus)"
				>
					{label}
					<Icon icon={ChevronDown} size={12} className="text-(--text-4)" />
				</button>
			</MenuTrigger>
			<MenuContent align="end">
				{SORTS.map((entry) => (
					<MenuItem key={entry.id} checked={sort === entry.id} onSelect={() => onPick(entry.id)}>
						{entry.label}
					</MenuItem>
				))}
			</MenuContent>
		</Menu>
	);
}

function sortApps(items: AppSummary[], sort: AppsSort): AppSummary[] {
	const sorted = [...items];
	if (sort === 'oldest') sorted.sort((a, b) => a.mtimeMs - b.mtimeMs);
	else if (sort === 'name') sorted.sort((a, b) => a.title.localeCompare(b.title));
	else if (sort === 'largest') sorted.sort((a, b) => b.size - a.size);
	else sorted.sort((a, b) => b.mtimeMs - a.mtimeMs);
	return sorted;
}

const FeaturedAppHero = memo(function FeaturedAppHero({ app }: { app: AppSummary }) {
	const visual = appVisualFor(app.slug);
	const taskLink = app.task.spaceId
		? { to: '/projects/$spaceId/threads/$threadId' as const, params: { spaceId: app.task.spaceId, threadId: app.sessionId } }
		: { to: '/agents/$sessionId' as const, params: { sessionId: app.sessionId }, search: { app: 'code' as const } };
	return (
		<section aria-label="Featured app" className={cn('in-card @container group relative grid min-h-[256px] overflow-hidden md:grid-cols-[0.95fr_1.15fr]', visual.tint)}>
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
				className="pointer-events-none relative hidden min-h-[240px] overflow-hidden motion-safe:transition-transform motion-safe:duration-(--t-slow) motion-safe:ease-(--ease) motion-safe:group-hover:-translate-y-1 md:block"
			>
				<AppArtwork visual={visual} size="hero" />
			</div>
		</section>
	);
});

const AppCard = memo(function AppCard({ app, compact = false }: { app: AppSummary; compact?: boolean }) {
	const visual = appVisualFor(app.slug);
	return (
		<article
			data-app-slug={app.slug}
			className="in-card cv-card group relative flex flex-col overflow-hidden transition-shadow duration-(--t-fast) hover:shadow-[inset_0_0_0_1px_var(--line-strong)] has-[:focus-visible]:shadow-(--focus)"
		>
			<div aria-hidden className={cn('relative overflow-hidden border-b border-(--line)', compact ? 'aspect-[16/9]' : 'aspect-[16/10]', visual.tint)}>
				<span className="absolute inset-0 motion-safe:transition-transform motion-safe:duration-(--t-slow) motion-safe:ease-(--ease) motion-safe:group-hover:-translate-y-1">
					<AppArtwork visual={visual} size={compact ? 'compact' : 'large'} />
				</span>
				{app.pinned ? (
					<span className={cn('absolute inline-flex items-center gap-1 rounded-full bg-(--bg-overlay) font-medium text-(--text) shadow-(--sh-1)', compact ? 'top-2 left-2 px-1.5 py-0.5 text-nano' : 'top-2.5 left-2.5 px-2 py-0.5 text-micro')}>
						<Icon icon={Pin} size={10} className="text-(--accent-text)" />
						Pinned
					</span>
				) : null}
				{app.tools.length > 0 ? (
					<span className={cn('absolute inline-flex items-center gap-1 rounded-full bg-(--bg-overlay) font-medium text-(--text) shadow-(--sh-1)', compact ? 'right-2 bottom-2 px-1.5 py-0.5 text-nano' : 'right-2.5 bottom-2.5 px-2 py-0.5 text-micro')}>
						<Icon icon={Blocks} size={10} className="text-(--ok)" />
						{app.tools.length} {app.tools.length === 1 ? 'tool' : 'tools'}
					</span>
				) : null}
			</div>
			<div className={cn('flex min-w-0 items-start gap-2', compact ? 'p-2.5' : 'p-3.5')}>
				<div className="flex min-w-0 flex-1 flex-col gap-0.5">
					<h3 className={cn('m-0 truncate font-semibold text-(--text)', compact ? 'text-body leading-[18px]' : 'text-body-lg leading-[20px]')} title={app.title}>
						{app.title}
					</h3>
					{compact ? null : <span className="truncate text-small leading-4 text-(--text-3)">{app.task.title}</span>}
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

const AppListRow = memo(function AppListRow({ app }: { app: AppSummary }) {
	const visual = appVisualFor(app.slug);
	return (
		<article
			data-app-slug={app.slug}
			className="group relative flex items-center gap-3 px-3 py-2.5 transition-colors duration-(--t-fast) hover:bg-(--bg-hover) has-[:focus-visible]:shadow-(--focus-inset)"
		>
			<div aria-hidden className={cn('relative h-9 w-12 shrink-0 overflow-hidden rounded-inner border border-(--line)', visual.tint)}>
				<AppArtwork visual={visual} size="mini" />
			</div>
			<div className="flex min-w-0 flex-1 flex-col gap-0.5">
				<div className="flex min-w-0 items-center gap-2">
					<h3 className="m-0 truncate text-body leading-[18px] font-semibold text-(--text)" title={app.title}>
						{app.title}
					</h3>
					{app.revision > 1 ? <span className="in-num shrink-0 text-micro text-(--text-4)">v{app.revision}</span> : null}
					{app.pinned ? (
						<Badge tone="accent">
							<Icon icon={Pin} size={9} />
							Pinned
						</Badge>
					) : null}
					{app.tools.length > 0 ? (
						<Badge tone="success">
							<Icon icon={Blocks} size={9} />
							{app.tools.length} {app.tools.length === 1 ? 'tool' : 'tools'}
						</Badge>
					) : null}
				</div>
				<span className="truncate text-small leading-4 text-(--text-3)">{app.task.title}</span>
			</div>
			<span className="in-num hidden shrink-0 text-micro text-(--text-4) sm:inline">
				{fileSize(app.size)} · {age(new Date(app.mtimeMs).toISOString())}
			</span>
			<div className="relative z-10">
				<AppMenu app={app} />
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

function AppCollection({ apps, view }: { apps: AppSummary[]; view: AppsView }) {
	if (view === 'list') {
		return (
			<div className="in-card divide-y divide-(--line) overflow-hidden">
				{apps.map((app) => (
					<AppListRow key={app.slug} app={app} />
				))}
			</div>
		);
	}
	return (
		<div className={view === 'small' ? 'grid grid-cols-1 gap-3 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4' : 'grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3'}>
			{apps.map((app) => (
				<AppCard key={app.slug} app={app} compact={view === 'small'} />
			))}
		</div>
	);
}

export function AppsPage() {
	const navigate = useNavigate();
	const [query, setQuery] = useState('');
	const [filter, setFilter] = useState<AppsFilter>('all');
	const [sort, setSort] = useState<AppsSort>('newest');
	const [storedView, setView] = useStoredState<AppsView>('anton.appsView', 'large');
	const view = normalizeView(storedView);
	const searchRef = useRef<HTMLInputElement>(null);
	const deferredQuery = useDeferredValue(query.trim().toLowerCase());
	const appsQuery = useQuery({ queryKey: ['apps'], queryFn: appsApi.apps, refetchInterval: SAFETY_NET_MS });
	const all = appsQuery.data?.apps ?? [];

	const searched = useMemo(() => {
		if (!deferredQuery) return all;
		return all.filter((app) => {
			const toolText = app.tools.map((tool) => `${tool.name} ${tool.description}`).join(' ');
			return `${app.title} ${app.task.title} ${app.slug} ${toolText}`.toLowerCase().includes(deferredQuery);
		});
	}, [all, deferredQuery]);

	const pinnedCount = useMemo(() => searched.filter((app) => app.pinned).length, [searched]);
	const toolsCount = useMemo(() => searched.filter((app) => app.tools.length > 0).length, [searched]);

	const filtered = useMemo(() => {
		const byFilter =
			filter === 'pinned'
				? searched.filter((app) => app.pinned)
				: filter === 'tools'
					? searched.filter((app) => app.tools.length > 0)
					: searched;
		return sortApps(byFilter, sort);
	}, [searched, filter, sort]);

	useEffect(() => {
		const onKey = (event: KeyboardEvent) => {
			if (event.metaKey || event.ctrlKey || event.altKey) return;
			const target = event.target;
			if (target instanceof HTMLElement && target.closest('input, textarea, select, [contenteditable="true"], [role="dialog"], [role="menu"], [role="listbox"]')) return;
			if (event.key === '/' && all.length > 0) {
				event.preventDefault();
				searchRef.current?.focus();
			}
		};
		window.addEventListener('keydown', onKey);
		return () => window.removeEventListener('keydown', onKey);
	}, [all.length]);

	const hasActiveFilter = Boolean(deferredQuery || filter !== 'all');
	const featured = view === 'large' && !hasActiveFilter && sort === 'newest' && filtered.length > 0 ? filtered[0] : null;
	const listApps = featured ? filtered.slice(1) : filtered;
	const showPinnedSplit = sort === 'newest' && filter === 'all';
	const pinnedApps = useMemo(() => (showPinnedSplit ? listApps.filter((app) => app.pinned) : []), [listApps, showPinnedSplit]);
	const otherApps = useMemo(() => (showPinnedSplit ? listApps.filter((app) => !app.pinned) : listApps), [listApps, showPinnedSplit]);

	return (
		<div className="flex min-h-0 flex-1 flex-col">
			<TopBar crumbs={['Apps']}>
				<Btn size="sm" variant="primary" icon={Plus} onClick={() => void navigate({ to: '/' })}>
					Build an app
				</Btn>
			</TopBar>
			<div role="group" aria-label="App controls" data-noscrollbar className="sg-fade-x flex h-10 shrink-0 items-center gap-1.5 overflow-x-auto border-b border-(--line) px-4">
				<SearchField
					value={query}
					onChange={setQuery}
					placeholder="Search apps"
					label="Search apps"
					size="sm"
					inputRef={searchRef}
					trailing={<Kbd keys="/" size="sm" />}
					className="w-[180px] shrink-0 sm:w-[230px]"
				/>
				<FilterChip label="All" count={searched.length} on={filter === 'all'} onToggle={() => setFilter('all')} />
				<FilterChip
					label="Pinned"
					icon={Pin}
					count={pinnedCount}
					on={filter === 'pinned'}
					onToggle={() => setFilter(filter === 'pinned' ? 'all' : 'pinned')}
				/>
				<FilterChip
					label="With tools"
					icon={Blocks}
					count={toolsCount}
					on={filter === 'tools'}
					onToggle={() => setFilter(filter === 'tools' ? 'all' : 'tools')}
				/>
				<span className="min-w-2 flex-1" />
				<SortMenu sort={sort} onPick={setSort} />
				<Segmented label="App layout" role="radiogroup" className="shrink-0">
					<SegmentedItem role="radio" size="sm" on={view === 'large'} onClick={() => setView('large')} title="Large grid">
						<Icon icon={LayoutDashboard} size={14} />
						<span className="sr-only">Large grid</span>
					</SegmentedItem>
					<SegmentedItem role="radio" size="sm" on={view === 'small'} onClick={() => setView('small')} title="Small grid">
						<Icon icon={LayoutGrid} size={14} />
						<span className="sr-only">Small grid</span>
					</SegmentedItem>
					<SegmentedItem role="radio" size="sm" on={view === 'list'} onClick={() => setView('list')} title="List">
						<Icon icon={Rows3} size={14} />
						<span className="sr-only">List</span>
					</SegmentedItem>
				</Segmented>
			</div>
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
						<EmptyState title="No apps match" body="Try a different search term or clear the active filter.">
							<Btn
								size="sm"
								variant="secondary"
								onClick={() => {
									setQuery('');
									setFilter('all');
								}}
							>
								Clear filters
							</Btn>
						</EmptyState>
					) : (
						<>
							{featured ? <FeaturedAppHero app={featured} /> : null}
							{pinnedApps.length > 0 ? (
								<section className="flex flex-col gap-3">
									<div className="flex items-baseline gap-2">
										<h2 className="m-0 text-body-lg font-semibold text-(--text)">Pinned</h2>
										<span className="in-num text-small text-(--text-4)">{pinnedApps.length}</span>
									</div>
									<AppCollection apps={pinnedApps} view={view} />
								</section>
							) : null}
							{otherApps.length > 0 ? (
								<section className="flex flex-col gap-3">
									<div className="flex items-baseline gap-2">
										<h2 className="m-0 text-body-lg font-semibold text-(--text)">
											{hasActiveFilter ? 'Results' : featured || pinnedApps.length ? 'All apps' : 'Apps'}
										</h2>
										<span className="in-num text-small text-(--text-4)">{otherApps.length}</span>
									</div>
									<AppCollection apps={otherApps} view={view} />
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
								<button
									key={starter.title}
									type="button"
									onClick={() => {
										setPendingPrompt('home', starter.prompt);
										void navigate({ to: '/' });
									}}
									className={cn(
										'in-card group flex flex-col gap-2 p-4 text-left outline-none transition-shadow duration-(--t-fast) hover:shadow-[inset_0_0_0_1px_var(--line-strong)] focus-visible:shadow-(--focus)',
										starter.tint,
									)}
								>
									<span className="inline-flex size-8 items-center justify-center rounded-control bg-(--bg-overlay) text-(--text) shadow-(--sh-1)">
										<Icon icon={starter.icon} size={15} />
									</span>
									<span className="text-body font-semibold text-(--text)">{starter.title}</span>
									<span className="text-small leading-4 text-(--text-2)">{starter.description}</span>
								</button>
							))}
						</div>
					</section>
				</div>
			</div>
		</div>
	);
}
