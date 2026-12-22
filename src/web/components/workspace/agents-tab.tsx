import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, ChevronDown, ChevronRight } from '@/lib/icons';
import { type ReactNode, useId, useRef, useState } from 'react';
import { AgentsArt } from '@/components/marks/illustrations';
import { Markdown } from '@/components/content/markdown';
import { field } from '@/components/thread/tool-describe';
import { CopyButton } from '@/components/content/code-block';
import { Btn, EmptyLine, EmptyState, Icon, IconBtn, Spinner } from '@/components/kit/signal';
import { Caption, Card, Chip, Count, Segmented, SegmentedItem, Status, Tab, Tabs, type Tone } from '@/components/kit/instrument';
import { AgentTile, runLine, StatusGlyph, stepBody, StopRunButton, stepTone, useNow, useSubagentRuns } from '@/components/thread/subagents';
import { decisionsOf, lookOf, runElapsed, runEnd, titleOf } from '@/lib/subagents';
import { taskQueries } from '@/lib/task-queries';
import { useQueuedFixes } from '@/lib/fix-queue';
import type { Finding } from '@/lib/api/findings';
import type { StepDetail, SubagentRun, SubagentStep } from '@/lib/api/sessions';
import { elapsed, fineDollars, tokens } from '@/lib/format';
import { cn } from '@/lib/utils';
import { useFollowLatest } from '@/lib/use-follow-latest';
import { JumpToLatest } from '@/components/kit/jump-to-latest';
import { focusRun, useFocusedRun } from '@/lib/workspace';
import { findingSummary, needsDecision, RunFindings, SeverityBars, useFindings } from '@/components/workspace/bugs';

const STATUS_LABEL: Record<SubagentRun['status'], string> = { running: 'Working', done: 'Finished', failed: 'Failed', stopped: 'Stopped' };

const RESULT_LABEL: Record<SubagentRun['status'], string> = { running: 'Answer', done: 'Answer', failed: 'Why it failed', stopped: 'Stopped' };

type Filter = 'All' | 'Needs you' | 'Running';
type Group = 'Needs you' | 'Running' | 'Finished';
type RunItem = { run: SubagentRun; pending?: Finding; summary?: string };
type View = 'Response' | 'Findings' | 'Activity';

function RunTitle({ run, attention }: { run: SubagentRun; attention: boolean }) {
	const look = lookOf(run.agent);
	const tone = attention ? 'var(--warn)' : look.tone;
	return (
		<>
			<AgentTile agent={run.agent} running={run.status === 'running'} size={26} color={tone} />
			<span className="flex min-w-0 flex-1 flex-col">
				<span className="text-micro font-medium" style={{ color: tone }}>
					{look.label}
				</span>
				<span className="line-clamp-2 text-body font-medium text-(--text) [overflow-wrap:anywhere]">{titleOf(run.prompt, run.description ?? undefined)}</span>
			</span>
		</>
	);
}

function RunRow({ sessionId, item, now }: { sessionId: string; item: RunItem; now: number }) {
	const { run, pending, summary } = item;
	return (
		<button type="button" onClick={() => focusRun(sessionId, run.id)} className="flex min-w-0 flex-col gap-1.5 p-3 text-left outline-none hover:bg-(--bg-hover) focus-visible:shadow-(--focus-inset)">
			<span className="flex w-full min-w-0 items-center gap-2">
				<RunTitle run={run} attention={Boolean(pending)} />
				<span className="in-num flex shrink-0 items-center gap-1.5 text-micro text-(--text-3)">
					<StatusGlyph status={run.status} />
					{run.status === 'failed' ? <span className="text-(--bad)">Failed</span> : null}
					{elapsed(runElapsed(run, now))}
				</span>
				<Icon icon={ChevronRight} size={13} className="shrink-0 text-(--text-3)" />
			</span>
			<span className={cn('flex w-full items-center gap-1.5 pl-[34px] text-small text-(--text-2)', run.status === 'running' && 'text-(--accent-text)')}>
				{pending ? (
					<>
						<SeverityBars severity={pending.severity} size={10} />
						<span className="line-clamp-2 [overflow-wrap:anywhere]">{pending.title}</span>
					</>
				) : (
					<span className="truncate">{summary || runLine(run) || STATUS_LABEL[run.status]}</span>
				)}
			</span>
		</button>
	);
}

