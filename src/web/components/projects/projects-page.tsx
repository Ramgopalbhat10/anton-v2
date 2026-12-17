import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { Check, ChevronDown, FolderGit2, MessageSquare, Plus, Search, Settings } from '@/lib/icons';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Dialog, Popover } from 'radix-ui';
import { ProjectArt } from '@/components/marks/illustrations';
import { Caption } from '@/components/kit/instrument';
import { IconPicker, suggestIcon } from '@/components/marks/project-icon-picker';
import { SpaceMark } from '@/components/projects/project-sidebar';
import { StartingView } from '@/components/projects/starting-view';
import { saveDefaultView, type WorkspaceViewId } from '@/components/projects/workspace-views';
import { PopoverContent } from '@/components/ui/popover';
import { countKinds, dailyActivity, DaySpark, KIND_LABEL, KINDS, StateSplit } from '@/components/projects/project-viz';
import { STATE_COLOR } from '@/components/marks/thread-glyph';
import { AREA } from '@/components/settings/repo-settings';
import { FIELD } from '@/components/settings/parts';
import { Btn, EmptyState, Icon, SearchField, Spinner } from '@/components/kit/signal';
import { MenuButton } from '@/components/kit/nav';
import { useNow } from '@/components/thread/subagents';
import { ThreadStateIcon } from '@/components/projects/thread-state-icon';
import { api } from '@/lib/api';
import type { Space } from '@/lib/api/spaces';
import { when, whenAgo } from '@/lib/format';
import { useProjects } from '@/lib/projects';
import { stateOf, threadActiveAt, useSpaces, useThreads } from '@/lib/spaces';
import { cn } from '@/lib/utils';

/** Rows a card keeps room for, so cards in a row line up whatever each holds. */
const CARD_ROWS = 2;

