import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Dialog } from 'radix-ui';
import { Archive, ArrowDown, ArrowUp, Folder, Hash, MoreHorizontal, Pencil, Plus, RotateCcw, Settings2, SlidersHorizontal, Trash2, X } from '@/lib/icons';
import { type FormEvent, type ReactNode, useCallback, useMemo, useState, useSyncExternalStore } from 'react';
import { Btn, FilterTrigger, FloatingLayerContainer, Icon, IconBtn, Menu, MenuContent, MenuGroup, MenuItem, MenuLabel, MenuSeparator, MenuSub, MenuSubContent, MenuSubTrigger, MenuTrigger, PickerChip } from '@/components/kit/signal';
import { FIELD } from '@/components/settings/parts';
import { api } from '@/lib/api';
import type { Channel, ChannelGroup, SpaceChannels } from '@/lib/api/spaces';
import { cn } from '@/lib/utils';
import type { WorkItem } from './work-items';
import { ChannelCoordinatorSettings } from './channel-coordinator-settings';

/** The channel filter's value for work in no channel. */
export const UNASSIGNED = 'unassigned';

const NONE: SpaceChannels = { groups: [], channels: [], threads: {}, todos: {} };
export const channelsKey = (spaceId: string) => ['space-channels', spaceId] as const;

export function useSpaceChannels(spaceId: string): { view: SpaceChannels; loaded: boolean } {
	const { data } = useQuery({ queryKey: channelsKey(spaceId), queryFn: () => api.spaceChannels(spaceId) });
	return { view: data ?? NONE, loaded: data !== undefined };
}

/** Every change answers with the whole organization, which replaces the cached one. */
function useChannelChange(spaceId: string) {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: (run: () => Promise<SpaceChannels>) => run(),
		onSuccess: (view) => queryClient.setQueryData(channelsKey(spaceId), view),
	});
}

/** The channel an item lives in, or null for Unassigned. `pending`: a to-do written here and not yet in the server's view. */
export function homeOf(item: WorkItem, view: SpaceChannels, pending?: (id: string) => string | null | undefined): string | null {
	if (item.kind === 'thread') return view.threads[item.id] ?? null;
	return view.todos[item.id] ?? pending?.(item.id) ?? null;
}

export type ChannelSection = { group: ChannelGroup | null; channels: Channel[] };

/** Ungrouped channels first, then each group's, in their order. A channel whose group is gone counts as ungrouped. */
export function channelSections(view: SpaceChannels, archived = false): ChannelSection[] {
	const shown = view.channels.filter((channel) => Boolean(channel.archivedAt) === archived);
	const groups = new Set(view.groups.map((group) => group.id));
	return [
		{ group: null, channels: shown.filter((channel) => !channel.groupId || !groups.has(channel.groupId)) },
		...view.groups.map((group) => ({ group, channels: shown.filter((channel) => channel.groupId === group.id) })),
	];
}

const filterKey = (spaceId: string) => `anton.project-channel.${spaceId}`;
/** Only where the browser refuses storage: the filter then lasts for this page. */
const unstored = new Map<string, string | null>();
const listeners = new Set<() => void>();

function readFilter(spaceId: string): string | null {
	if (unstored.has(spaceId)) return unstored.get(spaceId)!;
	try {
		const saved = JSON.parse(localStorage.getItem(filterKey(spaceId)) ?? 'null') as { version?: number; channel?: unknown } | null;
		return saved?.version === 1 && typeof saved.channel === 'string' ? saved.channel : null;
	} catch {
		return null;
	}
}

