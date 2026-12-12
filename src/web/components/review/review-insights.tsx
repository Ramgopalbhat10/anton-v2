import { useQuery } from '@tanstack/react-query';
import { ChevronDown, ChevronLeft, Rows3, Scale, Table2, Target } from '@/lib/icons';
import { useId, useState } from 'react';
import { ArcDial, dayKey, lastDays } from '@/components/kit/charts';
import { DailyTrend } from '@/components/kit/daily-trend';
import { Caption, Card, CardFooter, CardSection, Segmented, SegmentedItem, SplitBar } from '@/components/kit/instrument';
import { cn } from '@/lib/utils';
import { EmptyState, Icon, IconBtn, Spinner } from '@/components/kit/signal';
import { PageHeading } from '@/components/settings/parts';
import { SEVERITY, SeverityBars } from '@/components/workspace/bugs';
import { api } from '@/lib/api';
import type { InsightRow, ReviewInsights, ShadowInsight } from '@/lib/api/workspace';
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
				'group relative flex min-w-0 flex-col justify-center gap-1.5 px-3 py-3 @4xl:gap-3 text-left outline-none focus-visible:z-10 focus-visible:shadow-(--focus)',
				open ? 'bg-(--bg-hover)' : 'bg-(--bg-surface) hover:bg-(--bg-hover)',
			)}
		>
			<span className="flex items-center gap-1">
				<Caption className="min-w-0 flex-1">{label}</Caption>
				<Icon icon={ChevronDown} size={12} className={cn('text-(--text-4) transition-transform group-hover:text-(--text-3)', open && 'rotate-180 text-(--text-3)')} />
			</span>
			<span className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
				<span className="in-figure text-h2 leading-[24px] text-(--text) @4xl:basis-full @4xl:text-h1 @4xl:leading-9">{value}</span>
				{note ? <span className="in-num text-micro text-(--text-3)">{note}</span> : null}
			</span>
			{open ? <span aria-hidden className="absolute inset-x-0 bottom-0 h-0.5 bg-(--accent)" /> : null}
		</button>
	);
}

type Detail = 'precision' | 'reviews' | 'spent' | 'perFix' | 'merge';

// The API uses a rolling period, which can include a partial day at each end.
function reviewDays(data: ReviewInsights) {
	const end = data.through ? new Date(`${data.through}T12:00:00`) : new Date(Date.parse(data.since) + data.days * 86_400_000);
	const span = lastDays(data.days, end);
	const first = [span[0], data.daily[0]?.day, data.outcomes[0]?.day].filter((day): day is string => Boolean(day)).sort()[0];
	const last = span[span.length - 1];
	const [year, month, date] = first.split('-').map(Number);
	const days: string[] = [];
	for (const day = new Date(year, month - 1, date, 12); dayKey(day) <= last; day.setDate(day.getDate() + 1)) days.push(dayKey(day));
	return days;
}

function DayChart({ data, metric }: { data: ReviewInsights; metric: 'reviews' | 'cost' }) {
	const days = reviewDays(data);
	const ranked = new Map<string, number>();
	for (const row of data.daily) ranked.set(row.repo, (ranked.get(row.repo) ?? 0) + row[metric]);
	const repos = [...ranked.keys()].sort((a, b) => ranked.get(b)! - ranked.get(a)!);
	const top = repos.slice(0, CHART_SERIES);
	const names = repos.length > top.length ? [...top, 'Other repositories'] : top;
	const series = names.map((name) => ({ name, values: days.map(() => 0) }));
	const totals = days.map(() => 0);
	for (const row of data.daily) {
		const i = days.indexOf(row.day);
		if (i < 0) continue;
		const repo = top.indexOf(row.repo);
		series[repo === -1 ? top.length : repo].values[i] += row[metric];
		totals[i] += row[metric];
	}
	const cost = metric === 'cost';
	return (
		<DailyTrend
			days={days}
			totals={totals}
			series={series}
			format={cost ? dollars : count}
			whole={!cost}
			formatAverage={cost ? dollars : (value) => String(Math.round(value * 10) / 10)}
			label={`${cost ? 'Spend on reviews' : 'Reviews posted'} per day over the last ${data.days} days, by repository`}
			summary={cost ? 'Spend by day' : 'Reviews by day'}
		/>
	);
}