function ProjectCard({ space }: { space: Space }) {
	const { threads } = useThreads(space.id);
	const open = threads.filter((thread) => stateOf(thread) !== 'resolved');
	const counts = space.counts;
	const openCount = Object.entries(counts).reduce((total, [state, count]) => (state === 'resolved' ? total : total + count), 0);
	const now = useNow(false);
	const repos = space.repos.slice(0, 3);
	const extra = space.repos.length - repos.length;
	const kinds = countKinds(threads);
	const shownKinds = KINDS.filter((kind) => kinds[kind] > 0);
	return (
		<div
			className={cn(
				'in-card relative overflow-hidden transition-[box-shadow,translate] duration-(--t) ease-(--ease) hover:shadow-[inset_0_0_0_1px_var(--line-strong),var(--sh-2)] motion-safe:hover:-translate-y-px',
				space.state === 'archived' && 'opacity-70',
			)}
		>
			<Link to="/projects/$spaceId" params={{ spaceId: space.id }} aria-label={`Open ${space.name}`} className="absolute inset-0 rounded-card outline-none focus-visible:shadow-(--focus)" />
			<div className="pointer-events-none flex min-w-0 flex-1 flex-col">
				<div className="flex items-start gap-2.5 px-3.5 pt-3.5">
					<SpaceMark space={space} size={28} />
					<div className="flex min-w-0 flex-1 flex-col gap-0.5">
						<div className="flex items-center gap-1.5">
							<span className="min-w-0 flex-1 truncate text-body font-semibold text-(--text)">{space.name}</span>
							{space.state !== 'active' ? <span className="shrink-0 text-micro font-medium text-(--warn)">{space.state === 'paused' ? 'Paused' : 'Archived'}</span> : null}
						</div>
						<span className="truncate text-small text-(--text-3)" title={space.goal || undefined}>
							{space.goal || 'No goal yet. Tell the coordinator what this project is for.'}
						</span>
					</div>
					<Link
						to="/projects/$spaceId/settings"
						params={{ spaceId: space.id }}
						aria-label={`${space.name} settings`}
						className="pointer-events-auto relative -mr-1.5 -mt-1 inline-flex size-6 shrink-0 items-center justify-center rounded-control text-(--text-3) outline-none transition-colors hover:bg-(--bg-hover) hover:text-(--text) focus-visible:shadow-(--focus)"
					>
						<Icon icon={Settings} size={13} />
					</Link>
				</div>
				<div className="flex items-start gap-4 px-3.5 pt-3">
					<div className="flex flex-col">
						<span className="in-num text-body font-semibold text-(--text)">{openCount}</span>
						<span className="text-micro text-(--text-3)">Open</span>
					</div>
					<div className="flex flex-col">
						<span className={cn('in-num text-body font-semibold', counts.waiting ? 'text-(--warn)' : 'text-(--text)')}>{counts.waiting}</span>
						<span className="whitespace-nowrap text-micro text-(--text-3)">Needs you</span>
					</div>
					<div className="flex flex-col">
						<span className="in-num text-body font-semibold text-(--text)">{counts.working}</span>
						<span className="text-micro text-(--text-3)">Working</span>
					</div>
					<span className="min-w-2 flex-1" />
					<DaySpark bars={dailyActivity(threads, now, 14)} className="shrink-0 self-end" />
				</div>
				{threads.length ? (
					<div className="flex flex-col gap-2 px-3.5 pt-3">
						<StateSplit threads={threads} height={6} />
						<div className="flex flex-wrap gap-x-2.5 gap-y-1 text-micro text-(--text-3)">
							{shownKinds.map((kind) => (
								<span key={kind} className="inline-flex items-center gap-1">
									<span aria-hidden className="size-1.5 rounded-mark" style={{ background: kind === 'resolved' ? 'var(--track)' : STATE_COLOR[kind] }} />
									{KIND_LABEL[kind]}
									<span className="in-num font-medium text-(--text)">{kinds[kind]}</span>
								</span>
							))}
						</div>
					</div>
				) : null}
				<div className="flex min-h-[22px] flex-wrap items-center gap-1 px-3.5 pt-2.5">
					{repos.map((repo) => (
						<span key={repo.id} title={repo.repoFullName} className="inline-flex h-[20px] max-w-[48%] min-w-0 items-center gap-1 rounded-inner px-1.5 text-micro font-medium text-(--text-2) shadow-[inset_0_0_0_1px_var(--line-strong)]">
							<Icon icon={FolderGit2} size={10} className="shrink-0 text-(--text-3)" />
							<span className="truncate">{repo.repoFullName.split('/').pop()}</span>
						</span>
					))}
					{extra > 0 ? <span className="inline-flex h-[20px] items-center rounded-inner px-1.5 text-micro font-medium text-(--text-3) shadow-[inset_0_0_0_1px_var(--line-strong)]">+{extra}</span> : null}
					{space.repos.length === 0 ? (
						<span className="inline-flex h-[20px] items-center gap-1 rounded-inner px-1.5 text-micro font-medium text-(--text-3) shadow-[inset_0_0_0_1px_var(--line-strong)]">
							<Icon icon={MessageSquare} size={10} className="shrink-0" />
							Chats only
						</span>
					) : null}
				</div>
				<div className="mt-3 border-t border-(--line)" />
				<div className="flex flex-col px-2 pt-1.5 pb-2" style={{ minHeight: CARD_ROWS * 26 }}>
					{open.length ? (
						open.slice(0, CARD_ROWS).map((thread) => (
							<Link
								key={thread.id}
								to="/projects/$spaceId/threads/$threadId"
								params={{ spaceId: space.id, threadId: thread.id }}
								aria-label={`Open thread ${thread.title}`}
								className="pointer-events-auto relative flex h-[26px] items-center gap-2 rounded-control px-1.5 outline-none transition-colors duration-(--t-fast) hover:bg-(--bg-hover) focus-visible:shadow-(--focus)"
							>
								<ThreadStateIcon thread={thread} size={12} />
								<span className="min-w-0 flex-1 truncate text-small text-(--text-2)">{thread.title}</span>
								<span className="in-num shrink-0 text-micro text-(--text-4)">{when(threadActiveAt(thread))}</span>
							</Link>
						))
					) : (
						<div className="flex h-[26px] items-center px-1.5 text-small text-(--text-3)">All quiet{space.activeAt ? ` · active ${whenAgo(space.activeAt)}` : ''}</div>
					)}
				</div>
			</div>
		</div>
	);
}

