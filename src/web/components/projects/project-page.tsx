import { useFlueAgent } from '@flue/react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useLocation, useNavigate, useParams, useRouter, useSearch } from '@tanstack/react-router';
import { Popover } from 'radix-ui';
import { ChevronRight, FileArchive, FolderGit2, Hash, Inbox, Loader, MoreHorizontal, Maximize2, Minimize2, PanelRight, Pause, Plus, Settings, SlidersHorizontal, Waypoints, Workflow } from '@/lib/icons';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { api } from '@/lib/api';
import type { Space } from '@/lib/api/spaces';
import { Caption, PanelTab, PanelTabs, StatusDot } from '@/components/kit/instrument';
import { MenuButton } from '@/components/kit/nav';
import { ProjectBoard } from '@/components/projects/project-board';
import { ProjectList } from '@/components/projects/project-list';
import { WorkspaceViewSwitcher } from '@/components/projects/workspace-view-switcher';
import { readDefaultView, resolveView, RETURN_FROM_THREAD, saveDefaultView, type WorkspaceViewId } from '@/components/projects/workspace-views';
import { addToComposer } from '@/lib/composer-inbox';
import { type FeedChannel, ProjectFeed, type TodoHandoff } from '@/components/projects/project-feed';
import { useProjectDrafts } from './project-drafts';
import { DigestButton, DigestPosts } from './project-digest';
import { ChannelWorkspace } from './channel-workspace';
import { UNASSIGNED, useChannelFilter, useSpaceChannels } from '@/components/projects/channels';
import { ChannelCoordinatorSettings } from '@/components/projects/channel-coordinator-settings';
import { cacheStartedTodo, canStartTodo, todoThreadStartKey, useTodoSaves } from '@/components/projects/todo-saves';
import { ProjectActivity, ProjectFiles, ProjectPullRequests, ProjectRoutines } from '@/components/projects/project-panel';
import { SpaceMark } from '@/components/projects/project-sidebar';
import { useModelName, useModels } from '@/lib/models';
import { startingPanels, TaskWorkspace, type TaskPanels } from '@/components/shell/task-workspace';
import { Badge, Btn, EmptyState, Icon, IconBtn, Menu, MenuContent, MenuItem, MenuLabel, MenuSeparator, MenuTrigger } from '@/components/kit/signal';
import { useNotifications } from '@/components/shell/notifications';
import { useOnePane } from '@/lib/one-pane';
import { useOlderTurns, useWindowedClient } from '@/lib/conversation-window';
import { readThreadPanels, saveThreadPanels, useSpace, useSpaceTodos, useThreads } from '@/lib/spaces';
import { useStarting } from '@/lib/starting';
import { StartingTask } from '@/components/thread/starting-task';
import { usePaneSlide } from '@/components/workspace/workspace-pane';
import { openProjectSettings } from '@/lib/project-settings-modal';
import { cn } from '@/lib/utils';

type ProjectView = 'board' | 'files' | 'activity' | 'prs' | 'routines';

const VIEWS: Array<{ id: ProjectView; label: string }> = [
	{ id: 'board', label: 'Board' },
	{ id: 'files', label: 'Files' },
	{ id: 'activity', label: 'Activity' },
	{ id: 'prs', label: 'Pull requests' },
	{ id: 'routines', label: 'Routines' },
];

/** The tabs the right panel had before the board: their names map onto the views. */
const LEGACY_VIEW: Record<string, ProjectView> = { Overview: 'activity', Library: 'files', 'Pull requests': 'prs', Routines: 'routines' };

type DockState = { open: boolean; view: ProjectView };

const dockKey = (spaceId: string) => `anton.project-panel.${spaceId}`;

const DOCK_KEY = 'anton.project-dock-width';
const DOCK_DEFAULT = 380;
const DOCK_MIN = 320;
/** The width the board keeps beside the dock when it is dragged wider. */
const DOCK_RESERVE = 360;

function savedDockWidth(): number | null {
	try {
		const value = Number(localStorage.getItem(DOCK_KEY));
		return Number.isFinite(value) && value > 0 ? value : null;
	} catch {
		return null;
	}
}

function readDock(spaceId: string): DockState {
	try {
		const saved = JSON.parse(localStorage.getItem(dockKey(spaceId)) ?? 'null') as { open?: boolean; view?: string; tab?: string } | null;
		const view = VIEWS.some((item) => item.id === saved?.view) ? (saved!.view as ProjectView) : (LEGACY_VIEW[saved?.tab ?? ''] ?? 'board');
		return { open: saved?.open ?? true, view };
	} catch {
		return { open: true, view: 'board' };
	}
}

function saveDock(spaceId: string, state: DockState) {
	try {
		localStorage.setItem(dockKey(spaceId), JSON.stringify(state));
	} catch {
		// Storage is a convenience; the dock still works without it.
	}
}

const repoName = (fullName: string) => fullName.split('/').filter(Boolean).pop() ?? fullName;

const REPO_CHIP = 'inline-flex h-[20px] min-w-0 items-center gap-1 rounded-inner px-1.5 text-micro font-medium text-(--text-3) shadow-[inset_0_0_0_1px_var(--line-strong)]';
const HEADER_FOCUSABLE = 'button:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])';

