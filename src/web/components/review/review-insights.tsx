import { useQuery } from '@tanstack/react-query';
import { ChevronDown, ChevronLeft, Rows3, Scale, Table2, Target } from '@/lib/icons';
import { type ReactNode, useId, useMemo, useState } from 'react';
import { ArcDial, lastDays, shortDay, StackedDaysChart, type StackRow } from '@/components/kit/charts';
import { DATA_COLORS } from '@/components/kit/data-colors';
import { Caption, Card, CardFooter, CardSection, Segmented, SegmentedItem, ShareRow, SplitBar } from '@/components/kit/instrument';
import { cn } from '@/lib/utils';
import { EmptyState, Icon, IconBtn, Spinner } from '@/components/kit/signal';
import { PageHeading } from '@/components/settings/parts';
import { SEVERITY, SeverityBars } from '@/components/workspace/bugs';
import { api } from '@/lib/api';
import type { InsightDay, InsightRow, ReviewInsights, SeverityOutcome, ShadowInsight } from '@/lib/api/workspace';
import { dollars } from '@/lib/format';

const DAYS = [7, 30, 90] as const;

const percent = (value: number | null) => (value === null ? '–' : `${Math.round(value * 100)}%`);
const money = (value: number | null) => (value === null ? '–' : dollars(value));
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const count = (value: number) => String(Math.round(value));

/** Hours under two days, days past. */
export function mergeTime(hours: number | null): string {
	if (hours === null) return '–';
	if (hours < 1) return `${Math.max(1, Math.round(hours * 60))}m`;
	if (hours < 48) return `${Math.round(hours * 10) / 10}h`;
	return `${Math.round((hours / 24) * 10) / 10}d`;
}

/** What a finding became, in the colours its state already wears: fixed is good, invalid is a miss, open is undecided. */
const OUTCOMES = [
	{ key: 'fixed', label: 'Fixed', color: 'var(--ok)' },
	{ key: 'invalid', label: 'Invalid', color: 'var(--warn)' },
	{ key: 'open', label: 'Open', color: 'var(--text-4)' },
] as const;

/** A model id as people say it: the last part of its path. */
const modelName = (id: string) => (id === 'unknown' ? 'Unknown' : (id.split('/').pop() ?? id));

/** How many repositories a daily chart names before the rest fold into one. */
const CHART_SERIES = 4;

function Legend({ items }: { items: Array<{ label: string; color: string; value?: ReactNode }> }) {
	return (
		<div className="flex flex-wrap gap-x-4 gap-y-1">
			{items.map((item) => (
				<span key={item.label} className="inline-flex min-w-0 items-center gap-1.5 text-micro text-(--text-3)">
					<span className="size-2 shrink-0 rounded-mark" style={{ background: item.color }} />
					<span className="truncate">{item.label}</span>
					{item.value !== undefined ? <span className="in-num text-(--text-2)">{item.value}</span> : null}
				</span>
			))}
		</div>
	);
}


/** A figure that opens its detail below the figures; the open one is marked. */
function Tile({ label, value, note, title, open, controls, onToggle }: { label: string; value: string; note?: string; title?: string; open: boolean; controls: string; onToggle: () => void }) {
	return (
		<button
			type="button"
			title={title}
			aria-expanded={open}
			aria-controls={controls}
			onClick={onToggle}
			className={cn(
				'group relative flex min-w-0 flex-col gap-1.5 px-4 py-3 text-left outline-none focus-visible:z-10 focus-visible:shadow-(--focus)',
				open ? 'bg-(--bg-hover)' : 'bg-(--bg-surface) hover:bg-(--bg-hover)',
			)}
		>
			<span className="flex items-center gap-1">
				<Caption className="min-w-0 flex-1 truncate">{label}</Caption>
				<Icon icon={ChevronDown} size={12} className={cn('text-(--text-4) transition-transform group-hover:text-(--text-3)', open && 'rotate-180 text-(--text-3)')} />
			</span>
			<span className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
				<span className="in-figure text-h2 leading-[24px] text-(--text)">{value}</span>
				{note ? <span className="in-num truncate text-micro text-(--text-3)">{note}</span> : null}
			</span>
			{open ? <span aria-hidden className="absolute inset-x-0 bottom-0 h-0.5 bg-(--accent)" /> : null}
		</button>
	);
}

type Detail = 'precision' | 'reviews' | 'spent' | 'perFix' | 'merge';