function Summary({ spaces }: { spaces: Space[] }) {
	const sum = (pick: (space: Space) => number) => spaces.reduce((total, space) => total + pick(space), 0);
	const waiting = sum((space) => space.counts.waiting);
	const open = sum((space) => Object.entries(space.counts).reduce((total, [state, count]) => (state === 'resolved' ? total : total + count), 0));
	const items: Array<[string, number, string?]> = [
		[spaces.length === 1 ? 'project' : 'projects', spaces.length],
		[open === 1 ? 'open thread' : 'open threads', open],
		[waiting === 1 ? 'needs you' : 'need you', waiting, 'text-(--warn)'],
	];
	return (
		<div className="flex flex-wrap items-baseline gap-x-4 gap-y-1 text-small text-(--text-3)">
			{items.map(([label, value, tone]) => (
				<span key={label} className="inline-flex items-baseline gap-1">
					<span className={cn('in-num font-semibold text-(--text)', tone)}>{value}</span>
					{label}
				</span>
			))}
		</div>
	);
}

function ProjectRepositories({ value, onChange }: { value: string[]; onChange: (ids: string[]) => void }) {
	const projects = useProjects();
	const [query, setQuery] = useState('');
	if (projects.isPending) return <Spinner size={14} />;
	if (projects.isError) return <Btn onClick={() => void projects.refetch()}>Retry loading repositories</Btn>;
	const repos = projects.data.projects;
	if (!repos.length) {
		return (
			<Caption>
				Threads work as chats. You can <Link to="/settings/$section" params={{ section: 'repos' }} className="text-(--accent-text) hover:underline">add a repository in Settings</Link> later.
			</Caption>
		);
	}
	const selected = repos.filter((repo) => value.includes(repo.id));
	const label = selected.length === 0 ? 'Select repositories' : selected.length === 1 ? selected[0]!.repoFullName : `${selected.length} repositories`;
	const needle = query.trim().toLowerCase();
	const shown = repos.filter((repo) => repo.repoFullName.toLowerCase().includes(needle));
	return (
		<Popover.Root modal onOpenChange={() => setQuery('')}>
			<Popover.Trigger asChild>
				<button type="button" aria-label={`Repositories: ${label}`} className={cn(FIELD, 'flex h-8 w-full items-center gap-2 text-left')}>
					<Icon icon={FolderGit2} size={14} className="shrink-0 text-(--text-3)" />
					<span className={cn('min-w-0 flex-1 truncate', !selected.length && 'text-(--text-3)')}>{label}</span>
					<Icon icon={ChevronDown} size={13} className="shrink-0 text-(--text-3)" />
				</button>
			</Popover.Trigger>
			<PopoverContent align="start" collisionPadding={8} aria-label="Select repositories" className="max-h-(--radix-popover-content-available-height) w-(--radix-popover-trigger-width) gap-1 p-1">
				<SearchField label="Search repositories" placeholder="Search repositories" value={query} onChange={setQuery} />
				<div className="max-h-56 overflow-y-auto">
					{shown.map((repo) => {
						const on = value.includes(repo.id);
						return (
							<button
								key={repo.id}
								type="button"
								aria-pressed={on}
								className="sg-menu-item"
								onClick={() => onChange(on ? value.filter((id) => id !== repo.id) : [...value, repo.id])}
							>
								<Icon icon={FolderGit2} size={13} className="sg-menu-item__icon" />
								<span className="sg-menu-item__label truncate">{repo.repoFullName}</span>
								{on ? <Icon icon={Check} size={13} className="sg-menu-item__check" /> : null}
							</button>
						);
					})}
					{!shown.length ? <Caption className="block p-2">No matching repositories</Caption> : null}
				</div>
				<div className="flex items-center justify-between gap-2 border-t border-(--line) px-1 pt-1">
					<Caption>{selected.length ? 'Each thread uses one repository.' : 'Without a repository, threads work as chats.'}</Caption>
					<Popover.Close asChild><Btn size="sm">Done</Btn></Popover.Close>
				</div>
			</PopoverContent>
		</Popover.Root>
	);
}

// Match the form's md: grid so tab order follows the preview when it moves above the fields.
const splitDialog = typeof window === 'undefined' ? undefined : window.matchMedia?.('(min-width: 48rem)');
function subscribeLayout(onChange: () => void) {
	splitDialog?.addEventListener('change', onChange);
	return () => splitDialog?.removeEventListener('change', onChange);
}

