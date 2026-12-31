import { useFlueAgent } from '@flue/react';
import { createFlueClient } from '@flue/sdk';
import { useQuery } from '@tanstack/react-query';
import { DropdownMenu } from 'radix-ui';
import { memo, useDeferredValue, useMemo, useState } from 'react';
import { Activity, ArrowUpRight, Check, ChevronDown, ChevronRight, CircleX, Globe, MessageSquareText, SlidersHorizontal } from '@/lib/icons';
import { Badge, Btn, EmptyState, FilterTrigger, Icon, Menu, MenuContent, MenuLabel, MenuTrigger, SearchField, Spinner } from '@/components/kit/signal';
import { StatusDot } from '@/components/kit/instrument';
import { OutputThumb } from '@/components/content/output-viewer';
import { describeTool, field } from '@/components/thread/tool-describe';
import { categories, matchesAction, type Action, progressText, progressTurns, statuses, webLinks } from '@/lib/progress';
import { taskQueries } from '@/lib/task-queries';
import { openViewer, type ViewerItem } from '@/lib/viewer';
import { useFollowOnceStarted } from '@/lib/working';
import { cn } from '@/lib/utils';

const time = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });
const actionCount = (n: number) => `${n} ${n === 1 ? 'action' : 'actions'}`;

function TextBlock({ label, text, mono = true }: { label: string; text: string; mono?: boolean }) {
	return <div className="px-3 py-2.5">
		<div className="mb-1 text-small text-(--text-3)">{label}</div>
		<pre className={cn('max-h-72 overflow-auto whitespace-pre-wrap wrap-anywhere text-(--text)', mono ? 'font-mono text-small leading-relaxed' : 'font-sans text-body leading-relaxed')}>{text}</pre>
	</div>;
}

const marked = (value: string, sign: '+' | '-') => value ? value.split('\n').map((line) => `${sign}${line}`) : [];
function editList(input: unknown): unknown[] {
	const edits = (input as { edits?: unknown } | null)?.edits;
	return Array.isArray(edits) ? edits : [];
}

function ChangeInput({ action }: { action: Action }) {
	const path = field(action.input, 'path');
	const patch = field(action.input, 'input');
	const blocks = action.tool === 'apply_patch' && patch ? [patch] : action.tool === 'edit' ? [action.input, ...editList(action.input)].flatMap((edit) => {
		const old = field(edit, 'oldText');
		const next = field(edit, 'newText');
		return old || next ? [[...marked(old, '-'), ...marked(next, '+')].join('\n')] : [];
	}) : [];
	if (!blocks.length) {
		return <TextBlock label={path ? `Input · ${path}` : 'Input'} text={progressText(action.input) || 'No input'} />;
	}
	return <div className="py-2.5">
		<div className="mb-1 px-3 text-small text-(--text-3)">{path ? `Patch sent · ${path}` : 'Patch sent'}</div>
		<pre className="max-h-72 overflow-auto font-mono text-small leading-relaxed">{blocks.join('\n@@\n').split('\n').map((line, index) => (
			<span key={index} className={cn('block min-w-max px-3', line.startsWith('+') ? 'bg-(--diff-add) text-(--ok)' : line.startsWith('-') ? 'bg-(--diff-del) text-(--bad)' : 'text-(--text-2)')}>
				{line || ' '}
			</span>
		))}</pre>
	</div>;
}

