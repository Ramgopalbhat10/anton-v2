import { useQuery } from '@tanstack/react-query';
import { ChevronLeft } from '@/lib/icons';
import { useState } from 'react';
import { Segmented, SegmentedItem } from '@/components/kit/instrument';
import { cn } from '@/lib/utils';
import { EmptyState, IconBtn, Spinner } from '@/components/kit/signal';
import { PageHeading } from '@/components/settings/parts';
import { api } from '@/lib/api';
import type { InsightRow, ShadowInsight } from '@/lib/api/workspace';
import { dollars } from '@/lib/format';

const DAYS = [7, 30, 90] as const;

const percent = (value: number | null) => (value === null ? '–' : `${Math.round(value * 100)}%`);
const money = (value: number | null) => (value === null ? '–' : dollars(value));

/** Hours under two days, days past. */
export function mergeTime(hours: number | null): string {
	if (hours === null) return '–';
	if (hours < 1) return `${Math.max(1, Math.round(hours * 60))}m`;
	if (hours < 48) return `${Math.round(hours * 10) / 10}h`;
	return `${Math.round((hours / 24) * 10) / 10}d`;
}

type Stat = { label: string; value: string | number; tone?: 'ok' | 'warn'; title?: string };

/** Figures side by side that wrap to two a row on a phone, so none is cut. */
function Stats({ label, stats, wide = 'sm:grid-cols-5' }: { label: string; stats: Stat[]; wide?: string }) {
	return (
		<dl aria-label={label} className={cn('in-card m-0 grid grid-cols-2 gap-px overflow-hidden bg-(--line)', wide)}>
			{stats.map((stat) => (
				<div key={stat.label} title={stat.title} className="flex min-w-0 flex-col gap-0.5 bg-(--bg-surface) px-4 py-3 last:odd:col-span-2 sm:last:odd:col-span-1">
					<dd className={cn('in-figure m-0 text-h3 leading-[20px]', stat.tone === 'ok' && 'text-(--ok)', stat.tone === 'warn' && 'text-(--warn)')}>{stat.value}</dd>
					<dt className="text-micro leading-4 text-(--text-3)">{stat.label}</dt>
				</div>
			))}
		</dl>
	);
}

/** A model id as people say it: the last part of its path. */
const modelName = (id: string) => (id === 'unknown' ? 'Unknown' : (id.split('/').pop() ?? id));

function Table({ label, first, rows, name = (key) => key }: { label: string; first: string; rows: InsightRow[]; name?: (key: string) => string }) {
	if (!rows.length) return null;
	return (
		<section aria-label={label} className="flex flex-col gap-2">
			<h2 className="m-0 px-0.5 text-body-lg font-medium">{label}</h2>
			<div className="in-card overflow-x-auto">
				<table className="w-full min-w-[640px] border-collapse text-small">
					<thead>
						<tr className="in-caption text-left">
							<th className="px-4 pt-3 pb-1.5 font-medium">{first}</th>
							<th className="px-2 pt-3 pb-1.5 text-right font-medium">Reviews</th>
							<th className="px-2 pt-3 pb-1.5 text-right font-medium" title="Bugs found, flags left out">Bugs</th>
							<th className="px-2 pt-3 pb-1.5 text-right font-medium">Fixed</th>
							<th className="px-2 pt-3 pb-1.5 text-right font-medium">Invalid</th>
							<th className="px-2 pt-3 pb-1.5 text-right font-medium" title="Fixed out of fixed and invalid">Precision</th>
							<th className="px-2 pt-3 pb-1.5 text-right font-medium">Per review</th>
							<th className="px-2 pt-3 pb-1.5 text-right font-medium">Per fixed bug</th>
							<th className="px-4 pt-3 pb-1.5 text-right font-medium" title="Median from opening to merging">To merge</th>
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
		</section>
	);
}

function Shadow({ shadow }: { shadow: ShadowInsight }) {
	if (!shadow.verdicts) return null;
	return (
		<section aria-label="Shadow approval" className="flex flex-col gap-2">
			<h2 className="m-0 px-0.5 text-body-lg font-medium">Shadow approval</h2>
			<p className="m-0 max-w-[72ch] px-0.5 text-small text-(--text-3)">What Anton would have done after its last review of each pull request, held against what people merged. It never approves.</p>
			<Stats
				label="Shadow approval figures"
				wide="sm:grid-cols-4"
				stats={[
					{ label: `would approve, of ${shadow.verdicts}`, value: shadow.wouldApprove },
					{ label: 'merged as it approved', value: shadow.mergedAsIs, tone: 'ok', title: 'Merged at the very head Anton would have approved' },
					{ label: 'changed before merging', value: shadow.changedAfter, title: 'Anton would have approved, but more commits came before the merge' },
					{ label: 'merged though it would not', value: shadow.heldBack, tone: shadow.heldBack ? 'warn' : undefined, title: 'People merged a head Anton would not have approved' },
				]}
			/>
		</section>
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
				<span className="text-body font-medium text-(--text)">Review insights</span>
				<span className="flex-1" />
				<Segmented label="Period" role="radiogroup">
					{DAYS.map((count) => (
						<SegmentedItem key={count} role="radio" size="sm" on={days === count} onClick={() => setDays(count)}>
							{count} days
						</SegmentedItem>
					))}
				</Segmented>
			</header>
			<main className="min-h-0 flex-1 overflow-y-auto">
				<div className="flex w-full max-w-[1040px] flex-col gap-6 px-5 py-6 md:px-8">
					<PageHeading title="Review insights">How often Anton's findings turn out right, what a review and a fixed bug cost, and how long pull requests take to merge.</PageHeading>
					{insights.isPending ? (
						<Spinner size={13} />
					) : insights.isError || !data ? (
						<p className="m-0 text-small text-(--bad)">Could not load insights: {insights.error?.message}</p>
					) : data.total.reviews === 0 && data.total.findings === 0 ? (
						<EmptyState title={`No reviews in the last ${days} days`} body="Insights fill in as Anton reviews pull requests and you mark its findings fixed or invalid." />
					) : (
						<>
							<Stats
								label="Totals"
								stats={[
									{ label: 'reviews', value: data.total.reviews },
									{ label: 'spent on reviews', value: dollars(data.total.cost) },
									{ label: 'precision', value: percent(data.total.precision), title: `${data.total.fixed} fixed, ${data.total.invalid} invalid, ${data.total.open} open` },
									{ label: 'per fixed bug', value: money(data.total.costPerFixed) },
									{ label: 'median to merge', value: mergeTime(data.total.mergeHours), title: `${data.total.merged} of ${data.total.pulls} merged` },
								]}
							/>
							<Shadow shadow={data.shadow} />
							<Table label="By repository" first="Repository" rows={data.byRepo} />
							<Table label="By reviewer model" first="Reviewer" rows={data.byReviewer} name={modelName} />
						</>
					)}
				</div>
			</main>
		</div>
	);
}
