import { useNavigate } from '@tanstack/react-router';
import { type ReactNode, type Ref, useState } from 'react';
import { MenuButton } from '@/components/kit/nav';
import { Btn, Icon, IconBtn, Menu, MenuContent, MenuItem, MenuLabel, MenuSeparator, MenuTrigger } from '@/components/kit/signal';
import type { Session } from '@/lib/api/sessions';
import type { Channel, Space, SpaceChannels, SpaceTodo } from '@/lib/api/spaces';
import { ChevronDown, Hash, Inbox, ListTodo, PanelRight, Plus, Settings, SlidersHorizontal, Waypoints } from '@/lib/icons';
import { openProjectSettings } from '@/lib/project-settings-modal';
import { groupByState, stateOf } from '@/lib/spaces';
import { cn } from '@/lib/utils';
import { channelSections, ChannelsDialog, UNASSIGNED } from './channels';
import { Capacity, type TodoActions, TodoDialog, TodoMenu, TodoSaveNotice, useStartTodo, waitingTodo } from './project-board';
import { SidebarHeading } from './project-sidebar';
import { ThreadGroup } from './thread-group';
import { todoIsUnsaved, type TodoSaves } from './todo-saves';

type Actions = Pick<TodoActions, 'onHandTodo' | 'onHandoffFocus'>;

function WorkTodo({ spaceId, todo, saves, handingOff, onEdit, ...actions }: Actions & {
	spaceId: string;
	todo: SpaceTodo;
	saves: TodoSaves;
	handingOff: boolean;
	onEdit: (todo: SpaceTodo) => void;
}) {
	const start = useStartTodo(spaceId, todo);
	const save = saves.stateOf(todo);
	const status = start.isPending || saves.isStartingThread(todo.id) ? 'Starting…' : handingOff ? 'Handing off…' : todo.status === 'in_progress' ? 'With the coordinator' : '';
	return (
		<div className="flex flex-col rounded-control px-2 py-1 hover:bg-(--bg-hover)" aria-busy={save?.saving || undefined}>
			<div className="flex items-start gap-2">
				<button type="button" onClick={() => onEdit(todo)} disabled={todoIsUnsaved(save)} className="flex min-w-0 flex-1 items-start gap-2 rounded-control py-0.5 text-left outline-none focus-visible:shadow-(--focus)">
					<Icon icon={ListTodo} size={14} className="mt-0.5 shrink-0 text-(--text-3)" />
					<span className="min-w-0">
						<span className="block truncate text-body" title={todo.title}>{todo.title}</span>
						{status || todo.description ? <span className="block truncate text-micro text-(--text-3)">{status || todo.description}</span> : null}
					</span>
				</button>
				<TodoMenu todo={todo} saves={saves} start={start} handingOff={handingOff} onEdit={onEdit} {...actions} />
			</div>
			<TodoSaveNotice save={save} />
			{start.error ? <span role="alert" className="text-small text-(--bad)">{start.error.message}</span> : null}
		</div>
	);
}

