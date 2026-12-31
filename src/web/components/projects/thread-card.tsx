import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useThreadOrigin } from './workspace-views';
import { ArrowUpRight, Clock, Github, GitPullRequest, type IconComponent, MessageCircleReply, MessageSquare, Play, RotateCcw, Square, Trash2, Wrench } from '@/lib/icons';
import { type ReactNode, useCallback, useState } from 'react';
import { Popover } from 'radix-ui';
import { Markdown, InlineLinks } from '@/components/content/markdown';
import { HoverPeek } from '@/components/kit/hover-peek';
import { FileFace, OutputThumb } from '@/components/content/output-viewer';
import { Chip } from '@/components/kit/instrument';
import { PrChecks, PrMetadata } from '@/components/marks/pr-metadata';
import { PrStatus, prSummary } from '@/components/marks/pr-status';
export { prNumber, prSummary } from '@/components/marks/pr-status';
import { Btn, Icon } from '@/components/kit/signal';
import { useNow } from '@/components/thread/subagents';
import { Glyph, glyphKind, ThreadGlyph } from '@/components/marks/thread-glyph';
import { api } from '@/lib/api';
import { isChat, repoShort, type Session } from '@/lib/api/sessions';
import { outputUrl } from '@/lib/api/outputs';
import type { ThreadState } from '@/lib/api/spaces';
import { categoryInfo, categoryOf, extensionOf, nameOf } from '@/lib/artifacts';
import { age, elapsed } from '@/lib/format';
import { failed, STATE_LOOK, stateOf, threadActiveAt, threadLine } from '@/lib/spaces';
import { useThreadOutputs } from '@/lib/thread-outputs';
import { nowText } from '@/lib/now-text';
import { showStopped, showWorking } from '@/lib/working';
import { cn } from '@/lib/utils';
import { openViewer, type ViewerItem } from '@/lib/viewer';
import { isImagePath } from '../../../core/outputs';
import { taskQueries } from '@/lib/task-queries';

type Step = { label: string; icon: IconComponent; primary?: boolean } & ({ send: string } | { open: true; panel?: 'Changes' | 'PR' } | { stop: true } | { href: string });

/** Each step sends its instruction to the thread, as if you typed it. */
export function nextSteps(thread: Session): Step[] {
	const state: ThreadState = stateOf(thread);
	const pr = thread.prUrl ? thread.pullRequest : null;
	if (state === 'working') return [{ label: 'Stop', icon: Square, stop: true }];
	if (state === 'queued') return [];
	if (thread.status === 'error') return [{ label: 'Try again', icon: RotateCcw, send: 'Something failed. Look at what went wrong and try again.', primary: true }];
	if (pr?.conflicts && !thread.review) return [{ label: 'Fix conflicts', icon: Wrench, send: 'The pull request has merge conflicts. Merge the latest base branch with merge_base_branch, resolve them, check the result and update the pull request.', primary: true }];
	if (pr?.checks === 'failed') return [{ label: 'Fix CI', icon: Wrench, send: 'Checks are failing on the pull request. Find out why, fix it and push.', primary: true }];
	if (state === 'waiting') return [{ label: 'Answer', icon: MessageCircleReply, open: true, primary: true }];
	if (state === 'review') return [{ label: 'Review', icon: GitPullRequest, open: true, panel: thread.prUrl ? 'PR' : 'Changes', primary: true }, ...(thread.prUrl ? [{ label: 'PR', icon: ArrowUpRight, href: thread.prUrl }] : [])];
	if (state === 'landing' && thread.prUrl) return [{ label: 'Open PR', icon: ArrowUpRight, href: thread.prUrl, primary: true }];
	if (state === 'idle' && thread.workspace && !thread.prUrl) return [{ label: 'Create PR', icon: GitPullRequest, send: 'Open a pull request with the changes on this branch. Write a clear title and a short description.' }];
	return [];
}

