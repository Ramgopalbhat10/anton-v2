import { useQuery } from '@tanstack/react-query';
import { ArrowUp, ArrowUpRight, FileDiff, ListPlus, Wrench, X } from '@/lib/icons';
import { type KeyboardEvent, memo, type ReactNode, useContext, useEffect, useId, useRef, useState } from 'react';
import { DiffBars, PathName } from '@/components/kit/instrument';
import { Btn, DiffStat, Icon, IconBtn } from '@/components/kit/signal';
import { FileIcon, FileIcons } from '@/components/marks/file-icons';
import { QueuedMessages, queueLine } from '@/components/composer/queued-messages';
import { TodoItems, TodoProgress } from '@/components/composer/todo-list';
import { FindingRow, SeverityBars, useFindings, useFixQueueSender } from '@/components/workspace/bugs';
import type { Finding, Severity } from '@/lib/api/findings';
import { queueApi } from '@/lib/api/queue';
import { isChat } from '@/lib/api/sessions';
import { useChangesSummary } from '@/lib/changes';
import { clearQueuedFixes, toggleQueuedFix } from '@/lib/fix-queue';
import { useMessageQueue, useQueueChange } from '@/lib/message-queue';
import { taskQueries } from '@/lib/task-queries';
import { cn } from '@/lib/utils';
import { focusChange, focusPullSection, ShowPanel } from '@/lib/workspace';
import type { QueuedMessage } from '../../../core/queued-messages';

/*
 * What the task has in hand sits on the composer, not at the end of each reply or in the header: its unpushed changes,
 * the agent's to-dos, the review's findings that are open, and the messages and fixes queued for the next reply. A ledge
 * tucked under the composer carries them: the step under way leads on the left, the counts sit on the right. Each opens
 * a drawer that floats over the chat, so neither the chat nor the composer moves.
 */

type Section = 'changes' | 'todos' | 'bugs' | 'queue';

const ORDER: Severity[] = ['critical', 'high', 'medium', 'low'];
const bySeverity = (a: Finding, b: Finding) => ORDER.indexOf(a.severity) - ORDER.indexOf(b.severity) || a.number - b.number;

function Chip({
	section,
	open,
	controls,
	onToggle,
	label,
	tone,
	grow,
	children,
}: {
	section: Section;
	open: Section | null;
	controls: string;
	onToggle: (section: Section) => void;
	label: string;
	tone?: 'accent' | 'attention';
	/** Takes the room the others leave, truncating what it says. */
	grow?: boolean;
	children: ReactNode;
}) {
	const on = open === section;
	return (
		<button
			type="button"
			aria-expanded={on}
			aria-controls={on ? controls : undefined}
			aria-label={label}
			onClick={() => onToggle(section)}
			className={cn(
				'inline-flex h-7 min-w-0 items-center gap-1.5 rounded-control px-2 text-small whitespace-nowrap outline-none transition-colors duration-(--t-fast) focus-visible:shadow-(--focus)',
				grow ? 'max-w-full' : 'shrink-0',
				on ? 'in-chosen' : 'text-(--text-2) hover:bg-(--bg-hover) hover:text-(--text)',
				tone === 'accent' && !on && 'text-(--accent-text)',
				tone === 'attention' && !on && 'text-(--warn)',
			)}
		>
			{children}
		</button>
	);
}

function DrawerHead({ title, onClose, className, children }: { title: ReactNode; onClose: () => void; className?: string; children?: ReactNode }) {
	return (
		<div className={cn('flex h-11 shrink-0 items-center gap-2 border-b border-(--line) pr-2 pl-4', className)}>
			<span className="min-w-0 flex-1 truncate text-small font-medium text-(--text)">{title}</span>
			{children}
			<IconBtn icon={X} size="xs" label="Close" onClick={onClose} />
		</div>
	);
}

function DrawerBody({ children }: { children: ReactNode }) {
	return <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1.5">{children}</div>;
}

function Divider() {
	return <span aria-hidden className="mx-0.5 h-4 w-px shrink-0 bg-(--line-strong)" />;
}

