import { type KeyboardEvent, memo, type ReactNode, useMemo, useState } from 'react';
import { dayKey, shortDay } from '@/components/kit/charts';
import type { Session } from '@/lib/api/sessions';
import { stateOf } from '@/lib/spaces';
import { cn } from '@/lib/utils';

const WEEKS = 16;
const DAY = 86_400_000;
const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

export type ActivityDay = { key: string; count: number; future: boolean };
export type ActivityView = { days: ActivityDay[]; total: number; thisWeek: number; lastWeek: number; busiest: string | null; longest: number; months: Array<{ week: number; label: string }> };

const atNoon = (date: Date) => {
	const day = new Date(date);
	day.setHours(12, 0, 0, 0);
	return day;
};

/** Tasks started on each day of the last `weeks` weeks, a column a week from Monday, with the facts the card states beside it. */
export function activityView(createdAt: string[], now = new Date(), weeks = WEEKS): ActivityView {
	const today = atNoon(now);
	const monday = new Date(today);
	monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7) - (weeks - 1) * 7);
	const counts = new Map<string, number>();
	for (const iso of createdAt) {
		const key = dayKey(new Date(iso));
		counts.set(key, (counts.get(key) ?? 0) + 1);
	}
	const days: ActivityDay[] = [];
	const months: ActivityView['months'] = [];
	const byWeekday = Array.from({ length: 7 }, () => 0);
	let run = 0;
	let longest = 0;
	for (let index = 0; index < weeks * 7; index += 1) {
		const day = new Date(monday);
		day.setDate(monday.getDate() + index);
		const future = day.getTime() > today.getTime();
		const count = future ? 0 : (counts.get(dayKey(day)) ?? 0);
		days.push({ key: dayKey(day), count, future });
		if (day.getDate() === 1 || index === 0) months.push({ week: Math.floor(index / 7), label: day.toLocaleDateString('en-US', { month: 'short' }) });
		if (future) continue;
		byWeekday[index % 7] += count;
		run = count ? run + 1 : 0;
		longest = Math.max(longest, run);
	}
	const week = (back: number) => days.slice((weeks - 1 - back) * 7, (weeks - back) * 7).reduce((sum, day) => sum + day.count, 0);
	const total = days.reduce((sum, day) => sum + day.count, 0);
	const top = Math.max(...byWeekday);
	// A month that starts in the first week's column would sit on the window's own label.
	const spaced = months.filter((month, index) => index === 0 || month.week - months[index - 1].week >= 3);
	return { days, total, thisWeek: week(0), lastWeek: week(1), busiest: top > 0 ? WEEKDAYS[byWeekday.indexOf(top)] : null, longest, months: spaced };
}

/** Five steps of the accent: none, then quarters of the busiest day. */
export const level = (count: number, peak: number) => (count <= 0 || peak <= 0 ? 0 : Math.min(4, Math.max(1, Math.ceil((count / peak) * 4))));
const FILL = ['var(--bg-active)', 'color-mix(in srgb, var(--accent) 30%, transparent)', 'color-mix(in srgb, var(--accent) 52%, transparent)', 'color-mix(in srgb, var(--accent) 76%, transparent)', 'var(--accent)'];

const tasksWord = (count: number) => `${count === 0 ? 'No' : count} ${count === 1 ? 'task' : 'tasks'}`;

function Fact({ label, children }: { label: string; children: ReactNode }) {
	return (
		<div className="flex flex-col">
			<span className="text-micro text-(--text-3)">{label}</span>
			<span className="text-body font-medium text-(--text)">{children}</span>
		</div>
	);
}