/** Each day's rows stacked by repository: the busiest few by name, the rest as one. */
function byRepository(daily: InsightDay[], pick: (entry: InsightDay) => number): { rows: StackRow[]; series: string[] } {
	const totals = new Map<string, number>();
	for (const entry of daily) totals.set(entry.repo, (totals.get(entry.repo) ?? 0) + pick(entry));
	const ranked = [...totals.entries()].filter(([, value]) => value > 0).sort((a, b) => b[1] - a[1]).map(([repo]) => repo);
	const top = ranked.slice(0, CHART_SERIES);
	const topSet = new Set(top);
	const other = 'Other repositories';
	const merged = new Map<string, StackRow>();
	for (const entry of daily) {
		const name = topSet.has(entry.repo) ? entry.repo : other;
		const row = merged.get(`${entry.day} ${name}`) ?? { day: entry.day, series: name, value: 0 };
		row.value += pick(entry);
		merged.set(`${entry.day} ${name}`, row);
	}
	return { rows: [...merged.values()], series: ranked.length > CHART_SERIES ? [...top, other] : top };
}

function DayChart({ data, metric }: { data: ReviewInsights; metric: 'reviews' | 'cost' }) {
	const days = useMemo(() => lastDays(data.days), [data.days]);
	const { rows, series } = useMemo(() => byRepository(data.daily, (entry) => entry[metric]), [data.daily, metric]);
	const format = metric === 'cost' ? dollars : count;
	return (
		<>
			{series.length > 1 ? <Legend items={series.map((name, index) => ({ label: name, color: DATA_COLORS[index] }))} /> : null}
			<StackedDaysChart
				rows={rows}
				days={days}
				series={series.length ? series : ['Reviews']}
				format={format}
				whole={metric === 'reviews'}
				label={`${metric === 'cost' ? 'Spend on reviews' : 'Reviews posted'} per day over the last ${data.days} days, by repository`}
				height={176}
			/>
		</>
	);
}

function OutcomeChart({ data }: { data: ReviewInsights }) {
	const days = useMemo(() => lastDays(data.days), [data.days]);
	const rows = data.outcomes.map((entry) => ({ day: entry.day, series: OUTCOMES.find((outcome) => outcome.key === entry.status)!.label, value: entry.count }));
	return (
		<>
			<Legend items={OUTCOMES.map((outcome) => ({ label: outcome.label, color: outcome.color, value: data.total[outcome.key] }))} />
			<StackedDaysChart
				rows={rows}
				days={days}
				series={OUTCOMES.map((outcome) => outcome.label)}
				colors={OUTCOMES.map((outcome) => outcome.color)}
				format={count}
				whole
				label={`Bugs found per day over the last ${data.days} days, by whether they were fixed, found invalid or are still open`}
				height={160}
			/>
		</>
	);
}

/** What a fixed bug cost in each repository and with each reviewer model, the dearest bar full. */
function PerFix({ data }: { data: ReviewInsights }) {
	const groups = [
		{ label: 'By repository', rows: data.byRepo, name: (key: string) => key },
		{ label: 'By reviewer model', rows: data.byReviewer, name: modelName },
	];
	const dearest = Math.max(0, ...groups.flatMap((group) => group.rows.map((row) => row.costPerFixed ?? 0)));
	return (
		<div className="grid gap-x-8 gap-y-3 lg:grid-cols-2">
			{groups.map((group) => (
				<div key={group.label} className="flex min-w-0 flex-col">
					<Caption>{group.label}</Caption>
					{group.rows.map((row) => (
						<ShareRow
							key={row.key}
							label={group.name(row.key)}
							sub={`${plural(row.fixed, 'fix', 'fixes')} · ${dollars(row.cost)} spent`}
							share={dearest && row.costPerFixed !== null ? row.costPerFixed / dearest : 0}
							value={money(row.costPerFixed)}
						/>
					))}
				</div>
			))}
		</div>
	);
}

const BUCKETS = [
	{ label: '<1h', upTo: 1 },
	{ label: '1–4h', upTo: 4 },
	{ label: '4–24h', upTo: 24 },
	{ label: '1–3d', upTo: 72 },
	{ label: '3–7d', upTo: 168 },
	{ label: '>7d', upTo: Number.POSITIVE_INFINITY },
];

