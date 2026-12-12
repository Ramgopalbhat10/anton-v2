import { useId, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { niceTicks, shortDay } from './charts';
import { CardSection } from './instrument';
import { DATA_COLORS } from './data-colors';
import { cn } from '@/lib/utils';

/** One tab stop per timeline. A tap keeps the reading in place until focus moves. */
export function useDayCursor(days: string[]) {
	const [cursor, setIndex] = useState<number | null>(null);
	const last = days.length - 1;
	const index = cursor === null ? null : Math.min(cursor, last);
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

export const cursorStyle = 'relative touch-pan-y cursor-crosshair rounded-control outline-none focus-visible:shadow-(--focus)';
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

type TrendProps = {
	days: string[];
	totals: number[];
	label: string;
	summary: ReactNode;
	format: (value: number) => string;
	formatAverage?: (value: number) => string;
	whole?: boolean;
	cap?: number | null;
	series?: { name: string; values: number[] }[];
	colors?: readonly (string | undefined)[];
};

/** Values and any detail series share a dense calendar, including days with no activity. */
export function DailyTrend({ days, totals, label, summary, format, formatAverage = format, whole, cap, series, colors = DATA_COLORS }: TrendProps) {
	const fillId = useId();
	const { index, props } = useDayCursor(days);
	const last = days.length - 1;
	const labels = [0, 1, 2, 3, 4].map((i) => Math.round((last * i) / 4));
	const peak = Math.max(...totals);
	const busiest = totals.lastIndexOf(peak);
	// A distant spending cap would flatten the entire chart.
	const limit = cap && peak >= cap * 0.4 ? cap : null;
	const max = Math.max(peak, limit ?? 0, whole ? 1 : 0.002);
	const step = niceTicks(max, whole)[1];
	const ticks = max <= step * 1.5 && (!whole || step % 2 === 0) ? [0, step / 2, step, step * 1.5] : [0, step, step * 2];
	const top = ticks[ticks.length - 1];
	const x = (i: number) => ((i + 0.5) / days.length) * 100;
	const y = (value: number) => 100 - (value / top) * 100;
	const line = trendPath(totals.map(y), x);
	// Only draw complete weeks. Zero-usage days still count toward the average.
	const averages = totals.slice(6).map((_, i) => totals.slice(i, i + 7).reduce((a, b) => a + b, 0) / 7);
	const selected = index ?? (peak ? busiest : days.length - 1);
	const average = averages[selected - 6];
	return (
		<>
			<CardSection ruled={false} className="pt-1">
				<div className="in-num flex flex-wrap items-baseline justify-between gap-x-4 gap-y-2 text-small text-(--text-3)">
					<div className="basis-full @xl:basis-auto">{summary}</div>
					<div aria-live="polite" className="grid grid-cols-1 items-center gap-x-3 gap-y-1 @[21rem]:grid-cols-[9.5rem_8.5rem]">
						<span className="inline-flex items-center gap-1.5">
							<span className="size-2 rounded-full bg-(--accent-hover)" />
							<span>
								{index === null && peak > 0 ? 'Peak · ' : ''}
								{shortDay(days[selected])}
							</span>
							<span className="font-medium text-(--text)" aria-label={format(totals[selected])}>
								{format(totals[selected])}
							</span>
						</span>
						{averages.length > 1 ? (
							<span className="inline-flex items-center gap-1.5" title="Average per day over the 7 days ending on the selected date">
								<span className="w-3 border-t border-dashed border-(--text-2)" />
								7-day avg
								<span className="font-medium text-(--text)">{average === undefined ? '—' : formatAverage(average)}</span>
							</span>
						) : null}
					</div>
				</div>
				<div className="in-chart mt-4 mb-6 ml-11 h-36 min-w-0 @lg:h-44">
					<div {...props} aria-label={label} className={cn(cursorStyle, 'h-full')}>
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
							{averages.length > 1 ? <path d={trendPath(averages.map(y), x, 6)} stroke="var(--text-3)" strokeDasharray="4 4" strokeWidth={1.25} vectorEffect="non-scaling-stroke" /> : null}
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
							{labels.map((i, position) => (
								<span
									key={i}
									className={cn('absolute whitespace-nowrap', i === last ? 'right-0' : i === 0 ? 'left-0' : '-translate-x-1/2', position % 2 === 1 && 'hidden @md:inline')}
									style={i && i !== last ? { left: `${x(i)}%` } : undefined}
								>
									{i === last ? 'Today' : shortDay(days[i])}
								</span>
							))}
						</div>
					</div>
				</div>
			</CardSection>
			{series?.length ? (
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
		</>
	);
}