export function useOpenThread() {
	const navigate = useNavigate();
	const projectOrigin = useThreadOrigin();
	return (thread: Session, panel?: 'Changes' | 'PR') => {
		if (!thread.spaceId) return void navigate({ to: '/agents/$sessionId', params: { sessionId: thread.id }, search: { app: 'code', panel } });
		void navigate({ to: '/projects/$spaceId/threads/$threadId', params: { spaceId: thread.spaceId, threadId: thread.id }, search: { panel }, state: { projectOrigin } });
	};
}

export function NextSteps({ thread, size = 'sm' }: { thread: Session; size?: 'sm' | 'xs' }) {
	const queryClient = useQueryClient();
	const open = useOpenThread();
	const send = useMutation({
		mutationFn: async (step: Step) => {
			if ('send' in step && thread.spaceId) return api.nudgeThread(thread.spaceId, thread.id, step.send);
			if ('stop' in step) await api.stopAgent(thread.id);
			return null;
		},
		onMutate: async (step) => {
			const prevSession = queryClient.getQueryData<Session>(['session', thread.id]);
			const prevList = queryClient.getQueryData<{ sessions: Session[] }>(['sessions']);
			if ('send' in step) await showWorking(queryClient, thread.id);
			else if ('stop' in step) await showStopped(queryClient, thread.id);
			return { prevSession, prevList };
		},
		onError: (_, __, context) => {
			if (!context) return;
			if (context.prevSession !== undefined) queryClient.setQueryData(['session', thread.id], context.prevSession);
			if (context.prevList !== undefined) queryClient.setQueryData(['sessions'], context.prevList);
		},
		onSuccess: (updated) => {
			if (!updated) return;
			queryClient.setQueryData<Session>(['session', updated.id], (current) => (current ? { ...current, ...updated } : updated));
			queryClient.setQueryData<{ sessions: Session[] }>(['sessions'], (current) =>
				current && { ...current, sessions: current.sessions.map((item) => (item.id === updated.id ? { ...item, ...updated } : item)) },
			);
		},
	});
	const steps = nextSteps(thread);
	return (
		<div className="flex min-w-0 flex-wrap items-center gap-1.5" onClick={(event) => event.stopPropagation()}>
			{steps.map((step) =>
				'href' in step ? (
					<a key={step.label} href={step.href} target="_blank" rel="noreferrer" className={cn('sg-btn', `sg-btn--${size}`, step.primary ? 'sg-btn--secondary' : 'sg-btn--ghost')}>
						<Icon icon={step.icon} size={size === 'xs' ? 12 : 14} />
						<span>{step.label}</span>
					</a>
				) : (
					<Btn
						key={step.label}
						size={size}
						variant={step.primary ? 'secondary' : 'ghost'}
						icon={step.icon}
						disabled={send.isPending}
						onClick={() => ('open' in step ? open(thread, step.panel) : send.mutate(step))}
					>
						{step.label}
					</Btn>
				),
			)}
			{send.isError ? <span role="alert" className="basis-full text-small text-(--bad)">Action failed. Try again.</span> : null}
			{size === 'sm' ? (
				<Btn size="sm" variant="ghost" icon={Play} onClick={() => open(thread)} aria-label={`Open ${thread.title}`}>
					Open
				</Btn>
			) : null}
		</div>
	);
}

/** Its state only where the glyph alone would not do (it needs you, it failed, it waits for a slot); everything else is in the peek. */
export function ThreadChips({ thread }: { thread: Session }) {
	const state = stateOf(thread);
	const checksFailing = thread.pullRequest?.checks === 'failed';
	return (
		<>
			<PrStatus thread={thread} />
			{thread.status === 'error' ? (
				<Chip tone="danger">Failed</Chip>
			) : state === 'waiting' && !checksFailing ? (
				<Chip tone="attention">Needs you</Chip>
			) : state === 'queued' ? (
				<Chip>Queued</Chip>
			) : null}
		</>
	);
}

