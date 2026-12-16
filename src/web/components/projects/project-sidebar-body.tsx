import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { Popover } from 'radix-ui';
import { ArrowLeft, ChevronsUpDown, FolderPlus, Hash, type IconComponent, Inbox, LayoutGrid, ListFilter, Pencil, Plus, Search, Settings, Waypoints, X } from '@/lib/icons';
import { channelSections, ChannelsDialog, UNASSIGNED, useChannelChange, useSpaceChannels } from './channels';
import { resolveView } from './workspace-views';
import { Glyph } from '@/components/marks/thread-glyph';
import { useNotifications } from '@/components/shell/notifications';
import { useDeferredValue, useMemo, useRef, useState } from 'react';
import { ThreadGroup } from './thread-group';
import { GroupHeading, ROW, SpaceMark } from '@/components/projects/project-sidebar';
import { Btn, Icon, IconBtn, Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger, SearchField } from '@/components/kit/signal';
import { Disclosure } from '@/components/kit/disclosure';
import { FIELD } from '@/components/settings/parts';
import { CompactViewItem, FacetSubmenus, FilterChips } from '@/components/shell/task-filters';
import { api } from '@/lib/api';
import type { Session } from '@/lib/api/sessions';
import type { SpaceChannels } from '@/lib/api/spaces';
import { groupByState, stateOf, useSpaces, useThreads } from '@/lib/spaces';
import { openProjectSettings } from '@/lib/project-settings-modal';
import { DEFAULT_VIEW, FACET_KEYS, type FacetKey, filterCount, matches, readView, saveView, type TaskView, toggleIn } from '@/lib/task-view';
import { cn } from '@/lib/utils';

/** Threads narrow by these; their state is what the sections already group by. */
const THREAD_FACETS = FACET_KEYS.filter((key) => key !== 'status');

function ThreadsToolbar({
	threads,
	shown,
	filters,
	onToggle,
	onClear,
	compact,
	onToggleCompact,
	query,
	onQuery,
}: {
	threads: Session[];
	shown: number;
	filters: TaskView['filters'];
	onToggle: (key: FacetKey, value: string) => void;
	onClear: () => void;
	compact: boolean;
	onToggleCompact: () => void;
	query: string;
	onQuery: (next: string) => void;
}) {
	const [searching, setSearching] = useState(false);
	const close = () => {
		onQuery('');
		setSearching(false);
	};
	const open = searching || Boolean(query);
	const active = filterCount(filters);
	const actions = (
		<>
			{open ? <IconBtn icon={X} size="xs" label="Close search" onClick={close} /> : <IconBtn icon={Search} size="xs" label="Search threads" onClick={() => setSearching(true)} />}
			<Menu>
				<MenuTrigger asChild>
					<IconBtn icon={ListFilter} size="xs" label="Filter threads" className={cn(active > 0 && 'text-(--accent-text)')} />
				</MenuTrigger>
				<MenuContent side="right" align="start" sideOffset={6} className="w-[224px]">
					<FacetSubmenus filters={filters} onToggle={onToggle} tasks={threads} keys={THREAD_FACETS} />
					<MenuSeparator />
					<CompactViewItem compact={compact} onToggle={onToggleCompact} />
					<MenuSeparator />
					<MenuItem icon={X} disabled={active === 0} onSelect={onClear}>
						Clear filters
					</MenuItem>
				</MenuContent>
			</Menu>
		</>
	);
	if (open) {
		return (
			<div className="mt-3 flex h-6 shrink-0 items-center gap-1 pl-0.5">
				<SearchField size="sm" autoFocus value={query} onChange={onQuery} onEscape={close} placeholder="Search threads" className="flex-1" />
				<span className="-my-1 flex shrink-0 items-center">{actions}</span>
			</div>
		);
	}
	if (active) {
		return (
			<div className="mt-3 flex min-h-6 items-center gap-1 pl-2">
				<FilterChips filters={filters} onToggle={onToggle} tasks={threads} />
				<span className="flex shrink-0 items-center">{actions}</span>
			</div>
		);
	}
	return (
		<GroupHeading label="Threads" count={shown}>
			{actions}
		</GroupHeading>
	);
}

