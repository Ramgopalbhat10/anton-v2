import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Activity, ArrowUpRight, Box, ChevronRight, Folder, HardDrive } from '@/lib/icons';
import type { ReactNode } from 'react';
import { ArcDial, DotMatrix, lastDays } from '@/components/kit/charts';
import { SandboxArt, StorageArt } from '@/components/marks/illustrations';
import { Caption, Card, CardFooter, CardSection, Figure, type Part, ShareRow, SplitBar, Status, StatusDot, usedTone, Well } from '@/components/kit/instrument';
import { Icon } from '@/components/kit/signal';
import { isLive } from '@/components/marks/task-status';
import { api } from '@/lib/api';
import { age, dollars } from '@/lib/format';
import { useProjects } from '@/lib/projects';
import { cn } from '@/lib/utils';
import { size } from './parts';
import { GROUPS, SECTIONS } from './sections';

function Open({ section, children }: { section: string; children: ReactNode }) {
	return (
		<Link
			to="/settings/$section"
			params={{ section }}
			className="sg-btn sg-btn--secondary sg-btn--sm"
		>
			{children}
			<Icon icon={ArrowUpRight} size={12} />
		</Link>
	);
}

/** A line of text still loading, inline so it keeps the line's height. */
function Pending({ width }: { width: number }) {
	return <span aria-hidden className="in-pulse inline-block h-2 rounded-full bg-(--bg-active) align-middle" style={{ width }} />;
}

