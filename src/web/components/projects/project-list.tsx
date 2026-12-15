import { FolderGit2, Hash, ListTodo, MessageSquare, Plus } from '@/lib/icons';
import { memo, useMemo, useState } from 'react';
import { Segmented, SegmentedItem } from '@/components/kit/instrument';
import { Btn, EmptyState, Icon, SearchField } from '@/components/kit/signal';
import { Glyph, type GlyphKind, glyphKind, KIND_LABEL } from '@/components/marks/thread-glyph';
import { PrStatus } from '@/components/marks/pr-status';
import { COLUMNS, columnThreads, taggedRepos, TodoDialog, TodoMenu, TodoSaveNotice, type TodoActions, useStartTodo, waitingTodo } from '@/components/projects/project-board';
import { useOpenThread } from '@/components/projects/thread-card';
import { todoIsUnsaved, type TodoSaves } from '@/components/projects/todo-saves';
import { itemKey, itemRepoIds, matchesQuery, RepoFilter, repoGroups, SelectBox, SelectionBar, threadItem, todoItem, useSelection, type WorkItem } from '@/components/projects/work-items';
import { ChannelFilter, channelLabel, ChannelsDialog, MoveToChannel, UNASSIGNED, useWorkChannels } from '@/components/projects/channels';
import { repoShort, type Session } from '@/lib/api/sessions';
import type { Space, SpaceTodo } from '@/lib/api/spaces';
import { age } from '@/lib/format';
import { threadActiveAt } from '@/lib/spaces';
import { cn } from '@/lib/utils';

type Section = { id: string; label: string; glyph: GlyphKind | null; rows: WorkItem[] };

/** The board's columns, as sections: the List shows the same work, grouped the same way. */
const SECTIONS = [{ id: 'todo', label: 'To do', glyph: null }, ...COLUMNS.map(({ id, label, glyph }) => ({ id, label, glyph }))] as const;
type SectionId = (typeof SECTIONS)[number]['id'];
type Filter = 'all' | SectionId;

const FILTER_LABEL: Record<Filter, string> = { all: 'All work', todo: 'To do', needs: 'Needs you', working: 'Working', review: 'Review', done: 'Done' };
const FILTERS: Filter[] = ['all', 'todo', 'needs', 'working', 'review', 'done'];

const CELL = 'h-9 border-t border-(--line) px-2 align-middle';
const MUTED = 'text-small text-(--text-3)';

/** `channel`: as `#name`, or null in none. */
function ChannelCell({ channel }: { channel: string | null }) {
	return <td className={cn(CELL, MUTED, 'hidden max-w-[160px] truncate whitespace-nowrap @4xl/list:table-cell')}>{channel ?? '—'}</td>;
}

const ThreadRowCells = memo(function ThreadRowCells({ thread, channel }: { thread: Session; channel: string | null }) {
	const open = useOpenThread();
	const kind = glyphKind(thread);
	return (
		<>
			<td className={cn(CELL, 'max-w-0 w-full')}>
				<button type="button" onClick={() => open(thread)} title={thread.title} className="flex w-full min-w-0 items-center gap-2 rounded-control text-left outline-none focus-visible:shadow-(--focus)">
					<Glyph kind={kind} size={13} className="shrink-0" />
					<span className="min-w-0 truncate text-body font-medium text-(--text)">{thread.title}</span>
				</button>
			</td>
			<td className={cn(CELL, MUTED, 'hidden whitespace-nowrap @xl/list:table-cell')}>Thread</td>
			<td className={cn(CELL, 'whitespace-nowrap text-small text-(--text-2)')}>{KIND_LABEL[kind]}</td>
			<td className={cn(CELL, MUTED, 'hidden max-w-[180px] @2xl/list:table-cell')}>
				<span className="flex min-w-0 items-center gap-1">
					<Icon icon={thread.projectId ? FolderGit2 : MessageSquare} size={11} className="shrink-0" />
					<span className="truncate">{repoShort(thread)}</span>
				</span>
			</td>
			<ChannelCell channel={channel} />
			<td className={cn(CELL, MUTED, 'hidden whitespace-nowrap @3xl/list:table-cell')}>{thread.prUrl ? <PrStatus thread={thread} /> : '—'}</td>
			<td className={cn(CELL, MUTED, 'in-num hidden text-right whitespace-nowrap @lg/list:table-cell')}>{age(threadActiveAt(thread))}</td>
			<td className={cn(CELL, 'w-8')} />
		</>
	);
});

