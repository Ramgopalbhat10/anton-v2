import { Link } from '@tanstack/react-router';
import { GitMerge, X } from '@/lib/icons';
import { memo, type ReactNode, useState } from 'react';
import { Glyph } from '@/components/marks/thread-glyph';
import { Icon, IconBtn } from '@/components/kit/signal';
import { useNotifications } from '@/components/shell/notifications';
import type { AppNotification, NotificationKind } from '@/lib/api/notify';
import { type Away, dismissAway, sinceLabel } from '@/lib/away';
import { clock } from '@/lib/format';
import { cn } from '@/lib/utils';

export type RecapGroup = 'merged' | 'finished' | 'asked' | 'failed';

const GROUP_OF: Partial<Record<NotificationKind, RecapGroup>> = {
	merged: 'merged',
	done: 'finished',
	question: 'asked',
	plan: 'asked',
	approval: 'asked',
	failed: 'failed',
	'checks-failed': 'failed',
	'sandbox-failed': 'failed',
};

const GROUPS: Array<{ id: RecapGroup; label: string; mark: ReactNode }> = [
	{ id: 'merged', label: 'Merged', mark: <Icon icon={GitMerge} size={13} className="text-(--merged)" /> },
	{ id: 'finished', label: 'Finished', mark: <Glyph kind="resolved" size={13} /> },
	{ id: 'asked', label: 'Asked you', mark: <Glyph kind="waiting" size={13} /> },
	{ id: 'failed', label: 'Failed', mark: <Glyph kind="failed" size={13} /> },
];

/** What happened while you were away, from the Inbox's rows: one row per moment in a task, so nothing is counted twice. What came after you returned is left to the rest of Home. */
export function recapGroups(notifications: AppNotification[], { since, until }: Away): Record<RecapGroup, AppNotification[]> {
	const groups: Record<RecapGroup, AppNotification[]> = { merged: [], finished: [], asked: [], failed: [] };
	for (const notification of notifications) {
		const group = GROUP_OF[notification.kind];
		if (group && notification.createdAt >= since && notification.createdAt <= until) groups[group].push(notification);
	}
	for (const list of Object.values(groups)) list.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
	return groups;
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** The recap in one sentence: what landed and what asked for you first, a failure after it in a quieter voice. */
export function recapSentence(groups: Record<RecapGroup, AppNotification[]>): { lead: string; aside: string | null } {
	const merged = groups.merged.length;
	const finished = groups.finished.length;
	const asked = groups.asked.length;
	const failed = groups.failed.length;
	const parts = [
		merged ? `${plural(merged, 'pull request', 'pull requests')} merged` : null,
		finished ? `${plural(finished, 'task', 'tasks')} finished` : null,
		asked ? `${plural(asked, 'task', 'tasks')} asked for you` : null,
	].filter((part): part is string => Boolean(part));
	const aside = failed ? `${failed === 1 ? 'One task' : `${failed} tasks`} failed.` : null;
	if (!parts.length) return { lead: aside ?? 'Nothing happened.', aside: null };
	const lead = parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
	return { lead: `${lead[0].toUpperCase()}${lead.slice(1)}.`, aside };
}

/** Home's recap after a gap of `AWAY_MS` or more; it hides itself when nothing happened. */
export const AwayRecap = memo(function AwayRecap({ away }: { away: Away }) {
	const { data } = useNotifications();
	const groups = recapGroups(data?.notifications ?? [], away);
	const first = GROUPS.find((group) => groups[group.id].length)?.id ?? null;
	const [picked, setPicked] = useState<RecapGroup | null>(null);
	const shown = picked && groups[picked].length ? picked : first;
	if (!data || !shown) return null;
	const { lead, aside } = recapSentence(groups);
	return (
		<section aria-labelledby="away-title" className="in-card flex flex-col gap-4 px-5 pt-4 pb-3">
			<div className="flex items-center gap-2">
				<span className="text-small text-(--text-3)">{sinceLabel(away.since)}</span>
				<span className="flex-1" />
				<IconBtn icon={X} size="sm" label="Dismiss the recap" onClick={dismissAway} className="-mr-2" />
			</div>
			<h2 id="away-title" className="m-0 text-h2 leading-[26px] font-semibold tracking-[-0.015em] text-balance text-(--text)">
				{lead} {aside ? <span className="font-medium text-(--text-3)">{aside}</span> : null}
			</h2>
			<div role="group" aria-label="Show what happened" className="grid grid-cols-2 gap-2 sm:grid-cols-4">
				{GROUPS.map((group) => {
					const count = groups[group.id].length;
					const on = group.id === shown;
					return (
						<button
							key={group.id}
							type="button"
							aria-pressed={on}
							disabled={!count}
							onClick={() => setPicked(group.id)}
							className={cn(
								'flex flex-col gap-2 rounded-card px-3 py-2.5 text-left outline-none transition-colors duration-(--t-fast) focus-visible:shadow-(--focus) disabled:opacity-50',
								on ? 'bg-(--bg-active) shadow-[inset_0_0_0_1px_var(--line-strong)]' : 'bg-(--bg-hover) enabled:hover:bg-(--bg-active)',
							)}
						>
							<span className="flex items-center gap-1.5 text-small text-(--text-2)">
								{group.mark}
								{group.label}
							</span>
							<span className="in-num text-h1 leading-[26px] font-semibold tracking-[-0.02em] text-(--text)">{count}</span>
						</button>
					);
				})}
			</div>
			<ul aria-label={GROUPS.find((group) => group.id === shown)?.label} className="m-0 flex list-none flex-col p-0">
				{groups[shown].slice(0, 6).map((notification) => (
					<li key={notification.id} className="border-t border-(--line)">
						<Link
							to={notification.url}
							className="flex h-9 min-w-0 items-center gap-2.5 rounded-control px-1 text-body outline-none transition-colors duration-(--t-fast) hover:bg-(--bg-hover) focus-visible:shadow-(--focus-inset)"
						>
							{GROUPS.find((group) => group.id === shown)?.mark}
							<span className="min-w-0 flex-1 truncate text-(--text)">{notification.title}</span>
							<span className="in-num shrink-0 text-small text-(--text-3)">{clock(notification.createdAt)}</span>
						</Link>
					</li>
				))}
			</ul>
		</section>
	);
});
