import { useId, useMemo, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { lastDays, niceTicks, shortDay } from '@/components/kit/charts';
import { Card, CardFooter, CardSection, Figure, Segmented, SegmentedItem, Status } from '@/components/kit/instrument';
import { Icon } from '@/components/kit/signal';
import { ModelLogo } from '@/components/marks/model-marks';
import type { PlanUsage, UsageView } from '@/lib/api/settings';
import { age, dollars, tokens } from '@/lib/format';
import { ArrowUpRight, CalendarDays, CreditCard } from '@/lib/icons';
import { cn } from '@/lib/utils';
import { modelPalette } from './usage-breakdowns';

type ModelName = (id: string | null) => string;
type Series = { name: string; values: number[]; total: number };
const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);

function historyDays(usage: UsageView) {
	// Parse at local noon: a bare ISO date is UTC midnight and can land on the previous day.
	if (usage.through) return lastDays(30, new Date(`${usage.through}T12:00:00`));
	// Older snapshots have no window end. Shift the browser window only if it excludes returned rows.
	const days = lastDays(30);
	const keys = [...usage.daily, ...(usage.plans ?? []).flatMap((plan) => plan.daily)].map((row) => row.day).sort();
	const latest = keys.at(-1);
	if (latest && latest > days[29]) return lastDays(30, new Date(`${latest}T12:00:00`));
	if (keys[0] < days[0]) {
		const end = new Date(`${keys[0]}T12:00:00`);
		end.setDate(end.getDate() + 29);
		return lastDays(30, end);
	}
	return days;
}

/** Keep quiet days in the same column across plans and both metrics. */
function modelHistory(days: string[], entries: { day: string; name: string; value: number }[]) {
	const models = new Map<string, Series>();
	let total = 0;
	for (const { day, name, value } of entries) {
		// The server selects the rows to count. The date axis only determines where to plot them.
		total += value;
		const index = days.indexOf(day);
		if (index < 0 || value <= 0) continue;
		const series = models.get(name) ?? { name, values: Array(days.length).fill(0), total: 0 };
		series.values[index] += value;
		series.total += value;
		models.set(name, series);
	}
	const ranked = [...models.values()].sort((a, b) => b.total - a.total);
	const series = ranked.slice(0, 4);
	const rest = ranked.slice(4);
	if (rest.length) {
		const values = days.map((_, i) => sum(rest.map((row) => row.values[i])));
		series.push({ name: 'Other models', values, total: sum(values) });
	}
	const totals = days.map((_, i) => sum(series.map((row) => row.values[i])));
	return { series, totals, total, peak: Math.max(...totals) };
}

/** One tab stop per timeline. A tap keeps the reading in place until focus moves. */
function useDayCursor(days: string[]) {
	const [index, setIndex] = useState<number | null>(null);
	const last = days.length - 1;
	const select = (i: number) => setIndex(Math.max(0, Math.min(last, i)));
	function point(event: PointerEvent<HTMLDivElement>) {
		const { left, width } = event.currentTarget.getBoundingClientRect();
		if (width) select(Math.floor(((event.clientX - left) / width) * days.length));
	}
	function onKeyDown(event: KeyboardEvent) {
		switch (event.key) {
			case 'ArrowLeft':
				select((index ?? last) - 1);
				break;
			case 'ArrowRight':
				select((index ?? last) + 1);
				break;
			case 'Home':
				select(0);
				break;
			case 'End':
				select(last);
				break;
			case 'Escape':
				if (index === null) return;
				event.stopPropagation();
				setIndex(null);
				break;
			default:
				return;
		}
		event.preventDefault();
	}
	return {
		index,
		props: {
			role: 'figure',
			tabIndex: 0,
			'aria-description': 'Use the left and right arrow keys to inspect each day.',
			onKeyDown,
			onPointerMove: point,
			onPointerDown: (event: PointerEvent<HTMLDivElement>) => {
				// Blur the previous timeline before setting a shared cursor, including on touch.
				event.currentTarget.focus({ preventScroll: true });
				point(event);
			},
			onPointerLeave: (event: PointerEvent) => {
				if (event.pointerType !== 'touch') setIndex(null);
			},
			onFocus: () => setIndex((i) => i ?? last),
			onBlur: () => setIndex(null),
		},
	};
}

const cursorStyle = 'relative touch-pan-y cursor-crosshair rounded-control outline-none focus-visible:shadow-(--focus)';
const intensity = (share: number) => (share ? `color-mix(in srgb, var(--data-1) ${18 + 82 * Math.sqrt(share)}%, var(--bg-active))` : 'var(--bg-active)');