/** How long merged pull requests stayed open, the median's bucket lit. */
function MergeTimes({ hours, median }: { hours: number[]; median: number | null }) {
	const counts = BUCKETS.map((bucket, index) => hours.filter((value) => value < bucket.upTo && (index === 0 || value >= BUCKETS[index - 1].upTo)).length);
	const peak = Math.max(1, ...counts);
	const medianAt = median === null ? -1 : BUCKETS.findIndex((bucket) => median < bucket.upTo);
	if (!hours.length) return <p className="m-0 text-small text-(--text-3)">No pull request merged in these days yet.</p>;
	return (
		<div role="list" aria-label="Merged pull requests by time to merge" className="flex h-[132px] items-end gap-2">
			{BUCKETS.map((bucket, index) => (
				<div role="listitem" key={bucket.label} aria-label={`${bucket.label}: ${counts[index]}`} className="flex h-full min-w-0 flex-1 flex-col items-center justify-end gap-1.5">
					<span className={cn('in-num text-micro', counts[index] ? 'text-(--text-2)' : 'text-(--text-4)')}>{counts[index]}</span>
					<span
						title={`${plural(counts[index], 'pull request')} merged in ${bucket.label}${index === medianAt ? ', the median' : ''}`}
						className={cn('w-full max-w-14 rounded-mark', index === medianAt ? 'bg-(--accent)' : counts[index] ? 'bg-(--accent) opacity-40' : 'bg-(--bg-active)')}
						style={{ height: counts[index] ? `${Math.max(6, (counts[index] / peak) * 88)}px` : '2px' }}
					/>
					<span className={cn('in-num text-micro whitespace-nowrap', index === medianAt ? 'text-(--text)' : 'text-(--text-3)')}>{bucket.label}</span>
				</div>
			))}
		</div>
	);
}

const DETAILS: Record<Detail, { title: string; hint: (data: ReviewInsights) => string }> = {
	precision: { title: 'Findings by the day they were found', hint: (data) => `${plural(data.total.findings, 'bug')} found` },
	reviews: { title: 'Reviews by day', hint: (data) => `${plural(data.total.reviews, 'review')} on ${plural(data.total.pulls, 'pull request')}` },
	spent: { title: 'Spend by day', hint: (data) => `${dollars(data.total.cost)} in ${data.days} days` },
	perFix: { title: 'What a fixed bug cost', hint: (data) => `${money(data.total.costPerFixed)} overall` },
	merge: { title: 'Time to merge', hint: (data) => `median ${mergeTime(data.total.mergeHours)} over ${plural(data.mergeHours.length, 'merge')}` },
};

function DetailBody({ data, detail }: { data: ReviewInsights; detail: Detail }) {
	if (detail === 'precision') return <OutcomeChart data={data} />;
	if (detail === 'reviews') return <DayChart data={data} metric="reviews" />;
	if (detail === 'spent') return <DayChart data={data} metric="cost" />;
	if (detail === 'perFix') return <PerFix data={data} />;
	return <MergeTimes hours={data.mergeHours} median={data.total.mergeHours} />;
}

/** Anton's last verdict on each pull request, said in a sentence: it never approves, so this is only what it would have done. */
function shadowLine(shadow: ShadowInsight): string {
	const merged = [
		shadow.mergedAsIs && `${shadow.mergedAsIs} merged as it approved`,
		shadow.changedAfter && `${shadow.changedAfter} changed before merging`,
		shadow.heldBack && `${shadow.heldBack} merged though it would not`,
	].filter(Boolean);
	return `Anton would have approved ${shadow.wouldApprove} of the ${plural(shadow.verdicts, 'pull request')} it gave a verdict on${merged.length ? `: ${merged.join(', ')}` : ''}. It never approves on its own.`;
}