function OutcomeChart({ data }: { data: ReviewInsights }) {
	const days = reviewDays(data);
	const series = OUTCOMES.map((outcome) => ({ name: outcome.label, values: days.map((day) => data.outcomes.find((row) => row.day === day && row.status === outcome.key)?.count ?? 0) }));
	const totals = days.map((_, i) => series.reduce((sum, row) => sum + row.values[i], 0));
	return (
		<DailyTrend
			days={days}
			totals={totals}
			series={series}
			colors={OUTCOMES.map((o) => o.color)}
			format={count}
			formatAverage={(value) => String(Math.round(value * 10) / 10)}
			whole
			label={`Bugs found per day over the last ${data.days} days, by whether they were fixed, found invalid or are still open`}
			summary="Findings by day"
		/>
	);
}

function PerFix({ data }: { data: ReviewInsights }) {
	const groups = [
		{ label: 'By repository', rows: data.byRepo, name: (key: string) => key },
		{ label: 'By reviewer model', rows: data.byReviewer, name: modelName },
	];
	const overall = data.total.costPerFixed;
	const difference = (row: InsightRow) => (row.costPerFixed === null || overall === null ? null : row.costPerFixed - overall);
	// The midpoint is the overall cost per fix, not the unweighted mean of the rows.
	const extent = Math.max(0, ...groups.flatMap((group) => group.rows.map((row) => Math.abs(difference(row) ?? 0))));
	return (
		<div className="in-num grid gap-x-8 gap-y-4 @3xl:grid-cols-2">
			{groups.map((group) => (
				<div key={group.label} className="min-w-0">
					<div className="in-caption flex justify-between gap-2 border-b border-(--line) pb-2">
						<span>{group.label}</span>
						<span>Per fix</span>
					</div>
					{group.rows.map((row) => {
						const delta = difference(row);
						return (
							<div key={row.key} className="grid grid-cols-[1fr_auto] items-center gap-x-2 gap-y-1 border-b border-(--line) py-2 text-small last:border-0 @sm:grid-cols-[1fr_7rem_4rem]">
								<div className="min-w-0">
									<div className="wrap-anywhere text-(--text)" title={row.key}>
										{group.name(row.key)}
									</div>
									<div className="text-micro text-(--text-3)">
										{plural(row.fixed, 'fix', 'fixes')} · {dollars(row.cost)} spent
									</div>
								</div>
								<div className="col-span-2 row-start-2 @sm:col-span-1 @sm:row-start-auto">
									{extent > 0 && delta !== null ? (
										<div className="relative flex h-4 items-center">
											<span className="sr-only">{delta === 0 ? 'At overall cost' : `${dollars(Math.abs(delta))} ${delta < 0 ? 'below' : 'above'} overall cost`}</span>
											<span className="absolute h-px w-full bg-(--line-strong)" />
											<span className={cn('absolute h-1.5 rounded-mark', delta < 0 ? 'right-1/2 bg-(--info)' : 'left-1/2 bg-(--data-1)')} style={{ width: `${(50 * Math.abs(delta)) / extent}%` }} />
											<span className="absolute left-1/2 h-3 w-px bg-(--text-3)" />
										</div>
									) : null}
								</div>
								<span className="text-right font-medium">{money(row.costPerFixed)}</span>
							</div>
						);
					})}
				</div>
			))}
			{extent > 0 ? (
				<div className="in-caption col-span-full flex flex-wrap justify-center gap-x-4">
					<span className="inline-flex items-center gap-1.5">
						<span className="size-2 rounded-mark bg-(--info)" />
						Below overall
					</span>
					<span className="inline-flex items-center gap-1.5">
						<span className="size-2 rounded-mark bg-(--data-1)" />
						Above overall
					</span>
				</div>
			) : null}
		</div>
	);
}

const BUCKETS = [
	{ label: '<1h', upTo: 1 },
	{ label: '1–4h', upTo: 4 },
	{ label: '4–24h', upTo: 24 },
	{ label: '1–3d', upTo: 72 },
	{ label: '3–7d', upTo: 168 },
	{ label: '7d+', upTo: Number.POSITIVE_INFINITY },
];

