import { type QueryKey, useQuery } from '@tanstack/react-query';
import { Blocks, FileText, SquareSlash } from '@/lib/icons';
import { type KeyboardEvent, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Icon } from '@/components/kit/signal';
import { api } from '@/lib/api';
import type { Command, Plugin, SkillSummary } from '@/lib/api/plugins';
import { cn } from '@/lib/utils';
import { ARGUMENTS, matchPaths, SHOWN, type Trigger, triggerAt } from '@/lib/completion';

type Item = {
	key: string;
	label: string;
	detail: string;
	skill?: boolean;
	replace: (text: string, trigger: Trigger) => { text: string; caret: number };
};

/** Leaves `/name ` for what follows it: a skill's request, or a command's $ARGUMENTS. */
const keepName = (name: string) => (text: string, at: Trigger) => {
	const inserted = `/${name} `;
	return { text: inserted + text.slice(at.end).replace(/^ /, ''), caret: inserted.length };
};

function itemsFor(trigger: Trigger | null, paths: string[], commands: Command[], skills: SkillSummary[], keepCommands = false): Item[] {
	if (!trigger) return [];
	if (trigger.kind === '/') {
		const query = trigger.query.toLowerCase();
		const saved = commands.filter((command) => command.name.startsWith(query));
		const named = new Set(saved.map((command) => command.name));
		return [
			...saved.map((command) => ({
				key: `command:${command.name}`,
				label: `/${command.name}`,
				detail: command.prompt.split('\n')[0],
				replace:
					keepCommands || command.prompt.includes(ARGUMENTS)
						? keepName(command.name)
						: (text: string, at: Trigger) => ({ text: command.prompt + text.slice(at.end), caret: command.prompt.length }),
			})),
			...skills
				.filter((skill) => skill.name.startsWith(query) && !named.has(skill.name))
				.map((skill) => ({ key: `skill:${skill.name}`, label: `/${skill.name}`, detail: skill.alwaysOn ? `Always on · ${skill.description}` : skill.description, skill: true, replace: keepName(skill.name) })),
		].slice(0, SHOWN);
	}
	return matchPaths(paths, trigger.query).map((path) => ({
		key: path,
		label: path.slice(path.lastIndexOf('/') + 1),
		detail: path,
		replace: (text, at) => {
			const inserted = `@${path} `;
			return { text: text.slice(0, at.start) + inserted + text.slice(at.end), caret: at.start + inserted.length };
		},
	}));
}

/** Made out here so the query cache never keeps the composer's scope. */
const pathsQuery = (sessionId?: string, projectId?: string, branch?: string): { queryKey: QueryKey; queryFn: () => Promise<{ paths: string[] }> } =>
	sessionId ? { queryKey: ['files', sessionId], queryFn: () => api.files(sessionId) } : { queryKey: ['project-files', projectId, branch], queryFn: () => api.projectFiles(projectId ?? '', branch) };

function activeSkills(plugins: Plugin[]): SkillSummary[] {
	return plugins.flatMap((plugin) => plugin.skills.filter((skill) => skill.active).map(({ name, description, alwaysOn }) => ({ name, description, alwaysOn })));
}