function ActionDetail({ action, allImages }: { action: Action; allImages: ViewerItem[] }) {
	const links = action.category === 'Web' ? webLinks(action.output) : [];
	const command = field(action.input, 'command');
	const input = progressText(action.input);
	return <div className="in-card divide-y divide-(--line) overflow-hidden">
		{action.category === 'Edits' ? <ChangeInput action={action} /> : action.tool ? (
			<TextBlock label={command && input !== command ? 'Input · command' : 'Input'} text={input || 'No input'} />
		) : null}
		{action.images.length > 0 ? (
			<div className="flex flex-col gap-2 p-2">
				{action.images.map((item) => <button type="button" key={`${item.path}:${item.src ?? ''}`} title={item.path} onClick={() => openViewer(item, allImages, item.sessionId)}
					className="flex h-48 w-full items-center justify-center overflow-hidden rounded-control bg-(--bg-app) outline-none focus-visible:shadow-(--focus-inset)" aria-label={`Open image ${item.path}`}>
					<OutputThumb item={item} fit="contain" />
				</button>)}
			</div>
		) : null}
		{links.length > 0 ? (
			<div className="p-2">
				<div className="px-1 pb-1 text-small text-(--text-3)">Sources</div>
				{links.map((url) => <a key={url.href} href={url.href} target="_blank" rel="noreferrer" title={url.href}
					className="flex items-center gap-2 rounded-control px-1.5 py-1.5 text-small text-(--text) outline-none hover:bg-(--bg-hover) focus-visible:shadow-(--focus-inset)">
					<Icon icon={Globe} size={13} className="shrink-0 text-(--text-3)" /><span className="min-w-0 flex-1 truncate">{url.host}{url.pathname === '/' ? '' : url.pathname}</span><Icon icon={ArrowUpRight} size={13} className="shrink-0 text-(--text-3)" />
				</a>)}
			</div>
		) : null}
		{action.output || !action.images.length ? <TextBlock label={action.tool ? 'Output' : 'Reply'} text={action.output || (action.status === 'Running' ? 'Waiting for output…' : 'No output recorded.')} mono={Boolean(action.tool)} /> : null}
	</div>;
}

const ActionRow = memo(function ActionRow({ action, allImages }: { action: Action; allImages: ViewerItem[] }) {
	const [open, setOpen] = useState(false);
	const web = action.category === 'Web';
	let input = action.input;
	if (typeof input === 'string') {
		try { input = JSON.parse(input); } catch { /* A retained script input may be a shortened preview. */ }
	}
	const query = field(input, 'objective') || field(input, 'query') || field(input, 'search_queries') || field(input, 'urls');
	const desc = !action.tool ? { icon: MessageSquareText, body: 'Replied in the conversation' } : web ? { icon: Globe, body: `${action.tool.endsWith('fetch') ? 'Opened web sources' : 'Searched the web'}${query ? ` · ${query}` : ''}` } : describeTool({ toolName: action.tool, input });
	return <li className="relative">
		<button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className={cn('flex min-h-8 w-full items-center gap-2 rounded-control px-1.5 py-1 text-left outline-none hover:bg-(--bg-hover) focus-visible:shadow-(--focus-inset)', open && 'in-chosen')}>
			<span className={cn('grid size-5 shrink-0 place-items-center rounded-full', open ? 'bg-(--bg-raised)' : 'bg-(--bg-panel)', action.status === 'Failed' ? 'text-(--bad)' : action.status === 'Running' ? 'text-(--accent-text)' : 'text-(--text-2)')}>
				<Icon icon={action.status === 'Failed' ? CircleX : desc.icon} size={14} />
			</span>
			<span className="min-w-0 flex-1 truncate text-body">{action.agent ? <span className="text-(--text-3)">{action.agent} · </span> : null}{typeof input === 'string' ? `${action.tool} · ${input}` : desc.body}</span>
			{action.images.length ? <span className="flex h-6 w-10 shrink-0 items-center justify-center overflow-hidden rounded-inner bg-(--bg-surface) text-(--text-3)"><OutputThumb item={action.images[0]} /></span> : null}
			{action.status !== 'Done' ? <Badge tone={action.status === 'Running' ? 'accent' : action.status === 'Failed' ? 'danger' : 'neutral'}>{action.status}</Badge> : null}
			{action.at ? <time dateTime={action.at} className="in-num shrink-0 text-micro text-(--text-3)">{time.format(new Date(action.at))}</time> : null}
			<Icon icon={open ? ChevronDown : ChevronRight} size={12} className="shrink-0 text-(--text-3)" />
		</button>
		{open ? <div className="mt-1 mb-2 ml-8"><ActionDetail action={action} allImages={allImages} /></div> : null}
	</li>;
});

type Choice = 'category' | 'status' | 'turn';
type Filters = Record<Choice, string[]>;
const EMPTY: Filters = { category: [], status: [], turn: [] };
const labels: Record<Choice, string> = { category: 'Category', status: 'Status', turn: 'Turn' };