/** The median can fall between observations, even in an empty interval. */
function MergeTimes({ hours, median }: { hours: number[]; median: number | null }) {
	const counts = BUCKETS.map((bucket, index) => hours.filter((value) => value < bucket.upTo && (index === 0 || value >= BUCKETS[index - 1].upTo)).length);
	const medianAt = median === null ? -1 : BUCKETS.findIndex((bucket) => median < bucket.upTo);
	if (!hours.length) return <p className="in-caption">No merge times recorded in this period.</p>;
	const shade = (index: number) => `color-mix(in srgb, var(--accent-hover) ${100 - 14 * index}%, var(--bg-active))`;
	return (
		<div className="in-num flex flex-col gap-4">
			<div className="grid grid-cols-3 gap-2">
				{[1, 24, 168].map((limit) => (
					<div key={limit}>
						<div className="in-figure text-h2">{percent(hours.filter((h) => h < limit).length / hours.length)}</div>
						<span className="in-caption">Under {limit === 168 ? '7 days' : `${limit}h`}</span>
					</div>
				))}
			</div>
			<div aria-hidden className="flex h-3 gap-0.5">
				{counts.map((count, i) => (count > 0 ? <span key={BUCKETS[i].label} className="rounded-mark" style={{ flex: count, background: shade(i) }} /> : null))}
			</div>
			<div role="list" aria-label="Merged pull requests by time to merge" className="grid grid-cols-3 gap-y-3 @xl:grid-cols-6">
				{BUCKETS.map((bucket, index) => (
					<div role="listitem" key={bucket.label} aria-label={`${bucket.label}: ${counts[index]}`} className="flex flex-col gap-1 text-small">
						<span className="inline-flex items-center gap-1.5 text-(--text-2)">
							<span className="size-2 rounded-mark" style={{ background: shade(index) }} />
							{bucket.label}
						</span>
						<span className="font-medium">
							{counts[index]}
							{index === medianAt ? <span className="ml-1 text-micro text-(--accent-text)">Median</span> : null}
						</span>
					</div>
				))}
			</div>
		</div>
	);
}

const DETAILS: Record<Detail, { title: string; hint?: (data: ReviewInsights) => string }> = {
	precision: { title: 'Findings by the day they were found' },
	reviews: { title: 'Reviews by day' },
	spent: { title: 'Spend by day' },
	perFix: { title: 'What a fixed bug cost', hint: (data) => `${money(data.total.costPerFixed)} overall` },
	merge: { title: 'Time to merge', hint: (data) => `${plural(data.mergeHours.length, 'merge')} · ${mergeTime(data.total.mergeHours)} median` },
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
	const [detail, setDetail] = useState<Detail | null>('reviews');
	const panel = useId();
	const tile = (which: Detail) => ({ open: detail === which, controls: panel, onToggle: () => setDetail((current) => (current === which ? null : which)) });
	return (
		<Card
			icon={Target}
			title="Review performance"
			sub={`${data.days} days`}
			label="Overview"
			className="@container overflow-hidden"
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
			<div className="mx-px grid gap-px border-t border-(--line) bg-(--line) @xl:grid-cols-[190px_minmax(0,1fr)]">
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
					<span className="max-w-52 text-center text-micro text-(--text-3)">
						{settled ? `${total.fixed} fixed and ${total.invalid} invalid of ${plural(settled, 'settled finding')}` : 'No findings settled yet'}
						{total.open ? `, ${total.open} still open` : ''}
					</span>
					{detail === 'precision' ? <span aria-hidden className="absolute inset-x-0 bottom-0 h-0.5 bg-(--accent)" /> : null}
				</button>
				<div role="group" aria-label="Totals" className="grid grid-cols-2 gap-px @4xl:grid-cols-4">
					<Tile label="Reviews" value={String(total.reviews)} note={plural(total.pulls, 'pull request')} {...tile('reviews')} />
					<Tile label="Spent" value={dollars(total.cost)} note={total.costPerReview === null ? undefined : `${money(total.costPerReview)} a review`} {...tile('spent')} />
					<Tile
						label="Per fixed bug"
						value={money(total.costPerFixed)}
						note={total.fixed ? plural(total.fixed, 'fix', 'fixes') : undefined}
						title="What reviews cost for each finding that was fixed"
						{...tile('perFix')}
					/>
					<Tile
						label="Median to merge"
						value={mergeTime(total.mergeHours)}
						note={`${total.merged} of ${total.pulls} merged`}
						title="From opening to merging, over the merged pull requests"
						{...tile('merge')}
					/>
				</div>
			</div>
			<div id={panel} role="region" aria-label={detail ? DETAILS[detail].title : 'Detail'} hidden={!detail}>
				{detail === 'spent' || detail === 'reviews' || detail === 'precision' ? (
					<div className="border-t border-(--line) pt-3">
						<DetailBody key={`${data.days}-${detail}`} data={data} detail={detail} />
					</div>
				) : detail ? (
					<CardSection label={DETAILS[detail].title} hint={DETAILS[detail].hint?.(data)}>
						<DetailBody data={data} detail={detail} />
					</CardSection>
				) : null}
			</div>
		</Card>
	);
}