function RunList({
	sessionId,
	runs,
	now,
	filter,
	onFilter,
	findings,
}: {
	sessionId: string;
	runs: SubagentRun[];
	now: number;
	filter: Filter;
	onFilter: (filter: Filter) => void;
	findings: Finding[];
}) {
	const working = useQuery(taskQueries.session(sessionId)).data?.working ?? false;
	const queue = useQueuedFixes(sessionId);
	const byRun = new Map<string, Finding[]>();
	for (const finding of findings) {
		if (!finding.runId) continue;
		const list = byRun.get(finding.runId) ?? [];
		list.push(finding);
		byRun.set(finding.runId, list);
	}
	const groups: Record<Group, RunItem[]> = { 'Needs you': [], Running: [], Finished: [] };
	for (const run of runs) {
		const linked = byRun.get(run.id) ?? [];
		if (run.status === 'running') {
			groups.Running.push({ run });
			continue;
		}
		const pending = linked.find((finding) => needsDecision(finding, working, queue));
		if (pending) groups['Needs you'].push({ run, pending });
		else groups.Finished.push({ run, summary: findingSummary(linked, working, queue) });
	}
	return (
		<div className="flex min-h-0 flex-1 flex-col gap-4 pt-1">
			<Segmented label="Show runs" role="radiogroup" className="self-start">
				{(['All', 'Needs you', 'Running'] as const).map((name) => (
					<SegmentedItem key={name} role="radio" on={filter === name} onClick={() => onFilter(name)}>
						{name}
						<Count>{name === 'All' ? runs.length : groups[name].length}</Count>
					</SegmentedItem>
				))}
			</Segmented>
			<div key={filter} className="flex min-h-0 flex-col gap-4 overflow-y-auto pb-2">
				{filter !== 'All' && !groups[filter].length ? <EmptyLine>{filter === 'Running' ? 'No agents running.' : 'Nothing needs you.'}</EmptyLine> : null}
				{(['Needs you', 'Running', 'Finished'] as const).map((name) => {
					const rows = groups[name];
					if (!rows.length || (filter !== 'All' && filter !== name)) return null;
					return (
						<section key={name} aria-label={name} className="flex shrink-0 flex-col gap-1.5">
							<div className="flex items-center justify-between">
								<Status tone={name === 'Needs you' ? 'attention' : name === 'Running' ? 'accent' : 'neutral'} pulse={name === 'Running'}>
									{name}
								</Status>
								<Caption>
									{rows.length} {rows.length === 1 ? 'run' : 'runs'}
								</Caption>
							</div>
							<Card className="divide-y divide-(--line) overflow-hidden">
								{rows.map((item) => (
									<RunRow key={item.run.id} sessionId={sessionId} item={item} now={now} />
								))}
							</Card>
						</section>
					);
				})}
			</div>
		</div>
	);
}

function Response({ run }: { run: SubagentRun }) {
	const live = run.status === 'running';
	const text = live ? run.writing : run.result;
	return (
		<section aria-label={RESULT_LABEL[run.status]} className="flex min-w-0 flex-col gap-2 [overflow-wrap:anywhere]">
			{text ? (
				<>
					<Markdown text={text} streaming={live} />
					<CopyButton text={text} label="Copy response" className="self-start" />
				</>
			) : (
				<EmptyLine>{live ? 'The response will appear when the agent starts writing.' : 'No written response.'}</EmptyLine>
			)}
		</section>
	);
}

