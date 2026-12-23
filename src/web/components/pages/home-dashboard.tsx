import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ArrowRight } from '@/lib/icons';
import { lazy, memo, type ReactNode, Suspense, useEffect, useMemo } from 'react';
import { Recap } from '@/components/home/recap';
import { TopSkills } from '@/components/home/top-skills';
import { Heading, MORE, TaskLink, Where } from '@/components/home/parts';
import { YourTurnDeck } from '@/components/home/your-turn-deck';
import { ErrorBoundary } from '@/components/kit/error-boundary';
import { PrStatus } from '@/components/marks/pr-status';
import { Icon } from '@/components/kit/signal';
import { StatusDot } from '@/components/kit/instrument';
import { TaskStatusIcon } from '@/components/marks/task-status';
import { api, SAFETY_NET_MS } from '@/lib/api';
import type { Session } from '@/lib/api/sessions';
import { dollars, when } from '@/lib/format';
import { activeAt } from '@/lib/task-view';
import { stateOf } from '@/lib/spaces';

const SHOWN = 5;

/** Charts far down the page, kept out of the first download and asked for beside the task list they draw. */
const loadInsights = () => import('@/components/home/activity-outcomes');
const Insights = lazy(() => loadInsights().then((module) => ({ default: module.Insights })));

/** Whether a task waits on you: it asks something, has a plan to approve, or failed; the same state its mark shows, so a done thread never lands here. */
export const needsYou = (session: Session) => stateOf(session) === 'waiting';
export const isRunning = (session: Session) => session.working || session.status === 'starting';

function CardRow({ session, note, children }: { session: Session; note?: string | null; children?: ReactNode }) {
	return (
		<TaskLink
			session={session}
			className="group/row flex h-11 min-w-0 items-center gap-2.5 px-3 outline-none not-first:border-t not-first:border-(--line) transition-colors duration-(--t-fast) hover:bg-(--bg-hover) focus-visible:shadow-(--focus-inset)"
		>
			<TaskStatusIcon session={session} size={14} />
			<span className="flex min-w-0 flex-1 flex-col">
				<span className="truncate text-body leading-[18px] font-medium text-(--text)">{session.title}</span>
				<span className="flex min-w-0 items-center gap-1.5 text-small leading-4 text-(--text-3)">{note ? <span className="truncate">{note}</span> : <Where session={session} />}</span>
			</span>
			<PrStatus thread={session} />
			{children}
		</TaskLink>
	);
}

const Running = memo(function Running({ sessions }: { sessions: Session[] }) {
	const shown = sessions.slice(0, SHOWN);
	return (
		<section aria-label="Running">
			<Heading title="Running" aside={<StatusDot tone="accent" pulse />}>
				{sessions.length > shown.length ? (
					<Link to="/tasks" className={MORE}>
						{sessions.length - shown.length} more <Icon icon={ArrowRight} size={12} />
					</Link>
				) : null}
			</Heading>
			<div className="in-card flex flex-col overflow-hidden">
				{shown.map((session) => (
					<CardRow key={session.id} session={session} note={session.lastReply}>
						<span className="in-num shrink-0 text-small text-(--text-3)">
							{session.usage.cost > 0 ? `${dollars(session.usage.cost)} · ` : ''}
							{when(session.lastInputAt ?? session.createdAt)}
						</span>
					</CardRow>
				))}
			</div>
		</section>
	);
});

function FirstRun() {
	const steps = [
		['Describe the outcome', 'Use plain language; attach files or images when they help.'],
		['Watch Anton work', 'Follow the plan, terminal, files, and preview while it runs.'],
		['Review the result', 'Check the diff, ask for changes, or open a pull request.'],
	] as const;
	return (
		<section aria-label="How Anton works" className="in-card flex flex-col gap-4 px-4 py-4">
			<div className="flex flex-col gap-1">
				<h2 className="m-0 text-body-lg font-semibold text-(--text)">Start with one outcome</h2>
				<p className="m-0 max-w-[56ch] text-small leading-5 text-(--text-2)">Anton works in an isolated branch and sandbox, keeps you in control of consequential actions, and returns work you can inspect before it lands.</p>
			</div>
			<ol className="m-0 grid list-none grid-cols-1 gap-2 p-0 sm:grid-cols-3">
				{steps.map(([title, body], index) => (
					<li key={title} className="flex min-w-0 gap-2.5 rounded-inner bg-(--bg-active) px-3 py-2.5">
						<span aria-hidden className="in-num flex size-5 shrink-0 items-center justify-center rounded-full bg-(--accent-soft) text-nano font-semibold text-(--accent-text)">{index + 1}</span>
						<span className="flex min-w-0 flex-col gap-0.5">
							<span className="text-small font-medium text-(--text)">{title}</span>
							<span className="text-small leading-4 text-(--text-3)">{body}</span>
						</span>
					</li>
				))}
			</ol>
		</section>
	);
}

export function homeSummary(sessions: Session[]): string {
	const waiting = sessions.filter(needsYou).length;
	const running = sessions.filter(isRunning).length;
	const count = (n: number, verb: string) => `${n} ${n === 1 ? 'task is' : 'tasks are'} ${verb}`;
	if (waiting && running) return `${count(waiting, 'waiting on you')} and ${running} ${running === 1 ? 'is' : 'are'} running.`;
	if (waiting) return `${count(waiting, 'waiting on you')}.`;
	if (running) return `${count(running, 'running')}. Nothing is waiting on you.`;
	return 'Nothing is waiting on you.';
}

export function HomeDashboard({ templates }: { templates?: ReactNode }) {
	const sessions = useQuery({ queryKey: ['sessions'], queryFn: api.sessions, refetchInterval: SAFETY_NET_MS });
	const { needs, running, all } = useMemo(() => {
		const all = sessions.data?.sessions ?? [];
		const byActive = [...all].sort((a, b) => {
			const ta = activeAt(a);
			const tb = activeAt(b);
			return ta < tb ? 1 : ta > tb ? -1 : 0;
		});
		const needs = byActive.filter(needsYou);
		const running = byActive.filter((session) => isRunning(session) && !needsYou(session));
		return { needs, running, all };
	}, [sessions.data]);
	useEffect(() => void loadInsights().catch(() => undefined), []);
	if (!sessions.data) return null;
	return (
		<div className="flex flex-col gap-7">
			{all.length === 0 ? <FirstRun /> : null}
			{needs.length ? <YourTurnDeck sessions={needs} /> : null}
			{templates}
			{all.length ? <Recap /> : null}
			{running.length ? <Running sessions={running} /> : null}
			{all.length ? (
				// Both at once, so the charts never push the skills down.
				<Suspense fallback={null}>
					<ErrorBoundary label="Your activity">
						<Insights sessions={all} />
					</ErrorBoundary>
					<TopSkills />
				</Suspense>
			) : null}
		</div>
	);
}