function isShown(element: HTMLElement | null): boolean {
	if (!element || !element.isConnected) return false;
	for (let node: HTMLElement | null = element; node; node = node.parentElement) {
		if (node.hidden) return false;
		const style = getComputedStyle(node);
		if (style.display === 'none' || style.visibility === 'hidden') return false;
	}
	return true;
}

function fallbackHeaderControl(trigger: HTMLElement | null): HTMLElement | null {
	const header = trigger?.closest('header');
	if (!header) return null;
	const controls = [...header.querySelectorAll<HTMLElement>(HEADER_FOCUSABLE)];
	const index = trigger ? controls.indexOf(trigger) : -1;
	const ordered = index >= 0 ? [...controls.slice(index + 1), ...controls.slice(0, index)] : controls;
	return ordered.find((control) => control !== trigger && isShown(control)) ?? null;
}

/** Keeps hover as a non-focus-stealing preview while letting keyboard activation move focus into the scrollable list. */
function MultiRepoChip({ first, rest }: { first: Space['repos'][number]; rest: Space['repos'] }) {
	const [open, setOpen] = useState(false);
	const triggerRef = useRef<HTMLButtonElement>(null);
	const panelRef = useRef<HTMLDivElement>(null);
	const listRef = useRef<HTMLUListElement>(null);
	const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
	const focusListOnOpen = useRef(false);
	const restoreFocus = useRef(false);
	const openedByHover = useRef(false);

	const clear = () => clearTimeout(timerRef.current);
	const focusList = () => listRef.current?.focus();
	const scheduleClose = () => {
		clear();
		if (!panelRef.current?.contains(document.activeElement)) {
			timerRef.current = setTimeout(() => setOpen(false), 80);
		}
	};

	useEffect(() => () => clearTimeout(timerRef.current), []);

	// The header hides the repo chip below `xl`; close its portalled popover if the anchor disappears and move focus to a visible header control when needed.
	useEffect(() => {
		if (!open) return;
		const closeIfHidden = () => {
			if (isShown(triggerRef.current)) return;
			const hadFocus = Boolean(panelRef.current?.contains(document.activeElement));
			clearTimeout(timerRef.current);
			restoreFocus.current = false;
			setOpen(false);
			if (hadFocus) fallbackHeaderControl(triggerRef.current)?.focus();
		};
		closeIfHidden();
		window.addEventListener('resize', closeIfHidden);
		const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(closeIfHidden) : null;
		if (observer && triggerRef.current) observer.observe(triggerRef.current);
		return () => {
			window.removeEventListener('resize', closeIfHidden);
			observer?.disconnect();
		};
	}, [open]);

	const engage = () => {
		clear();
		openedByHover.current = false;
		if (open) focusList();
		else {
			focusListOnOpen.current = true;
			setOpen(true);
		}
	};

	return (
		<Popover.Root open={open} onOpenChange={setOpen} modal={false}>
			<Popover.Anchor asChild>
				<button
					ref={triggerRef}
					type="button"
					aria-haspopup="dialog"
					aria-expanded={open}
					onPointerEnter={(event) => {
						if (event.pointerType === 'touch') return;
						clear();
						if (!open) {
							timerRef.current = setTimeout(() => {
								focusListOnOpen.current = false;
								openedByHover.current = true;
								setOpen(true);
							}, 120);
						}
					}}
					onPointerLeave={(event) => {
						if (event.pointerType === 'touch') return;
						scheduleClose();
					}}
					onClick={() => {
						if (open && !openedByHover.current) {
							clear();
							setOpen(false);
						} else {
							engage();
						}
					}}
					onKeyDown={(event) => {
						if (event.key !== 'ArrowDown') return;
						event.preventDefault();
						engage();
					}}
					className={cn(
						REPO_CHIP,
						'max-w-[180px] cursor-default outline-none transition-colors hover:bg-(--bg-hover) hover:text-(--text-2) focus-visible:shadow-(--focus)',
						open && 'bg-(--bg-hover) text-(--text-2)',
					)}
				>
					<Icon icon={FolderGit2} size={10} className="shrink-0" />
					<span className="truncate">{repoName(first.repoFullName)}</span>{' '}
					<span className="in-num shrink-0 text-(--text-4)">+{rest.length}</span>
				</button>
			</Popover.Anchor>
			<Popover.Portal>
				<Popover.Content
					ref={panelRef}
					side="bottom"
					align="end"
					sideOffset={6}
					collisionPadding={12}
					aria-label="Project repositories"
					onOpenAutoFocus={(event) => {
						event.preventDefault();
						if (focusListOnOpen.current) {
							focusListOnOpen.current = false;
							focusList();
						}
					}}
					onCloseAutoFocus={(event) => {
						event.preventDefault();
						if (!restoreFocus.current) return;
						restoreFocus.current = false;
						const target = isShown(triggerRef.current) ? triggerRef.current : fallbackHeaderControl(triggerRef.current);
						target?.focus();
					}}
					onEscapeKeyDown={() => {
						clear();
						restoreFocus.current = Boolean(panelRef.current?.contains(document.activeElement));
					}}
					onInteractOutside={(event) => {
						if (triggerRef.current?.contains(event.target as Node)) {
							event.preventDefault();
							return;
						}
						clear();
						restoreFocus.current = false;
					}}
					onPointerEnter={clear}
					onPointerLeave={(event) => {
						if (event.pointerType === 'touch') return;
						scheduleClose();
					}}
					onFocus={clear}
					onBlur={(event) => {
						const next = event.relatedTarget as Node | null;
						if (event.currentTarget.contains(next) || triggerRef.current?.contains(next)) return;
						clear();
						setOpen(false);
					}}
					onKeyDown={(event) => {
						if (event.key !== 'Tab') return;
						// The popover is portalled to document.body; move focus back to the trigger before Tab runs so focus continues naturally in header order.
						clear();
						restoreFocus.current = false;
						if (isShown(triggerRef.current)) {
							triggerRef.current?.focus();
						} else {
							event.preventDefault();
							fallbackHeaderControl(triggerRef.current)?.focus();
						}
						setOpen(false);
					}}
					className="in-pop z-50 flex w-max max-w-[280px] min-w-[180px] flex-col p-1 outline-none"
				>
					<div className="border-b border-(--line) px-2 py-1.5 text-micro font-medium text-(--text-3) [overflow-wrap:anywhere]">{first.repoFullName}</div>
					<ul
						ref={listRef}
						tabIndex={0}
						aria-label="More repositories"
						className="m-0 mt-1 flex max-h-[240px] list-none flex-col gap-0.5 overflow-y-auto rounded-inner p-0 outline-none focus-visible:shadow-(--focus)"
					>
						{rest.map((repo) => (
							<li key={repo.id} title={repo.repoFullName} className="flex min-w-0 shrink-0 items-center gap-1.5 rounded-inner px-2 py-1 text-small font-medium text-(--text-2)">
								<Icon icon={FolderGit2} size={11} className="shrink-0 text-(--text-3)" />
								<span className="truncate">{repoName(repo.repoFullName)}</span>
							</li>
						))}
					</ul>
				</Popover.Content>
			</Popover.Portal>
		</Popover.Root>
	);
}