function RunDetail({ sessionId, run, now, count }: { sessionId: string; run: SubagentRun; now: number; count: number }) {
	const live = run.status === 'running';
	const [selected, select] = useState<View>(live ? 'Activity' : 'Response');
	const view = selected === 'Findings' && !count ? 'Response' : selected;
	const panelId = useId();
	const views: View[] = count ? ['Response', 'Findings', 'Activity'] : ['Response', 'Activity'];
	return (
		<div className="flex min-h-0 flex-1 flex-col gap-3">
			<div className="flex items-center gap-2">
				<IconBtn icon={ArrowLeft} size="sm" label="All agents" onClick={() => focusRun(sessionId, null)} />
				<RunTitle run={run} attention={false} />
				<Chip tone={run.status === 'failed' ? 'danger' : live ? 'accent' : 'neutral'}>
					<StatusGlyph status={run.status} />
					{STATUS_LABEL[run.status]}
				</Chip>
				{live ? <StopRunButton sessionId={sessionId} run={run} /> : null}
			</div>
			<Tabs label="Agent run">
				{views.map((name) => (
					<Tab key={name} id={`${panelId}-${name}`} controls={panelId} on={view === name} onSelect={() => select(name)}>
						{name}
						{name === 'Findings' ? <Count>{count}</Count> : null}
					</Tab>
				))}
			</Tabs>
			<div key={view} id={panelId} role="tabpanel" aria-labelledby={`${panelId}-${view}`} tabIndex={0} className="min-h-0 flex-1 overflow-y-auto pb-2 outline-none focus-visible:shadow-(--focus-inset)">
				{view === 'Activity' ? <Activity run={run} now={now} /> : view === 'Findings' ? <RunFindings sessionId={sessionId} runId={run.id} inPanel /> : <Response run={run} />}
			</div>
		</div>
	);
}

/** A duration, in milliseconds under a second so a quick step does not read "0s". */
const took = (ms: number) => (ms < 1000 ? `${Math.round(ms)}ms` : elapsed(ms));

const mark = (ms: number) => `${Math.floor(ms / 60_000)}:${String(Math.floor((ms % 60_000) / 1000)).padStart(2, '0')}`;

const OUTCOME: Record<string, { label: string; tone: Tone }> = {
	done: { label: 'Done', tone: 'success' },
	needs_confirmation: { label: 'Needs confirmation', tone: 'attention' },
	unsure: { label: 'Unsure', tone: 'warning' },
	stuck: { label: 'Stuck', tone: 'warning' },
	max_actions: { label: 'Out of actions', tone: 'warning' },
	stopped: { label: 'Stopped', tone: 'neutral' },
};

function Sureness({ p }: { p: number | null }) {
	if (p === null) return null;
	return <span className={cn('in-num shrink-0 text-micro', p >= 0.9 ? 'text-(--ok)' : p >= 0.7 ? 'text-(--text-3)' : 'text-(--warn)')}>{p.toFixed(2)}</span>;
}

/** The first few calls, the rest a click away, so one busy script does not push the steps after it out of view. */
function ScriptCalls({ detail }: { detail: StepDetail }) {
	const [all, setAll] = useState(false);
	const shown = all ? detail.actions : detail.actions.slice(0, SCRIPT_SHOWN);
	const hidden = detail.actions.length - shown.length;
	return (
		<div className="flex min-w-0 flex-col gap-0.5 pl-5">
			{shown.map((action, index) => (
				<span key={index} className={cn('min-w-0 truncate font-mono text-nano leading-4', action.failed ? 'text-(--bad)' : 'text-(--text-3)')} title={action.what}>
					{action.what}
				</span>
			))}
			{hidden > 0 || all ? (
				<button type="button" onClick={() => setAll(!all)} className="self-start rounded-inner text-micro text-(--text-3) outline-none hover:text-(--text) focus-visible:shadow-(--focus)">
					{all ? 'Show fewer calls' : `${hidden} more call${hidden === 1 ? '' : 's'}`}
				</button>
			) : null}
		</div>
	);
}

const SCRIPT_SHOWN = 4;

