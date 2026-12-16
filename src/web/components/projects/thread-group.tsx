import { Link } from '@tanstack/react-router';
import { useThreadOrigin } from './workspace-views';
import { memo, useEffect, useState } from 'react';
import { PrStatus, prTone } from '@/components/marks/pr-status';
import { ROW, SidebarHeading } from './project-sidebar';
import { Disclosure } from '@/components/kit/disclosure';
import { TaskPeek } from '@/components/shell/task-peek';
import { ThreadStateIcon } from './thread-state-icon';
import { repoShort, type Session } from '@/lib/api/sessions';
import type { ThreadState } from '@/lib/api/spaces';
import { when } from '@/lib/format';
import { STATE_LOOK, threadActiveAt } from '@/lib/spaces';
import { taskNote } from '@/lib/task-view';
import { cn } from '@/lib/utils';

const ThreadRow = memo(function ThreadRow({ thread, active, repos, compact, onNavigate }: { thread: Session; active: boolean; repos: number; compact: boolean; onNavigate?: () => void }) {
	const state = thread.threadState ?? 'idle';
	const projectOrigin = useThreadOrigin();
	const note = taskNote(thread);
	return (
		<TaskPeek session={thread} disabled={false}>
			<Link
				to="/projects/$spaceId/threads/$threadId"
				params={{ spaceId: thread.spaceId ?? '', threadId: thread.id }}
				state={{ projectOrigin }}
				onClick={onNavigate}
				aria-current={active ? 'page' : undefined}
				className={cn(ROW, 'cv-row', compact ? 'h-7' : 'h-10', active && 'text-(--text)', state === 'working' && 'text-(--text)')}
			>
				{active ? <span aria-hidden className="absolute inset-0 rounded-control bg-(--bg-active)" /> : null}
				<span className={cn('relative inline-flex shrink-0', !compact && 'self-start pt-1')}>
					<ThreadStateIcon thread={thread} size={14} />
				</span>
				<span className="relative flex min-w-0 flex-1 flex-col gap-px">
					<span className="truncate text-body">{thread.title}</span>
					{compact ? null : (
						<span className={cn('flex min-w-0 items-center gap-1.5 text-micro', state === 'waiting' ? 'text-(--warn)' : 'text-(--text-3)')}>
							<PrStatus thread={thread} />
							<span className="min-w-0 truncate">
								{state === 'waiting' && thread.asking ? thread.asking : state === 'waiting' && thread.stoppedAt ? 'Stopped' : [repos > 1 && repoShort(thread), when(threadActiveAt(thread))].filter(Boolean).join(' · ')}
							</span>
						</span>
					)}
				</span>
				{/* Compact rows have no line for what waits on you, so a dot says it. */}
				{compact && note?.attention ? (
					<span
						role="img"
						aria-label={note.text}
						className={cn(
							'relative size-1.5 shrink-0 rounded-full',
							note.tone === 'conflict' || (note.pullRequest && note.tone === 'danger')
								? undefined
								: note.tone === 'danger'
									? 'bg-(--bad)'
									: 'bg-(--warn)',
						)}
						style={
							note.tone === 'conflict'
								? { background: prTone('conflicts') }
								: note.pullRequest && note.tone === 'danger'
									? { background: prTone('failing') }
									: undefined
						}
					/>
				) : null}
			</Link>
		</TaskPeek>
	);
});

export function ThreadGroup({ state, threads, activeId, repos, compact, onNavigate }: { state: ThreadState; threads: Session[]; activeId?: string; repos: number; compact: boolean; onNavigate?: () => void }) {
	const [open, setOpen] = useState(state !== 'resolved' || threads.some((thread) => thread.id === activeId));
	const active = threads.some((thread) => thread.id === activeId);
	useEffect(() => { if (active) setOpen(true); }, [active, activeId]);
	const look = STATE_LOOK[state];
	return (
		<section aria-label={look.label} className="flex flex-col">
			<SidebarHeading
				label={look.label}
				count={threads.length}
				open={open}
				onToggle={() => setOpen((current) => !current)}
			/>
			<Disclosure open={open}>
				<div className="flex flex-col gap-px">
					{threads.map((thread) => (
						<ThreadRow key={thread.id} thread={thread} active={thread.id === activeId} repos={repos} compact={compact} onNavigate={onNavigate} />
					))}
				</div>
			</Disclosure>
		</section>
	);
}