function Work({ space, channel, threads, todos, saves, handingOff, onNewThread, ...actions }: Actions & {
	space: Space;
	channel?: Channel;
	threads: Session[];
	todos: SpaceTodo[];
	saves: TodoSaves;
	handingOff: ReadonlySet<string>;
	onNewThread: () => void;
}) {
	const [editing, setEditing] = useState<SpaceTodo | 'new' | null>(null);
	const [open, setOpen] = useState(true);
	return (
		<aside aria-label="Work" className="flex min-h-0 min-w-0 flex-col overflow-y-auto bg-(--bg-app) px-2 pb-4">
			<header className="flex h-12 shrink-0 items-center gap-1 px-2">
				<h2 className="min-w-0 flex-1 truncate text-body font-medium">
					{channel ? `Work in #${channel.name}` : 'Work'}
					<span className="in-num ml-1.5 text-small font-normal text-(--text-3)">{threads.length + todos.length}</span>
				</h2>
				<Btn icon={Plus} size="sm" variant="ghost" onClick={() => setEditing('new')}>Add to-do</Btn>
				<IconBtn icon={Waypoints} size="sm" label="New thread" onClick={onNewThread} />
			</header>
			<div className="mx-2 mb-1 border-b border-(--line) pb-3">
				<Capacity space={space} threads={threads} limit={channel?.maxParallel} />
			</div>
			{groupByState(threads).map(({ state, threads: group }) => (
				<ThreadGroup key={state} state={state} threads={group} compact={false} repos={space.repos.length} />
			))}
			{todos.length ? (
				<section aria-label="To do">
					<SidebarHeading label="To do" count={todos.length} open={open} onToggle={() => setOpen(!open)} />
					{open ? todos.map((todo) => (
						<WorkTodo key={todo.id} spaceId={space.id} todo={todo} saves={saves} handingOff={handingOff.has(todo.id)} onEdit={setEditing} {...actions} />
					)) : null}
				</section>
			) : !threads.length ? (
				<p className="px-2 py-4 text-small text-(--text-3)">No threads or to-dos yet. Add a to-do here or ask the coordinator to start work.</p>
			) : null}
			{editing ? <TodoDialog spaceId={space.id} repos={space.repos} todo={editing === 'new' ? null : editing} channelId={channel?.id}
				onSave={(draft) => editing === 'new' ? saves.create(draft) : saves.edit(editing, draft)} onClose={() => setEditing(null)} /> : null}
		</aside>
	);
}