function Decisions({ detail, live }: { detail: StepDetail; live: boolean }) {
	const outcome = detail.outcome ? OUTCOME[detail.outcome] : null;
	return (
		<div className="flex min-w-0 flex-col gap-1 pl-5">
			{detail.actions.map((action, index) => (
				<span key={index} className="flex min-w-0 items-center gap-1.5 text-small text-(--text-3)">
					<span className={cn('min-w-0 flex-1 truncate', action.failed && 'text-(--bad)')} title={action.what}>
						{action.what}
					</span>
					<Sureness p={action.p} />
				</span>
			))}
			<span className="flex min-w-0 items-center gap-2">
				{outcome ? (
					<Status tone={outcome.tone}>{outcome.label}</Status>
				) : live ? (
					<Status tone="accent" pulse>
						Driving
					</Status>
				) : null}
				<Caption className="in-num ml-auto">
					Jev {detail.decisions} · {fineDollars(detail.cost)}
				</Caption>
			</span>
		</div>
	);
}

const SPINE_ROW = 'grid grid-cols-[36px_16px_minmax(0,1fr)] gap-x-2';

/** Ringed in the panel's own fill so the spine stops at it. */
function Node({ tone, live, ring, children }: { tone: string; live?: boolean; ring?: boolean; children?: ReactNode }) {
	return (
		<span className="relative z-[1] flex h-5 items-center justify-center">
			<span
				className={cn('flex items-center justify-center rounded-full shadow-[0_0_0_3px_var(--bg-panel)]', live && 'in-pulse', children ? 'size-4' : 'size-2.5')}
				style={ring ? { boxShadow: `inset 0 0 0 1.5px ${tone}, 0 0 0 3px var(--bg-panel)`, background: 'var(--bg-panel)' } : { background: tone }}
			>
				{children}
			</span>
		</span>
	);
}

function Ribbon({
	run,
	from,
	to,
	now,
	lit,
	onLight,
	onPick,
}: {
	run: SubagentRun;
	from: number;
	to: number;
	now: number;
	lit: number | null;
	onLight: (index: number | null) => void;
	onPick: (index: number) => void;
}) {
	const span = to - from;
	const at = (ms: number) => Math.max(0, Math.min(100, ((ms - from) / span) * 100));
	return (
		<div className="flex flex-col gap-1">
			<div aria-hidden className="relative h-3.5 overflow-hidden rounded-mark bg-(--bg-active)/60" onPointerLeave={() => onLight(null)}>
				{run.steps.map((step, index) => {
					const start = Date.parse(step.at);
					const next = run.steps[index + 1];
					const end = Math.max(start, next ? Date.parse(next.at) : runEnd(run, now));
					const tool = step.durationMs ?? (step.state === 'running' ? Math.max(0, now - start) : end - start);
					const tone = stepTone(step);
					const width = at(end) - at(start);
					const solid = end > start ? Math.min(100, (tool / (end - start)) * 100) : 100;
					return (
						<span
							key={step.id}
							onPointerEnter={() => onLight(index)}
							onClick={() => onPick(index)}
							className={cn('absolute inset-y-0 cursor-pointer transition-opacity duration-(--t-fast)', lit !== null && lit !== index && 'opacity-40', step.state === 'running' && 'in-pulse')}
							style={{
								left: `${at(start)}%`,
								width: `max(calc(${width}% - 1px), 2px)`,
								background: `linear-gradient(to right, ${tone} ${solid}%, color-mix(in srgb, ${tone} 28%, transparent) ${solid}%)`,
							}}
						/>
					);
				})}
			</div>
			<div aria-hidden className="in-num flex justify-between text-nano text-(--text-4)">
				<span>0:00</span>
				<span>{mark(span / 2)}</span>
				<span>{mark(span)}</span>
			</div>
		</div>
	);
}

function stepInput({ tool, input }: SubagentStep) {
	if (typeof input === 'string') return input;
	if (tool === 'bash') return field(input, 'command');
	if (tool === 'apply_patch') return field(input, 'input');
	if (tool === 'run_script' && field(input, 'code')) return field(input, 'code');
	return JSON.stringify(input, null, 2);
}

