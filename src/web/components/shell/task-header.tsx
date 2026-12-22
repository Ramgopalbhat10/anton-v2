import { useQuery } from '@tanstack/react-query';
import { PrStatus } from '@/components/marks/pr-status';
import { TitleInput } from '@/components/shell/task-actions';
import { api } from '@/lib/api';
import type { Session } from '@/lib/api/sessions';

// Only the task page draws these; apart from `task-actions`, which the sidebar loads with Home.

export function PullRequestChip({ session }: { session: Session }) {
	const pull = useQuery({ queryKey: ['pull-request', session.id, session.prUrl], queryFn: () => api.pullRequest(session.id), enabled: Boolean(session.prUrl), staleTime: 60_000 });
	const state = pull.data?.state;
	const snapshot = session.pullRequest;
	const pullRequest = state ? { ...(snapshot ?? { checks: null, runs: [] }), state } : snapshot;
	return <PrStatus thread={{ prUrl: session.prUrl, pullRequest }} link showConflicts={false} showFailing={false} />;
}

export function TaskTitle({ session, editing, onEditingChange }: { session?: Session; editing: boolean; onEditingChange: (next: boolean) => void }) {
	if (editing && session) return <TitleInput session={session} onDone={() => onEditingChange(false)} className="min-w-[100px] flex-auto font-medium" />;
	return (
		<button
			type="button"
			onClick={() => session && onEditingChange(true)}
			title="Rename task"
			className="min-w-[60px] flex-initial truncate rounded-inner text-left text-body font-medium text-(--text) outline-none focus-visible:shadow-(--focus)"
		>
			{session?.title ?? 'Task'}
		</button>
	);
}