/** Settled findings alone determine precision. Use one intensity scale for every outcome and severity. */
function Findings({ data }: { data: ReviewInsights }) {
	const peak = Math.max(0, ...data.bySeverity.flatMap((row) => OUTCOMES.map((outcome) => row[outcome.key])));
	if (!peak) return null;
	const total = data.total.findings;
	const columns = 'grid grid-cols-[4.25rem_repeat(3,minmax(0,1fr))_3rem] items-center gap-1 @md:grid-cols-[6rem_repeat(3,minmax(0,1fr))_5rem] @md:gap-2';
	return (
		<Card icon={Scale} title="Finding outcomes" sub="by severity" label="What findings became" className="@container">
			<CardSection ruled={false} className="grid grid-cols-1 items-center gap-x-8 gap-y-4 pt-1 @2xl:grid-cols-[14rem_minmax(0,1fr)]">
				<div className="flex flex-col gap-3">
					<div className="flex items-baseline gap-1.5">
						<span className="in-figure text-h1">{total}</span>
						<Caption>findings</Caption>
					</div>
					<SplitBar label="Findings by outcome" legend={false} parts={OUTCOMES.map((outcome) => ({ ...outcome, value: data.total[outcome.key] }))} />
					<div className="in-num grid grid-cols-3 gap-x-2 @2xl:grid-cols-1 @2xl:gap-y-2">
						{OUTCOMES.map(({ label, key, color }) => (
							<div key={key} className="flex flex-wrap items-center gap-1.5 text-small">
								<span className="size-2 rounded-mark" style={{ background: color }} />
								<span className="text-(--text-2)">{label}</span>
								<span className="font-medium @2xl:ml-auto">{data.total[key]}</span>
								<span className="hidden w-10 text-right text-(--text-3) @2xl:inline">{percent(data.total[key] / total)}</span>
							</div>
						))}
					</div>
				</div>
				<div className="in-num flex min-w-0 flex-col gap-1 text-center text-small @md:gap-2">
					<div className={cn(columns, 'text-micro text-(--text-3)')}>
						<span className="text-left">Severity</span>
						{OUTCOMES.map((o) => (
							<span key={o.key}>{o.label}</span>
						))}
						<span className="text-right">Precision</span>
					</div>
					<div role="list" aria-label="Precision by severity" className="flex flex-col gap-1 @md:gap-2">
						{data.bySeverity.map((row) => {
							const settled = row.fixed + row.invalid;
							return (
								<div role="listitem" className={columns} key={row.severity}>
									<span className="flex items-center gap-1 text-(--text-2) @md:gap-2">
										<SeverityBars severity={row.severity} decorative />
										{SEVERITY[row.severity].label}
									</span>
									{OUTCOMES.map(({ label, key, color }) => (
										<span
											key={key}
											className={cn('rounded-control py-2 font-medium', !row[key] && 'bg-(--bg-hover) text-(--text-4)')}
											style={row[key] ? { background: `color-mix(in srgb, ${color} ${10 + (32 * row[key]) / peak}%, var(--bg-surface))` } : undefined}
										>
											<span className="sr-only">{label}: </span>
											{row[key] || '–'}
										</span>
									))}
									<span className="text-right" title={settled ? `${row.fixed} of ${settled} settled were fixed` : 'None settled'}>
										<span className="sr-only">Precision: </span>
										{settled ? percent(row.fixed / settled) : '–'}
									</span>
								</div>
							);
						})}
					</div>
				</div>
			</CardSection>
		</Card>
	);
}