function SpineStep({
	step,
	index,
	from,
	lit,
	onLight,
	open,
	toggle,
}: {
	step: SubagentStep;
	index: number;
	from: number;
	lit: boolean;
	onLight: (index: number | null) => void;
	open: boolean;
	toggle: () => void;
}) {
	const { icon, body } = stepBody(step);
	const live = step.state === 'running';
	return (
		<li data-spine-step={index} onPointerEnter={() => onLight(index)} onPointerLeave={() => onLight(null)}>
			<button
				type="button"
				aria-expanded={open}
				onClick={toggle}
				className={cn(SPINE_ROW, 'w-full items-center rounded-control py-2 text-left outline-none hover:bg-(--bg-hover) focus-visible:shadow-(--focus-inset)', lit && 'bg-(--bg-hover)')}
			>
				<span className="in-num text-right text-micro text-(--text-4)">{mark(Date.parse(step.at) - from)}</span>
				<Node tone={stepTone(step)} live={live} />
				<span className="flex min-w-0 items-center gap-2">
					<Icon icon={icon} size={13} className="shrink-0 text-(--text-3)" />
					<span className={cn('min-w-0 flex-1 truncate text-small', step.state === 'failed' && 'text-(--bad)')}>{body}</span>
					<span className="in-num shrink-0 text-micro text-(--text-3)">{live ? <Spinner size={10} /> : step.durationMs !== null ? took(step.durationMs) : null}</span>
					<Icon icon={open ? ChevronDown : ChevronRight} size={12} className="shrink-0 text-(--text-3)" />
				</span>
			</button>
			{open ? (
				<div className="flex min-w-0 flex-col gap-2 pb-2 pl-[68px]">
					<pre className="in-well m-0 max-h-60 overflow-auto p-2 font-mono text-micro whitespace-pre-wrap text-(--text-2) [overflow-wrap:anywhere]">{stepInput(step)}</pre>
					{step.detail ? step.detail.script ? <ScriptCalls detail={step.detail} /> : <Decisions detail={step.detail} live={live} /> : null}
				</div>
			) : null}
		</li>
	);
}