export function ProjectReposChip({ repos }: { repos: Space['repos'] }) {
	if (repos.length === 0) return null;
	const [first, ...rest] = repos;
	if (rest.length === 0) {
		return (
			<span title={first.repoFullName} className={cn(REPO_CHIP, 'max-w-[160px]')}>
				<Icon icon={FolderGit2} size={10} className="shrink-0" />
				<span className="truncate">{repoName(first.repoFullName)}</span>
			</span>
		);
	}
	return <MultiRepoChip first={first} rest={rest} />;
}

function eligibleTodo(id: string, saves: ReturnType<typeof useTodoSaves>, activeHandoffs: ReadonlySet<string>) {
	const todo = saves.todos.find((item) => item.id === id);
	return todo && !activeHandoffs.has(id) && !saves.isStartingThread(id) && canStartTodo(todo, saves.stateOf(todo)) ? todo : undefined;
}

export function ProjectPage() {
	const { spaceId } = useParams({ from: '/projects/$spaceId' });
	const { view, channel } = useSearch({ from: '/projects/$spaceId' });
	const { view: organized, loaded, error } = useSpaceChannels(spaceId);
	// Don't open a conversation from an unchecked URL or silently send to the project instead.
	if (view === 'channels' && channel && channel !== UNASSIGNED && !organized.channels.some((entry) => entry.id === channel && !entry.archivedAt)) {
		return (
			<div className="flex min-w-0 flex-1 flex-col items-center justify-center gap-3">
				<MenuButton />
				<span role="status">{error ? 'Could not load channels.' : loaded ? 'This channel was archived or removed.' : 'Loading channel…'}</span>
				<Link to="/projects/$spaceId" params={{ spaceId }} search={{ view: 'channels' }} className="text-(--accent-text)">Open project coordinator</Link>
			</div>
		);
	}
	return <ProjectPageBody key={spaceId} spaceId={spaceId} />;
}