const breakdownGrid = '@xl:grid @xl:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_4rem_4rem] @xl:items-center @xl:gap-x-4';

function OutcomeRow({ row, name }: { row: InsightRow; name: string }) {
	const fixed = row.findings ? (100 * row.fixed) / row.findings : 0;
	const settled = row.findings ? (100 * (row.fixed + row.invalid)) / row.findings : 0;
	return (
		<div role="row" className={cn('in-num grid grid-cols-2 items-center gap-y-2 border-t border-(--line) py-3 text-small', breakdownGrid)}>
			<div role="rowheader" className="col-span-2 flex min-w-0 items-center gap-3 @xl:col-span-1">
				<span
					aria-hidden
					className="flex size-9 shrink-0 items-center justify-center rounded-full"
					style={{ background: row.findings ? `conic-gradient(var(--ok) ${fixed}%, var(--warn) ${fixed}% ${settled}%, var(--text-4) ${settled}%)` : 'var(--bg-active)' }}
				>
					<span className="flex size-7 items-center justify-center rounded-full bg-(--bg-surface) text-micro text-(--text)">{row.findings}</span>
				</span>
				<span className="flex min-w-0 flex-col gap-0.5">
					<span className="wrap-anywhere text-(--text)" title={row.key}>
						{name}
					</span>
					<span className="text-micro text-(--text-3)">
						{plural(row.reviews, 'review')} · {dollars(row.cost)}
					</span>
				</span>
			</div>
			<div role="cell" className="col-span-2 flex items-center justify-between gap-2 @xl:col-span-1 @xl:grid @xl:grid-cols-3">
				<span className="sr-only">{plural(row.findings, 'finding')}</span>
				{OUTCOMES.map(({ key, color, label }) => (
					<span key={key} className="inline-flex items-center gap-1 text-(--text-2)">
						<span className="size-2 rounded-full" style={{ background: color }} />
						<span className="text-micro text-(--text-3) @xl:sr-only">{label} </span>
						{row[key]}
					</span>
				))}
			</div>
			<span role="cell" className="@xl:text-right" title="Fixed out of fixed and invalid">
				<span className="text-micro text-(--text-3) @xl:hidden">Precision </span>
				{percent(row.precision)}
			</span>
			<span role="cell" className="text-right text-(--text-2)" title="Spent for each fixed bug">
				<span className="text-micro text-(--text-3) @xl:hidden">Per fix </span>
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

	if (!data.byRepo.length && !data.byReviewer.length) return null;
	return (
		<Card
			icon={Rows3}
			title="Breakdown"
			className="@container [&>header]:flex-wrap"
			label={label}
			status={
				<div className="flex items-center gap-1.5 @max-xs:basis-full">
					<Segmented label="Break down by" role="radiogroup">
						{(['repo', 'reviewer'] as const).map((entry) => (
							<SegmentedItem key={entry} role="radio" size="sm" on={by === entry} onClick={() => setBy(entry)}>
								{entry === 'repo' ? 'Repository' : 'Reviewer'}
							</SegmentedItem>
						))}
					</Segmented>
					<IconBtn icon={Table2} size="sm" label={table ? 'Show as charts' : 'Show as a table'} aria-pressed={table} onClick={() => setTable((on) => !on)} />
				</div>
			}
		>
			<CardSection ruled={false} className="pt-1">
				{table ? (
					<Table rows={rows} first={by === 'repo' ? 'Repository' : 'Reviewer'} name={name} />
				) : (
					<>
						<div role="table" aria-label={label} className="flex flex-col">
							<div role="row" className={cn('in-caption sr-only pb-2 @xl:not-sr-only', breakdownGrid)}>
								<span role="columnheader">{by === 'repo' ? 'Repository' : 'Reviewer'}</span>
								<span role="columnheader" className="grid grid-cols-3 gap-2">
									{OUTCOMES.map((o) => (
										<span key={o.key}>{o.label}</span>
									))}
								</span>
								<span role="columnheader" className="text-right">
									Precision
								</span>
								<span role="columnheader" className="text-right">
									Per fix
								</span>
							</div>
							{rows.map((row) => (
								<OutcomeRow key={row.key} row={row} name={name(row.key)} />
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
					<PageHeading title="Review insights">Track findings, review costs and time to merge.</PageHeading>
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