const CHIP_BUTTON =
	'inline-flex h-5 max-w-[168px] shrink-0 items-center gap-1 rounded-control border border-(--line) bg-(--bg-hover) px-1.5 text-micro leading-none whitespace-nowrap text-(--text-2) outline-none transition-colors duration-(--t-fast) hover:border-(--line-strong) hover:bg-(--bg-active) hover:text-(--text) focus-visible:shadow-(--focus)';

function FileMark({ item }: { item: ViewerItem }) {
	const [broken, setBroken] = useState(false);
	if (isImagePath(item.path) && !broken) {
		return (
			<img
				src={outputUrl(item.sessionId, item.path)}
				alt=""
				loading="lazy"
				onError={() => setBroken(true)}
				className="size-3.5 shrink-0 rounded-mark object-cover object-top shadow-[0_0_0_1px_var(--line)]"
			/>
		);
	}
	const info = categoryInfo(categoryOf(item.path));
	return <Icon icon={info.icon} size={11} className={cn('shrink-0', info.tone)} />;
}

function FilePeek({ item }: { item: ViewerItem }) {
	return (
		<>
			<div className="relative h-[148px] overflow-hidden rounded-control border border-(--line) bg-(--bg-app)">
				{isImagePath(item.path) ? <OutputThumb item={item} fit="contain" /> : <FileFace path={item.path} size={24} />}
			</div>
			<div className="flex min-w-0 items-center gap-2">
				<FileMark item={item} />
				<span className="min-w-0 flex-1 truncate text-body text-(--text)" title={item.path}>
					{nameOf(item.path)}
				</span>
				<Chip mono className="shrink-0">
					{extensionOf(item.path)}
				</Chip>
			</div>
		</>
	);
}

/** All remaining files are available by click, keyboard or touch, not only on hover. */
function FileList({ items, open }: { items: ViewerItem[]; open: (item: ViewerItem) => void }) {
	const row = 'flex min-h-8 min-w-0 items-center gap-2 rounded-control px-1.5 text-left outline-none hover:bg-(--bg-hover) focus-visible:shadow-(--focus)';
	return (
		<div className="flex max-h-[min(320px,50vh)] flex-col overflow-y-auto overscroll-contain">
			{items.map((item) => (
				<button key={item.path} type="button" onClick={() => open(item)} className={row}>
					<span className="inline-flex size-6 shrink-0 items-center justify-center overflow-hidden rounded-control border border-(--line) bg-(--bg-app)">
						{isImagePath(item.path) ? <OutputThumb item={item} /> : <FileMark item={item} />}
					</span>
					<span className="min-w-0 flex-1 truncate text-body text-(--text-2)" title={item.path}>{nameOf(item.path)}</span>
				</button>
			))}
		</div>
	);
}

function MoreFiles({ items, open, className }: { items: ViewerItem[]; open: (item: ViewerItem) => void; className: string }) {
	const [show, setShow] = useState(false);
	return (
		<Popover.Root open={show} onOpenChange={setShow}>
			<Popover.Trigger asChild>
				<button type="button" aria-label={`${items.length} more files`} onClick={(event) => event.stopPropagation()} className={className}>+{items.length}</button>
			</Popover.Trigger>
			<Popover.Portal>
				<Popover.Content side="top" align="start" sideOffset={6} collisionPadding={12} onClick={(event) => event.stopPropagation()} className="in-pop z-50 w-[min(268px,calc(100vw-24px))] p-1.5 outline-none">
					<FileList items={items} open={(item) => { setShow(false); open(item); }} />
				</Popover.Content>
			</Popover.Portal>
		</Popover.Root>
	);
}

