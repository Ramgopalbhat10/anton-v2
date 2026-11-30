import { useQuery } from '@tanstack/react-query';
import { ArrowUpRight, FileDiff, Wrench, X } from '@/lib/icons';
import { type KeyboardEvent, type ReactNode, useContext, useId, useState } from 'react';
import { DiffBars, PathName } from '@/components/kit/instrument';
import { Btn, DiffStat, Icon, IconBtn } from '@/components/kit/signal';
import { FileIcon, FileIcons } from '@/components/marks/file-icons';
import { TodoItems, TodoProgress } from '@/components/composer/todo-list';
import { FindingRow, SeverityBars, useFindings, useFixQueueSender } from '@/components/workspace/bugs';
import type { Finding, Severity } from '@/lib/api/findings';
import { isChat } from '@/lib/api/sessions';
import { useChanges } from '@/lib/changes';
import { clearQueuedFixes, toggleQueuedFix } from '@/lib/fix-queue';
import { taskQueries } from '@/lib/task-queries';
import { cn } from '@/lib/utils';
import { focusChange, ShowPanel } from '@/lib/workspace';

/*
 * What the task has in hand sits on the composer, not at the end of each reply or in the header: its unpushed changes,
 * the agent's to-dos, the review's findings that are open, and fixes queued for the next reply. One line of chips, each
 * opening its drawer above it; the composer sits inside, so typing never moves.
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
	children,
}: {
	section: Section;
	open: Section | null;
	controls: string;
	onToggle: (section: Section) => void;
	label: string;
	tone?: 'accent' | 'attention';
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
				'inline-flex h-7 min-w-0 shrink-0 items-center gap-1.5 rounded-control px-2 text-small whitespace-nowrap outline-none transition-colors duration-(--t-fast) focus-visible:shadow-(--focus)',
				on ? 'in-segment-on' : 'text-(--text-2) hover:bg-(--bg-hover) hover:text-(--text)',
				tone === 'accent' && !on && 'text-(--accent-text)',
				tone === 'attention' && !on && 'text-(--warn)',
			)}
		>
			{children}
		</button>
	);
}

function DrawerHead({ title, children }: { title: ReactNode; children?: ReactNode }) {
	return (
		<div className="flex min-h-8 items-center gap-2 px-2.5 pt-1">
			<span className="min-w-0 flex-1 truncate text-small font-medium text-(--text)">{title}</span>
			{children}
		</div>
	);
}

function ChangedFiles({ sessionId }: { sessionId: string }) {
	const showPanel = useContext(ShowPanel);
	const { files } = useChanges(sessionId);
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

export function ComposerDock({ sessionId, busy, idle, asking, children }: { sessionId: string; busy: boolean; idle: boolean; asking: boolean; children: ReactNode }) {
	const showPanel = useContext(ShowPanel);
	const drawerId = useId();
	const session = useQuery(taskQueries.session(sessionId)).data;
	const chat = session ? isChat(session) : true;
	const working = session?.working ?? false;
	const { files } = useChanges(sessionId);
	const todos = useQuery({ ...taskQueries.todos(sessionId), staleTime: Infinity }).data?.list?.todos ?? [];
	const findings = useFindings(sessionId).data?.findings ?? [];
	const fixes = useFixQueueSender(sessionId, idle, asking);
	const [picked, setOpen] = useState<Section | null>(null);

	const changed = chat ? [] : files;
	const added = changed.reduce((sum, file) => sum + file.added, 0);
	const removed = changed.reduce((sum, file) => sum + file.removed, 0);
	const done = todos.filter((todo) => todo.status === 'completed').length;
	const current = todos.find((todo) => todo.status === 'in_progress');
	const bugs = findings.filter((finding) => finding.status === 'open').sort(bySeverity);
	const fixing = working ? bugs.filter((finding) => finding.claimedAt).length : 0;
	const shown: Record<Section, boolean> = { changes: changed.length > 0, todos: todos.length > 0, bugs: bugs.length > 0, queue: fixes.queue.length > 0 };
	const any = Object.values(shown).some(Boolean);
	// A drawer whose contents went (the changes were pushed, the queue sent) closes with them.
	const open = picked && shown[picked] ? picked : null;
	const [openBug, setOpenBug] = useState<string | null>(null);
	if (!any) return <>{children}</>;
	const toggle = (section: Section) => setOpen(open === section ? null : section);
	const escape = (event: KeyboardEvent) => {
		if (event.key === 'Escape' && open) {
			event.stopPropagation();
			setOpen(null);
		}
	};
	return (
		<div role="group" aria-label="What the task has in hand" onKeyDown={escape} className="@container/dock flex flex-col rounded-card bg-(--bg-panel) shadow-[inset_0_0_0_1px_var(--line)]">
			{open ? (
				<div id={drawerId} className="flex max-h-[min(340px,45vh)] flex-col gap-1 overflow-y-auto overscroll-contain px-1.5 pt-1.5 pb-1">
					{open === 'changes' ? (
						<>
							<DrawerHead title={`${changed.length === 1 ? '1 file' : `${changed.length} files`} not pushed yet`}>
								<Btn size="xs" variant="ghost" icon={ArrowUpRight} onClick={() => showPanel('Changes')}>
									Open the diff
								</Btn>
							</DrawerHead>
							<ChangedFiles sessionId={sessionId} />
						</>
					) : open === 'todos' ? (
						<>
							<DrawerHead title="To-dos">
								<span className="in-num text-micro text-(--text-3)">
									{done} of {todos.length} done
								</span>
							</DrawerHead>
							<div className="px-1">
								<TodoItems list={todos} working={busy} />
							</div>
						</>
					) : open === 'bugs' ? (
						<>
							<DrawerHead title={fixing ? `Open findings · Anton is fixing ${fixing}` : 'Open findings'}>
								<Btn size="xs" variant="ghost" icon={ArrowUpRight} onClick={() => showPanel('PR')}>
									All in Bugs
								</Btn>
							</DrawerHead>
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
						</>
					) : (
						<>
							<DrawerHead title={fixes.waiting ? 'Anton asked you something first' : 'Queued for the next reply'}>
								{fixes.waiting ? (
									<Btn size="xs" variant="primary" disabled={!fixes.ready} onClick={fixes.send}>
										Send now
									</Btn>
								) : null}
								<Btn size="xs" variant="ghost" onClick={() => clearQueuedFixes(sessionId)}>
									Clear
								</Btn>
							</DrawerHead>
							<p className="m-0 px-2.5 text-small text-(--text-3)">
								{fixes.waiting ? 'Answer it, or send these now.' : busy || !idle ? 'They go to Anton as one message when this reply ends.' : 'Sending…'}
							</p>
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
						</>
					)}
				</div>
			) : null}
			<div className={cn('flex min-w-0 items-center gap-1 px-1.5 py-1', open && 'border-t border-(--line)')}>
				{/* The chips scroll on a narrow screen; View changes stays in reach. */}
				<div className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto [scrollbar-width:none]">
				{shown.changes ? (
					<Chip section="changes" open={open} controls={drawerId} onToggle={toggle} label={`Changes: ${changed.length} ${changed.length === 1 ? 'file' : 'files'}, ${added} additions, ${removed} deletions`}>
						<Icon icon={FileDiff} size={13} className="text-(--text-3)" />
						<span className="in-num">{changed.length === 1 ? '1 file' : `${changed.length} files`}</span>
						<span className="in-num text-micro">
							<DiffStat added={added} removed={removed} />
						</span>
					</Chip>
				) : null}
				{shown.todos ? (
					<Chip section="todos" open={open} controls={drawerId} onToggle={toggle} label={`To-dos: ${done} of ${todos.length} done${current ? `. Now: ${current.content}` : ''}`}>
						<TodoProgress done={done} total={todos.length} />
						<span className="in-num">
							{done}/{todos.length}
						</span>
						{current ? <span className="hidden max-w-[160px] truncate text-(--text-3) @2xl/dock:inline">{current.content}</span> : null}
					</Chip>
				) : null}
				{shown.bugs ? (
					<Chip section="bugs" open={open} controls={drawerId} onToggle={toggle} label={`Open findings: ${bugs.length}${fixing ? `, Anton is fixing ${fixing}` : ''}`}>
						<SeverityBars severity={bugs[0].severity} decorative />
						<span className="in-num">{bugs.length === 1 ? '1 bug' : `${bugs.length} bugs`}</span>
					</Chip>
				) : null}
				{shown.queue ? (
					<Chip
						section="queue"
						open={open}
						controls={drawerId}
						onToggle={toggle}
						tone={fixes.waiting ? 'attention' : 'accent'}
						label={`Queued fixes: ${fixes.queue.length}${fixes.waiting ? ', waiting for you' : ''}`}
					>
						<Icon icon={Wrench} size={13} />
						<span className="in-num">{fixes.queue.length} queued</span>
					</Chip>
				) : null}
				</div>
				{shown.changes && open !== 'changes' ? (
					<Btn size="xs" variant="ghost" icon={ArrowUpRight} onClick={() => showPanel('Changes')} className="shrink-0 text-(--accent-text) max-sm:hidden">
						<span className="hidden @xl/dock:inline">View changes</span>
						<span className="@xl/dock:hidden">Diff</span>
					</Btn>
				) : null}
			</div>
			<div className="p-1 pt-0">{children}</div>
		</div>
	);
}