const Activity = memo(function Activity({ sessions }: { sessions: Session[] }) {
	const view = useMemo(() => activityView(sessions.map((session) => session.createdAt)), [sessions]);
	const [active, setActive] = useState<number | null>(null);
	const peak = Math.max(0, ...view.days.map((day) => day.count));
	const last = view.days.filter((day) => !day.future).length - 1;
	const current = active === null ? null : view.days[active];
	const shown = current ?? view.days[last];
	const delta = view.thisWeek - view.lastWeek;
	function onKeyDown(event: KeyboardEvent) {
		const step = { ArrowRight: 7, ArrowLeft: -7, ArrowDown: 1, ArrowUp: -1 }[event.key];
		if (event.key === 'Escape') setActive(null);
		if (!step) return;
		event.preventDefault();
		setActive((index) => Math.min(last, Math.max(0, index === null ? last : index + step)));
	}
	return (
		<section aria-label="Activity" className="in-card @container/activity flex min-w-0 flex-col gap-3 px-4 py-3.5">
			<div className="flex items-center gap-2">
				<h2 className="m-0 text-body-lg font-semibold text-(--text)">Activity</h2>
				<span className="in-num text-small text-(--text-3)">
					{tasksWord(view.total)} in {WEEKS} weeks
				</span>
			</div>
			<div className="flex min-w-0 flex-col gap-3 @min-[23rem]/activity:flex-row @min-[23rem]/activity:gap-5">
				<div className="flex shrink-0 gap-2">
					<div aria-hidden className="grid grid-rows-7 gap-[3px] pt-px text-nano leading-3 text-(--text-4)">
						{WEEKDAYS.map((day, index) => (
							<span key={day} className="h-3">
								{index % 2 === 0 && index < 6 ? day.slice(0, 3) : ''}
							</span>
						))}
					</div>
					<div className="flex flex-col gap-1.5">
						<div
							role="figure"
							aria-label={`Tasks started each day over the last ${WEEKS} weeks. Use the arrow keys to read a day.`}
							tabIndex={0}
							onKeyDown={onKeyDown}
							onBlur={() => setActive(null)}
							onPointerLeave={() => setActive(null)}
							className="grid grid-flow-col grid-rows-7 gap-[3px] rounded-inner outline-none focus-visible:shadow-(--focus)"
						>
							{view.days.map((day, index) => (
								<span
									key={day.key}
									title={day.future ? undefined : `${tasksWord(day.count)} · ${shortDay(day.key)}`}
									onPointerEnter={() => (day.future ? undefined : setActive(index))}
									className={cn('size-3 rounded-mark transition-transform duration-(--t-fast)', active === index && 'scale-125 shadow-[0_0_0_2px_var(--bg-surface),0_0_0_3px_var(--line-focus)]')}
									style={{ background: day.future ? 'transparent' : FILL[level(day.count, peak)] }}
								/>
							))}
						</div>
						<div aria-hidden className="relative h-3 text-nano leading-3 text-(--text-4)">
							{view.months.map((month) => (
								<span key={`${month.week}-${month.label}`} className="absolute whitespace-nowrap" style={{ left: month.week * 15 }}>
									{month.label}
								</span>
							))}
						</div>
						{/* The day under the pointer or the arrow keys, on screen; today until one is picked. The live region below says it aloud. */}
						<span aria-hidden className={cn('in-num h-4 text-small leading-4', current ? 'text-(--text)' : 'text-(--text-3)')}>
							{shown ? `${shortDay(shown.key)}: ${tasksWord(shown.count)}` : ''}
						</span>
					</div>
				</div>
				<div className="flex min-w-0 flex-1 flex-col gap-2.5">
					<div className="flex flex-col">
						<span className="text-micro text-(--text-3)">This week</span>
						<span className="in-num text-h2 leading-6 font-semibold tracking-[-0.02em] text-(--text)">{view.thisWeek}</span>
						{delta ? (
							<span className="in-num text-small text-(--text-3)">
								{delta > 0 ? '+' : '−'}
								{Math.abs(delta)} on last week
							</span>
						) : null}
					</div>
					{view.busiest ? <Fact label="Busiest day">{view.busiest}</Fact> : null}
					<Fact label="Longest run">{view.longest ? `${view.longest} ${view.longest === 1 ? 'day' : 'days in a row'}` : 'Not started yet'}</Fact>
				</div>
			</div>
			<div aria-live="polite" className="sr-only">
				{current ? `${shortDay(current.key)}: ${tasksWord(current.count)}` : ''}
			</div>
		</section>
	);
});

export type OutcomeKey = 'merged' | 'open' | 'finished' | 'running' | 'waiting' | 'failed' | 'idle';

export const OUTCOMES: Array<{ key: OutcomeKey; label: string; color: string }> = [
	{ key: 'merged', label: 'Merged', color: 'var(--merged)' },
	{ key: 'open', label: 'PR open', color: 'var(--ok)' },
	{ key: 'finished', label: 'Finished', color: 'var(--data-4)' },
	{ key: 'running', label: 'Running', color: 'var(--accent)' },
	{ key: 'waiting', label: 'Waiting', color: 'var(--warn)' },
	{ key: 'failed', label: 'Failed', color: 'var(--bad)' },
	{ key: 'idle', label: 'Idle', color: 'var(--line-strong)' },
];

/**
 * Where a task ended up: a failure or a wait first, as its mark shows them, then where its pull request is. Finished is
 * a resolved task only; one queued for a slot or idle and not resolved is not done, and counts as idle.
 */
export function outcomeOf(session: Session): OutcomeKey {
	if (session.status === 'error') return 'failed';
	const state = stateOf(session);
	if (state === 'waiting') return 'waiting';
	if (state === 'working' || session.working || session.status === 'starting') return 'running';
	if (session.pullRequest?.state === 'merged') return 'merged';
	if (state === 'resolved' || session.resolvedAt) return 'finished';
	if (session.pullRequest?.state === 'open' || session.pullRequest?.state === 'draft') return 'open';
	return 'idle';
}