/** The headline: how often findings hold up, beside what reviews cost and how fast pull requests merge. Each figure opens its detail. */
function Overview({ data }: { data: ReviewInsights }) {
	const { total, shadow } = data;
	const settled = total.fixed + total.invalid;
	const [detail, setDetail] = useState<Detail | null>(null);
	const panel = useId();
	const tile = (which: Detail) => ({ open: detail === which, controls: panel, onToggle: () => setDetail((current) => (current === which ? null : which)) });
	return (
		<Card
			icon={Target}
			title="How reviews are doing"
			sub={`last ${data.days} days`}
			label="Overview"
			className="overflow-hidden"
			footer={
				shadow.verdicts ? (
					<CardFooter
						caption={
							<section aria-label="Shadow approval" className="text-small text-(--text-3)">
								<span className="font-medium text-(--text-2)">Shadow approval. </span>
								{shadowLine(shadow)}
							</section>
						}
					/>
				) : null
			}
		>
			{/* Inset a pixel so the card keeps its edge round the figures. */}
			<div className="mx-px grid gap-px border-t border-(--line) bg-(--line) md:grid-cols-[220px_minmax(0,1fr)]">
				<button
					type="button"
					aria-expanded={detail === 'precision'}
					aria-controls={panel}
					aria-label="Precision: show findings by day"
					onClick={tile('precision').onToggle}
					className={cn(
						'relative flex flex-col items-center justify-center gap-2 px-4 py-4 outline-none focus-visible:z-10 focus-visible:shadow-(--focus)',
						detail === 'precision' ? 'bg-(--bg-hover)' : 'bg-(--bg-surface) hover:bg-(--bg-hover)',
					)}
				>
					<ArcDial label="Precision: fixed out of fixed and invalid" value={total.precision ?? 0} max={1} warnAt={2} end="plain">
						<span className="in-figure text-h2 leading-none text-(--text)">{percent(total.precision)}</span>
						<span className="in-caption">precision</span>
					</ArcDial>
					<span className="text-center text-micro text-(--text-3)">
						{settled ? `${total.fixed} fixed and ${total.invalid} invalid of ${plural(settled, 'settled finding')}` : 'No findings settled yet'}
						{total.open ? `, ${total.open} still open` : ''}
					</span>
					{detail === 'precision' ? <span aria-hidden className="absolute inset-x-0 bottom-0 h-0.5 bg-(--accent)" /> : null}
				</button>
				<div role="group" aria-label="Totals" className="grid grid-cols-2 gap-px">
					<Tile label="Reviews" value={String(total.reviews)} note={plural(total.pulls, 'pull request')} {...tile('reviews')} />
					<Tile label="Spent" value={dollars(total.cost)} note={total.costPerReview === null ? undefined : `${money(total.costPerReview)} a review`} {...tile('spent')} />
					<Tile label="Per fixed bug" value={money(total.costPerFixed)} note={total.fixed ? plural(total.fixed, 'fix', 'fixes') : undefined} title="What reviews cost for each finding that was fixed" {...tile('perFix')} />
					<Tile label="Median to merge" value={mergeTime(total.mergeHours)} note={`${total.merged} of ${total.pulls} merged`} title="From opening to merging, over the merged pull requests" {...tile('merge')} />
				</div>
			</div>
			<div id={panel} role="region" aria-label={detail ? DETAILS[detail].title : 'Detail'} hidden={!detail}>
				{detail ? (
					<CardSection label={DETAILS[detail].title} hint={DETAILS[detail].hint(data)}>
						<DetailBody data={data} detail={detail} />
					</CardSection>
				) : null}
			</div>
		</Card>
	);
}

function SeverityRow({ row, widest }: { row: SeverityOutcome; widest: number }) {
	const total = row.fixed + row.invalid + row.open;
	const settled = row.fixed + row.invalid;
	return (
		<div className="grid min-h-9 grid-cols-[88px_minmax(0,1fr)_44px] items-center gap-x-3 text-small">
			<span className="flex items-center gap-2 text-(--text-2)">
				<SeverityBars severity={row.severity} decorative />
				{SEVERITY[row.severity].label}
			</span>
			<div className="flex min-w-0 items-center gap-2">
				<div className="min-w-0" style={{ width: `${Math.max(total ? 6 : 0, (total / Math.max(1, widest)) * 100)}%` }}>
					{total ? <SplitBar label={`${SEVERITY[row.severity].label}: ${row.fixed} fixed, ${row.invalid} invalid, ${row.open} open`} legend={false} parts={OUTCOMES.map((outcome) => ({ ...outcome, value: row[outcome.key] }))} /> : null}
				</div>
				<span className="in-num shrink-0 text-micro text-(--text-3)">{total || '–'}</span>
			</div>
			<span className="in-num text-right text-(--text)" title={settled ? `${row.fixed} of ${settled} settled were fixed` : 'None settled'}>
				{settled ? percent(row.fixed / settled) : '–'}
			</span>
		</div>
	);
}


/** What became of the bugs reviews found, by how bad they were. */
function Findings({ data }: { data: ReviewInsights }) {
	const widest = Math.max(0, ...data.bySeverity.map((row) => row.fixed + row.invalid + row.open));
	if (!widest) return null;
	return (
		<Card icon={Scale} title="What findings became" sub="by severity" label="What findings became" status={<Caption>precision</Caption>}>
			<CardSection ruled={false} className="pt-1">
				<Legend items={OUTCOMES.map((outcome) => ({ label: outcome.label, color: outcome.color, value: data.total[outcome.key] }))} />
				<div role="list" aria-label="Precision by severity" className="flex flex-col">
					{data.bySeverity.map((row) => (
						<div role="listitem" key={row.severity}>
							<SeverityRow row={row} widest={widest} />
						</div>
					))}
				</div>
			</CardSection>
		</Card>
	);
}