function TodoRowCells({ space, todo, channel, saves, handingOff, onEdit, onHandTodo, onHandoffFocus }: Pick<TodoActions, 'onHandTodo' | 'onHandoffFocus'> & { space: Space; todo: SpaceTodo; channel: string | null; saves: TodoSaves; handingOff: boolean; onEdit: (todo: SpaceTodo) => void }) {
	const start = useStartTodo(space.id, todo);
	const save = saves.stateOf(todo);
	const tagged = taggedRepos(space.repos, todo.repos);
	const state = start.isPending || saves.isStartingThread(todo.id) ? 'Starting…' : handingOff ? 'Handing off…' : todo.status === 'in_progress' ? 'With the coordinator' : 'To do';
	return (
		<>
			<td className={cn(CELL, 'max-w-0 w-full')} aria-busy={save?.saving || undefined}>
				<button type="button" onClick={() => onEdit(todo)} disabled={todoIsUnsaved(save)} title={todo.title} className="flex w-full min-w-0 items-center gap-2 rounded-control text-left outline-none focus-visible:shadow-(--focus)">
					<Icon icon={ListTodo} size={13} className="shrink-0 text-(--text-3)" />
					<span className="min-w-0 truncate text-body font-medium text-(--text)">{todo.title}</span>
				</button>
				<TodoSaveNotice save={save} />
				{start.error ? <span role="alert" className="block text-small text-(--bad)">{start.error.message}</span> : null}
			</td>
			<td className={cn(CELL, MUTED, 'hidden whitespace-nowrap @xl/list:table-cell')}>To-do</td>
			<td className={cn(CELL, 'whitespace-nowrap text-small text-(--text-2)')}>{state}</td>
			<td className={cn(CELL, MUTED, 'hidden max-w-[180px] @2xl/list:table-cell')}>
				{tagged.length ? (
					<span className="flex min-w-0 items-center gap-1" title={tagged.map((repo) => repo.repoFullName).join('\n')}>
						<Icon icon={FolderGit2} size={11} className="shrink-0" />
						<span className="truncate">{tagged.map((repo) => repo.repoFullName.split('/').pop()).join(', ')}</span>
					</span>
				) : '—'}
			</td>
			<ChannelCell channel={channel} />
			<td className={cn(CELL, MUTED, 'hidden @3xl/list:table-cell')}>—</td>
			<td className={cn(CELL, MUTED, 'in-num hidden text-right whitespace-nowrap @lg/list:table-cell')}>{age(todo.updatedAt)}</td>
			<td className={cn(CELL, 'w-8 text-right')}>
				<TodoMenu todo={todo} saves={saves} start={start} handingOff={handingOff} onEdit={onEdit} onHandTodo={onHandTodo} onHandoffFocus={onHandoffFocus} />
			</td>
		</>
	);
}