export function outcomeCounts(sessions: Session[], now = Date.now(), days = 30): Record<OutcomeKey, number> {
	const counts: Record<OutcomeKey, number> = { merged: 0, open: 0, finished: 0, running: 0, waiting: 0, failed: 0, idle: 0 };
	for (const session of sessions) if (now - new Date(session.createdAt).getTime() < days * DAY) counts[outcomeOf(session)] += 1;
	return counts;
}

const RADIUS = 52;
const STROKE = 14;

const Outcomes = memo(function Outcomes({ sessions }: { sessions: Session[] }) {
	const counts = useMemo(() => outcomeCounts(sessions), [sessions]);
	const [hot, setHot] = useState<OutcomeKey | null>(null);
	const total = OUTCOMES.reduce((sum, outcome) => sum + counts[outcome.key], 0);
	const shown = OUTCOMES.filter((outcome) => counts[outcome.key] > 0);
	const share = (count: number) => (total ? Math.round((count / total) * 100) : 0);
	let along = 0;
	const label = shown.map((outcome) => `${counts[outcome.key]} ${outcome.label.toLowerCase()}`).join(', ');
	return (
		<section aria-label="Outcomes" className="in-card flex min-w-0 flex-col gap-3 px-4 py-3.5">
			<div className="flex items-center gap-2">
				<h2 className="m-0 text-body-lg font-semibold text-(--text)">Outcomes</h2>
				<span className="flex-1" />
				<span className="text-small text-(--text-3)">30 days</span>
			</div>
			<div className="flex min-w-0 items-center gap-4">
				<div role="img" aria-label={total ? `${total} ${total === 1 ? 'task' : 'tasks'} in 30 days: ${label}` : 'No tasks in 30 days'} className="relative size-[120px] shrink-0">
					<svg viewBox="0 0 136 136" width={120} height={120} aria-hidden className="block">
						<circle cx={68} cy={68} r={RADIUS} fill="none" stroke="var(--bg-active)" strokeWidth={STROKE} />
						{shown.map((outcome) => {
							const length = (counts[outcome.key] / total) * 100;
							const gap = shown.length > 1 ? 0.9 : 0;
							const start = along;
							along += length;
							return (
								<circle
									key={outcome.key}
									cx={68}
									cy={68}
									r={RADIUS}
									fill="none"
									stroke={outcome.color}
									strokeWidth={hot === outcome.key ? STROKE + 4 : STROKE}
									pathLength={100}
									strokeDasharray={`${Math.max(0.1, length - gap)} ${100 - length + gap}`}
									strokeDashoffset={-start}
									transform="rotate(-90 68 68)"
									opacity={hot && hot !== outcome.key ? 0.25 : 1}
									onPointerEnter={() => setHot(outcome.key)}
									onPointerLeave={() => setHot(null)}
									style={{ transition: 'opacity 160ms var(--ease), stroke-width 200ms var(--ease)' }}
								/>
							);
						})}
					</svg>
					<div aria-hidden className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
						<span className="in-num text-h1 leading-7 font-semibold tracking-[-0.02em] text-(--text)">{hot ? counts[hot] : total}</span>
						<span className="max-w-[72px] truncate text-micro text-(--text-3)">{hot ? OUTCOMES.find((outcome) => outcome.key === hot)?.label.toLowerCase() : total === 1 ? 'task' : 'tasks'}</span>
					</div>
				</div>
				<ul className="m-0 flex min-w-0 flex-1 list-none flex-col gap-0.5 p-0 text-small">
					{OUTCOMES.map((outcome) => (
						<li
							key={outcome.key}
							onPointerEnter={() => (counts[outcome.key] ? setHot(outcome.key) : undefined)}
							onPointerLeave={() => setHot(null)}
							className={cn(
								'grid h-6 grid-cols-[8px_minmax(0,1fr)_auto_32px] items-center gap-2 rounded-inner px-1.5 whitespace-nowrap transition-[background-color,opacity] duration-(--t-fast)',
								hot === outcome.key && 'bg-(--bg-hover)',
								hot && hot !== outcome.key && 'opacity-50',
								!counts[outcome.key] && 'text-(--text-4)',
							)}
						>
							<span aria-hidden className="size-2 rounded-mark" style={{ background: outcome.color }} />
							<span className="truncate text-(--text-2)">{outcome.label}</span>
							<span className="in-num text-(--text)">{counts[outcome.key]}</span>
							<span className="in-num text-right text-(--text-4)">{share(counts[outcome.key])}%</span>
						</li>
					))}
				</ul>
			</div>
		</section>
	);
});

/** Activity and Outcomes side by side once the column has room, stacked below it. */
export const Insights = memo(function Insights({ sessions }: { sessions: Session[] }) {
	return (
		<div className="@container">
			<div className="grid grid-cols-1 gap-3 @2xl:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
				<Activity sessions={sessions} />
				<Outcomes sessions={sessions} />
			</div>
		</div>
	);
});