function OutcomeRow({ row, widest, name }: { row: InsightRow; widest: number; name: string }) {
	const share = row.findings / Math.max(1, widest);
	return (
		<div role="row" className="grid min-h-12 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1.5 border-t border-(--line) py-2 sm:grid-cols-[minmax(0,200px)_minmax(0,1fr)_56px_72px]">
			<div role="rowheader" className="flex min-w-0 flex-col">
				<span className="truncate text-small text-(--text)" title={row.key}>
					{name}
				</span>
				<span className="in-num truncate text-micro text-(--text-4)">
					{plural(row.reviews, 'review')} · {dollars(row.cost)}
				</span>
			</div>
			<div role="cell" className="order-last col-span-2 flex min-w-0 items-center gap-2 sm:order-none sm:col-span-1">
				<div className="min-w-0" style={{ width: `${Math.max(row.findings ? 6 : 0, share * 100)}%` }}>
					{row.findings ? (
						<SplitBar label={`${row.fixed} fixed, ${row.invalid} invalid, ${row.open} open`} legend={false} parts={OUTCOMES.map((outcome) => ({ ...outcome, value: row[outcome.key] }))} />
					) : null}
				</div>
				<span className="in-num shrink-0 text-micro text-(--text-3)">{row.findings ? plural(row.findings, 'bug') : 'no bugs'}</span>
			</div>
			<span role="cell" className="in-num text-right text-small text-(--text)" title="Fixed out of fixed and invalid">
				{percent(row.precision)}
			</span>
			<span role="cell" className="in-num hidden text-right text-small text-(--text-2) sm:block" title="Spent for each fixed bug">
				{money(row.costPerFixed)}
			</span>
		</div>
	);
}

function Table({ rows, first, name }: { rows: InsightRow[]; first: string; name: (key: string) => string }) {
	return (
		<div className="-mx-4 overflow-x-auto">
			<table className="w-full min-w-[640px] border-collapse text-small">
				<thead>
					<tr className="in-caption text-left">
						<th className="px-4 pb-1.5 font-medium">{first}</th>
						<th className="px-2 pb-1.5 text-right font-medium">Reviews</th>
						<th className="px-2 pb-1.5 text-right font-medium" title="Bugs found, flags left out">
							Bugs
						</th>
						<th className="px-2 pb-1.5 text-right font-medium">Fixed</th>
						<th className="px-2 pb-1.5 text-right font-medium">Invalid</th>
						<th className="px-2 pb-1.5 text-right font-medium" title="Fixed out of fixed and invalid">
							Precision
						</th>
						<th className="px-2 pb-1.5 text-right font-medium">Per review</th>
						<th className="px-2 pb-1.5 text-right font-medium">Per fixed bug</th>
						<th className="px-4 pb-1.5 text-right font-medium" title="Median from opening to merging">
							To merge
						</th>
					</tr>
				</thead>
				<tbody>
					{rows.map((row) => (
						<tr key={row.key} className="border-t border-(--line)">
							<td className="max-w-[220px] truncate px-4 py-2 text-(--text)" title={row.key}>
								{name(row.key)}
							</td>
							<td className="in-num px-2 py-2 text-right text-(--text-2)">{row.reviews}</td>
							<td className="in-num px-2 py-2 text-right text-(--text-2)">{row.findings}</td>
							<td className="in-num px-2 py-2 text-right text-(--text-2)">{row.fixed}</td>
							<td className="in-num px-2 py-2 text-right text-(--text-2)">{row.invalid}</td>
							<td className="in-num px-2 py-2 text-right text-(--text)">{percent(row.precision)}</td>
							<td className="in-num px-2 py-2 text-right text-(--text-2)">{money(row.costPerReview)}</td>
							<td className="in-num px-2 py-2 text-right text-(--text-2)">{money(row.costPerFixed)}</td>
							<td className="in-num px-4 py-2 text-right text-(--text-2)">{mergeTime(row.mergeHours)}</td>
						</tr>
					))}
				</tbody>
			</table>
		</div>
	);
}