/** Pass `onKeyDown` first in the box's key handler; it returns true when it used the key. */
export function useSuggestions({
	text,
	setText,
	sessionId,
	projectId,
	branch,
	box,
	keepCommands = false,
}: {
	text: string;
	setText: (text: string) => void;
	sessionId?: string;
	projectId?: string;
	branch?: string;
	box: () => { focus(): void; setSelectionRange(start: number, end: number): void } | null;
	keepCommands?: boolean;
}) {
	const [caret, setCaret] = useState(0);
	const tracked = useRef({ caret: 0, text });
	const selectedCaret = useRef<number | null>(null);
	// The caller passes a fresh `box` each render; the caret is placed only after a pick changes the text.
	const boxRef = useRef(box);
	useLayoutEffect(() => {
		boxRef.current = box;
	});
	useLayoutEffect(() => {
		if (selectedCaret.current === null) return;
		const element = boxRef.current();
		element?.focus();
		element?.setSelectionRange(selectedCaret.current, selectedCaret.current);
		selectedCaret.current = null;
	}, [text]);
	const [active, setActive] = useState(0);
	const [dismissed, setDismissed] = useState<string | null>(null);
	const found = triggerAt(text, Math.min(caret, text.length));
	const trigger = found && `${found.kind}${found.start}` !== dismissed ? found : null;
	const commands = useQuery({ queryKey: ['commands'], queryFn: api.commands, enabled: trigger?.kind === '/' });
	const files = useQuery({ ...pathsQuery(sessionId, projectId, branch), enabled: Boolean(sessionId || projectId) && trigger?.kind === '@' });
	const skills = useQuery({
		queryKey: ['skills', sessionId ?? null],
		queryFn: async () => (sessionId ? api.sessionSkills(sessionId) : { skills: activeSkills((await api.plugins()).plugins) }),
		enabled: trigger?.kind === '/',
		staleTime: 60_000,
	});
	const items = itemsFor(trigger, files.data?.paths ?? [], commands.data?.commands ?? [], skills.data?.skills ?? [], keepCommands);
	const current = Math.min(active, Math.max(items.length - 1, 0));

	function choose(item: Item) {
		if (!trigger) return;
		const next = item.replace(text, trigger);
		selectedCaret.current = next.caret;
		setText(next.text);
		setCaret(next.caret);
		setActive(0);
	}

	function onKeyDown(event: KeyboardEvent<HTMLElement>): boolean {
		if (!trigger || items.length === 0) return false;
		if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
			setActive((current + (event.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length);
		} else if (event.key === 'Enter' || event.key === 'Tab') {
			choose(items[current]);
		} else if (event.key === 'Escape') {
			setDismissed(`${trigger.kind}${trigger.start}`);
		} else return false;
		event.preventDefault();
		return true;
	}

	/** Keep in step with the caret: call from the box's onChange and onSelect. */
	const track = (element: { selectionStart: number } | number, nextText = text) => {
		const next = typeof element === 'number' ? element : element.selectionStart;
		// The box tracks on every key up, arrows included: the highlight goes back to the top only when the caret or text moved.
		if (next === tracked.current.caret && nextText === tracked.current.text) return;
		tracked.current = { caret: next, text: nextText };
		if (!found && triggerAt(nextText, Math.min(next, nextText.length)) === null) return;
		setCaret(next);
		setActive(0);
	};

	const list =
		trigger && items.length > 0 ? (
			<div role="listbox" className="flex flex-col gap-px rounded-card border border-(--line) bg-(--bg-overlay) p-1 shadow-(--sh-2)">
				{items.map((item, index) => (
					<button
						key={item.key}
						type="button"
						role="option"
						aria-selected={index === current}
						onMouseDown={(event) => event.preventDefault()}
						onClick={() => choose(item)}
						className={cn(
							'flex h-7 min-w-0 items-center gap-2 rounded-control px-2 text-left text-small',
							index === current ? 'bg-(--bg-hover) text-(--text)' : 'text-(--text-2)',
						)}
					>
						<Icon icon={item.skill ? Blocks : trigger.kind === '/' ? SquareSlash : FileText} size={12} className="shrink-0 text-(--text-3)" />
						<span className="shrink-0">{item.label}</span>
						<span className="min-w-0 truncate text-(--text-3)">{item.detail}</span>
					</button>
				))}
			</div>
		) : null;

	const fileStatus =
		trigger?.kind === '@' && Boolean(sessionId || projectId) && items.length === 0
			? files.isFetching
				? 'Loading files…'
				: files.isError
					? 'Could not list files. Try again.'
					: 'No files match.'
			: null;
	const statusList = fileStatus ? (
		<div role="status" className="rounded-card border border-(--line) bg-(--bg-overlay) px-3 py-2 text-small text-(--text-3) shadow-(--sh-2)">
			{fileStatus}
		</div>
	) : null;

	const hasTokens = text.includes('@') || text.includes('/');
	const builtTokens = useMemo(
		() =>
			[
				...(files.data?.paths ?? []).map((path) => ({ value: `@${path}`, label: `@${path.split('/').pop()}`, title: path, kind: 'file' as const })),
				...(commands.data?.commands ?? []).map((command) => ({
					value: `/${command.name}`,
					label: `/${command.name}`,
					title: `/${command.name}`,
					kind: 'command' as const,
				})),
				...(skills.data?.skills ?? []).map((skill) => ({
					value: `/${skill.name}`,
					label: `/${skill.name}`,
					title: `/${skill.name}`,
					kind: 'command' as const,
				})),
			].sort((a, b) => b.value.length - a.value.length),
		[files.data, commands.data, skills.data],
	);
	const tokens = hasTokens ? builtTokens : EMPTY_TOKENS;
	return { onKeyDown, track, list: list ?? statusList, tokens };
}

const EMPTY_TOKENS: Array<{ value: string; label: string; title: string; kind: 'file' | 'command' }> = [];
