import { Link } from '@tanstack/react-router';
import { memo } from 'react';
import { Github, MessageSquare } from '@/lib/icons';
import { Icon } from '@/components/kit/signal';
import { TaskStatusIcon } from '@/components/marks/task-status';
import { PrStatus } from '@/components/marks/pr-status';
import { ModelLogo } from '@/components/marks/model-marks';
import { isChat, repoShort, type Session } from '@/lib/api/sessions';
import { dollars, shortDollars, when } from '@/lib/format';
import { cn } from '@/lib/utils';

/** The right-hand facts are fixed-width and tabular so the columns line up; `active` is the list's keyboard cursor, not a task state. */
export const TaskRow = memo(function TaskRow({ session, modelName, active = false }: { session: Session; modelName: (model: string) => string; active?: boolean }) {
	const chat = isChat(session);
	return (
		<Link
			to="/agents/$sessionId"
			params={{ sessionId: session.id }}
			search={{ app: 'code' }}
			data-active={active || undefined}
			title={session.status === 'error' ? (session.errorMessage ?? undefined) : undefined}
			className={cn(
				'group/row flex h-9 min-w-0 items-center gap-2.5 pr-4 pl-5 outline-none transition-colors duration-(--t-fast)',
				active ? 'bg-(--bg-active)' : 'hover:bg-(--bg-hover) focus-visible:shadow-(--focus-inset)',
			)}
		>
			<TaskStatusIcon session={session} size={14} />
			<span className="min-w-0 flex-1 truncate text-body text-(--text)">{session.title}</span>
			<PrStatus thread={session} />
			<span className="hidden w-[104px] shrink-0 items-center gap-1.5 text-small text-(--text-3) md:inline-flex">
				{repoShort(session) ? (
					<>
						<Icon icon={chat ? MessageSquare : Github} size={12} className="shrink-0 text-(--text-4)" />
						<span className="truncate">{repoShort(session)}</span>
					</>
				) : null}
			</span>
			<span className="hidden w-[120px] shrink-0 items-center gap-1.5 text-small text-(--text-3) lg:inline-flex">
				{session.model ? (
					<>
						<ModelLogo model={session.model} size={14} />
						<span className="truncate" title={session.model}>
							{modelName(session.model)}
						</span>
					</>
				) : null}
			</span>
			<span className="in-num hidden min-w-[64px] shrink-0 text-right text-small whitespace-nowrap text-(--text-3) sm:inline" title={session.usage.cost ? dollars(session.usage.cost) : undefined}>
				{session.usage.cost ? shortDollars(session.usage.cost) : null}
			</span>
			<span className="in-num w-11 shrink-0 text-right text-small text-(--text-3)" title={new Date(session.createdAt).toLocaleString()}>
				{when(session.createdAt)}
			</span>
		</Link>
	);
});