/** Each repository or reviewer model side by side: what its findings became, how precise it was and what a fix cost. */
function Breakdown({ data }: { data: ReviewInsights }) {
	const [by, setBy] = useState<'repo' | 'reviewer'>('repo');
	const [table, setTable] = useState(false);
	const rows = by === 'repo' ? data.byRepo : data.byReviewer;
	const name = by === 'repo' ? (key: string) => key : modelName;
	const label = by === 'repo' ? 'By repository' : 'By reviewer model';
	const widest = Math.max(0, ...rows.map((row) => row.findings));
	if (!data.byRepo.length && !data.byReviewer.length) return null;
	return (
		<Card
			icon={Rows3}
			title="Breakdown"
			label={label}
			status={
				<div className="flex items-center gap-1.5">
					<Segmented label="Break down by" role="radiogroup">
						{(['repo', 'reviewer'] as const).map((entry) => (
							<SegmentedItem key={entry} role="radio" size="sm" on={by === entry} onClick={() => setBy(entry)}>
								{entry === 'repo' ? 'Repository' : 'Reviewer'}
							</SegmentedItem>
						))}
					</Segmented>
					<IconBtn icon={Table2} size="sm" label={table ? 'Show as bars' : 'Show as a table'} aria-pressed={table} onClick={() => setTable((on) => !on)} />
				</div>
			}
		>
			<CardSection ruled={false} className="pt-1">
				{table ? (
					<Table rows={rows} first={by === 'repo' ? 'Repository' : 'Reviewer'} name={name} />
				) : (
					<>
						<Legend items={OUTCOMES.map((outcome) => ({ label: outcome.label, color: outcome.color }))} />
						<div role="table" aria-label={label} className="flex flex-col">
							<div role="row" className="in-caption sr-only pb-1.5 sm:not-sr-only sm:grid sm:grid-cols-[minmax(0,200px)_minmax(0,1fr)_56px_72px] sm:gap-x-4">
								<span role="columnheader">{by === 'repo' ? 'Repository' : 'Reviewer'}</span>
								<span role="columnheader">Bugs found</span>
								<span role="columnheader" className="text-right">
									Precision
								</span>
								<span role="columnheader" className="text-right">
									Per fix
								</span>
							</div>
							{rows.map((row) => (
								<OutcomeRow key={row.key} row={row} widest={widest} name={name(row.key)} />
							))}
						</div>
					</>
				)}
			</CardSection>
		</Card>
	);
}


/** Reviews › Insights: whether Anton's reviews are worth what they cost, and whether its approval could be trusted. */
export function ReviewInsightsView({ onBack }: { onBack: () => void }) {
	const [days, setDays] = useState<number>(30);
	const insights = useQuery({ queryKey: ['review-insights', days], queryFn: () => api.reviewInsights(days), staleTime: 60_000 });
	const data = insights.data;
	return (
		<div className="flex min-h-0 min-w-0 flex-1 flex-col">
			<header className="flex h-11 shrink-0 items-center gap-2 border-b border-(--line) pr-3 pl-2 md:pl-4">
				<IconBtn icon={ChevronLeft} size="sm" label="Back to the list" className="md:hidden" onClick={onBack} />
				<span className="truncate text-body font-medium text-(--text)">Review insights</span>
				<span className="flex-1" />
				<Segmented label="Period" role="radiogroup">
					{DAYS.map((entry) => (
						<SegmentedItem key={entry} role="radio" size="sm" on={days === entry} onClick={() => setDays(entry)}>
							{entry} days
						</SegmentedItem>
					))}
				</Segmented>
			</header>
			<main className="min-h-0 flex-1 overflow-y-auto">
				<div className="flex w-full max-w-[1040px] flex-col gap-4 px-4 py-6 md:px-8">
					<PageHeading title="Review insights">How often Anton's findings turn out right, what a review and a fixed bug cost, and how long pull requests take to merge.</PageHeading>
					{insights.isPending ? (
						<Spinner size={13} />
					) : insights.isError || !data ? (
						<p className="m-0 text-small text-(--bad)">Could not load insights: {insights.error?.message}</p>
					) : data.total.reviews === 0 && data.total.findings === 0 ? (
						<EmptyState title={`No reviews in the last ${days} days`} body="Insights fill in as Anton reviews pull requests and you mark its findings fixed or invalid." />
					) : (
						<>
							<Overview data={data} />
							<Findings data={data} />
							<Breakdown data={data} />
						</>
					)}
				</div>
			</main>
		</div>
	);
}