function Plans({ plans, days, modelName }: { plans: PlanUsage[]; days: string[]; modelName: ModelName }) {
	const { index, props } = useDayCursor(days);
	const data = useMemo(
		() =>
			plans.map((plan) => ({
				plan,
				...modelHistory(
					days,
					plan.daily.map((row) => ({ day: row.day, name: modelName(row.model), value: row.tokens })),
				),
			})),
		[plans, days, modelName],
	);
	const peak = Math.max(...data.map((row) => row.peak));
	const [inspecting, setInspecting] = useState('');
	return (
		<Card
			icon={CreditCard}
			title="Plans"
			sub="tokens"
			className="@container"
			status={
				peak ? (
					<div className="in-chart flex items-center gap-1" title="Daily tokens, from zero to the busiest day on any plan">
						<span className="mr-1 hidden @md:inline">Last 30 days</span>0{' '}
						{[0, 0.05, 0.25, 0.55, 1].map((share) => (
							<span key={share} className="size-2 rounded-mark" style={{ background: intensity(share) }} />
						))}{' '}
						{tokens(peak)}
					</div>
				) : null
			}
			footer={<CardFooter caption="API prices estimate the cost of Anton’s calls without a plan. Check each provider for remaining limits." />}
		>
			{data.map(({ plan, totals, series }) => {
				const limited = plan.limitHitAt && Date.now() - new Date(plan.limitHitAt).getTime() < 24 * 3600_000;
				const current = index !== null && inspecting === plan.id;
				return (
					<CardSection key={plan.id} className="grid grid-cols-1 items-center gap-x-5 gap-y-2 @lg:grid-cols-[1fr_11rem] @2xl:grid-cols-[11rem_1fr_11rem]">
						<div className="col-span-full flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 @2xl:col-span-1">
							<ModelLogo model={`${plan.gateway}/`} size={20} />
							<span className="min-w-0 truncate text-body font-medium text-(--text)">{plan.name}</span>
							{plan.usagePage ? (
								<a className="sg-btn sg-btn--ghost sg-btn--xs" href={plan.usagePage} target="_blank" rel="noreferrer" aria-label={`Limits in ${plan.name}`}>
									Limits <Icon icon={ArrowUpRight} size={12} />
								</a>
							) : null}
							<div className="ml-auto @2xl:ml-0 @2xl:basis-full @2xl:pl-0.5">
								{limited ? <Status tone="danger">Limit reached {age(plan.limitHitAt!)} ago</Status> : plan.connected ? <Status tone="success">Connected</Status> : <Status>Not connected</Status>}
							</div>
						</div>
						<div className="in-chart min-w-0" onFocus={() => setInspecting(plan.id)} onKeyDown={() => setInspecting(plan.id)}>
							<div className="flex flex-wrap justify-between gap-x-2">
								<span>
									{index === null ? 'Today' : shortDay(days[index])} <span className="text-(--text)">{tokens(index === null ? plan.tokens.today : totals[index])}</span>
								</span>
								<span>
									Last 7 days <span className="text-(--text)">{tokens(plan.tokens.week)}</span>
								</span>
							</div>
							<div
								{...props}
								aria-label={`Tokens on the ${plan.name} plan per day over the last 30 days, by model`}
								className={cn(cursorStyle, 'my-1 flex h-7 items-center')}
								onPointerEnter={() => setInspecting(plan.id)}
							>
								{totals.map((total, i) => (
									<span key={days[i]} className="flex-1 px-px">
										<span className={cn('block h-5 rounded-mark', index === i && 'outline outline-(--text)')} style={{ background: intensity(peak ? total / peak : 0) }} />
									</span>
								))}
								<div aria-live="polite" className={current ? 'in-pop pointer-events-none absolute bottom-full left-1/2 z-10 w-60 max-w-full -translate-x-1/2 space-y-1 px-3 py-2' : 'sr-only'}>
									{current ? (
										<>
											<div className="flex justify-between text-(--text)">
												{shortDay(days[index])} <span>{tokens(totals[index])} tokens</span>
											</div>
											{series
												.filter((row) => row.values[index])
												.map((row) => (
													<div key={row.name} className="flex justify-between gap-2 text-(--text-2)">
														<span className="truncate">{row.name}</span>
														{tokens(row.values[index])}
													</div>
												))}
										</>
									) : null}
								</div>
							</div>
							<div className="flex justify-between">
								<span>{shortDay(days[0])}</span>
								<span>Today</span>
							</div>
						</div>
						<div className="in-num flex items-end justify-between gap-2 text-micro leading-4 text-(--text-3)">
							<div>
								This month
								<Figure value={tokens(plan.tokens.month)} size="md" />
								{plan.calls.toLocaleString()} calls
							</div>
							<div className="self-start text-right" title="Estimated API cost for this month, including cached input at its lower price. You pay nothing per token on the plan.">
								At API prices
								<div className="text-body leading-6 font-medium text-(--text-2)">{plan.apiValue === null ? 'Unknown' : `≈ ${dollars(plan.apiValue)}`}</div>
							</div>
						</div>
					</CardSection>
				);
			})}
		</Card>
	);
}