/** `onPeek` says when one of them shows a peek, so the row's own stays shut. */
export function ThreadOutputChips({ thread, onPeek }: { thread: Session; onPeek?: (peeking: boolean) => void }) {
	const outputs = useThreadOutputs(thread.id);
	if (outputs.length === 0) return null;
	const items: ViewerItem[] = outputs.map((output) => ({ sessionId: thread.id, path: output.path }));
	const open = (item: ViewerItem) => openViewer(item, items, thread.spaceId ?? null);
	const [first, ...rest] = items;
	return (
		<span className="flex min-w-0 items-center gap-1" onPointerEnter={() => onPeek?.(true)} onPointerLeave={() => onPeek?.(false)}>
			<HoverPeek content={<FilePeek item={first} />} width={268} openDelay={200}>
				<button
					type="button"
					aria-label={`Open ${nameOf(first.path)}`}
					onClick={(event) => {
						event.stopPropagation();
						open(first);
					}}
					className={cn(CHIP_BUTTON, 'min-w-0 shrink')}
				>
					<FileMark item={first} />
					<span className="min-w-0 truncate">{nameOf(first.path)}</span>
				</button>
			</HoverPeek>
			{rest.length ? <MoreFiles items={rest} open={open} className={cn(CHIP_BUTTON, 'in-num px-1.5 text-micro text-(--text-3)')} /> : null}
		</span>
	);
}

function phaseOf(thread: Session, now: number): string {
	const state = stateOf(thread);
	if (state === 'working') return elapsed(now - new Date(thread.lastInputAt ?? thread.createdAt).getTime());
	if (state === 'queued') return 'starts when a slot frees';
	const ago = age(threadActiveAt(thread), now);
	return ago === 'now' ? 'just now' : `${ago} ago`;
}

function PeekFiles({ thread, room }: { thread: Session; room: number }) {
	const outputs = useThreadOutputs(thread.id);
	const items: ViewerItem[] = outputs.map((output) => ({ sessionId: thread.id, path: output.path }));
	const open = (item: ViewerItem) => openViewer(item, items, thread.spaceId ?? null);
	const shown = items.length > room ? items.slice(0, room - 1) : items;
	const more = items.length - shown.length;
	const tile =
		'inline-flex size-7 shrink-0 items-center justify-center overflow-hidden rounded-control border border-(--line) bg-(--bg-app) outline-none transition-colors duration-(--t-fast) hover:border-(--line-strong) focus-visible:shadow-(--focus)';
	return (
		<span role="list" aria-label="Files" className="flex min-w-0 flex-1 items-center gap-1">
			{shown.map((item) => (
				<span role="listitem" key={item.path} className="inline-flex">
					<button type="button" title={nameOf(item.path)} aria-label={`Open ${nameOf(item.path)}`} onClick={() => open(item)} className={tile}>
						{isImagePath(item.path) ? <OutputThumb item={item} /> : <FileMark item={item} />}
					</button>
				</span>
			))}
			{more > 0 ? (
				<span role="listitem" className="inline-flex"><MoreFiles items={items.slice(shown.length)} open={open} className={cn(tile, 'in-num border-dashed text-micro text-(--text-3) hover:text-(--text)')} /></span>
			) : null}
		</span>
	);
}

