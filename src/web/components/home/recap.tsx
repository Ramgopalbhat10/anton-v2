import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { GitMerge } from '@/lib/icons';
import { memo, type ReactNode, useState } from 'react';
import { Glyph } from '@/components/marks/thread-glyph';
import { Heading } from '@/components/home/parts';
import { Segmented, SegmentedItem } from '@/components/kit/instrument';
import { Icon } from '@/components/kit/signal';
import { api } from '@/lib/api';
import type { NotificationKind } from '@/lib/api/notify';
import { clock, when } from '@/lib/format';
import { cn } from '@/lib/utils';

export type RecapGroup = 'merged' | 'finished' | 'asked' | 'failed';
export type RecapPeriod = 'today' | 'week' | 'month';
export type Stretch = { since: string; until: string };

const PERIODS: Array<{ id: RecapPeriod; label: string; words: string }> = [
	{ id: 'today', label: 'Today', words: 'today' },
	{ id: 'week', label: 'This week', words: 'this week' },
	{ id: 'month', label: 'This month', words: 'this month' },
];

/** Where a period starts, in local time: midnight, Monday's midnight, or the first of the month. */
export function periodStart(period: RecapPeriod, now = new Date()): string {
	const start = new Date(now.getFullYear(), now.getMonth(), period === 'month' ? 1 : now.getDate());
	if (period === 'week') start.setDate(start.getDate() - ((start.getDay() + 6) % 7));
	return start.toISOString();
}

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

type RecapItem = { id: string; kind: NotificationKind; sessionId: string | null; createdAt: string };

/** What happened in a stretch: the list rows and counts are distinct tasks, each counted once in a group by its latest event there. */
export function recapGroups<T extends RecapItem>(events: T[], { since, until }: Stretch): Record<RecapGroup, T[]> {
	const groups: Record<RecapGroup, T[]> = { merged: [], finished: [], asked: [], failed: [] };
	for (const event of events) {
		const group = GROUP_OF[event.kind];
		if (group && event.createdAt >= since && event.createdAt <= until) groups[group].push(event);
	}
	for (const id of Object.keys(groups) as RecapGroup[]) {
		const sorted = groups[id].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
		const seen = new Set<string>();
		groups[id] = sorted.filter((event) => {
			const key = event.sessionId === null ? `event:${event.id}` : `session:${event.sessionId}`;
			if (seen.has(key)) return false;
			seen.add(key);
			return true;
		});
	}
	return groups;
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** The recap in one sentence: what landed and what asked for you first, a failure after it in a quieter voice. */
export function recapSentence(groups: Record<RecapGroup, RecapItem[]>, empty = 'Nothing happened.'): { lead: string; aside: string | null } {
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
	if (!parts.length) return { lead: aside ?? empty, aside: null };
	const lead = parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
	return { lead: `${lead[0].toUpperCase()}${lead.slice(1)}.`, aside };
}

/** Home's recap of your work today, this week or this month. */
export const Recap = memo(function Recap() {
	const [period, setPeriod] = useState<RecapPeriod>('today');
	const [picked, setPicked] = useState<RecapGroup | null>(null);
	const since = periodStart(period);
	const { data } = useQuery({ queryKey: ['recap', since], queryFn: () => api.recap(since), placeholderData: keepPreviousData });
	const words = PERIODS.find((entry) => entry.id === period)?.words ?? '';
	const groups = recapGroups(data?.events ?? [], { since, until: new Date().toISOString() });
	const first = GROUPS.find((group) => groups[group.id].length)?.id ?? null;
	const shown = picked && groups[picked].length ? picked : first;
	const { lead, aside } = recapSentence(groups, `Nothing finished, merged or failed ${words}.`);
	return (
		<section aria-labelledby="recap-title">
			<Heading title="Recap" id="recap-title">
				<Segmented role="radiogroup" label="Recap period">
					{PERIODS.map((entry) => (
						<SegmentedItem key={entry.id} role="radio" size="sm" on={period === entry.id} onClick={() => setPeriod(entry.id)}>
							{entry.label}
						</SegmentedItem>
					))}
				</Segmented>
			</Heading>
			<div className="in-card flex flex-col gap-3.5 px-4 pt-3.5 pb-2.5">
				<p aria-live="polite" className="m-0 text-body-lg leading-6 font-medium text-balance text-(--text)">
					{data ? lead : ' '} {data && aside ? <span className="text-(--text-3)">{aside}</span> : null}
				</p>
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
									'flex flex-col gap-1.5 rounded-card px-3 py-2 text-left outline-none transition-colors duration-(--t-fast) focus-visible:shadow-(--focus) disabled:opacity-50',
									on ? 'bg-(--bg-active) shadow-[inset_0_0_0_1px_var(--line-strong)]' : 'bg-(--bg-hover) enabled:hover:bg-(--bg-active)',
								)}
							>
								<span className="flex items-center gap-1.5 text-small text-(--text-2)">
									{group.mark}
									{group.label}
								</span>
								<span className="in-num text-h2 leading-6 font-semibold tracking-[-0.02em] text-(--text)">{count}</span>
							</button>
						);
					})}
				</div>
				{shown ? (
					<ul aria-label={GROUPS.find((group) => group.id === shown)?.label} className="m-0 flex list-none flex-col p-0">
						{groups[shown].slice(0, 6).map((notification) => (
							<li key={notification.id} className="border-t border-(--line)">
								<Link
									to={notification.url}
									className="flex h-9 min-w-0 items-center gap-2.5 rounded-control px-1 text-body outline-none transition-colors duration-(--t-fast) hover:bg-(--bg-hover) focus-visible:shadow-(--focus-inset)"
								>
									{GROUPS.find((group) => group.id === shown)?.mark}
									<span className="min-w-0 flex-1 truncate text-(--text)">{notification.title}</span>
									<span className="in-num shrink-0 text-small text-(--text-3)">{period === 'today' ? clock(notification.createdAt) : when(notification.createdAt)}</span>
								</Link>
							</li>
						))}
					</ul>
				) : null}
			</div>
		</section>
	);
});