/** Monotone cubic interpolation on equally spaced days. Flatten at extrema so a quiet day never dips below zero. */
function trendPath(heights: number[], x: (index: number) => number, start = 0) {
	const slopes = heights.map((height, i) => {
		const before = height - heights[i - 1];
		const after = heights[i + 1] - height;
		if (i === 0) return after;
		if (i === heights.length - 1) return before;
		return before * after > 0 ? (2 * before * after) / (before + after) : 0;
	});
	let path = `M${x(start)},${heights[0]}`;
	for (let i = 1; i < heights.length; i++) {
		const end = start + i;
		path += ` C${x(end - 2 / 3)},${heights[i - 1] + slopes[i - 1] / 3} ${x(end - 1 / 3)},${heights[i] - slopes[i] / 3} ${x(end)},${heights[i]}`;
	}
	return path;
}

function Daily({ usage, days, modelName, cap }: { usage: UsageView; days: string[]; modelName: ModelName; cap: number | null }) {
	const fillId = useId();
	const [metric, setMetric] = useState<'tokens' | 'spend'>('tokens');
	const { index, props } = useDayCursor(days);
	const { series, totals, total, peak } = useMemo(
		() =>
			modelHistory(
				days,
				usage.daily.map((row) => ({ day: row.day, name: modelName(row.model), value: metric === 'tokens' ? row.tokens : row.cost })),
			),
		[days, usage.daily, modelName, metric],
	);
	const colors = useMemo(
		() =>
			modelPalette(
				usage.byModel,
				modelName,
				series.map((row) => row.name),
			),
		[usage.byModel, modelName, series],
	);
	const format = metric === 'tokens' ? tokens : dollars;
	const busiest = totals.indexOf(peak);
	// A distant spending cap would flatten the entire chart.
	const limit = metric === 'spend' && cap && peak >= cap * 0.4 ? cap : null;
	const max = Math.max(peak, limit ?? 0);
	const step = niceTicks(max, metric === 'tokens')[1];
	const ticks = max <= step * 1.5 && (metric === 'spend' || step % 2 === 0) ? [0, step / 2, step, step * 1.5] : [0, step, step * 2];
	const top = ticks[ticks.length - 1];
	const x = (i: number) => ((i + 0.5) / days.length) * 100;
	const y = (value: number) => 100 - (value / top) * 100;
	const line = trendPath(totals.map(y), x);
	// Only draw complete weeks. Zero-usage days still count toward the average.
	const averages = totals.slice(6).map((_, i) => sum(totals.slice(i, i + 7)) / 7);
	const selected = index ?? busiest;
	const average = averages[selected - 6];
	return (
		<Card
			icon={CalendarDays}
			title="By day"
			sub={
				<>
					<span className="@xs:hidden">30d</span>
					<span className="hidden @xs:inline">30 days</span>
				</>
			}
			className="@container"
			status={
				<Segmented label="Show" role="radiogroup">
					{(['tokens', 'spend'] as const).map((entry) => (
						<SegmentedItem key={entry} role="radio" size="sm" on={metric === entry} onClick={() => setMetric(entry)}>
							{entry === 'tokens' ? 'Tokens' : 'Spend'}
						</SegmentedItem>
					))}
				</Segmented>
			}
		>
			<CardSection ruled={false} className="pt-1">
				{!total ? (
					<p className="in-caption col-span-full">{metric === 'tokens' ? 'No model calls in 30 days' : 'Nothing spent in 30 days'}</p>
				) : (
					<>
						<div className="in-num flex flex-wrap items-baseline justify-between gap-x-4 gap-y-2 text-small text-(--text-3)">
							<span className="basis-full @xl:basis-auto">
								<span className="in-figure mr-1 text-h2 text-(--text)">{format(total)}</span>
								{metric === 'tokens' ? ' tokens' : ''} in 30 days
							</span>
							<div aria-live="polite" className="grid grid-cols-1 items-center gap-x-3 gap-y-1 @[21rem]:grid-cols-[9.5rem_8.5rem]">
								<span className="inline-flex items-center gap-1.5">
									<span className="size-2 rounded-full bg-(--accent-hover)" />
									<span>
										{index === null ? 'Peak · ' : ''}
										{shortDay(days[selected])}
									</span>
									<span className="font-medium text-(--text)" aria-label={format(totals[selected])}>
										{format(totals[selected])}
									</span>
								</span>
								<span className="inline-flex items-center gap-1.5" title="Average per day over the 7 days ending on the selected date">
									<span className="w-3 border-t border-dashed border-(--text-2)" />
									7-day avg
									<span className="font-medium text-(--text)">{average === undefined ? '—' : format(metric === 'tokens' ? Math.round(average) : average)}</span>
								</span>
							</div>
						</div>
						<div className="in-chart mt-4 mb-6 ml-11 h-36 min-w-0 @lg:h-44">
							<div {...props} aria-label={`${metric === 'tokens' ? 'Tokens' : 'Spend'} per day over the last 30 days, by model`} className={cn(cursorStyle, 'h-full')}>
								{ticks.map((tick) => (
									<div key={tick} className="absolute w-full border-t border-(--line)" style={{ top: `${y(tick)}%` }}>
										<span className="absolute right-full mr-2 -translate-y-1/2">{format(tick)}</span>
									</div>
								))}
								<svg aria-hidden viewBox="0 0 100 100" preserveAspectRatio="none" fill="none" className="absolute inset-0 size-full overflow-visible text-(--accent-hover)">
									<defs>
										<linearGradient id={fillId} x2="0" y2="1">
											<stop stopColor="currentColor" stopOpacity={0.26} />
											<stop offset="1" stopColor="currentColor" stopOpacity={0.015} />
										</linearGradient>
									</defs>
									<path d={`${line} V100 H${x(0)} Z`} fill={`url(#${fillId})`} />
									<path d={trendPath(averages.map(y), x, 6)} stroke="var(--text-3)" strokeDasharray="4 4" strokeWidth={1.25} vectorEffect="non-scaling-stroke" />
									<path d={line} stroke="currentColor" strokeWidth={2} strokeLinecap="round" vectorEffect="non-scaling-stroke" />
								</svg>
								{limit ? (
									<div className="absolute w-full border-t border-dashed border-(--warn) text-right text-(--warn)" style={{ top: `${y(limit)}%` }}>
										<span className="absolute right-0 bottom-0">Cap {format(limit)}</span>
									</div>
								) : null}
								<div className="absolute h-full border-l border-dashed border-(--text-3)" style={{ left: `${x(selected)}%` }}>
									<span
										className="absolute -ml-px size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-(--bg-surface) bg-(--accent-hover) ring-4 ring-(--accent-soft)"
										style={{ top: `${y(totals[selected])}%` }}
									/>
								</div>
								<div className="absolute top-full mt-2 w-full">
									{[0, 7, 14, 21, 29].map((i) => (
										<span
											key={i}
											className={cn('absolute whitespace-nowrap', i === 29 ? 'right-0' : i === 0 ? 'left-0' : '-translate-x-1/2', (i === 7 || i === 21) && 'hidden @md:inline')}
											style={i && i !== 29 ? { left: `${x(i)}%` } : undefined}
										>
											{i === 29 ? 'Today' : shortDay(days[i])}
										</span>
									))}
								</div>
							</div>
						</div>
					</>
				)}
			</CardSection>
			{total ? (
				<CardSection className="in-num grid grid-cols-1 gap-x-5 gap-y-1 text-small @lg:grid-cols-2 @3xl:grid-cols-[repeat(auto-fit,minmax(0,1fr))]">
					{series.map(({ name, values }, i) => (
						<div key={name} className="flex min-w-0 items-center justify-between gap-2 @3xl:flex-col @3xl:items-start @3xl:gap-1">
							<span className="flex min-w-0 max-w-full items-center gap-1.5 text-(--text-3)">
								<span className="size-2 shrink-0 rounded-mark" style={{ background: colors[i] }} />
								<span className="truncate" title={name}>
									{name}
								</span>
							</span>
							<span className="font-medium">{values[selected] ? format(values[selected]) : '—'}</span>
						</div>
					))}
				</CardSection>
			) : null}
		</Card>
	);
}

export function UsageHistory({ usage, cap, modelName }: { usage: UsageView; cap: number | null; modelName: ModelName }) {
	const days = useMemo(() => historyDays(usage), [usage]);
	const plans = usage.plans?.filter((plan) => plan.connected || plan.tokens.month > 0);
	return (
		<>
			{plans?.length ? <Plans plans={plans} days={days} modelName={modelName} /> : null}
			<Daily usage={usage} days={days} cap={cap} modelName={modelName} />
		</>
	);
}