export function ThreadPeek({ thread }: { thread: Session }) {
	const open = useOpenThread();
	const state = stateOf(thread);
	const now = useNow(state === 'working');
	const live = useThreadNow(thread);
	const line = live?.text ?? threadLine(thread, true);
	const waiting = state === 'waiting';
	const broken = waiting && failed(thread);
	const pr = prSummary(thread);
	return (
		<>
			<div className="flex items-start gap-2">
				<span className="mt-[2px] inline-flex shrink-0">
					<Glyph kind={glyphKind(thread)} size={14} title={broken ? (thread.status === 'error' ? 'Failed' : 'Checks failing') : STATE_LOOK[state].label} />
				</span>
				<div className="flex min-w-0 flex-1 flex-col gap-1">
					<span className="line-clamp-2 text-body leading-[18px] font-medium text-(--text)">{thread.title}</span>
					<span className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
						<span className="inline-flex min-w-0 items-center gap-1 text-small text-(--text-3)">
							<Icon icon={isChat(thread) ? MessageSquare : Github} size={11} className="text-(--text-3)" />
							<span className="truncate">{repoShort(thread)}</span>
						</span>
						<span className="inline-flex shrink-0 items-center gap-1 text-small text-(--text-3)">
							<Icon icon={Clock} size={11} className="text-(--text-3)" />
							{phaseOf(thread, now)}
						</span>
					</span>
				</div>
			</div>
			{line ? (
				waiting ? (
					<div
						className={cn(
							'line-clamp-4 rounded-r-inner border-l-2 py-1 pr-2 pl-2.5 text-body leading-[18px] text-pretty [&_.sg-markdown]:text-body [&_.sg-markdown]:leading-[18px] [&_.sg-markdown]:text-inherit',
							broken ? 'border-(--bad) bg-(--bad-soft) text-(--bad)' : 'border-(--warn) bg-(--warn-soft) text-(--warn)',
						)}
					>
						<InlineLinks.Provider value={null}><Markdown text={line} /></InlineLinks.Provider>
					</div>
				) : (
					<div className="m-0 flex min-w-0 items-baseline gap-1.5 text-body leading-[18px] text-pretty text-(--text-3)">
						{live?.total ? (
							<span className="in-num shrink-0 text-micro text-(--text-4)">
								{live.done}/{live.total}
							</span>
						) : null}
						<div className="line-clamp-3 min-w-0 [&_.sg-markdown]:text-body [&_.sg-markdown]:leading-[18px] [&_.sg-markdown]:text-(--text-3)"><InlineLinks.Provider value={null}><Markdown text={line} /></InlineLinks.Provider></div>
					</div>
				)
			) : null}
			{pr ? <>
				<div className="flex min-w-0 items-center gap-2">
					<PrStatus thread={thread} link showConflicts={false} showFailing={false} />
					<PrMetadata sessionId={thread.id} url={thread.prUrl!} compact />
				</div>
				<PrChecks pull={thread.pullRequest} />
			</> : null}
			<div className="flex min-w-0 flex-wrap items-center gap-1.5 border-t border-(--line) pt-2.5">
				<PeekFiles thread={thread} room={nextSteps(thread).length ? 2 : 5} />
				<NextSteps thread={thread} size="xs" />
				<Btn size="xs" variant="primary" onClick={() => open(thread)}>
					Open thread
				</Btn>
			</div>
		</>
	);
}

/** States that open a card out with its line and buttons: each asks something of you. */
const CALLING = new Set<ThreadState>(['waiting', 'review', 'landing']);

export type ThreadNow = { text: string; done: number; total: number };

/** The Reviewer's step while it reads the pull request, else the todo step in hand, else what its agent does this moment, else its brief; null when it is not working. Both follow the agent through live-updates.ts. */
export function useThreadNow(thread: Session): ThreadNow | null {
	const working = stateOf(thread) === 'working';
	const todos = useQuery({ ...taskQueries.todos(thread.id), staleTime: Infinity, enabled: working });
	const now = useQuery({ ...taskQueries.now(thread.id), enabled: working }).data?.now ?? null;
	if (!working) return null;
	// The Reviewer runs once the reply and its todo list are done.
	if (now?.by === 'reviewer') return { text: nowText(now, 'replying'), done: 0, total: 0 };
	const list = todos.data?.list?.todos ?? [];
	const step = list.find((todo) => todo.status === 'in_progress') ?? list.find((todo) => todo.status === 'pending');
	if (step) return { text: step.content, done: list.filter((todo) => todo.status === 'completed').length, total: list.length };
	return { text: now ? nowText(now, 'replying') : threadLine(thread) || nowText(null, 'replying'), done: 0, total: 0 };
}