function SpendCard() {
	const budget = useQuery({ queryKey: ['budget'], queryFn: () => api.budget() });
	const usage = useQuery({ queryKey: ['usage'], queryFn: api.usage });
	const today = budget.data?.today ?? 0;
	const cap = budget.data?.limits.dailyUsd ?? null;
	const used = cap ? today / cap : 0;
	const days = lastDays(30);
	const trend = days.map((day) => ({ key: day, value: (usage.data?.daily ?? []).filter((row) => row.day === day).reduce((sum, row) => sum + row.cost, 0) }));
	return (
		<Card
			icon={Activity}
			title="Spend today"
			sub="all tasks"
			status={!budget.data ? undefined : cap === null ? <Status>No cap</Status> : <Status tone={usedTone(used)}>{Math.round(used * 100)}% of cap</Status>}
			footer={
				<CardFooter caption="Resets at midnight">
					<Open section="usage">Usage</Open>
				</CardFooter>
			}
		>
			<CardSection ruled={false} className="pt-1">
				<div className="flex items-center justify-between gap-4">
					<div className="flex min-w-0 flex-col gap-2">
						<Figure value={budget.data ? dollars(today) : '…'} unit={cap !== null ? `of $${cap}` : undefined} />
						<Caption className="tracking-normal normal-case">
							{budget.isPending ? <Pending width={140} /> : budget.isError ? <span className="text-(--bad)">Could not load today's spend.</span> : cap === null ? 'No daily cap is set.' : `Agents stop for the day at $${cap}.`}
						</Caption>
					</div>
					{cap !== null ? (
						<ArcDial label="Today's spend against the daily cap" value={today} max={cap}>
							<span className="in-num text-h3 leading-none text-(--text)">{dollars(Math.max(0, cap - today))}</span>
							<span className="in-caption">left</span>
						</ArcDial>
					) : budget.isPending ? (
						// The dial's own size, so the card does not grow when a cap turns up.
						<span aria-hidden className="h-[94px] w-[132px] shrink-0" />
					) : null}
				</div>
			</CardSection>
			<CardSection label="Last 30 days" hint={usage.data ? dollars(usage.data.month) + ' this month' : undefined}>
				<DotMatrix values={trend} format={dollars} label="Spend per day over the last 30 days" />
			</CardSection>
		</Card>
	);
}

function TasksCard() {
	const sessions = useQuery({ queryKey: ['sessions'], queryFn: api.sessions });
	const all = sessions.data?.sessions ?? [];
	const running = all.filter((session) => session.status === 'running').length;
	const parts: Part[] = [
		{ key: 'live', label: 'Running', value: all.filter(isLive).length, color: 'var(--accent)' },
		{ key: 'stopped', label: 'Stopped', value: all.filter((session) => !isLive(session) && session.status !== 'error').length, color: 'var(--text-4)' },
		{ key: 'failed', label: 'Failed', value: all.filter((session) => session.status === 'error').length, color: 'var(--bad)' },
	];
	return (
		<Card
			icon={Box}
			title="Sandboxes"
			sub="running now"
			status={running ? <Status tone="success" pulse>Live</Status> : <Status>Idle</Status>}
			footer={
				<CardFooter caption={`${all.length} tasks in all`}>
					<Open section="compute">Compute</Open>
				</CardFooter>
			}
		>
			<CardSection ruled={false} className="pt-1">
				<Figure value={sessions.data ? String(running) : '…'} unit={running === 1 ? 'sandbox' : 'sandboxes'} />
				<SplitBar label="Tasks by state" parts={parts} />
			</CardSection>
			{/* The drawing keeps its room under the list, so the card is one height whether or not anything runs. */}
			<CardSection className="grid flex-1 pt-3">
				<Well grid className={cn('col-start-1 row-start-1 flex min-h-[140px] items-center justify-center py-3', running && 'invisible')}>
					<SandboxArt className="w-full max-w-[160px]" />
				</Well>
				{running ? (
					<div className="col-start-1 row-start-1 -mx-2 flex flex-col gap-0.5 self-start">
						{all
							.filter((session) => session.status === 'running')
							.slice(0, 4)
							.map((session) => (
								<Link
									key={session.id}
									to="/agents/$sessionId"
									params={{ sessionId: session.id }}
									search={{ app: 'code' }}
									className="flex min-h-8 items-center gap-2 rounded-control px-2 text-small outline-none hover:bg-(--bg-hover) focus-visible:shadow-(--focus)"
								>
									<StatusDot tone="accent" pulse />
									<span className="min-w-0 flex-1 truncate">{session.title}</span>
									<Caption className="tracking-normal normal-case">{age(session.createdAt)}</Caption>
								</Link>
							))}
					</div>
				) : null}
			</CardSection>
		</Card>
	);
}

function ReposCard() {
	const projects = useProjects();
	const sessions = useQuery({ queryKey: ['sessions'], queryFn: api.sessions });
	const counts = (projects.data?.projects ?? [])
		.map((project) => ({ project, tasks: (sessions.data?.sessions ?? []).filter((session) => session.projectId === project.id).length }))
		.sort((a, b) => b.tasks - a.tasks);
	const most = Math.max(1, ...counts.map((entry) => entry.tasks));
	return (
		<Card
			icon={Folder}
			title="Repositories"
			sub="by tasks"
			footer={
				<CardFooter caption="Each with its own settings">
					<Open section="repos">Repositories</Open>
				</CardFooter>
			}
		>
			<CardSection ruled={false} className="gap-1 pt-1">
				<Figure value={projects.data ? String(projects.data.projects.length) : '…'} unit={projects.data?.projects.length === 1 ? 'repository' : 'repositories'} />
				{[0, 1, 2].map((index) => {
					const entry = projects.isPending ? undefined : counts[index];
					if (entry) {
						const { project, tasks } = entry;
						return <ShareRow key={project.id} label={project.repoFullName.split('/').pop()} sub={project.repoFullName.split('/')[0]} share={tasks / most} value={`${tasks} ${tasks === 1 ? 'task' : 'tasks'}`} />;
					}
					// Loading, a row pulses; past the last repository it only keeps the room, so the card is one height either way.
					return (
						<div key={index} aria-hidden className={cn(!projects.isPending && 'invisible')}>
							<ShareRow label={<Pending width={96} />} sub={<Pending width={48} />} share={0} value={<Pending width={40} />} color="transparent" />
						</div>
					);
				})}
			</CardSection>
		</Card>
	);
}

function StorageCard() {
	const storage = useQuery({ queryKey: ['storage'], queryFn: api.storage });
	const data = storage.data;
	return (
		<Card
			icon={HardDrive}
			title="Storage"
			sub="checkpoints and files"
			footer={
				<CardFooter caption={data?.lastCleanup ? `Cleaned ${age(data.lastCleanup.at)} ago` : 'Cleans up daily'}>
					<Open section="storage">Storage</Open>
				</CardFooter>
			}
		>
			<CardSection ruled={false} className="pt-1">
				<Figure value={data ? size(data.bytes) : '…'} unit={data ? `${data.objects.toLocaleString()} objects` : undefined} />
				<Caption className="tracking-normal normal-case">
					{data?.lastCleanup ? `Last cleanup freed ${size(data.lastCleanup.freedBytes)} from ${data.lastCleanup.removed} objects.` : 'Nothing cleaned up yet.'}
				</Caption>
			</CardSection>
			<CardSection className="flex-1 pt-3">
				<Well grid className="flex flex-1 items-center justify-center py-3">
					<StorageArt className="w-full max-w-[150px]" />
				</Well>
			</CardSection>
		</Card>
	);
}

export function SettingsOverview() {
	return (
		<div className="flex flex-col gap-6">
			<div className="flex flex-col gap-2">
				<h1 className="m-0 text-h1 leading-[32px] font-semibold tracking-[-0.02em]">Settings</h1>
				<p className="m-0 max-w-[72ch] text-body leading-[20px] text-pretty text-(--text-3)">What Anton may spend, work on and keep.</p>
			</div>
			<div className="grid gap-3 sm:grid-cols-2">
				<SpendCard />
				<TasksCard />
				<ReposCard />
				<StorageCard />
			</div>
			{/* Every page by group, for a phone, where the nav beside the page is hidden. */}
			{GROUPS.map((group) => (
				<Card key={group.id} title={group.label} sub={group.desc} className="md:hidden">
					<nav aria-label={group.label} className="grid gap-px px-1.5 pb-1.5 sm:grid-cols-2">
						{SECTIONS.filter((section) => section.group === group.id).map((section) => (
							<Link
								key={section.id}
								to="/settings/$section"
								params={{ section: section.id }}
								className="group/row flex min-h-14 items-center gap-3 rounded-control px-2.5 py-2 outline-none hover:bg-(--bg-hover) focus-visible:shadow-(--focus)"
							>
								<span className="inline-flex size-8 shrink-0 items-center justify-center text-(--text-2) group-hover/row:text-(--accent-text)">
									<Icon icon={section.icon} size={17} />
								</span>
								<div className="flex min-w-0 flex-1 flex-col gap-0.5">
									<div className="truncate text-body font-medium">{section.label}</div>
									<div className="line-clamp-2 text-small leading-4 text-(--text-3)">{section.desc}</div>
								</div>
								<Icon icon={ChevronRight} size={12} className="text-(--text-4) group-hover/row:text-(--text-2)" />
							</Link>
						))}
					</nav>
				</Card>
			))}
		</div>
	);
}