function NewProjectDialog({ onClose }: { onClose: () => void }) {
	const split = useSyncExternalStore(subscribeLayout, () => splitDialog?.matches ?? true, () => true);
	const navigate = useNavigate();
	const returnFocus = useRef(document.activeElement instanceof HTMLElement ? document.activeElement : null);
	const queryClient = useQueryClient();
	const [view, setView] = useState<WorkspaceViewId>('classic');
	const preview = <StartingView key="preview" value={view} onChange={setView} />;
	const [name, setName] = useState('');
	const [icon, setIcon] = useState<string | null>(null);
	const mark = icon ?? suggestIcon(name);
	const [goal, setGoal] = useState('');
	const [repoIds, setRepoIds] = useState<string[]>([]);
	const [ask, setAsk] = useState('');
	const create = useMutation({
		mutationFn: () => api.createSpace({ name: name.trim(), icon: mark, goal: goal.trim(), repoIds }),
		onSuccess: (space) => {
			queryClient.setQueryData(['space', space.id], space);
			queryClient.setQueryData<{ spaces: Space[] }>(['spaces'], (current) =>
				current ? { ...current, spaces: [space, ...current.spaces.filter((item) => item.id !== space.id)] } : { spaces: [space] },
			);
			saveDefaultView(space.id, view);
			onClose();
			void navigate({ to: '/projects/$spaceId', params: { spaceId: space.id }, search: { view, ask: ask.trim() || undefined } });
		},
	});
	return (
		<Dialog.Root open onOpenChange={(open) => { if (!open) onClose(); }}>
			<Dialog.Portal>
				<Dialog.Overlay className="fixed inset-0 z-40 bg-(--bg-scrim)" />
				<Dialog.Content
					aria-describedby={undefined}
					onCloseAutoFocus={(event) => {
						if (returnFocus.current?.isConnected) {
							event.preventDefault();
							returnFocus.current.focus();
						}
					}}
					className="in-pop in-pop--modal fixed top-1/2 left-1/2 z-50 w-[calc(100%-1.5rem)] max-w-[440px] -translate-1/2 overflow-hidden md:max-w-[880px]"
				>
					<form
						className="grid max-h-[calc(100dvh-1.5rem)] scroll-pb-16 grid-cols-1 overflow-y-auto md:grid-cols-[48%_52%] md:grid-rows-[1fr_auto]"
						onSubmit={(event) => {
							event.preventDefault();
							if (name.trim() && !create.isPending) create.mutate();
						}}
					>
						{!split && preview}
						<div key="fields" className="flex min-w-0 flex-col gap-3 p-4 text-body md:gap-5 md:p-6">
							<Dialog.Title className="text-h2 font-semibold tracking-tight">New project</Dialog.Title>
							<div className="flex flex-col gap-1.5">
								<label htmlFor="project-name" className="font-medium">Project name</label>
								<div className="flex items-center gap-2.5">
									<IconPicker modal value={mark} name={name} onChange={setIcon} size={28} />
									<input autoFocus required id="project-name" value={name} onChange={(event) => setName(event.target.value)} placeholder="Billing v2" className={cn(FIELD, 'h-8 flex-1')} />
								</div>
							</div>
							<div className="flex flex-col gap-1.5">
								<label htmlFor="project-goal" className="font-medium">Goal <Caption>Optional</Caption></label>
								<textarea id="project-goal" value={goal} onChange={(event) => setGoal(event.target.value)} rows={2} placeholder="What do you want to accomplish?" className={`${AREA} text-body leading-5`} />
							</div>
							<div className="flex flex-col gap-1.5">
								<span className="font-medium">Repositories <Caption>Optional</Caption></span>
								<ProjectRepositories value={repoIds} onChange={setRepoIds} />
							</div>
							<div className="flex flex-col gap-1.5">
								<label htmlFor="project-first-message" className="font-medium">First message to the coordinator <Caption>Optional</Caption></label>
								<textarea id="project-first-message" value={ask} onChange={(event) => setAsk(event.target.value)} rows={2} placeholder="Start by splitting the rollout into threads…" className={`${AREA} text-body leading-5 md:min-h-20`} />
							</div>
							{create.isError ? <span role="alert" className="text-small wrap-anywhere text-(--bad)">{create.error.message}</span> : null}
						</div>
						{split && preview}
						<footer className="sticky bottom-0 flex items-center justify-end gap-2 border-t border-(--line) bg-(--bg-overlay) px-4 py-3 md:px-6 md:py-4">
							<Btn size="lg" variant="ghost" onClick={onClose}>Cancel</Btn>
							<Btn type="submit" size="lg" variant="primary" icon={Plus} disabled={!name.trim() || create.isPending}>
								{create.isPending ? 'Creating…' : 'Create project'}
							</Btn>
						</footer>
					</form>
				</Dialog.Content>
			</Dialog.Portal>
		</Dialog.Root>
	);
}