/** A new line rises into place, so a step ticking over reads as progress. */
function LiveLine({ text, live, className }: { text: string; live: ThreadNow | null; className?: string }) {
	return (
		<div className={cn('flex min-w-0 items-center gap-1.5 text-small leading-[17px] text-(--text-3)', className)}>
			{live?.total ? (
				<span className="in-num shrink-0 text-micro text-(--text-4)" title={`${live.done} of ${live.total} steps done`}>
					{live.done}/{live.total}
				</span>
			) : null}
			<div key={text} className="min-w-0 duration-300 animate-in fade-in-0 motion-safe:slide-in-from-bottom-1">
				<div className="truncate [&_.sg-markdown]:truncate [&_.sg-markdown]:text-small [&_.sg-markdown]:leading-[17px] [&_.sg-markdown]:text-inherit" onClick={(event) => { if ((event.target as HTMLElement).closest('a')) event.stopPropagation(); }}><InlineLinks.Provider value={null}><Markdown text={text} /></InlineLinks.Provider></div>
			</div>
		</div>
	);
}

export const THREAD_CARD = 'in-tile flex w-fit max-w-full min-w-0 flex-col px-3 py-1.5';

/** A thread that asks something of you opens out with that line and its next steps as buttons. `ThreadRows` stacks them. */
export function ThreadRow({ thread }: { thread: Session }) {
	const open = useOpenThread();
	const state = stateOf(thread);
	const live = useThreadNow(thread);
	const broken = state === 'waiting' && failed(thread);
	const calling = CALLING.has(state);
	const line = live?.text ?? (state === 'queued' ? 'Starts when a slot frees' : threadLine(thread, true));
	const steps = nextSteps(thread);
	// Answer already opens the thread; anything else leaves it a button away.
	const opens = steps.some((step) => 'open' in step && !step.panel);
	const [peeking, setPeeking] = useState(false);
	return (
		<HoverPeek content={<ThreadPeek thread={thread} />} quiet={peeking} interactive>
			<article
				aria-label={thread.title}
				data-state={state}
				onClick={() => open(thread)}
				className={cn(
					THREAD_CARD,
					'group/thread cursor-pointer gap-1 transition-colors duration-(--t-fast) hover:border-(--line-strong) hover:bg-(--bg-hover)',
					calling && 'gap-1.5 border-(--line-strong) py-2.5 sm:min-w-[360px]',
				)}
			>
				<div className="flex min-h-6 min-w-0 flex-wrap items-center gap-x-2.5 gap-y-0.5 sm:flex-nowrap">
					<ThreadGlyph thread={thread} size={14} />
					<button type="button" onClick={(event) => { event.stopPropagation(); open(thread); }} className="min-w-0 flex-1 truncate rounded-inner text-left text-body text-(--text) focus-visible:outline focus-visible:outline-2 focus-visible:outline-(--accent-text) sm:flex-initial">{thread.title}</button>
					{/* On a phone the line and the chips take a row each under the title, so none squeezes the others. */}
					{!calling && line ? <LiveLine text={line} live={live} className="order-last basis-full pl-[24px] sm:order-none sm:shrink-[4] sm:basis-auto sm:pl-0" /> : null}
					<span className="order-last flex min-w-0 basis-full items-center gap-1 pl-[24px] empty:hidden sm:order-none sm:basis-auto sm:pl-0">
						<ThreadChips thread={thread} />
						<ThreadOutputChips thread={thread} onPeek={setPeeking} />
					</span>
				</div>
				{calling && line ? (
					<div className={cn('line-clamp-2 pl-[24px] text-small leading-[17px] text-pretty [&_.sg-markdown]:text-small [&_.sg-markdown]:leading-[17px] [&_.sg-markdown]:text-inherit', broken ? 'text-(--bad)' : state === 'waiting' ? 'text-(--warn)' : 'text-(--text-2)')} onClick={(event) => { if ((event.target as HTMLElement).closest('a')) event.stopPropagation(); }}><InlineLinks.Provider value={null}><Markdown text={line} /></InlineLinks.Provider></div>
				) : null}
				{calling ? (
					<div className="flex flex-wrap items-center gap-1.5 pl-[24px]">
						<NextSteps thread={thread} size="xs" />
						{opens ? null : (
							<Btn
								size="xs"
								variant="ghost"
								onClick={(event) => {
									event.stopPropagation();
									open(thread);
								}}
							>
								View thread
							</Btn>
						)}
					</div>
				) : null}
			</article>
		</HoverPeek>
	);
}