function subscribe(listener: () => void) {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

/**
 * The channel the Board and List show, one per project, kept in the browser like the Board's grouping: a project opened
 * on #billing opens on it again. A channel removed since shows everything.
 */
export function useChannelFilter(spaceId: string, view: SpaceChannels, loaded: boolean): [string | null, (next: string | null) => void] {
	const stored = useSyncExternalStore(subscribe, () => readFilter(spaceId), () => null);
	const pick = useCallback(
		(next: string | null) => {
			try {
				if (next) localStorage.setItem(filterKey(spaceId), JSON.stringify({ version: 1, channel: next }));
				else localStorage.removeItem(filterKey(spaceId));
				unstored.delete(spaceId);
			} catch {
				unstored.set(spaceId, next);
			}
			for (const listener of listeners) listener();
		},
		[spaceId],
	);
	const gone = stored !== null && stored !== UNASSIGNED && loaded && !view.channels.some((channel) => channel.id === stored);
	return [gone ? null : stored, pick];
}

/** The channel filter, Manage channels, and where an item lives, for a view of the project's work. */
export function useWorkChannels(spaceId: string, pending?: (id: string) => string | null | undefined) {
	const { view, loaded } = useSpaceChannels(spaceId);
	const [channel, setChannel] = useChannelFilter(spaceId, view, loaded);
	const [managing, setManaging] = useState(false);
	const home = useCallback((item: WorkItem) => homeOf(item, view, pending) ?? UNASSIGNED, [view, pending]);
	const inChannel = useCallback((item: WorkItem) => channel === null || home(item) === channel, [channel, home]);
	/** Where new work written while filtered goes: the channel shown, if it is one that takes work. */
	const writeIn = channel && channel !== UNASSIGNED && view.channels.some((item) => item.id === channel && !item.archivedAt) ? channel : null;
	return { view, channel, setChannel, home, inChannel, writeIn, managing, manage: useCallback(() => setManaging(true), []), closeManage: useCallback(() => setManaging(false), []) };
}

export const channelLabel = (view: SpaceChannels, id: string | null) => (id === null || id === UNASSIGNED ? 'Unassigned' : `#${view.channels.find((channel) => channel.id === id)?.name ?? '…'}`);

function ChannelItems({ sections, value, counts, onPick }: { sections: ChannelSection[]; value?: string | null; counts?: Map<string, number>; onPick: (id: string) => void }) {
	return sections
		.filter((section) => section.channels.length > 0)
		.map((section) => (
			<MenuGroup key={section.group?.id ?? 'ungrouped'}>
				<MenuSeparator />
				{section.group ? <MenuLabel>{section.group.name}</MenuLabel> : null}
				{section.channels.map((channel) => (
					<MenuItem key={channel.id} icon={Hash} checked={value === channel.id} hint={counts ? (counts.get(channel.id) ?? 0) : undefined} onSelect={() => onPick(channel.id)}>
						{channel.name}
					</MenuItem>
				))}
			</MenuGroup>
		));
}

export function ChannelFilter({ view, items, home, value, onPick, onManage }: { view: SpaceChannels; items: WorkItem[]; home: (item: WorkItem) => string; value: string | null; onPick: (id: string | null) => void; onManage: () => void }) {
	const counts = useMemo(() => {
		const total = new Map<string, number>();
		for (const item of items) total.set(home(item), (total.get(home(item)) ?? 0) + 1);
		return total;
	}, [items, home]);
	const archived = view.channels.filter((channel) => channel.archivedAt);
	return (
		<Menu>
			<MenuTrigger asChild>
				<FilterTrigger icon={Hash} label={value === null ? 'Channel' : `Channel: ${channelLabel(view, value)}`} on={value !== null} />
			</MenuTrigger>
			<MenuContent align="start" className="max-h-(--radix-dropdown-menu-content-available-height) min-w-[220px] overflow-y-auto">
				<MenuItem checked={value === null} onSelect={() => onPick(null)}>
					Any channel
				</MenuItem>
				<MenuItem checked={value === UNASSIGNED} hint={counts.get(UNASSIGNED) ?? 0} onSelect={() => onPick(UNASSIGNED)}>
					Unassigned
				</MenuItem>
				<ChannelItems sections={channelSections(view)} value={value} counts={counts} onPick={onPick} />
				{archived.length ? (
					<MenuSub>
						<MenuSubTrigger icon={Archive}>Archived</MenuSubTrigger>
						<MenuSubContent>
							{archived.map((channel) => (
								<MenuItem key={channel.id} icon={Hash} checked={value === channel.id} hint={counts.get(channel.id) ?? 0} onSelect={() => onPick(channel.id)}>
									{channel.name}
								</MenuItem>
							))}
						</MenuSubContent>
					</MenuSub>
				) : null}
				<MenuSeparator />
				<MenuItem icon={view.channels.length ? Settings2 : Plus} onSelect={onManage}>
					{view.channels.length ? 'Manage channels…' : 'New channel…'}
				</MenuItem>
			</MenuContent>
		</Menu>
	);
}

/** Moves the selected work into a channel, or back to Unassigned. A to-do still saving stays where it is. */
export function MoveToChannel({ spaceId, view, items, onManage }: { spaceId: string; view: SpaceChannels; items: WorkItem[]; onManage: () => void }) {
	const change = useChannelChange(spaceId);
	const [moved, setMoved] = useState<string | null>(null);
	const saved = items.filter((item) => !(item.kind === 'todo' && item.id.startsWith('pending_')));
	const move = (channelId: string | null) => {
		setMoved(null);
		const work = { threads: saved.filter((item) => item.kind === 'thread').map((item) => item.id), todos: saved.filter((item) => item.kind === 'todo').map((item) => item.id) };
		change.mutate(() => api.assignChannel(spaceId, channelId, work), { onSuccess: (next) => setMoved(`Moved ${saved.length} to ${channelLabel(next, channelId)}`) });
	};
	return (
		<>
			{change.error ? (
				<span role="alert" className="text-small text-(--bad)">
					{change.error.message}
				</span>
			) : (
				<span role="status" className="text-small text-(--text-3)">
					{moved}
				</span>
			)}
			<Menu>
				<MenuTrigger asChild>
					<Btn size="sm" variant="secondary" icon={Hash} disabled={saved.length === 0 || change.isPending}>
						Move to…
					</Btn>
				</MenuTrigger>
				<MenuContent align="end" className="max-h-(--radix-dropdown-menu-content-available-height) min-w-[220px] overflow-y-auto">
					<MenuLabel>{`Move ${saved.length} ${saved.length === 1 ? 'item' : 'items'} to`}</MenuLabel>
					<MenuItem onSelect={() => move(null)}>Unassigned</MenuItem>
					<ChannelItems sections={channelSections(view)} onPick={move} />
					<MenuSeparator />
					<MenuItem icon={Plus} onSelect={onManage}>
						New channel…
					</MenuItem>
				</MenuContent>
			</Menu>
		</>
	);
}

/** Which channel new work goes in. Hidden while the project has no channel to pick. */
export function ChannelPicker({ view, value, onChange }: { view: SpaceChannels; value: string | null; onChange: (id: string | null) => void }) {
	const current = value ? view.channels.find((channel) => channel.id === value) : undefined;
	if (!current && !view.channels.some((channel) => !channel.archivedAt)) return null;
	return (
		<Menu>
			<MenuTrigger asChild>
				<PickerChip icon={Hash} label={current ? current.name : 'No channel'} aria-label={`Channel: ${current ? `#${current.name}` : 'none'}`} height={26} />
			</MenuTrigger>
			<MenuContent align="start" className="max-h-(--radix-dropdown-menu-content-available-height) min-w-[200px] overflow-y-auto">
				<MenuItem checked={!current} onSelect={() => onChange(null)}>
					No channel
				</MenuItem>
				<ChannelItems sections={channelSections(view)} value={value} onPick={onChange} />
			</MenuContent>
		</Menu>
	);
}

type Renaming = { kind: 'group' | 'channel'; id: string; name: string } | null;

function RenameField({ label, renaming, onChange, onSave, onCancel }: { label: string; renaming: NonNullable<Renaming>; onChange: (name: string) => void; onSave: () => void; onCancel: () => void }) {
	return (
		<form
			className="flex min-w-0 flex-1 items-center gap-1.5"
			onSubmit={(event) => {
				event.preventDefault();
				if (renaming.name.trim()) onSave();
			}}
		>
			<input
				autoFocus
				aria-label={label}
				value={renaming.name}
				maxLength={70}
				onChange={(event) => onChange(event.target.value)}
				onKeyDown={(event) => {
					if (event.key !== 'Escape') return;
					// Escape leaves the name as it was, not the dialog.
					event.stopPropagation();
					onCancel();
				}}
				className={cn(FIELD, 'flex-1')}
			/>
			<Btn type="submit" size="sm" variant="primary" disabled={!renaming.name.trim()}>
				Save
			</Btn>
			<Btn size="sm" variant="ghost" onClick={onCancel}>
				Cancel
			</Btn>
		</form>
	);
}

/** Groups and channels: add, rename, order, move between groups, archive, and delete, which sends a channel's work back to Unassigned. */
export function ChannelsDialog({ spaceId, spaceName, view, onClose }: { spaceId: string; spaceName: string; view: SpaceChannels; onClose: () => void }) {
	const change = useChannelChange(spaceId);
	const [dialog, setDialog] = useState<HTMLDivElement | null>(null);
	const [name, setName] = useState('');
	const [groupId, setGroupId] = useState<string | null>(null);
	const [groupName, setGroupName] = useState<string | null>(null);
	const [renaming, setRenaming] = useState<Renaming>(null);
	const [deleting, setDeleting] = useState<string | null>(null);
	const [settingsFor, setSettingsFor] = useState<string | null>(null);
	const counts = useMemo(() => {
		const total = new Map<string, number>();
		for (const id of [...Object.values(view.threads), ...Object.values(view.todos)]) total.set(id, (total.get(id) ?? 0) + 1);
		return total;
	}, [view]);
	const sections = channelSections(view);
	const archived = view.channels.filter((channel) => channel.archivedAt);
	const group = groupId ? view.groups.find((item) => item.id === groupId) : undefined;
	const run = (task: () => Promise<SpaceChannels>, after?: () => void) => change.mutate(task, { onSuccess: () => after?.() });

	const addChannel = (event: FormEvent) => {
		event.preventDefault();
		if (!name.trim()) return;
		change.mutate(async () => (await api.createChannel(spaceId, { name, groupId: group?.id ?? null })).view, { onSuccess: () => setName('') });
	};
	const saveRename = () => {
		if (!renaming) return;
		const { kind, id, name: next } = renaming;
		run(() => (kind === 'group' ? api.editChannelGroup(spaceId, id, { name: next }) : api.editChannel(spaceId, id, { name: next })), () => setRenaming(null));
	};

	const channelRow = (channel: Channel, index: number, siblings: Channel[]) => {
		const count = counts.get(channel.id) ?? 0;
		if (renaming?.kind === 'channel' && renaming.id === channel.id) {
			return (
				<li key={channel.id} className="flex items-center gap-2 py-1 pl-2">
					<Icon icon={Hash} size={13} className="shrink-0 text-(--text-3)" />
					<RenameField label={`Rename #${channel.name}`} renaming={renaming} onChange={(next) => setRenaming({ ...renaming, name: next })} onSave={saveRename} onCancel={() => setRenaming(null)} />
				</li>
			);
		}
		if (deleting === channel.id) {
			return (
				<li key={channel.id} className="flex flex-wrap items-center gap-2 rounded-control bg-(--bg-hover) py-1.5 pr-1 pl-2">
					<span className="min-w-0 flex-1 text-small text-(--text)">
						{`Delete #${channel.name}? `}
						<span className="text-(--text-3)">{count ? `Its ${count} ${count === 1 ? 'item goes' : 'items go'} to Unassigned; nothing else about them changes.` : 'Nothing is in it.'}</span>
					</span>
					<Btn size="sm" variant="danger" onClick={() => run(() => api.deleteChannel(spaceId, channel.id), () => setDeleting(null))}>
						Delete
					</Btn>
					<Btn size="sm" variant="ghost" onClick={() => setDeleting(null)}>
						Cancel
					</Btn>
				</li>
			);
		}
		const groupOf = channel.groupId;
		return (
			<li key={channel.id} className="group/row flex h-8 items-center gap-2 rounded-control pr-1 pl-2 hover:bg-(--bg-hover)">
				<Icon icon={Hash} size={13} className="shrink-0 text-(--text-3)" />
				<span className={cn('min-w-0 flex-1 truncate text-body', channel.archivedAt ? 'text-(--text-3)' : 'text-(--text)')}>{channel.name}</span>
				<span className="in-num text-small text-(--text-3)" title={`${count} ${count === 1 ? 'item' : 'items'}`}>
					{count}
				</span>
				<Menu>
					<MenuTrigger asChild>
						<IconBtn icon={MoreHorizontal} size="sm" label={`Actions for #${channel.name}`} />
					</MenuTrigger>
					<MenuContent align="end">
						{channel.archivedAt ? (
							<MenuItem icon={RotateCcw} onSelect={() => run(() => api.editChannel(spaceId, channel.id, { archived: false }))}>
								Restore
							</MenuItem>
						) : (
							<>
								<MenuItem icon={SlidersHorizontal} onSelect={() => setSettingsFor(channel.id)}>
									Coordinator settings…
								</MenuItem>
								<MenuItem icon={Pencil} onSelect={() => setRenaming({ kind: 'channel', id: channel.id, name: channel.name })}>
									Rename
								</MenuItem>
								<MenuItem icon={ArrowUp} disabled={index === 0} onSelect={() => run(() => api.editChannel(spaceId, channel.id, { index: index - 1 }))}>
									Move up
								</MenuItem>
								<MenuItem icon={ArrowDown} disabled={index === siblings.length - 1} onSelect={() => run(() => api.editChannel(spaceId, channel.id, { index: index + 1 }))}>
									Move down
								</MenuItem>
								{view.groups.length ? (
									<MenuSub>
										<MenuSubTrigger icon={Folder}>Move to group</MenuSubTrigger>
										<MenuSubContent>
											<MenuItem checked={!groupOf} onSelect={() => run(() => api.editChannel(spaceId, channel.id, { groupId: null }))}>
												No group
											</MenuItem>
											{view.groups.map((item) => (
												<MenuItem key={item.id} checked={groupOf === item.id} onSelect={() => run(() => api.editChannel(spaceId, channel.id, { groupId: item.id }))}>
													{item.name}
												</MenuItem>
											))}
										</MenuSubContent>
									</MenuSub>
								) : null}
								<MenuItem icon={Archive} onSelect={() => run(() => api.editChannel(spaceId, channel.id, { archived: true }))}>
									Archive
								</MenuItem>
							</>
						)}
						<MenuSeparator />
						<MenuItem icon={Trash2} onSelect={() => setDeleting(channel.id)}>
							Delete…
						</MenuItem>
					</MenuContent>
				</Menu>
			</li>
		);
	};

	const groupHeader = (item: ChannelGroup, index: number): ReactNode =>
		renaming?.kind === 'group' && renaming.id === item.id ? (
			<RenameField label={`Rename ${item.name}`} renaming={renaming} onChange={(next) => setRenaming({ ...renaming, name: next })} onSave={saveRename} onCancel={() => setRenaming(null)} />
		) : (
			<>
				<Icon icon={Folder} size={13} className="shrink-0 text-(--text-3)" />
				<h3 className="m-0 min-w-0 flex-1 truncate text-small font-medium text-(--text-2)">{item.name}</h3>
				<IconBtn icon={ArrowUp} size="xs" label={`Move ${item.name} up`} disabled={index === 0} onClick={() => run(() => api.editChannelGroup(spaceId, item.id, { index: index - 1 }))} />
				<IconBtn icon={ArrowDown} size="xs" label={`Move ${item.name} down`} disabled={index === view.groups.length - 1} onClick={() => run(() => api.editChannelGroup(spaceId, item.id, { index: index + 1 }))} />
				<IconBtn icon={Pencil} size="xs" label={`Rename ${item.name}`} onClick={() => setRenaming({ kind: 'group', id: item.id, name: item.name })} />
				<IconBtn icon={Trash2} size="xs" label={`Remove ${item.name}; its channels stay`} onClick={() => run(() => api.deleteChannelGroup(spaceId, item.id), () => groupId === item.id && setGroupId(null))} />
			</>
		);

	return (
		<Dialog.Root open onOpenChange={(open) => !open && onClose()}>
			<Dialog.Portal>
				<Dialog.Overlay className="fixed inset-0 z-40 bg-(--bg-scrim)" />
				<Dialog.Content ref={setDialog} className="in-pop in-pop--modal fixed inset-x-0 top-[10vh] z-50 mx-auto flex max-h-[80dvh] w-[calc(100%-2rem)] max-w-[480px] flex-col">
					<header className="flex shrink-0 items-center gap-2 border-b border-(--line) px-4 py-3">
						<Icon icon={Hash} size={14} className="text-(--text-3)" />
						<Dialog.Title className="flex-1 text-body-lg font-medium">Channels</Dialog.Title>
						<IconBtn icon={X} size="sm" label="Close" onClick={onClose} />
					</header>
					<FloatingLayerContainer.Provider value={dialog}>
						<div className="flex min-h-0 flex-col gap-3 overflow-y-auto px-4 py-3.5">
							<Dialog.Description className="m-0 text-small text-(--text-3)">
								Channels sort {spaceName}'s threads and to-dos by topic, and each has a coordinator of its own that starts and follows its threads. Work in none is Unassigned and stays with the project's coordinator. Moving work starts or stops nothing.
							</Dialog.Description>
							<form onSubmit={addChannel} className="flex flex-wrap items-center gap-2">
								<input aria-label="New channel name" value={name} maxLength={70} onChange={(event) => setName(event.target.value)} placeholder="New channel, like billing" className={cn(FIELD, 'h-8 min-w-[160px] flex-1')} />
								{view.groups.length ? (
									<Menu>
										<MenuTrigger asChild>
											<PickerChip icon={Folder} label={group ? group.name : 'No group'} aria-label={`Group for the new channel: ${group ? group.name : 'none'}`} />
										</MenuTrigger>
										<MenuContent align="end">
											<MenuItem checked={!group} onSelect={() => setGroupId(null)}>
												No group
											</MenuItem>
											{view.groups.map((item) => (
												<MenuItem key={item.id} checked={group?.id === item.id} onSelect={() => setGroupId(item.id)}>
													{item.name}
												</MenuItem>
											))}
										</MenuContent>
									</Menu>
								) : null}
								<Btn type="submit" size="sm" variant="primary" icon={Plus} disabled={!name.trim() || change.isPending}>
									Add channel
								</Btn>
							</form>
							{change.error ? (
								<p role="alert" className="m-0 text-small text-(--bad)">
									{change.error.message}
								</p>
							) : null}
							{sections.map((section) => {
								if (!section.group && section.channels.length === 0) return null;
								const index = section.group ? view.groups.indexOf(section.group) : -1;
								return (
									<section key={section.group?.id ?? 'ungrouped'} aria-label={section.group ? section.group.name : 'Not in a group'} className="flex flex-col gap-0.5">
										{section.group ? <div className="flex h-7 items-center gap-1 pl-1">{groupHeader(section.group, index)}</div> : null}
										{section.channels.length ? (
											<ul className="m-0 flex list-none flex-col gap-0.5 p-0">{section.channels.map((channel, at) => channelRow(channel, at, section.channels))}</ul>
										) : (
											<p className="m-0 py-1 pl-7 text-small text-(--text-3)">No channels in this group.</p>
										)}
									</section>
								);
							})}
							{archived.length ? (
								<section aria-label="Archived" className="flex flex-col gap-0.5">
									<div className="flex h-7 items-center gap-1 pl-1">
										<Icon icon={Archive} size={13} className="shrink-0 text-(--text-3)" />
										<h3 className="m-0 flex-1 text-small font-medium text-(--text-2)">Archived</h3>
									</div>
									<ul className="m-0 flex list-none flex-col gap-0.5 p-0">{archived.map((channel, at) => channelRow(channel, at, archived))}</ul>
								</section>
							) : null}
							{groupName === null ? (
								<div>
									<Btn size="sm" variant="ghost" icon={Plus} onClick={() => setGroupName('')}>
										Add group
									</Btn>
								</div>
							) : (
								<RenameField
									label="New group name"
									renaming={{ kind: 'group', id: '', name: groupName }}
									onChange={setGroupName}
									onSave={() => run(() => api.createChannelGroup(spaceId, { name: groupName }), () => setGroupName(null))}
									onCancel={() => setGroupName(null)}
								/>
							)}
						</div>
					</FloatingLayerContainer.Provider>
				</Dialog.Content>
			</Dialog.Portal>
			{settingsFor ? <ChannelCoordinatorSettings spaceId={spaceId} channelId={settingsFor} onClose={() => setSettingsFor(null)} /> : null}
		</Dialog.Root>
	);
}