export function ProjectsPage() {
	const search = useSearch({ from: '/projects' });
	const navigate = useNavigate();
	const spaces = useSpaces();
	const [query, setQuery] = useState('');
	const [creating, setCreating] = useState(Boolean(search.create));
	useEffect(() => {
		if (search.create) {
			setCreating(true);
			void navigate({ to: '/projects', search: {}, replace: true });
		}
	}, [search.create]);
	const list = [...(spaces.data?.spaces ?? [])].sort((a, b) => Number(a.state === 'archived') - Number(b.state === 'archived') || b.counts.waiting - a.counts.waiting || b.activeAt.localeCompare(a.activeAt));
	const active = list.filter((space) => space.state !== 'archived');
	const needle = query.trim().toLowerCase();
	const shown = needle
		? list.filter((space) => `${space.name} ${space.goal} ${space.repos.map((repo) => repo.repoFullName).join(' ')}`.toLowerCase().includes(needle))
		: list;
	return (
		<div className="flex min-h-0 flex-1 flex-col">
			<header className="flex h-11 shrink-0 items-center gap-2 border-b border-(--line) pr-3 pl-2 md:pl-4">
				<MenuButton />
				<nav aria-label="Where you are" className="flex min-w-0 shrink-0 items-center text-body">
					<span className="font-medium text-(--text)">Projects</span>
				</nav>
				<span className="min-w-2 flex-1" />
				<SearchField value={query} onChange={setQuery} placeholder="Search projects" label="Search projects" size="sm" className="hidden w-[200px] shrink-0 md:flex" />
				<Btn size="sm" variant="primary" icon={Plus} onClick={() => setCreating(true)} className="shrink-0">
					New project
				</Btn>
			</header>
			<div className="min-h-0 flex-1 overflow-y-auto">
				<div className="mx-auto flex w-full max-w-[1080px] flex-col gap-5 px-6 py-7 md:px-8">
					<div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
						<div className="flex min-w-0 flex-col gap-1">
							<h1 className="m-0 text-h1 font-semibold tracking-[-0.02em] text-(--text)">Projects</h1>
							<p className="m-0 max-w-[560px] text-body text-(--text-3)">A goal, its repositories, and a coordinator that runs threads in parallel.</p>
						</div>
						{active.length > 0 ? <Summary spaces={active} /> : null}
					</div>
					{spaces.isPending ? <Spinner size={13} /> : null}
					{spaces.isError ? (
						<div role="alert" className="in-card flex flex-wrap items-center gap-3 p-4 text-body text-(--text-2)">
							Unable to load projects. Check your connection and try again.
							<Btn size="sm" onClick={() => void spaces.refetch()}>
								Try again
							</Btn>
						</div>
					) : null}
					{spaces.data && list.length === 0 ? (
						<EmptyState
							art={<ProjectArt className="w-full max-w-[360px]" />}
							title="Run several threads at once"
							body="A project groups work under one goal, with or without repositories. Its coordinator splits the work into threads that run in parallel, each in its own sandbox, and tells you which need you."
						>
							<Btn size="sm" variant="primary" icon={Plus} onClick={() => setCreating(true)}>
								New project
							</Btn>
						</EmptyState>
					) : null}
					{shown.length ? (
						<div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
							{shown.map((space) => (
								<ProjectCard key={space.id} space={space} />
							))}
							<button
								type="button"
								onClick={() => setCreating(true)}
								className="group/new flex min-h-[180px] flex-col items-center justify-center gap-1.5 rounded-card border border-dashed border-(--line-strong) px-6 text-center text-(--text-3) outline-none transition-colors duration-(--t-fast) hover:bg-(--bg-hover) hover:text-(--text-2) focus-visible:shadow-(--focus)"
							>
								<Icon icon={Plus} size={18} />
								<span className="text-body font-medium text-(--text-2) group-hover/new:text-(--text)">New project</span>
								<span className="text-small leading-4">Start from a goal or a repository</span>
							</button>
						</div>
					) : list.length ? (
						<EmptyState icon={Search} title="No projects match" body="Try another search." />
					) : null}
				</div>
			</div>
			{creating ? <NewProjectDialog onClose={() => setCreating(false)} /> : null}
		</div>
	);
}