export function ThreadRows({ children, label }: { children: ReactNode; label?: string }) {
	return (
		<section aria-label={label} className="flex min-w-0 flex-col items-start gap-1.5">
			{children}
		</section>
	);
}

export function ThreadChip({ thread, children }: { thread: Session; children?: ReactNode }) {
	const open = useOpenThread();
	return (
		<HoverPeek content={<ThreadPeek thread={thread} />} interactive>
			<button
				type="button"
				onClick={() => open(thread)}
				className="mx-px inline-flex max-w-full items-center gap-1 rounded-control bg-(--bg-active) px-1.5 align-baseline text-[0.95em] leading-[1.5] text-(--accent-text) outline-none hover:bg-(--bg-active) focus-visible:shadow-(--focus)"
			>
				<span className="inline-flex shrink-0 self-center">
					<ThreadGlyph thread={thread} size={11} />
				</span>
				<span className="truncate">{children ?? thread.title}</span>
			</button>
		</HoverPeek>
	);
}

/** The task listed under this id, or the start of it, in any project: a thread a project no longer lists may have moved rather than gone. */
export function useListedTask(id: string): Session | undefined {
	const select = useCallback((data: { sessions: Session[] }) => data.sessions.find((task) => task.id === id || (id.length >= 6 && task.id.startsWith(id))), [id]);
	// Read from the list every page keeps current, not fetched again for each chip.
	return useQuery({ queryKey: ['sessions'], queryFn: api.sessions, select, refetchOnMount: false }).data;
}

/**
 * A deleted thread where the coordinator's words name it: its name struck through, as a deleted branch shows on GitHub, and nothing to open.
 * The words around it stay as written, since they were true when the coordinator wrote them.
 */
export function DeletedThreadChip({ children }: { children: ReactNode }) {
	return (
		<span
			title="This thread was deleted"
			className="mx-px inline-flex max-w-full items-center gap-1 rounded-control px-1.5 align-baseline text-[0.95em] leading-[1.5] text-(--text-3) shadow-[inset_0_0_0_1px_var(--line)]"
		>
			<span className="inline-flex shrink-0 self-center">
				<Icon icon={Trash2} size={11} />
			</span>
			<span className="truncate line-through decoration-(--text-4)">{children}</span>
			<span className="sr-only"> (deleted)</span>
		</span>
	);
}

/** A thread named by an id this project no longer lists: moved to another project, it still opens; deleted, it shows as deleted. */
export function GoneThreadChip({ id, children }: { id: string; children: ReactNode }) {
	const moved = useListedTask(id);
	return moved ? <ThreadChip thread={moved}>{children}</ThreadChip> : <DeletedThreadChip>{children}</DeletedThreadChip>;
}

/** In place of the card of a thread started here and since deleted, so the words that started it still point at something. */
export function GoneThreadRow({ id, title }: { id: string; title: string }) {
	const moved = useListedTask(id);
	if (moved) return <ThreadRow thread={moved} />;
	return (
		<div title="This thread was deleted" className="flex h-7 max-w-full min-w-0 items-center gap-2 rounded-control px-2.5 text-small text-(--text-3) shadow-[inset_0_0_0_1px_var(--line)]">
			<Icon icon={Trash2} size={12} className="shrink-0" />
			<span className="min-w-0 truncate line-through decoration-(--text-4)">{title}</span>
			<span className="shrink-0 text-(--text-4)">Deleted</span>
		</div>
	);
}