function ProjectPageBody({ spaceId }: { spaceId: string }) {
	const search = useSearch({ from: '/projects/$spaceId' });
	const navigate = useNavigate();
	const space = useSpace(spaceId);
	const { threads } = useThreads(spaceId);
	const { todos } = useSpaceTodos(spaceId);
	const todoSaves = useTodoSaves(spaceId, todos);
	const view = resolveView(search.view, spaceId);
	const channels = view === 'channels';
	const { view: organized, loaded: organizedLoaded } = useSpaceChannels(spaceId);
	const [channelFilter, setChannelFilter] = useChannelFilter(spaceId, organized, organizedLoaded);
	// A link names a conversation, not a Board/List filter. Never construct a coordinator URL from an unchecked search parameter.
	const scope = channels ? search.channel : channelFilter;
	const shownChannel = organized.channels.find((item) => item.id === scope && (!channels || !item.archivedAt));
	const coordinatorId = scope && scope !== UNASSIGNED ? scope : spaceId;
	const projectFeed = coordinatorId === spaceId && organized.channels.length > 0;
	const digest = useQuery({ queryKey: ['space-digest', spaceId], queryFn: () => api.projectDigest(spaceId), enabled: projectFeed });
	const unsent = useProjectDrafts();
	const feedChannel = useMemo<FeedChannel>(
		() => (coordinatorId === spaceId ? null : { id: coordinatorId, name: shownChannel?.name ?? '…', archived: Boolean(shownChannel?.archivedAt) }),
		[coordinatorId, spaceId, shownChannel?.name, shownChannel?.archivedAt],
	);
	const [channelSettings, setChannelSettings] = useState<{ id: string; trigger: HTMLButtonElement } | null>(null);
	const path = `/api/agents/coordinator/${coordinatorId}`;
	const client = useWindowedClient(path);
	const agent = useOlderTurns(path, client, useFlueAgent({ client }));
	const queryClient = useQueryClient();
	// Each handoff belongs to the conversation it went to; the pane tracks the ones in the conversation it shows.
	const [allHandoffs, setHandoffs] = useState<Array<TodoHandoff & { coordinatorId: string }>>([]);
	const handoffs = useMemo(() => allHandoffs.filter((entry) => entry.coordinatorId === coordinatorId), [allHandoffs, coordinatorId]);
	const heading = useRef<HTMLHeadingElement>(null);
	const hasConversation = useRef(false);
	const conversationExists = agent.messages.some((message) => !message.id.startsWith('local:') || Boolean(message.submissionId));
	const resolvedHandoffs = useMemo(() => {
		const settlements = agent.settlements;
		if (!settlements.length) return handoffs;
		const byId = new Map(settlements.map((item) => [item.submissionId, item]));
		let changed = false;
		const next = handoffs.flatMap((entry): TodoHandoff[] => {
			const settled = entry.state === 'accepted' ? byId.get(entry.submissionId) : undefined;
			if (!settled) return [entry];
			changed = true;
			if (settled.outcome === 'completed') return [];
			const reason = settled.error;
			const detail = reason && typeof reason === 'object' && 'message' in reason ? reason.message : reason;
			return [{ todo: entry.todo, state: 'failed', error: typeof detail === 'string' ? detail.trim() : '', settlement: { submissionId: settled.submissionId, outcome: settled.outcome } }];
		});
		return changed ? next : handoffs;
	}, [agent.settlements, handoffs]);
	const handingOff = useMemo(() => new Set(resolvedHandoffs.filter((entry) => entry.state !== 'failed').map((entry) => entry.todo.id)), [resolvedHandoffs]);
	const [saved, setDock] = useState(() => readDock(spaceId));
	const dockRef = useRef(saved);
	// On a phone the dock covers the board, so it shows only once you open it here; the saved choice is the wide screen's.
	const onePane = useOnePane();
	const [paneOpen, setPaneOpen] = useState(false);
	const dockOpen = !channels && (onePane ? paneOpen : saved.open);
	const [expanded, setExpanded] = useState(false);
	const [starting, setStarting] = useState(() => Boolean(search.new || unsent.newThread.current));
	const [row, setRow] = useState<HTMLDivElement | null>(null);
	const drag = useRef<{ pointer: number; x: number; width: number } | null>(null);
	const [available, setAvailable] = useState(0);
	const narrow = onePane || (available > 0 && available < 700);
	const [wideWork, setWideWork] = useState(true);
	const [smallWork, setSmallWork] = useState(false);
	const workOpen = narrow ? smallWork : wideWork;
	useEffect(() => setSmallWork(false), [scope, view]);
	const [requested, setRequested] = useState(savedDockWidth);
	const [resizing, setResizing] = useState(false);
	const asked = useRef(false);
	const busy = agent.status === 'submitted' || agent.status === 'streaming' || handingOff.size > 0;
	const models = useModels();
	const modelName = useModelName();
	const coordinatorModel = shownChannel?.coordinatorModel ?? space.data?.coordinatorModel ?? models.data?.default ?? '';
	const coordinatorName = coordinatorModel ? modelName(coordinatorModel) : '';
	const slide = usePaneSlide(dockOpen);
	const [defaultView, setDefaultView] = useState(() => readDefaultView(spaceId));
	// One-time actions leave the address; the conversation stays in it.
	const keptSearch = search.view ? { view: search.view, channel: search.channel } : {};
	const activeChannel = shownChannel?.archivedAt ? undefined : shownChannel?.id;

	const selectView = useCallback(
		// A pending `ask` stays until its own effect sends it and clears it.
		(next: WorkspaceViewId) => void navigate({ to: '/projects/$spaceId', params: { spaceId }, search: (prev) => ({ ...prev, view: next, channel: next === 'channels' ? activeChannel : undefined }) }),
		[navigate, spaceId, activeChannel],
	);
	const chooseDefault = useCallback(
		(next: WorkspaceViewId) => {
			saveDefaultView(spaceId, next);
			setDefaultView(next);
		},
		[spaceId],
	);

	useLayoutEffect(() => {
		if (!row) return;
		const measure = () => setAvailable(Math.round(row.getBoundingClientRect().width));
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(row);
		return () => observer.disconnect();
	}, [row]);

	const changeDock = useCallback(
		(next: Partial<DockState>) => {
			if (onePane && next.open !== undefined) {
				setPaneOpen(next.open);
				if (!next.open) setExpanded(false);
				const { open: _open, ...rest } = next;
				next = rest;
			}
			const updated = { ...dockRef.current, ...next };
			dockRef.current = updated;
			setDock(updated);
			saveDock(spaceId, updated);
			if (!updated.open) setExpanded(false);
		},
		[spaceId, onePane],
	);
	const openCoordinator = useCallback(() => {
		if (channels) {
			setSmallWork(false);
			if (dockRef.current.view !== 'board') changeDock({ view: 'board' });
		} else changeDock({ open: true });
	}, [channels, changeDock]);
	// Picking a view (from its menu, the command palette or a link) shows its work, not a resource tab left open before.
	// A return (a thread's back link or Escape, or Back to this page) keeps the tab you had open; a link opens the view's work.
	const router = useRouter();
	const [returning] = useState(() => Boolean(router.state.location.state.projectReturn));
	const locationKey = channels ? `channels:${search.channel ?? ''}` : view;
	const shownView = useRef((channels || search.view) && !returning ? null : locationKey);
	useEffect(() => {
		const location = router.state.location;
		if (!location.state.projectReturn) router.history.replace(location.href, { ...location.state, ...RETURN_FROM_THREAD });
	}, [router]);
	useEffect(() => {
		if (shownView.current === locationKey) return;
		shownView.current = locationKey;
		changeDock({ view: 'board' });
	}, [locationKey, changeDock]);
	const focusCoordinator = useCallback(() => heading.current?.focus({ preventScroll: true }), []);
	const refreshCoordinator = useRef(agent.refresh);
	const shownCoordinator = useRef(coordinatorId);
	const organizedRef = useRef(organized);
	const todoSavesRef = useRef(todoSaves);
	const handingOffRef = useRef(handingOff);
	useLayoutEffect(() => {
		refreshCoordinator.current = agent.refresh;
		shownCoordinator.current = coordinatorId;
		organizedRef.current = organized;
		dockRef.current = saved;
		hasConversation.current = conversationExists;
		todoSavesRef.current = todoSaves;
		handingOffRef.current = handingOff;
	}, [saved, conversationExists, todoSaves, handingOff, agent.refresh, coordinatorId, organized]);
	const canRetryHandoff = useCallback((id: string) => Boolean(eligibleTodo(id, todoSaves, handingOff)), [todoSaves, handingOff]);
	const handTodo = useCallback(
		(id: string, focus = false) => {
			const todo = eligibleTodo(id, todoSavesRef.current, handingOffRef.current);
			// The board's mutation enters the cache before observers redraw with its pending state.
			if (!todo || queryClient.isMutating({ mutationKey: [...todoThreadStartKey(spaceId), id], exact: true })) return;
			if (focus) focusCoordinator();
			openCoordinator();
			// It goes to its channel's coordinator, so the pane opens that conversation to show it land.
			const home = organizedRef.current.channels.find((item) => item.id === organizedRef.current.todos[todo.id] && !item.archivedAt);
			let target = home?.id ?? spaceId;
			if (target !== shownCoordinator.current) {
				if (channels) void navigate({ to: '/projects/$spaceId', params: { spaceId }, search: { view: 'channels', channel: home?.id } });
				else setChannelFilter(home?.id ?? null);
			}
			const update = (next: TodoHandoff | null) => setHandoffs((all) => {
				const others = all.filter((entry) => entry.todo.id !== todo.id);
				return next ? [...others, { ...next, coordinatorId: target }] : others;
			});
			update({ todo, state: 'sending' });
			const key = ['space-todos', spaceId];
			void api.startSpaceTodo(spaceId, id, 'coordinator').then(({ todo: savedTodo, submissionId, coordinatorId: went }) => {
				cacheStartedTodo(queryClient, spaceId, savedTodo);
				if (went) target = went;
				update(submissionId ? { todo, state: 'accepted', submissionId } : null);
				// The SDK stops observing a conversation that doesn't exist yet. Admission creates it.
				if (!hasConversation.current && target === shownCoordinator.current) refreshCoordinator.current();
			}, (error: unknown) => {
				update({ todo, state: 'failed', error: error instanceof Error ? error.message : String(error) });
			}).finally(() => void queryClient.invalidateQueries({ queryKey: key }));
		},
		[spaceId, queryClient, focusCoordinator, openCoordinator, setChannelFilter, channels, navigate],
	);
	const retryHandoff = useCallback((id: string) => handTodo(id, true), [handTodo]);

	// A first message from the New project dialog goes to the coordinator once, then leaves the address.
	useEffect(() => {
		if (!search.ask || asked.current || !agent.historyReady) return;
		asked.current = true;
		void agent.sendMessage(search.ask);
		void navigate({ to: '/projects/$spaceId', params: { spaceId }, search: keptSearch, replace: true });
	}, [search.ask, agent.historyReady]);

	// The new thread's form opens in the coordinator's conversation, so the board or view beside it stays.
	const startThread = useCallback(() => {
		setStarting(true);
		openCoordinator();
	}, [openCoordinator]);

	useEffect(() => {
		if (search.new) {
			startThread();
			void navigate({ to: '/projects/$spaceId', params: { spaceId }, search: keptSearch, replace: true });
		}
	}, [search.new]);

	const askAbout = useCallback(
		(references: string) => {
			// An open New thread form stays: the feed shows it beside the composer, and closing it would lose its brief.
			addToComposer(spaceId, { kind: 'text', text: references });
			openCoordinator();
		},
		[spaceId, openCoordinator],
	);

	if (space.isError) {
		return <EmptyState icon={Waypoints} title="No such project" body="It may have been deleted. Projects are listed in the sidebar." className="mt-24" />;
	}
	if (!space.data) return <div className="flex-1" />;
	const data = space.data;
	const projectStatus = busy ? { label: 'Coordinating', icon: Loader }
		: data.state === 'paused' ? { label: 'Paused', icon: Pause }
		: data.state === 'archived' ? { label: 'Archived', icon: FileArchive }
		: null;
	const statusTone = busy ? 'accent' : 'warning';
	const centerVisible = !(dockOpen && (onePane || expanded));
	// Expanded or on a phone the dock covers the board, so it has no width of its own to keep.
	const covers = expanded || onePane;
	const minimum = Math.min(DOCK_MIN, available);
	const maximum = Math.max(minimum, available - DOCK_RESERVE);
	const clamp = (value: number) => Math.round(Math.min(maximum, Math.max(minimum, value)));
	const dockWidth = available ? clamp(requested ?? DOCK_DEFAULT) : DOCK_DEFAULT;
	const chooseDock = (value: number) => {
		const next = clamp(value);
		setRequested(next);
		try {
			localStorage.setItem(DOCK_KEY, String(next));
		} catch {
			// Resizing also works when browser storage is unavailable.
		}
	};

	const digestButton = projectFeed && digest.data ? <DigestButton space={data} channels={organized.channels} view={digest.data} /> : null;
	const digestPosts = projectFeed && digest.data && (digest.data.posts.length || digest.data.skippedAt || digest.data.error)
		? <DigestPosts view={digest.data} spaceId={spaceId} channels={organized.channels} threads={threads} /> : null;
	const feed = (
		<>
			{shownChannel && channelSettings?.id === shownChannel.id ? <ChannelCoordinatorSettings trigger={channelSettings.trigger} spaceId={spaceId} channelId={shownChannel.id} onClose={() => setChannelSettings(null)} /> : null}
			<ProjectFeed key={coordinatorId} channel={feedChannel} unsent={unsent} space={data} agent={agent} threads={threads} starting={starting} onStartingChange={setStarting} handoffs={resolvedHandoffs} canRetryHandoff={canRetryHandoff} onRetryHandoff={retryHandoff}
				digest={digestPosts} digestAt={digest.data?.posts[0]?.at} />
		</>
	);
	const switcher = <WorkspaceViewSwitcher spaceName={data.name} view={view} defaultView={defaultView} compact onSelect={selectView} onSetDefault={chooseDefault} />;
	if (channels && saved.view === 'board') {
		return (
			<div ref={setRow} className="flex min-h-0 min-w-0 flex-1">
				<ChannelWorkspace space={data} view={organized} scope={search.channel} channel={shownChannel} threads={threads} saves={todoSaves}
					heading={heading} model={coordinatorName} busy={busy} onSettings={(trigger) => setChannelSettings({ id: coordinatorId, trigger })} onNewThread={startThread}
					handingOff={handingOff} onHandTodo={handTodo} onHandoffFocus={focusCoordinator} workOpen={workOpen} narrow={narrow}
					onToggleWork={() => narrow ? setSmallWork(!smallWork) : setWideWork(!wideWork)}
					controls={<>
						{digestButton}
						{switcher}
						<Menu>
							<MenuTrigger asChild><IconBtn icon={MoreHorizontal} size="sm" label="Project resources" /></MenuTrigger>
							<MenuContent align="end">
								<MenuLabel>{data.name}</MenuLabel>
								{VIEWS.slice(1).map((item) => <MenuItem key={item.id} onSelect={() => changeDock({ view: item.id })}>{item.label}</MenuItem>)}
								<MenuSeparator />
								<MenuItem icon={Settings} onSelect={() => openProjectSettings(spaceId)}>Project settings</MenuItem>
							</MenuContent>
						</Menu>
					</>}>
					{feed}
				</ChannelWorkspace>
			</div>
		);
	}
	return (
		<div ref={setRow} className="flex min-h-0 min-w-0 flex-1">
			<div className={cn('flex min-h-0 min-w-0 flex-1 flex-col', !centerVisible && 'hidden')}>
				<header className="@container/header flex h-11 shrink-0 items-center gap-2 border-b border-(--line) pr-3 pl-2 md:pl-4">
					<MenuButton />
					{/* A grid whose only shrinkable track is the name's, so the breadcrumb never gets narrower than the parts beside the name and spills over the tabs. */}
					<nav aria-label="Where you are" className="grid grid-cols-[auto_auto_auto_minmax(0,auto)_auto] items-center text-body @2xl/header:shrink-[20]">
						<Link to="/projects" className="col-start-1 mr-1.5 hidden rounded-control text-(--text-3) outline-none hover:text-(--text) focus-visible:shadow-(--focus) @2xl/header:inline">
							Projects
						</Link>
						<Icon icon={ChevronRight} size={12} className="col-start-2 mr-1.5 hidden text-(--text-4) @2xl/header:block" />
						<SpaceMark space={data} size={16} className="col-start-3 mr-1.5" />
						<span className="col-start-4 truncate font-medium text-(--text)">{data.name}</span>
						{projectStatus ? (
							<span title={projectStatus.label} className="col-start-5 ml-1.5 flex">
								<Caption tone={statusTone} className="inline-flex items-center gap-1.5 whitespace-nowrap">
									<StatusDot tone={statusTone} pulse={busy} className="hidden @xl/header:block" />
									<Icon icon={projectStatus.icon} size={12} className="@xl/header:hidden" />
									<span className="@max-xl/header:sr-only">{projectStatus.label}</span>
								</Caption>
							</span>
						) : null}
					</nav>
					{switcher}
					{/* Files, Activity, pull requests and routines belong to the project, so every view keeps them; the first tab is the view's own. */}
					<PanelTabs label="Project views" className="sg-fade-x min-w-[112px] @max-2xl/header:shrink-[3] @max-[14rem]/header:min-w-14">
						{VIEWS.map((item) => (
							<PanelTab key={item.id} on={saved.view === item.id} onSelect={() => changeDock({ view: item.id })}>
								{item.id === 'board' && channels ? 'Channels' : item.id === 'board' && view === 'list' ? 'List' : item.label}
							</PanelTab>
						))}
					</PanelTabs>
					{data.repos.length > 0 ? (
						<div className="hidden shrink-0 items-center @4xl/header:flex">
							<ProjectReposChip repos={data.repos} />
						</div>
					) : null}
					<ProjectInboxLink spaceId={spaceId} />
					<IconBtn icon={Settings} size="sm" label="Project settings" onClick={() => openProjectSettings(spaceId)} />
					<Btn size="sm" variant="primary" icon={Waypoints} aria-label="New thread" onClick={startThread}>
						<span className="hidden @md/header:inline">New thread</span>
					</Btn>
					{!dockOpen && !channels ? <IconBtn icon={PanelRight} size="sm" label="Show the coordinator" onClick={() => changeDock({ open: true })} /> : null}
				</header>
				<div className="min-h-0 flex-1 overflow-y-auto">
					{saved.view === 'board' && view === 'list' ? (
						<ProjectList space={data} threads={threads} saves={todoSaves} handingOff={handingOff} onNewThread={startThread} onAskAbout={askAbout} onHandTodo={handTodo} onHandoffFocus={focusCoordinator} />
					) : saved.view === 'board' ? (
						<ProjectBoard space={data} threads={threads} saves={todoSaves} onNewThread={startThread} onOpenCoordinator={openCoordinator} onAskAbout={askAbout} onHandTodo={handTodo} onHandoffFocus={focusCoordinator} handingOff={handingOff} />
					) : (
						<div className="mx-auto flex h-full w-full max-w-[960px] flex-col gap-3 px-4 py-4 md:px-6">
							{saved.view === 'files' ? <ProjectFiles space={data} threads={threads} /> : null}
							{saved.view === 'activity' ? <ProjectActivity space={data} threads={threads} /> : null}
							{saved.view === 'prs' ? <ProjectPullRequests threads={threads} /> : null}
							{saved.view === 'routines' ? <ProjectRoutines space={data} threads={threads} /> : null}
						</div>
					)}
				</div>
			</div>
			{slide && !channels ? (
			<aside
				aria-label="Coordinator"
				className={cn(
					'min-h-0 min-w-0 flex-col',
					covers ? cn('flex flex-1', slide === 'out' && 'hidden') : 'sg-project-dock relative flex border-l bg-(--bg-app)',
				)}
				data-slide={covers ? undefined : slide}
				data-resizing={resizing || undefined}
				style={covers ? undefined : ({ '--dock-width': available ? `${dockWidth}px` : `${DOCK_DEFAULT}px` } as CSSProperties)}
			>
				{!covers && slide === 'still' ? (
					<div
						role="separator"
						aria-label="Resize the coordinator"
						aria-orientation="vertical"
						aria-valuemin={minimum}
						aria-valuemax={maximum}
						aria-valuenow={dockWidth}
						aria-valuetext={`${dockWidth} pixels`}
						tabIndex={0}
						className="sg-workspace-resizer absolute inset-y-0 left-0 z-20 hidden w-1.5 cursor-col-resize touch-none outline-none md:block"
						onKeyDown={(event) => {
							const next = { ArrowLeft: dockWidth + 24, ArrowRight: dockWidth - 24, Home: minimum, End: maximum }[event.key];
							if (next === undefined) return;
							event.preventDefault();
							chooseDock(next);
						}}
						onPointerDown={(event) => {
							if (event.button !== 0) return;
							event.preventDefault();
							event.currentTarget.focus();
							event.currentTarget.setPointerCapture(event.pointerId);
							drag.current = { pointer: event.pointerId, x: event.clientX, width: dockWidth };
							setResizing(true);
						}}
						onPointerMove={(event) => {
							const start = drag.current;
							if (start?.pointer === event.pointerId) chooseDock(start.width + start.x - event.clientX);
						}}
						onPointerUp={(event) => {
							if (drag.current?.pointer !== event.pointerId) return;
							event.currentTarget.releasePointerCapture(event.pointerId);
							drag.current = null;
							setResizing(false);
						}}
						onLostPointerCapture={() => {
							drag.current = null;
							setResizing(false);
						}}
					/>
				) : null}
				<div className="sg-project-dock-body flex min-h-0 min-w-0 flex-1 flex-col">
				<div className="flex h-11 shrink-0 items-center gap-2 border-b border-(--line) pr-2 pl-3.5">
					<Icon icon={feedChannel ? Hash : Workflow} size={14} className="shrink-0 text-(--text-3)" />
					<h2 ref={heading} tabIndex={-1} className="m-0 min-w-0 flex-1 truncate rounded-control text-body font-medium text-(--text) outline-none focus-visible:shadow-(--focus)">
						{feedChannel ? feedChannel.name : 'Coordinator'}
						{feedChannel ? <span className="sr-only"> coordinator</span> : null}
					</h2>
					{coordinatorName ? (
						<span className="hidden shrink-0 sm:inline-flex">
							<Badge>{coordinatorName}</Badge>
						</span>
					) : null}
					{digestButton}
					{shownChannel && !shownChannel.archivedAt ? (
						<IconBtn icon={SlidersHorizontal} size="sm" label={`#${shownChannel.name} coordinator settings`} onClick={(event) => setChannelSettings({ id: shownChannel.id, trigger: event.currentTarget })} />
					) : null}
					<IconBtn
						icon={expanded ? Minimize2 : Maximize2}
						size="sm"
						label={expanded ? 'Restore the board' : 'Expand the coordinator'}
						onClick={() => setExpanded((current) => !current)}
						className="hidden md:inline-flex"
					/>
					<IconBtn icon={PanelRight} size="sm" label="Hide the coordinator" onClick={() => changeDock({ open: false })} />
				</div>
				{feed}
				</div>
			</aside>
			) : null}
		</div>
	);
}

