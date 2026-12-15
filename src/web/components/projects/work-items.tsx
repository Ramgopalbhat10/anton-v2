import { FolderGit2, Waypoints, X } from '@/lib/icons';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Btn, FilterMenu, IconBtn } from '@/components/kit/signal';
import type { Session } from '@/lib/api/sessions';
import type { Space, SpaceTodo } from '@/lib/api/spaces';
import { shortTodoId } from '../../../core/space-todos';

/** One piece of the project's work as the Board and List show it: a thread, or a to-do no thread has started from yet. */
export type WorkItem = { kind: 'thread'; id: string; title: string; thread: Session } | { kind: 'todo'; id: string; title: string; todo: SpaceTodo };

export const itemKey = (item: WorkItem) => `${item.kind}:${item.id}`;

export const threadItem = (thread: Session): WorkItem => ({ kind: 'thread', id: thread.id, title: thread.title, thread });
export const todoItem = (todo: SpaceTodo): WorkItem => ({ kind: 'todo', id: todo.id, title: todo.title, todo });

/** How the coordinator names each item in its project state, so a question about them points at exactly these. */
export function referenceLine(item: WorkItem): string {
	const title = item.title.replace(/"/g, "'");
	return item.kind === 'thread' ? `- Thread [${item.id.slice(0, 8)}] "${title}"` : `- To-do [todo:${shortTodoId(item.id)}] "${title}"`;
}

export function referenceBlock(items: WorkItem[]): string {
	return [`About ${items.length === 1 ? 'this item' : `these ${items.length} items`}:`, ...items.map(referenceLine)].join('\n');
}

/** `needle` is already trimmed and lower-cased. */
export function matchesQuery(item: WorkItem, needle: string): boolean {
	if (!needle) return true;
	const hay = item.kind === 'thread'
		? [item.title, item.thread.repo ?? '', item.thread.prUrl ? `#${/\/pull\/(\d+)/.exec(item.thread.prUrl)?.[1] ?? ''}` : ''].join(' ')
		: [item.title, item.todo.description].join(' ');
	return hay.toLowerCase().includes(needle);
}

/** Threads without a repository (chats), and to-dos with none tagged, which pick theirs from their words when they start. */
export const NO_REPO = 'none';

/** The repositories an item belongs to: a thread works in one; a to-do can be tagged with several of the project's. */
export function itemRepoIds(item: WorkItem, repos: Space['repos']): string[] {
	if (item.kind === 'thread') return [item.thread.projectId ?? NO_REPO];
	const known = new Set(repos.map((repo) => repo.id));
	const tagged = item.todo.repos.filter((id) => known.has(id));
	return tagged.length ? tagged : [NO_REPO];
}

export type RepoGroup = { id: string; label: string; fullName: string | null };

/** The project's repositories in its order, then any a thread still works in after leaving the project, then none. */
export function repoGroups(space: Space, items: WorkItem[]): RepoGroup[] {
	const groups: RepoGroup[] = space.repos.map((repo) => ({ id: repo.id, label: repo.repoFullName.split('/').pop()!, fullName: repo.repoFullName }));
	const seen = new Set(groups.map((group) => group.id));
	let none = false;
	for (const item of items) {
		for (const id of itemRepoIds(item, space.repos)) {
			if (id === NO_REPO) none = true;
			else if (!seen.has(id) && item.kind === 'thread') {
				seen.add(id);
				groups.push({ id, label: item.thread.repo.split('/').pop() ?? item.thread.repo, fullName: item.thread.repo });
			}
		}
	}
	if (none) groups.push({ id: NO_REPO, label: 'No repository', fullName: null });
	return groups;
}

export function RepoFilter({ groups, items, repos, value, onPick }: { groups: RepoGroup[]; items: WorkItem[]; repos: Space['repos']; value: string | null; onPick: (id: string | null) => void }) {
	const counts = useMemo(() => {
		const total = new Map<string, number>();
		for (const item of items) for (const id of itemRepoIds(item, repos)) total.set(id, (total.get(id) ?? 0) + 1);
		return total;
	}, [items, repos]);
	if (groups.length < 2 && value === null) return null;
	return (
		<FilterMenu
			icon={FolderGit2}
			label="Repository"
			anyLabel="Any repository"
			value={value}
			valueLabel={groups.find((group) => group.id === value)?.label ?? null}
			options={groups.map((group) => ({ id: group.id, label: group.label, hint: counts.get(group.id) ?? 0 }))}
			onPick={onPick}
		/>
	);
}

/** Selected work that leaves the project (deleted, moved, or done as a to-do) leaves the selection too. */
export function useSelection(all: ReadonlyMap<string, WorkItem>) {
	const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
	const chosen = useMemo(() => [...selected].flatMap((key) => all.get(key) ?? []), [selected, all]);
	const toggle = useCallback((key: string) => setSelected((current) => {
		const next = new Set(current);
		if (next.has(key)) next.delete(key);
		else next.add(key);
		return next;
	}), []);
	const clear = useCallback(() => setSelected(new Set()), []);
	return { selected, setSelected, chosen, toggle, clear };
}

export function SelectBox({ label, checked, indeterminate = false, onChange, className }: { label: string; checked: boolean; indeterminate?: boolean; onChange: () => void; className?: string }) {
	const ref = useRef<HTMLInputElement>(null);
	useEffect(() => {
		if (ref.current) ref.current.indeterminate = indeterminate;
	}, [indeterminate]);
	return <input ref={ref} type="checkbox" aria-label={label} checked={checked} onChange={onChange} className={className ?? 'size-3.5 cursor-pointer align-middle accent-(--accent-text)'} />;
}

/** What is selected, and Ask Anton, which hands the coordinator's composer references to it without sending anything. */
/** `actions`: more for the selection, before Ask Anton. */
export function SelectionBar({ chosen, hidden, onAskAbout, onClear, clearLabel = 'Clear the selection', actions, children }: { chosen: WorkItem[]; hidden: number; onAskAbout: (references: string) => void; onClear: () => void; clearLabel?: string; actions?: ReactNode; children?: ReactNode }) {
	return (
		<div
			role="region"
			aria-label="Selection"
			onKeyDown={(event) => {
				if (event.key === 'Escape') onClear();
			}}
			className="flex shrink-0 flex-wrap items-center gap-2 border-t border-(--line) bg-(--bg-surface) px-3 py-2 md:px-4"
		>
			<span className="text-small font-medium text-(--text)" aria-live="polite">
				{chosen.length ? `${chosen.length} selected` : (children ?? 'Nothing selected')}
				{hidden ? <span className="font-normal text-(--text-3)">{` · ${hidden} hidden by the filter`}</span> : null}
			</span>
			<span className="flex-1" />
			{chosen.length ? actions : null}
			<Btn size="sm" variant="primary" icon={Waypoints} disabled={chosen.length === 0} onClick={() => onAskAbout(referenceBlock(chosen))}>
				Ask Anton
			</Btn>
			<IconBtn icon={X} size="sm" label={clearLabel} onClick={onClear} />
		</div>
	);
}