function ChangedFiles({ sessionId }: { sessionId: string }) {
	const showPanel = useContext(ShowPanel);
	const { files } = useChangesSummary(sessionId);
	return (
		<FileIcons>
			<ul aria-label="Changed files" className="m-0 flex list-none flex-col gap-px p-0">
				{files.map((file) => (
					<li key={file.path}>
						<button
							type="button"
							onClick={() => {
								focusChange(sessionId, file.path);
								showPanel('Changes');
							}}
							title={`Open ${file.path} in Changes`}
							className="flex h-7 w-full items-center gap-2 rounded-control px-2 text-left outline-none hover:bg-(--bg-hover) focus-visible:shadow-(--focus)"
						>
							<FileIcon path={file.path} />
							<PathName path={file.path} className="flex-1" />
							<span className="in-num shrink-0 text-micro">
								<DiffStat added={file.added} removed={file.removed} />
							</span>
							<DiffBars added={file.added} removed={file.removed} />
						</button>
					</li>
				))}
			</ul>
		</FileIcons>
	);
}

export const ComposerDock = memo(function ComposerDock({ sessionId, busy, idle, asking, onEditQueued, children }: { sessionId: string; busy: boolean; idle: boolean; asking: boolean; onEditQueued?: (message: QueuedMessage) => void; children: ReactNode }) {
	const showPanel = useContext(ShowPanel);
	const drawerId = useId();
	const root = useRef<HTMLDivElement>(null);
	const session = useQuery(taskQueries.session(sessionId)).data;
	const chat = session ? isChat(session) : true;
	const working = session?.working ?? false;
	const { files } = useChangesSummary(sessionId, 'unpushed', { enabled: !chat });
	const todos = useQuery({ ...taskQueries.todos(sessionId), staleTime: Infinity }).data?.list?.todos ?? [];
	const findings = useFindings(sessionId).data?.findings ?? [];
	const queue = useMessageQueue(sessionId);
	const messages = queue.messages.length;
	// Your messages go first; the fixes follow once they are through.
	const fixes = useFixQueueSender(sessionId, idle && messages === 0, asking);
	const held = queue.held !== null || fixes.waiting;
	const [picked, setOpen] = useState<Section | null>(null);

	const changed = chat ? [] : files;
	const added = changed.reduce((sum, file) => sum + file.added, 0);
	const removed = changed.reduce((sum, file) => sum + file.removed, 0);
	const done = todos.filter((todo) => todo.status === 'completed').length;
	const current = todos.find((todo) => todo.status === 'in_progress');
	const bugs = findings.filter((finding) => finding.status === 'open').sort(bySeverity);
	const fixing = working ? bugs.filter((finding) => finding.claimedAt).length : 0;
	const shown: Record<Section, boolean> = { changes: changed.length > 0, todos: todos.length > 0, bugs: bugs.length > 0, queue: messages + fixes.queue.length > 0 };
	const any = Object.values(shown).some(Boolean);
	// A drawer whose contents went (the changes were pushed, the queue sent) closes with them.
	const open = picked && shown[picked] ? picked : null;
	const [openBug, setOpenBug] = useState<string | null>(null);
	// The drawer floats over the chat, so a click anywhere outside the dock puts it away.
	useEffect(() => {
		if (!open) return;
		const away = (event: PointerEvent) => {
			if (!root.current?.contains(event.target as Node)) setOpen(null);
		};
		document.addEventListener('pointerdown', away);
		return () => document.removeEventListener('pointerdown', away);
	}, [open]);
	const toggle = (section: Section) => setOpen(open === section ? null : section);
	const close = () => setOpen(null);
	const escape = (event: KeyboardEvent) => {
		if (event.key === 'Escape' && open) {
			event.stopPropagation();
			setOpen(null);
		}
	};
	const review = shown.bugs || shown.queue;
	const changeQueue = useQueueChange(sessionId);
	// One refused stays in the list with why, so there is nothing more to show here.
	const sendNext = () => void changeQueue(() => queueApi.sendQueued(sessionId, queue.messages[0]!.id)).catch(() => undefined);
	const total = messages + fixes.queue.length;
	const queuedLabel = messages
		? `Queued: ${messages} ${messages === 1 ? 'message' : 'messages'}${fixes.queue.length ? `, ${fixes.queue.length} ${fixes.queue.length === 1 ? 'fix' : 'fixes'}` : ''}${held ? ', waiting for you' : ''}`
		: `Queued fixes: ${fixes.queue.length}${fixes.waiting ? ', waiting for you' : ''}`;
	const fixList = (
		<ul aria-label="Queued fixes" className="m-0 flex list-none flex-col gap-px p-0">
			{fixes.queue.map((number) => {
				const finding = findings.find((item) => item.number === number);
				return (
					<li key={number} className="flex h-8 items-center gap-2.5 rounded-control px-2.5 hover:bg-(--bg-hover)">
						{finding ? <SeverityBars severity={finding.severity} /> : null}
						<span className="in-num shrink-0 text-micro text-(--text-3)">bug-{number}</span>
						<span className="min-w-0 flex-1 truncate text-small text-(--text)">{finding?.title}</span>
						<IconBtn icon={X} size="xs" label={`Take bug-${number} out of the queue`} onClick={() => toggleQueuedFix(sessionId, number)} />
					</li>
				);
			})}
		</ul>
	);
	return (
		// The composer stays at one place in the tree whether or not the dock shows: moving it would remount it and lose its draft.
		<div ref={root} role={any ? 'group' : undefined} aria-label={any ? 'What the task has in hand' : undefined} onKeyDown={escape} className={any ? '@container/dock relative' : undefined}>
			{open ? (
				<div
					id={drawerId}
					data-dock-drawer
					className="in-dock-drawer absolute inset-x-0 bottom-[calc(100%+8px)] z-20 flex max-h-[min(420px,55vh)] flex-col overflow-hidden rounded-dialog bg-(--bg-overlay) shadow-(--sh-2)"
				>
					{open === 'changes' ? (
						<>
							<DrawerHead title={`${changed.length === 1 ? '1 file' : `${changed.length} files`} not pushed yet`} onClose={close} className="h-9 pr-1.5 pl-2.5">
								<span className="in-num text-micro">
									<DiffStat added={added} removed={removed} />
								</span>
								<Btn size="xs" variant="ghost" icon={ArrowUpRight} onClick={() => showPanel('Changes')}>
									Open the diff
								</Btn>
							</DrawerHead>
							<DrawerBody>
								<ChangedFiles sessionId={sessionId} />
							</DrawerBody>
						</>
					) : open === 'todos' ? (
						<>
							<DrawerHead title="To-dos" onClose={close} className="h-9 pr-1.5 pl-2.5">
								<span className="in-num text-micro text-(--text-3)">
									{done} of {todos.length} done
								</span>
							</DrawerHead>
							<DrawerBody>
								<div className="px-1">
									<TodoItems list={todos} working={busy} />
								</div>
							</DrawerBody>
						</>
					) : open === 'bugs' ? (
						<>
							<DrawerHead title={fixing ? `Open findings · Anton is fixing ${fixing}` : 'Open findings'} onClose={close} className="h-9 pr-1.5 pl-2.5">
								<Btn
									size="xs"
									variant="ghost"
									icon={ArrowUpRight}
									onClick={() => {
										focusPullSection(sessionId, 'bugs');
										showPanel('PR');
									}}
								>
									All in Bugs
								</Btn>
							</DrawerHead>
							<DrawerBody>
								<ul data-bugs aria-label="Open findings" className="m-0 flex list-none flex-col gap-0.5 p-0">
									{bugs.map((finding) => (
										<FindingRow
											key={finding.id}
											sessionId={sessionId}
											finding={finding}
											canFix={!session?.review}
											canPost={Boolean(session?.prUrl)}
											working={working}
											onJump={(target) => {
												focusChange(sessionId, target.path!, target.line ?? undefined, 'new');
												showPanel('Changes');
											}}
											open={openBug === finding.id}
											onToggle={() => setOpenBug(openBug === finding.id ? null : finding.id)}
										/>
									))}
								</ul>
							</DrawerBody>
						</>
					) : messages ? (
						<>
							<DrawerHead title={<span className={cn(held && 'text-(--warn)')}>{queueLine(queue, busy, working)}</span>} onClose={close} className="h-9 pr-1.5 pl-2.5">
								{held ? (
									<Btn size="xs" variant="ghost" icon={ArrowUp} disabled={queue.messages[0]!.sending} onClick={sendNext}>
										{queue.messages[0]!.unsure ? 'Send again' : 'Send next'}
									</Btn>
								) : null}
							</DrawerHead>
							<DrawerBody>
								<QueuedMessages
									sessionId={sessionId}
									messages={queue.messages}
									onEdit={(message) => {
										close();
										onEditQueued?.(message);
									}}
								/>
								{fixes.queue.length ? (
									<div className="flex h-8 items-center gap-2 pr-1 pl-2.5">
										<span className="min-w-0 flex-1 truncate text-small text-(--text-3)">Then these fixes, as one message</span>
										<Btn size="xs" variant="ghost" onClick={() => clearQueuedFixes(sessionId)}>
											Clear fixes
										</Btn>
									</div>
								) : null}
								{fixes.queue.length ? fixList : null}
							</DrawerBody>
						</>
					) : (
						<>
							<DrawerHead title={fixes.waiting ? 'Anton asked you something first' : 'Queued for the next reply'} onClose={close}>
								{fixes.waiting ? (
									<Btn size="xs" variant="primary" disabled={!fixes.ready} onClick={fixes.send}>
										Send now
									</Btn>
								) : null}
								<Btn size="xs" variant="ghost" onClick={() => clearQueuedFixes(sessionId)}>
									Clear
								</Btn>
							</DrawerHead>
							<DrawerBody>
								<p className="m-0 px-2.5 pb-1 text-small text-(--text-3)">
									{fixes.waiting ? 'Answer it, or send these now.' : busy || !idle ? 'They go to Anton as one message when this reply ends.' : 'Sending…'}
								</p>
								{fixList}
							</DrawerBody>
						</>
					)}
				</div>
			) : null}
			{/* A ledge tucked under the composer: the same width and corners, so the two read as one piece. */}
			{any ? (
				<div className="-mb-3 rounded-t-dialog bg-(--bg-app) pb-3 shadow-[inset_0_0_0_1px_var(--line)]">
					<div className="flex h-10 min-w-0 items-center gap-1 overflow-x-auto px-1.5 [scrollbar-width:none]">
						<div className="flex min-w-0 flex-1 items-center">
							{shown.todos ? (
								<Chip section="todos" open={open} controls={drawerId} onToggle={toggle} label={`To-dos: ${done} of ${todos.length} done${current ? `. Now: ${current.content}` : ''}`} grow>
									<TodoProgress done={done} total={todos.length} />
									<span className="in-num text-(--text-3)">
										{done}/{todos.length}
									</span>
									{current ? <span className="hidden min-w-0 truncate text-(--text) @md/dock:inline">{current.content}</span> : null}
								</Chip>
							) : null}
						</div>
						{shown.changes ? (
							<Chip section="changes" open={open} controls={drawerId} onToggle={toggle} label={`Changes: ${changed.length} ${changed.length === 1 ? 'file' : 'files'}, ${added} additions, ${removed} deletions`}>
								<Icon icon={FileDiff} size={13} className="text-(--text-3)" />
								<span className="in-num hidden @lg/dock:inline">{changed.length === 1 ? '1 file' : `${changed.length} files`}</span>
								<span className="in-num text-micro">
									<DiffStat added={added} removed={removed} />
								</span>
							</Chip>
						) : null}
						{shown.changes && review ? <Divider /> : null}
						{shown.bugs ? (
							<Chip section="bugs" open={open} controls={drawerId} onToggle={toggle} label={`Open findings: ${bugs.length}${fixing ? `, Anton is fixing ${fixing}` : ''}`}>
								<SeverityBars severity={bugs[0].severity} decorative />
								<span className="in-num">
									{bugs.length}
									<span className="hidden @lg/dock:inline"> {bugs.length === 1 ? 'bug' : 'bugs'}</span>
								</span>
							</Chip>
						) : null}
						{shown.queue ? (
							<Chip
								section="queue"
								open={open}
								controls={drawerId}
								onToggle={toggle}
								tone={held ? 'attention' : 'accent'}
								label={queuedLabel}
							>
								<Icon icon={messages ? ListPlus : Wrench} size={13} />
								<span className="in-num">
									{total}
									<span className="hidden @lg/dock:inline"> queued</span>
								</span>
							</Chip>
						) : null}
						{shown.changes ? (
							<>
								<Divider />
								<Btn size="xs" variant="ghost" icon={ArrowUpRight} onClick={() => showPanel('Changes')} aria-label="View changes" className="shrink-0 text-(--accent-text)">
									<span className="hidden @xl/dock:inline">View changes</span>
								</Btn>
							</>
						) : null}
					</div>
				</div>
			) : null}
			{children}
		</div>
	);
});