export const ProjectList = memo(function ProjectList({
	space,
	threads,
	saves,
	handingOff,
	onNewThread,
	onAskAbout,
	onHandTodo,
	onHandoffFocus,
}: Pick<TodoActions, 'onHandTodo' | 'onHandoffFocus'> & {
	space: Space;
	threads: Session[];
	saves: TodoSaves;
	handingOff?: ReadonlySet<string>;
	onNewThread: () => void;
	/** Hands the coordinator's composer exact references to these items, for a question you then write. */
	onAskAbout: (references: string) => void;
}) {
	const [filter, setFilter] = useState<Filter>('all');
	const [repo, setRepo] = useState<string | null>(null);
	const [query, setQuery] = useState('');
	const [editing, setEditing] = useState<SpaceTodo | 'new' | null>(null);
	const channels = useWorkChannels(space.id, saves.homeOf);
	const { inChannel, home } = channels;
	const needle = query.trim().toLowerCase();

	const sections = useMemo<Section[]>(() => {
		const todoRows = saves.todos.filter(waitingTodo).map(todoItem);
		return SECTIONS.map((section) => ({
			...section,
			rows: section.id === 'todo' ? todoRows : columnThreads(threads, COLUMNS.find((column) => column.id === section.id)!.kinds).map(threadItem),
		}));
	}, [saves.todos, threads]);

	const everything = useMemo(() => sections.flatMap((section) => section.rows), [sections]);
	const groups = useMemo(() => repoGroups(space, everything), [space, everything]);
	const allRows = useMemo(() => new Map(everything.map((row) => [itemKey(row), row] as const)), [everything]);
	const shown = useMemo(
		() =>
			sections
				.filter((section) => filter === 'all' || section.id === filter)
				.map((section) => ({ ...section, rows: section.rows.filter((row) => matchesQuery(row, needle) && (repo === null || itemRepoIds(row, space.repos).includes(repo)) && inChannel(row)) }))
				.filter((section) => section.rows.length > 0),
		[sections, filter, needle, repo, space.repos, inChannel],
	);
	const visibleKeys = useMemo(() => shown.flatMap((section) => section.rows.map(itemKey)), [shown]);

	const { selected, setSelected, chosen, toggle, clear } = useSelection(allRows);
	const visibleSet = useMemo(() => new Set(visibleKeys), [visibleKeys]);
	const hidden = chosen.filter((row) => !visibleSet.has(itemKey(row))).length;
	const allVisibleChosen = visibleKeys.length > 0 && visibleKeys.every((key) => selected.has(key));
	const someVisibleChosen = visibleKeys.some((key) => selected.has(key));

	const toggleVisible = () => setSelected((current) => {
		const next = new Set(current);
		if (allVisibleChosen) for (const key of visibleKeys) next.delete(key);
		else for (const key of visibleKeys) next.add(key);
		return next;
	});

	const channelText = (row: WorkItem) => {
		const id = home(row);
		return id === UNASSIGNED ? null : channelLabel(channels.view, id);
	};

	const counts = useMemo(() => {
		const total: Record<Filter, number> = { all: 0, todo: 0, needs: 0, working: 0, review: 0, done: 0 };
		for (const section of sections) {
			total[section.id] = section.rows.length;
			total.all += section.rows.length;
		}
		return total;
	}, [sections]);

	const dialog = editing ? (
		<TodoDialog
			spaceId={space.id}
			repos={space.repos}
			todo={editing === 'new' ? null : editing}
			channelId={channels.writeIn}
			onSave={(draft) => (editing === 'new' ? saves.create(draft) : saves.edit(editing, draft))}
			onClose={() => setEditing(null)}
		/>
	) : channels.managing ? (
		<ChannelsDialog spaceId={space.id} spaceName={space.name} view={channels.view} onClose={channels.closeManage} />
	) : null;

	if (counts.all === 0) {
		return (
			<div className="flex h-full min-h-[320px] flex-col items-center justify-center gap-3 p-6 text-center">
				<EmptyState icon={ListTodo} title="No work yet" body="Start a thread, or note work to start later. Everything in this project lists here." />
				<div className="flex flex-wrap justify-center gap-2">
					<Btn size="sm" variant="primary" icon={Plus} onClick={onNewThread}>
						New thread
					</Btn>
					<Btn size="sm" variant="secondary" icon={ListTodo} onClick={() => setEditing('new')}>
						New to-do
					</Btn>
					<Btn size="sm" variant="ghost" icon={Hash} onClick={channels.manage}>
						Manage channels
					</Btn>
				</div>
				{dialog}
			</div>
		);
	}

	return (
		<div className="@container/list flex h-full min-h-0 flex-col">
			<div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-(--line) px-3 py-2 md:px-4">
				<Segmented label="Show" role="radiogroup" className="sg-fade-x max-w-full overflow-x-auto">
					{FILTERS.map((id) => (
						<SegmentedItem key={id} role="radio" on={filter === id} onClick={() => setFilter(id)} className="shrink-0">
							{FILTER_LABEL[id]}
							<span className="in-num text-(--text-3)">{counts[id]}</span>
						</SegmentedItem>
					))}
				</Segmented>
				<span className="flex-1" />
				<div className="flex w-full min-w-0 items-center gap-2 @2xl/list:w-auto">
					<RepoFilter groups={groups} items={everything} repos={space.repos} value={repo} onPick={setRepo} />
					<ChannelFilter view={channels.view} items={everything} home={home} value={channels.channel} onPick={channels.setChannel} onManage={channels.manage} />
					<SearchField size="sm" value={query} onChange={setQuery} placeholder="Search work" className="min-w-0 flex-1 @2xl/list:w-[180px] @2xl/list:flex-none" />
					<Btn size="sm" variant="secondary" icon={ListTodo} aria-label="New to-do" onClick={() => setEditing('new')}>
						<span className="hidden @5xl/list:inline">New to-do</span>
					</Btn>
				</div>
			</div>
			<div className="min-h-0 flex-1 overflow-y-auto px-1 pb-2 md:px-2">
				{shown.length === 0 ? (
					<p className="m-0 px-3 py-6 text-center text-body text-(--text-3)">
						Nothing here matches{needle ? ` “${query.trim()}”` : ''}.{' '}
						<button type="button" onClick={() => { setQuery(''); setFilter('all'); setRepo(null); channels.setChannel(null); }} className="font-medium text-(--accent-text) outline-none hover:underline focus-visible:underline">
							Show all work
						</button>
					</p>
				) : (
					<table className="w-full border-separate border-spacing-0 text-left">
						<caption className="sr-only">Work in {space.name}</caption>
						<thead className="sticky top-0 z-10 bg-(--bg-app)">
							<tr className="text-micro font-medium text-(--text-3)">
								<th scope="col" className="h-8 w-7 px-2">
									<SelectBox label={allVisibleChosen ? 'Clear the shown items' : 'Select the shown items'} checked={allVisibleChosen} indeterminate={!allVisibleChosen && someVisibleChosen} onChange={toggleVisible} />
								</th>
								<th scope="col" className="h-8 px-2 font-medium">Title</th>
								<th scope="col" className="hidden h-8 px-2 font-medium @xl/list:table-cell">Type</th>
								<th scope="col" className="h-8 px-2 font-medium">State</th>
								<th scope="col" className="hidden h-8 px-2 font-medium @2xl/list:table-cell">Repository</th>
								<th scope="col" className="hidden h-8 px-2 font-medium @4xl/list:table-cell">Channel</th>
								<th scope="col" className="hidden h-8 px-2 font-medium @3xl/list:table-cell">PR</th>
								<th scope="col" className="hidden h-8 px-2 text-right font-medium @lg/list:table-cell">Updated</th>
								<th scope="col" className="h-8 w-8 px-2"><span className="sr-only">Actions</span></th>
							</tr>
						</thead>
						{shown.map((section) => (
							<tbody key={section.id}>
								<tr>
									<th scope="colgroup" colSpan={9} className="h-8 border-t border-(--line) px-2 text-left text-small font-medium text-(--text-2)">
										<span className="flex items-center gap-1.5">
											{section.glyph ? <Glyph kind={section.glyph} size={12} /> : <Icon icon={ListTodo} size={12} className="text-(--text-3)" />}
											{section.label}
											<span className="in-num font-normal text-(--text-3)">{section.rows.length}</span>
										</span>
									</th>
								</tr>
								{section.rows.map((row) => {
									const key = itemKey(row);
									const on = selected.has(key);
									return (
										<tr key={key} aria-selected={on} className={cn('transition-colors duration-(--t-fast) hover:bg-(--bg-hover)', on && 'bg-(--accent-soft) hover:bg-(--accent-soft)')}>
											<td className={cn(CELL, 'w-7')}>
												<SelectBox label={`Select ${row.title}`} checked={on} onChange={() => toggle(key)} />
											</td>
											{row.kind === 'thread' ? (
												<ThreadRowCells thread={row.thread} channel={channelText(row)} />
											) : (
												<TodoRowCells space={space} todo={row.todo} channel={channelText(row)} saves={saves} handingOff={handingOff?.has(row.id) ?? false} onEdit={setEditing} onHandTodo={onHandTodo} onHandoffFocus={onHandoffFocus} />
											)}
										</tr>
									);
								})}
							</tbody>
						))}
					</table>
				)}
			</div>
			{chosen.length > 0 ? (
				<SelectionBar chosen={chosen} hidden={hidden} onAskAbout={onAskAbout} onClear={clear} actions={<MoveToChannel spaceId={space.id} view={channels.view} items={chosen} onManage={channels.manage} />} />
			) : null}
			{dialog}
		</div>
	);
});