export function ChannelWorkspace({ space, view, scope, channel, threads, saves, heading, model, busy, controls, children, onSettings, onToggleWork, workOpen, narrow, ...actions }: Actions & {
	space: Space;
	view: SpaceChannels;
	scope?: string;
	channel?: Channel;
	threads: Session[];
	saves: TodoSaves;
	handingOff: ReadonlySet<string>;
	heading: Ref<HTMLHeadingElement>;
	model: string;
	busy: boolean;
	controls: ReactNode;
	children: ReactNode;
	onSettings: (trigger: HTMLButtonElement) => void;
	onNewThread: () => void;
	onToggleWork: () => void;
	workOpen: boolean;
	narrow: boolean;
}) {
	const navigate = useNavigate();
	const [managing, setManaging] = useState(false);
	const go = (id?: string) => void navigate({ to: '/projects/$spaceId', params: { spaceId: space.id }, search: { view: 'channels', channel: id } });
	const inScope = (home?: string | null) => !scope || (home ?? UNASSIGNED) === scope;
	const scoped = threads.filter((thread) => inScope(view.threads[thread.id]));
	const todos = saves.todos.filter((todo) => waitingTodo(todo) && inScope(view.todos[todo.id] ?? saves.homeOf(todo.id)));
	const running = scoped.filter((thread) => stateOf(thread) === 'working').length;
	const cap = Math.min(space.maxParallel, channel?.maxParallel ?? space.maxParallel);
	const title = channel?.name ?? (scope === UNASSIGNED ? 'Unassigned' : 'Project coordinator');
	const description = channel?.description || (scope === UNASSIGNED ? 'Project coordinator · Work without a channel' : channel ? `${space.name} · Channel coordinator` : space.goal || space.name);
	const autonomy = (channel?.autonomy ?? space.autonomy) === 'start' ? 'Starts threads' : 'Asks first';
	return (
		<>
			<div className="@container/channel flex min-h-0 min-w-0 flex-1 flex-col">
				<header className="flex min-h-14 shrink-0 items-center gap-1.5 border-b border-(--line) px-2 py-2 md:px-4 @max-[360px]/channel:gap-0 @max-[360px]/channel:px-1">
					<MenuButton />
					<div className="min-w-0 flex-1">
						<h1 ref={heading} tabIndex={-1} className="flex items-center gap-1.5 rounded-control text-body-lg font-medium outline-none focus-visible:shadow-(--focus)">
							<Menu>
								<MenuTrigger asChild>
									<button type="button" aria-label={`Switch channel: ${title}`} className="flex min-w-0 items-center gap-1 rounded-control outline-none hover:text-(--accent-text) focus-visible:shadow-(--focus)">
										<Icon icon={channel ? Hash : scope ? Inbox : Waypoints} size={15} className="shrink-0 text-(--accent-text)" />
										<span className="truncate">{title}</span>
										<Icon icon={ChevronDown} size={12} className="shrink-0 text-(--text-3)" />
									</button>
								</MenuTrigger>
								<MenuContent align="start" className="w-[240px]">
									<MenuItem icon={Waypoints} checked={!scope} onSelect={() => go()}>Project coordinator</MenuItem>
									{channelSections(view).filter((group) => group.channels.length).map(({ group, channels }) => (
										<div key={group?.id ?? ''}>
											<MenuLabel>{group?.name ?? 'Channels'}</MenuLabel>
											{channels.map((item) => <MenuItem key={item.id} icon={Hash} checked={scope === item.id} onSelect={() => go(item.id)}>{item.name}</MenuItem>)}
										</div>
									))}
									<MenuSeparator />
									<MenuItem icon={Inbox} checked={scope === UNASSIGNED} onSelect={() => go(UNASSIGNED)}>Unassigned</MenuItem>
									<MenuItem icon={Settings} onSelect={() => setManaging(true)}>Manage channels…</MenuItem>
								</MenuContent>
							</Menu>
							{busy ? <span className="shrink-0 text-small text-(--accent-text) @max-sm/channel:sr-only" role="status">Working</span> : null}
						</h1>
						<p className="mt-0.5 truncate text-small text-(--text-3)" title={description}>{description}</p>
					</div>
					<button type="button" onClick={(event) => channel ? onSettings(event.currentTarget) : openProjectSettings(space.id)} aria-label={channel ? `#${channel.name} coordinator settings` : 'Project settings'} title={`${model} · ${autonomy} · ${running} of ${cap} running`}
						className="sg-btn sg-btn--ghost sg-btn--sm shrink-0 gap-2 text-small text-(--text-3)">
						{model ? <span className="hidden max-w-32 truncate rounded-control bg-(--bg-hover) px-1.5 py-0.5 @2xl/channel:inline">{model}</span> : null}
						<span className="hidden rounded-control bg-(--bg-hover) px-1.5 py-0.5 @xl/channel:inline">{autonomy}</span>
						<span className="in-num hidden @lg/channel:inline">{running} of {cap} running</span>
						<Icon icon={SlidersHorizontal} size={14} />
					</button>
					{controls}
					<button type="button" onClick={onToggleWork} aria-label="Work" aria-pressed={workOpen} className={cn('sg-btn sg-btn--sm shrink-0 gap-1.5', workOpen ? 'sg-btn--secondary' : 'sg-btn--ghost')}>
						<Icon icon={PanelRight} size={14} />Work
					</button>
				</header>
				<div className="flex min-h-0 min-w-0 flex-1">
					<section aria-label="Coordinator" className={cn('min-h-0 min-w-0 flex-1 flex-col', workOpen && narrow ? 'hidden' : 'flex')}>{children}</section>
					{workOpen ? (
						<div className={cn('grid min-w-0 grid-cols-1 grid-rows-1', narrow ? 'flex-1' : 'w-[32%] min-w-[280px] max-w-[380px] border-l border-(--line)')}>
							<Work key={scope ?? space.id} space={space} channel={channel} threads={scoped} todos={todos} saves={saves} {...actions} />
						</div>
					) : null}
				</div>
			</div>
			{managing ? <ChannelsDialog spaceId={space.id} spaceName={space.name} view={view} onClose={() => setManaging(false)} /> : null}
		</>
	);
}