export function ProgressTab({ sessionId }: { sessionId: string }) {
	// The chat opens a window of recent turns. Progress observes the whole retained history only while its own tab is mounted.
	const client = useMemo(() => createFlueClient({ url: `/api/agents/coder/${sessionId}` }), [sessionId]);
	const agent = useFlueAgent({ client });
	const session = useQuery(taskQueries.session(sessionId));
	useFollowOnceStarted(agent, session.dataUpdatedAt, Boolean(session.data?.lastInput || session.data?.working));
	const subagents = useQuery(taskQueries.progressSubagents(sessionId));
	const scripts = useQuery(taskQueries.progressScripts(sessionId));
	const turns = useMemo(() => progressTurns(agent.messages, agent.settlements, sessionId, subagents.data?.runs ?? [], scripts.data?.scripts ?? {}, session.data?.title || undefined),
		[agent.messages, agent.settlements, sessionId, subagents.data, scripts.data, session.data?.title]);
	const [search, setSearch] = useState('');
	const [filters, setFilters] = useState<Filters>(EMPTY);
	const [open, setOpen] = useState<Record<string, boolean>>({});
	const needle = useDeferredValue(search.trim().toLowerCase());
	const full = useMemo(() => turns.flatMap((turn) => turn.actions), [turns]);
	const allImages = useMemo(() => [...new Map(full.flatMap((a) => a.images).map((item) => [`${item.path}:${item.src ?? ''}`, item])).values()], [full]);
	const howMany = Object.values(filters).reduce((sum, choices) => sum + choices.length, 0);
	const narrowed = Boolean(needle || howMany);
	const visible = useMemo(() => turns.map((turn, index) => ({ ...turn, index, actions: turn.actions.filter((action) =>
		(!filters.turn.length || filters.turn.includes(turn.id)) && (!filters.category.length || filters.category.includes(action.category)) &&
		(!filters.status.length || filters.status.includes(action.status)) && (turn.title.toLowerCase().includes(needle) || matchesAction(action, needle)),
	) })).filter((turn) => turn.actions.length), [turns, filters, needle]);
	const running = full.filter((action) => action.status === 'Running').length;
	const toggle = (key: Choice, id: string) => {
		setFilters((f) => ({ ...f, [key]: f[key].includes(id) ? f[key].filter((value) => value !== id) : [...f[key], id] }));
		setOpen({});
	};
	const clear = () => { setSearch(''); setFilters(EMPTY); setOpen({}); };
	const choices = {
		category: categories.map((id) => ({ id, label: id })),
		status: statuses.map((id) => ({ id, label: id })),
		turn: turns.map((turn, index) => ({ id: turn.id, label: `${index + 1} · ${turn.title}` })),
	};
	return <section aria-label="Session progress" className="flex min-h-0 flex-1 flex-col gap-2">
		<div className="flex min-h-6 flex-wrap items-center justify-between gap-x-2 text-small text-(--text-3)">
			<span className="in-num">{filters.turn.length ? 'Selected turns' : 'All turns'}{full.length ? ` · ${narrowed ? `${visible.reduce((sum, turn) => sum + turn.actions.length, 0)} of ` : ''}${actionCount(full.length)}` : ''}</span>
			{running ? <button type="button" aria-pressed={filters.status.includes('Running')} onClick={() => toggle('status', 'Running')} className="flex items-center gap-1.5 rounded-control px-1.5 py-1 text-(--accent-text) outline-none hover:bg-(--bg-hover) focus-visible:shadow-(--focus-inset)"><StatusDot tone="accent" />{running} running</button> : null}
		</div>
		<div className="flex items-center gap-2">
			<SearchField label="Search progress" placeholder="Search actions, inputs, outputs" value={search} onChange={(value) => { setSearch(value); setOpen({}); }} className="flex-1" />
			<Menu>
				<MenuTrigger asChild><FilterTrigger label={howMany ? `Filters · ${howMany}` : 'Filters'} icon={SlidersHorizontal} on={howMany > 0} /></MenuTrigger>
				<MenuContent align="end" className="max-h-[min(65dvh,var(--radix-dropdown-menu-content-available-height))] w-64 overflow-y-auto">
					{(Object.keys(choices) as Choice[]).map((key) => choices[key].length > 0 ? <DropdownMenu.Group key={key}>
						<MenuLabel>{labels[key]}</MenuLabel>
						{choices[key].map(({ id, label }) => <DropdownMenu.CheckboxItem key={id} textValue={label} checked={filters[key].includes(id)} onSelect={(event) => event.preventDefault()} onCheckedChange={() => toggle(key, id)}
							className="flex min-h-7 cursor-default items-center gap-2 rounded-inner px-2 text-small text-(--text-2) outline-none data-highlighted:bg-(--bg-active) data-highlighted:text-(--text)">
							<span className="grid size-4 shrink-0 place-items-center rounded-mark border border-(--line-control)"><DropdownMenu.ItemIndicator><Icon icon={Check} size={12} /></DropdownMenu.ItemIndicator></span>
							<span className="truncate" title={label}>{label}</span>
						</DropdownMenu.CheckboxItem>)}
					</DropdownMenu.Group> : null)}
				</MenuContent>
			</Menu>
		</div>
		{howMany > 0 ? <div className="flex flex-wrap items-center gap-1.5">{(Object.keys(filters) as Choice[]).flatMap((key) => filters[key].map((id) => (
			<Btn key={`${key}:${id}`} size="xs" variant="secondary" onClick={() => toggle(key, id)}>{key === 'turn' ? `Turn ${turns.findIndex((turn) => turn.id === id) + 1}` : id}<span aria-hidden>×</span></Btn>
		)))}<Btn size="xs" variant="ghost" onClick={clear}>Clear</Btn></div> : null}
		{(agent.error || subagents.isError || scripts.isError) ? <div className="flex items-center gap-2 text-small text-(--text-2)" role="status">
			<span className="flex-1">{agent.error ? 'Could not load all progress.' : 'Some agent or script steps could not be loaded.'}</span>
			<Btn size="xs" variant="secondary" onClick={() => { if (agent.error) agent.refresh(); if (subagents.isError) void subagents.refetch(); if (scripts.isError) void scripts.refetch(); }}>Retry</Btn>
		</div> : null}
		<div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
			{!agent.historyReady && !agent.error ? <div className="flex items-center gap-2 p-2 text-small text-(--text-3)"><Spinner size={14} />Loading progress…</div> : null}
			{agent.historyReady && !visible.length ? <EmptyState icon={Activity} title={narrowed ? 'No matching actions' : 'No actions yet'} body={narrowed ? 'Try changing the search or filters.' : 'Agent actions will appear here as the session runs.'} /> : null}
			{visible.map((turn) => {
				const expanded = open[turn.id] ?? (narrowed || turn.id === visible.at(-1)?.id);
				return <section key={turn.id} className="border-b border-(--line) py-1 last:border-0">
					<button type="button" aria-expanded={expanded} onClick={() => setOpen((o) => ({ ...o, [turn.id]: !expanded }))}
						className="flex min-h-9 w-full items-center gap-2 rounded-control px-1.5 text-left outline-none hover:bg-(--bg-hover) focus-visible:shadow-(--focus-inset)">
						<span className="in-num grid size-5 shrink-0 place-items-center rounded-control bg-(--bg-active) text-small text-(--text-2)">{turn.index + 1}</span>
						<span title={turn.title} className="min-w-0 flex-1 truncate text-body font-medium">{turn.title}</span>
						<span className="in-num shrink-0 text-small text-(--text-3)">{actionCount(turn.actions.length)}</span>
						<Icon icon={expanded ? ChevronDown : ChevronRight} size={14} className="shrink-0 text-(--text-3)" />
					</button>
					{expanded ? <ol className="relative before:pointer-events-none before:absolute before:inset-y-3 before:left-4 before:w-px before:bg-(--line-strong)">{turn.actions.map((action) => <ActionRow key={action.id} action={action} allImages={allImages} />)}</ol> : null}
				</section>;
			})}
		</div>
	</section>;
}
