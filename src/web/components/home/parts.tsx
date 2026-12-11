import { Link } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import type { Session } from '@/lib/api/sessions';
import { useSpaceName } from '@/lib/spaces';
import { repoName } from '@/lib/task-view';

export function TaskLink({ session, children, className, 'aria-label': label }: { session: Session; children: ReactNode; className?: string; 'aria-label'?: string }) {
	return session.spaceId ? (
		<Link to="/projects/$spaceId/threads/$threadId" params={{ spaceId: session.spaceId, threadId: session.id }} className={className} aria-label={label}>
			{children}
		</Link>
	) : (
		<Link to="/agents/$sessionId" params={{ sessionId: session.id }} search={{ app: 'code' }} className={className} aria-label={label}>
			{children}
		</Link>
	);
}

export function Heading({ title, id, aside, children }: { title: string; id?: string; aside?: ReactNode; children?: ReactNode }) {
	return (
		<div className="mb-2 flex h-5 items-center gap-2">
			<h2 id={id} className="m-0 text-body-lg leading-5 font-semibold text-(--text)">{title}</h2>
			{aside}
			<span className="flex-1" />
			{children}
		</div>
	);
}

export const MORE = 'inline-flex items-center gap-1 rounded-inner text-small text-(--text-3) outline-none hover:text-(--text) focus-visible:shadow-(--focus)';

export function Where({ session }: { session: Session }) {
	const spaceName = useSpaceName(session.spaceId);
	return (
		<>
			<span className="shrink-0">{spaceName ?? (session.repo ? repoName(session.repo) : 'Chat')}</span>
			{session.repo && session.workspace && session.branch ? (
				<>
					<span className="text-(--text-4)">·</span>
					<span className="min-w-0 truncate font-mono text-micro">{session.branch}</span>
				</>
			) : null}
		</>
	);
}