/** One line, so collapsed it is an icon the size of the rows around it. Its menu is the way out of the project. */
export function ProjectSwitcher({ spaceId, collapsed = false, onNavigate }: { spaceId: string; collapsed?: boolean; onNavigate: () => void }) {
	const navigate = useNavigate();
	const spaces = useSpaces();
	const space = spaces.data?.spaces.find((item) => item.id === spaceId);
	const go = (to: () => Promise<void>) => {
		onNavigate();
		void to();
	};
	const name = space?.name ?? 'Project';
	const counts = space ? `${space.repos.length} repo${space.repos.length === 1 ? '' : 's'} · ${space.threads} thread${space.threads === 1 ? '' : 's'}` : '';
	return (
		<Menu>
			<MenuTrigger asChild>
				<button
					type="button"
					title={[collapsed ? name : '', counts].filter(Boolean).join(' · ') || undefined}
					className="sg-nav-pin group/switch mb-1.5 flex h-8 shrink-0 items-center gap-2 rounded-control px-[7px] text-left outline-none hover:bg-(--bg-hover) focus-visible:shadow-(--focus) data-[state=open]:bg-(--bg-active)"
				>
					{space ? <SpaceMark space={space} size={18} className="shrink-0" /> : <span className="size-[18px] shrink-0" />}
					<span className="sg-nav-label min-w-0 flex-1 truncate text-body font-semibold text-(--text)">{name}</span>
					<Icon icon={ChevronsUpDown} size={13} className="sg-nav-label shrink-0 text-(--text-4) group-hover/switch:text-(--text-2)" />
				</button>
			</MenuTrigger>
			<MenuContent side={collapsed ? 'right' : 'bottom'} align="start" sideOffset={collapsed ? 10 : 4} className="w-[220px]">
				{(spaces.data?.spaces ?? [])
					.filter((item) => item.state !== 'archived')
					.map((item) => (
						<MenuItem key={item.id} checked={item.id === spaceId} hint={item.counts.waiting || undefined} onSelect={() => go(() => navigate({ to: '/projects/$spaceId', params: { spaceId: item.id } }))}>
							<span className="flex min-w-0 items-center gap-2">
								<SpaceMark space={item} size={14} />
								<span className="truncate">{item.name}</span>
							</span>
						</MenuItem>
					))}
				<MenuSeparator />
				<MenuItem icon={Settings} onSelect={() => openProjectSettings(spaceId)}>
					Project settings
				</MenuItem>
				<MenuItem icon={Plus} onSelect={() => go(() => navigate({ to: '/projects', search: { create: true } }))}>
					New project
				</MenuItem>
				<MenuSeparator />
				<MenuItem icon={LayoutGrid} onSelect={() => go(() => navigate({ to: '/projects' }))}>
					All projects
				</MenuItem>
				<MenuItem icon={ArrowLeft} onSelect={() => go(() => navigate({ to: '/' }))}>
					All tasks
				</MenuItem>
			</MenuContent>
		</Menu>
	);
}

type NameAction = {
	spaceId: string;
	label: string;
	initialName?: string;
	save: (name: string) => Promise<SpaceChannels>;
	onSaved?: () => void;
};

function ChannelNameForm({ change, label, initialName = '', save, onSaved }: NameAction & { change: ReturnType<typeof useChannelChange> }) {
	const [name, setName] = useState(initialName);
	const next = name.trim();
	const valid = next.length > 0 && next !== initialName && !change.isPending;
	return (
		<form
			className="flex flex-col gap-2"
			onSubmit={(event) => {
				event.preventDefault();
				if (valid) change.mutate(() => save(next), { onSuccess: onSaved });
			}}
		>
			<label className="flex min-w-0 flex-col gap-1.5 text-small font-medium text-(--text-2)">
				<span className="truncate">{label}</span>
				<input
					className={cn(FIELD, 'h-8')}
					value={name}
					maxLength={70}
					readOnly={change.isPending}
					onChange={(event) => {
						setName(event.target.value);
						if (change.error) change.reset();
					}}
				/>
			</label>
			{change.error ? <p role="alert" className="m-0 text-small text-(--bad)">{change.error.message}</p> : null}
			<div className="flex justify-end gap-1.5">
				<Popover.Close asChild><Btn size="sm" variant="ghost" disabled={change.isPending}>Cancel</Btn></Popover.Close>
				<Btn type="submit" size="sm" variant="primary" disabled={!valid} aria-live="polite">{change.isPending ? 'Saving…' : initialName ? 'Save' : 'Add'}</Btn>
			</div>
		</form>
	);
}