function typing(event: KeyboardEvent): boolean {
	const target = event.target as HTMLElement | null;
	if (!target || event.defaultPrevented) return true;
	if (target.closest('input, textarea, select, [contenteditable="true"], [role="dialog"], [role="menu"], .xterm')) return true;
	return Boolean(document.querySelector('[role="dialog"], [role="menu"]'));
}

/** Opens the Inbox on this project's rows, counting the unread ones that need you. A narrow header leaves it to the sidebar's Inbox, so the name keeps its room. */
function ProjectInboxLink({ spaceId }: { spaceId: string }) {
	const { data } = useNotifications();
	const waiting = data?.notifications.filter((row) => row.spaceId === spaceId && row.category === 'needs-you' && !row.read).length ?? 0;
	const label = waiting ? `Inbox, ${waiting} ${waiting === 1 ? 'needs' : 'need'} you` : 'Inbox';
	return (
		<Link to="/inbox" search={{ from: spaceId }} aria-label={label} title={label} className={cn('sg-btn sg-btn--ghost sg-btn--sm hidden shrink-0 @2xl/header:inline-flex', waiting ? 'gap-1 px-1.5' : 'sg-icon-btn')}>
			<Icon icon={Inbox} size={13} />
			{waiting ? <span className="in-num text-small text-(--text)">{waiting}</span> : null}
		</Link>
	);
}