function Activity({ run, now }: { run: SubagentRun; now: number }) {
	const live = run.status === 'running';
	const [briefOpen, setBriefOpen] = useState(false);
	const [expanded, setExpanded] = useState(new Set<string>());
	const all = briefOpen && run.steps.every((step) => expanded.has(step.id));
	const [lit, setLit] = useState<number | null>(null);
	const root = useRef<HTMLDivElement>(null);
	const { following, follow, release } = useFollowLatest(root, { enabled: live, reset: run.id });
	const jev = decisionsOf(run);
	const from = Date.parse(run.startedAt);
	const to = Math.max(from + 1000, from + runElapsed(run, now));
	const facts = [
		{ label: 'Time', value: elapsed(runElapsed(run, now)) },
		{ label: 'Steps', value: String(run.steps.length) },
		{ label: 'Tokens', value: tokens(run.tokens) },
		...(jev.decisions ? [{ label: 'Jev', value: fineDollars(jev.cost) }] : []),
		{ label: 'Model', value: run.model?.split('/').pop() ?? '—' },
	];
	const pick = (index: number) => {
		release();
		setExpanded(new Set(expanded).add(run.steps[index].id));
		root.current?.querySelector(`[data-spine-step="${index}"]`)?.scrollIntoView({ block: 'center' });
	};
	return (
		<div ref={root} className="flex min-w-0 flex-col gap-3">
			<section aria-label="This run" className="flex flex-col gap-2">
				<dl className="m-0 flex flex-wrap items-baseline gap-x-4 gap-y-1">
					{facts.map((fact) => (
						<div key={fact.label} className="flex min-w-0 items-baseline gap-1.5">
							<dt className="in-caption">{fact.label}</dt>
							<dd className="in-num m-0 truncate text-small text-(--text)" title={fact.value}>
								{fact.value}
							</dd>
						</div>
					))}
				</dl>
				{run.steps.length ? <Ribbon run={run} from={from} to={to} now={now} lit={lit} onLight={setLit} onPick={pick} /> : null}
			</section>
			<div className="flex items-center justify-between">
				<Caption>Activity</Caption>
				<Btn
					variant="ghost"
					size="xs"
					onClick={() => {
						release();
						setBriefOpen(!all);
						setExpanded(new Set(all ? [] : run.steps.map((step) => step.id)));
					}}
				>
					{all ? 'Collapse all' : 'Expand all'}
				</Btn>
			</div>
			<div className="relative flex min-w-0 flex-col gap-1">
				<span aria-hidden className="absolute top-3 bottom-3 left-[51px] w-px bg-(--line-strong)" />
				<section aria-label="Brief" className={SPINE_ROW}>
					<span className="in-num pt-0.5 text-right text-micro leading-4 text-(--text-4)">0:00</span>
					<Node tone={lookOf(run.agent).tone} ring />
					<div className="flex min-w-0 flex-col gap-1 pb-2">
						<button
							type="button"
							aria-expanded={briefOpen}
							onClick={() => {
								release();
								setBriefOpen(!briefOpen);
							}}
							className="flex w-full items-center justify-between gap-1.5 rounded-inner text-left outline-none focus-visible:shadow-(--focus)"
						>
							<span className="text-small">Brief from the agent</span>
							<Icon icon={briefOpen ? ChevronDown : ChevronRight} size={12} className="text-(--text-3)" />
						</button>
						{briefOpen ? <p className="m-0 text-small leading-[18px] whitespace-pre-wrap text-(--text-2) [overflow-wrap:anywhere]">{run.prompt}</p> : null}
					</div>
				</section>
				<section aria-label="Steps" className="flex min-w-0 flex-col">
					{run.steps.length ? (
						<ol className="m-0 flex list-none flex-col gap-0.5 p-0">
							{run.steps.map((step, index) => {
								const toggle = () => {
									release();
									const next = new Set(expanded);
									if (!next.delete(step.id)) next.add(step.id);
									setExpanded(next);
								};
								return <SpineStep key={step.id} step={step} index={index} from={from} lit={lit === index} onLight={setLit} open={expanded.has(step.id)} toggle={toggle} />;
							})}
						</ol>
					) : (
						<p className={cn(SPINE_ROW, 'm-0')}>
							<span />
							<span />
							<span className="in-caption">{live ? 'Reading the brief…' : 'No steps.'}</span>
						</p>
					)}
				</section>
				<div className={cn(SPINE_ROW, 'items-center py-1')}>
					<span className="in-num text-right text-micro text-(--text-4)">{mark(runElapsed(run, now))}</span>
					<span className="relative flex items-center justify-center bg-(--bg-panel)">
						<StatusGlyph status={run.status} />
					</span>
					<Caption>{live && run.writing ? 'Writing response' : STATUS_LABEL[run.status]}</Caption>
				</div>
			</div>
			<JumpToLatest show={!following} live onJump={follow} className="-mt-3" />
		</div>
	);
}

export function AgentsTab({ sessionId }: { sessionId: string }) {
	const query = useSubagentRuns(sessionId);
	const findings = useFindings(sessionId).data?.findings ?? [];
	const [filter, setFilter] = useState<Filter>('All');
	const focused = useFocusedRun(sessionId);
	const runs = query.data?.runs ?? [];
	const now = useNow(runs.some((run) => run.status === 'running'));
	if (query.isPending) {
		return (
			<div className="flex h-7 items-center gap-2 text-small text-(--text-3)">
				<Spinner size={12} />
				Loading the agents
			</div>
		);
	}
	if (query.isError) return <EmptyState title="Agents unavailable" body={query.error.message} />;
	if (!runs.length) {
		return (
			<EmptyState
				art={<AgentsArt className="w-full max-w-[200px]" />}
				title="No subagents yet"
				body="When the agent hands work to a subagent (to browse a site, explore the code or run the tests), it shows here, step by step, as it works."
			/>
		);
	}
	const run = runs.find((entry) => entry.id === focused);
	return run ? (
		<RunDetail key={run.id} sessionId={sessionId} run={run} now={now} count={findings.filter((f) => f.runId === run.id).length} />
	) : (
		<RunList sessionId={sessionId} runs={runs} now={now} findings={findings} filter={filter} onFilter={setFilter} />
	);
}