const CHANNEL_ACTION = 'size-6 max-md:size-9 hover:text-(--text) data-[state=open]:text-(--text) focus-visible:shadow-(--focus-inset)';
const REVEAL_ACTION = 'pointer-events-none opacity-0 transition-opacity duration-(--t-fast) group-hover/channel:pointer-events-auto group-hover/channel:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100';

function ChannelNameAction({ icon, ...action }: NameAction & { icon: IconComponent }) {
	const [open, setOpen] = useState(false);
	const trigger = useRef<HTMLButtonElement>(null);
	const change = useChannelChange(action.spaceId);
	const handleOpenChange = (next: boolean) => {
		if (change.isPending) return;
		if (next) change.reset();
		setOpen(next);
	};
	return (
		<Popover.Root open={open} onOpenChange={handleOpenChange}>
			<Popover.Trigger asChild>
				<IconBtn
					ref={trigger}
					size={action.initialName ? 'xs' : 'md'}
					className={cn(CHANNEL_ACTION, icon !== Plus && REVEAL_ACTION, action.initialName ? 'text-(--text-3)' : 'text-(--text-2)')}
					icon={icon}
					label={action.label}
				/>
			</Popover.Trigger>
			<Popover.Portal>
				<Popover.Content
					aria-label={action.label}
					align="end"
					sideOffset={4}
					collisionPadding={8}
					className="in-pop z-50 w-60 max-w-(--radix-popover-content-available-width) p-3"
					onKeyDownCapture={(event) => {
						if (change.isPending && event.key === 'Escape') {
							event.preventDefault();
							trigger.current?.focus();
						}
					}}
				>
					<ChannelNameForm {...action} change={change} onSaved={() => { setOpen(false); action.onSaved?.(); }} />
				</Popover.Content>
			</Popover.Portal>
		</Popover.Root>
	);
}