/** Its workspace panels are kept per thread, so switching back finds them as they were. Escape goes back to the coordinator. */
export function ThreadPage() {
	const { spaceId, threadId } = useParams({ from: '/projects/$spaceId/threads/$threadId' });
	const search = useSearch({ from: '/projects/$spaceId/threads/$threadId' });
	const navigate = useNavigate();
	const space = useSpace(spaceId);
	const starting = useStarting(threadId);
	const origin = useLocation({ select: (location) => location.state.projectOrigin });
	const { view: organized, loaded } = useSpaceChannels(spaceId);
	const back = useMemo(() => {
		if (origin?.spaceId !== spaceId) return {};
		const { view, channel } = origin;
		if (channel && channel !== UNASSIGNED && loaded && !organized.channels.some((item) => item.id === channel && !item.archivedAt)) return {};
		return { view, channel };
	}, [spaceId, origin, loaded, organized.channels]);
	const returnState = back.view ? RETURN_FROM_THREAD : undefined;
	// Each time it opens, a thread shows the panels you pinned; whether its workspace was open is its own.
	const [panels, setPanels] = useState<TaskPanels>(() => {
		const start = startingPanels();
		return { ...start, open: readThreadPanels(threadId, start).open };
	});

	useEffect(() => {
		function onKey(event: KeyboardEvent) {
			if (event.key !== 'Escape' || typing(event)) return;
			void navigate({ to: '/projects/$spaceId', params: { spaceId }, search: back, state: returnState });
		}
		window.addEventListener('keydown', onKey);
		return () => window.removeEventListener('keydown', onKey);
	}, [spaceId, navigate, back, returnState]);

	const leading = (
		<>
			<Link
				to="/projects/$spaceId"
				params={{ spaceId }}
				search={back}
				state={returnState}
				title={back.view === 'list' ? 'Back to the list (Esc)' : 'Back to the coordinator (Esc)'}
				className="flex min-w-0 shrink items-center gap-1.5 rounded-control py-0.5 pr-1 text-body text-(--text-3) outline-none hover:text-(--text) focus-visible:shadow-(--focus)"
			>
				{space.data ? <SpaceMark space={space.data} size={16} /> : null}
				<span className="hidden max-w-[160px] truncate sm:inline">{space.data?.name ?? 'Project'}</span>
			</Link>
			<Icon icon={ChevronRight} size={12} className="shrink-0 text-(--text-4)" />
		</>
	);
	if (starting) return <StartingTask starting={starting} workspace={panels.open} narrow={panels.active === null} leading={leading} onDiscard={() => void navigate({ to: '/projects/$spaceId', params: { spaceId }, search: back, state: returnState })} />;
	return (
		<TaskWorkspace
			sessionId={threadId}
			panels={panels}
			onPanelsChange={(next) => {
				setPanels(next);
				saveThreadPanels(threadId, next);
				if (search.panel) void navigate({ to: '/projects/$spaceId/threads/$threadId', params: { spaceId, threadId }, search: {}, state: true, replace: true });
			}}
			panelRequest={search.panel}
			leading={leading}
		/>
	);
}