function ChannelLinks({ spaceId, name, threads, view, active, onNavigate }: {
	spaceId: string;
	name: string;
	threads: Session[];
	view: SpaceChannels;
	active?: string;
	onNavigate: () => void;
}) {
	const { data } = useNotifications();
	const noHover = window.matchMedia?.('(hover: none)').matches;
	const [managing, setManaging] = useState(false);
	const [folded, setFolded] = useState<string[]>([]);
	const unread = new Set(data?.notifications.filter((row) => row.spaceId === spaceId && !row.read).map((row) => row.sessionId));
	const counts = new Map<string, { waiting: number; working: number; unread: boolean }>();
	let waiting = 0;
	for (const thread of threads) {
		const id = view.threads[thread.id] ?? UNASSIGNED;
		const signal = counts.get(id) ?? { waiting: 0, working: 0, unread: false };
		const state = stateOf(thread);
		if (state === 'waiting') {
			signal.waiting++;
			waiting++;
		}
		if (state === 'working') signal.working++;
		if (unread.has(thread.id)) signal.unread = true;
		counts.set(id, signal);
	}
	const row = (id: string, label: string) => {
		const signal = counts.get(id);
		const current = active === id;
		return (
			<div key={id} className={cn('group/channel flex items-center rounded-control', current && 'bg-(--bg-active)')}>
				<Link
					to="/projects/$spaceId"
					params={{ spaceId }}
					search={{ view: 'channels', channel: id }}
					activeOptions={{ exact: true }}
					onClick={onNavigate}
					aria-current={current ? 'page' : undefined}
					className={cn(ROW, 'h-7 flex-1 max-md:h-9', current && 'text-(--text)')}
				>
					<Icon icon={id === UNASSIGNED ? Inbox : Hash} size={14} className={current ? 'text-(--accent-text)' : 'text-(--text-3)'} />
					<span title={label} className={cn('min-w-0 flex-1 truncate', (signal?.unread || current) && 'font-medium text-(--text)')}>{label}</span>
					{signal?.working ? <span role="img" aria-label={`${signal.working} working`}><Glyph kind="working" size={13} /></span> : null}
					{signal?.waiting ? <span className="in-num rounded-full bg-(--warn-soft) px-1.5 text-micro text-(--warn)">{signal.waiting}<span className="sr-only"> waiting on you</span></span> : null}
					{signal?.unread ? <span role="img" aria-label="Unread notifications" className="mr-1 size-1.5 rounded-full bg-(--accent-text)" /> : null}
				</Link>
				{!noHover && id !== UNASSIGNED ? (
					<ChannelNameAction spaceId={spaceId} icon={Pencil} label={`Rename #${label}`} initialName={label} save={(name) => api.editChannel(spaceId, id, { name })} />
				) : null}
			</div>
		);
	};
	return (
		<nav aria-label="Project channels" className="flex flex-col gap-px">
			<Link to="/inbox" search={{ from: spaceId }} onClick={onNavigate} className={cn(ROW, 'h-7 max-md:h-9')}>
				<Icon icon={Inbox} size={14} className="text-(--text-3)" />
				<span className="flex-1">Needs you</span>
				{waiting ? <span className="in-num text-small text-(--warn)">{waiting}</span> : null}
			</Link>
			{channelSections(view).map(({ group, channels }) => {
				const key = group?.id ?? '';
				const open = !folded.includes(key);
				const expand = () => setFolded((current) => current.filter((id) => id !== key));
				return (
					<div key={key}>
						<GroupHeading
							label={group?.name ?? 'Channels'}
							showActions
							className="group/channel max-md:h-9"
							open={open}
							onToggle={channels.length ? (open ? () => setFolded([...folded, key]) : expand) : undefined}
						>
							{noHover ? null : group ? (
								<ChannelNameAction spaceId={spaceId} icon={Pencil} label={`Rename group ${group.name}`} initialName={group.name} save={(name) => api.editChannelGroup(spaceId, group.id, { name })} />
							) : (
								<>
									<IconBtn icon={Settings} className={cn(CHANNEL_ACTION, REVEAL_ACTION)} label="Manage channels" onClick={() => setManaging(true)} />
									<ChannelNameAction spaceId={spaceId} icon={FolderPlus} label="Add group" save={(name) => api.createChannelGroup(spaceId, { name })} />
								</>
							)}
							{noHover && !group ? (
								<IconBtn icon={Plus} className={CHANNEL_ACTION} label="Manage channels" onClick={() => setManaging(true)} />
							) : (
								<ChannelNameAction
									spaceId={spaceId}
									icon={Plus}
									label={group ? `Add channel to ${group.name}` : 'Add channel'}
									save={async (name) => (await api.createChannel(spaceId, { name, groupId: group?.id ?? null })).view}
									onSaved={expand}
								/>
							)}
						</GroupHeading>
						<Disclosure open={open}>
							<div className="flex flex-col gap-px">{channels.map((item) => row(item.id, item.name))}</div>
						</Disclosure>
					</div>
				);
			})}
			<div className="mt-2 border-t border-(--line) pt-2">{row(UNASSIGNED, 'Unassigned')}</div>
			{managing ? <ChannelsDialog spaceId={spaceId} spaceName={name} view={view} onClose={() => setManaging(false)} /> : null}
		</nav>
	);
}

export function ProjectSidebarBody({
	spaceId,
	threadId,
	collapsed = false,
	compact: controlledCompact,
	onCompactChange,
	onNavigate,
}: {
	spaceId: string;
	threadId?: string;
	collapsed?: boolean;
	compact?: boolean;
	onCompactChange?: (compact: boolean) => void;
	onNavigate: () => void;
}) {
	const spaces = useSpaces();
	const { threads } = useThreads(spaceId);
	const space = spaces.data?.spaces.find((item) => item.id === spaceId);
	// Each project keeps its own filters while the page is open; a search is for the project in front of you.
	const [filtersBy, setFiltersBy] = useState<Record<string, TaskView['filters']>>({});
	const [localCompact, setLocalCompact] = useState(() => readView().compact);
	const compact = controlledCompact ?? localCompact;
	const toggleCompact = () => {
		const next = !compact;
		if (onCompactChange) onCompactChange(next);
		else {
			setLocalCompact(next);
			saveView({ ...readView(), compact: next });
		}
	};
	const [queryState, setQueryState] = useState<{ spaceId: string; value: string }>({ spaceId, value: '' });
	const query = queryState.spaceId === spaceId ? queryState.value : '';
	const setQuery = (value: string) => setQueryState({ spaceId, value });
	const deferredQuery = useDeferredValue(query);
	const filters = filtersBy[spaceId] ?? DEFAULT_VIEW.filters;
	const setFilters = (next: TaskView['filters']) => setFiltersBy((current) => ({ ...current, [spaceId]: next }));
	const words = deferredQuery.trim().toLowerCase();
	const shown = useMemo(
		() => threads.filter((thread) => matches(thread, filters) && (!words || thread.title.toLowerCase().includes(words))),
		[threads, filters, words],
	);
	const narrowed = shown.length !== threads.length;
	const groups = useMemo(() => groupByState(shown), [shown]);
	const { view } = useSpaceChannels(spaceId);
	const search = useSearch({ strict: false });
	const inChannels = !threadId && resolveView(search.view, spaceId) === 'channels';
	const enabled = inChannels || view.groups.length > 0 || view.channels.some((item) => !item.archivedAt);
	const active = threadId ? view.threads[threadId] ?? UNASSIGNED : inChannels ? search.channel : undefined;
	const coordinatorActive = !threadId && !active;
	return (
		<div className="flex min-h-0 flex-1 flex-col">
			<div className="-mr-2 flex min-h-0 flex-1 flex-col overflow-y-auto pr-2 pb-2">
				<div>
					<Link
						to="/projects/$spaceId"
						params={{ spaceId }}
						search={threadId ? {} : { view: search.view }}
						activeOptions={{ exact: true }}
						onClick={onNavigate}
						aria-current={coordinatorActive ? 'page' : undefined}
						title={collapsed ? 'Coordinator' : undefined}
						className={cn(ROW, 'sg-nav-pin h-7', coordinatorActive && 'text-(--text)')}
					>
						{coordinatorActive ? <span aria-hidden className="absolute inset-0 rounded-control bg-(--bg-active)" /> : null}
						<span className="relative inline-flex shrink-0 items-center justify-center text-(--accent-text)">
							<Icon icon={Waypoints} size={15} />
						</span>
						<span className="sg-nav-label relative min-w-0 flex-1 truncate text-body font-medium">Coordinator</span>
					</Link>
				</div>
				<div className="sg-nav-more flex flex-col">
					{enabled ? <ChannelLinks key={spaceId} spaceId={spaceId} name={space?.name ?? 'Project'} view={view} threads={threads} active={active} onNavigate={onNavigate} /> : null}
					{!inChannels && threads.length ? (
						<ThreadsToolbar
							threads={threads}
							shown={shown.length}
							filters={filters}
							onToggle={(key, value) => setFilters(toggleIn(filters, key, value))}
							onClear={() => setFilters(DEFAULT_VIEW.filters)}
							compact={compact}
							onToggleCompact={toggleCompact}
							query={query}
							onQuery={setQuery}
						/>
					) : null}
					{!inChannels && groups.map((group) => (
						<ThreadGroup key={group.state} state={group.state} threads={group.threads} activeId={threadId} repos={space?.repos.length ?? 1} compact={compact} onNavigate={onNavigate} />
					))}
					{inChannels ? null : threads.length === 0 ? (
						<div className="px-2 pt-2 text-small text-(--text-4)">Threads the coordinator or you start show here, by state.</div>
					) : narrowed && shown.length === 0 ? (
						<div className="px-2 pt-2 text-small text-(--text-4)">No thread matches.</div>
					) : null}
				</div>
			</div>
		</div>
	);
}
