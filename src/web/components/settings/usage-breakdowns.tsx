import { useState } from 'react';
import { DATA_COLORS } from '@/components/kit/data-colors';
import { Card, CardFooter, CardSection } from '@/components/kit/instrument';
import { Icon } from '@/components/kit/signal';
import type { SpendRow, UsageView } from '@/lib/api/settings';
import { dollars, tokens } from '@/lib/format';
import { ChevronDown, Coins, Folder } from '@/lib/icons';
import { cn } from '@/lib/utils';

const share = (value: number, total: number) => (total ? value / total : 0);
const percent = (value: number) => (value > 0 && value < 0.01 ? '<1%' : value < 1 && value > 0.99 ? '>99%' : `${Math.round(value * 100)}%`);
const tokenTotal = (rows: SpendRow[]) => rows.reduce((sum, row) => sum + row.tokens, 0);
const spendTotal = (rows: SpendRow[]) => rows.reduce((sum, row) => sum + row.cost, 0);

// Plan calls have no per-token price. Keep them in the ranking even when spend is zero.
const rank = <Row extends SpendRow>(rows: Row[]) => [...rows].sort((a, b) => b.tokens - a.tokens || b.cost - a.cost);

/** The 30-day leaders can differ from this month's. Keep matching models the same colour in both charts. */
export function modelPalette(rows: SpendRow[], label: (key: string | null) => string, names: string[]) {
	const monthly = rank(rows)
		.slice(0, DATA_COLORS.length)
		.map((row) => label(row.key));
	const spare = DATA_COLORS.filter((_, i) => !names.includes(monthly[i]));
	return names.map((name) => DATA_COLORS[monthly.indexOf(name)] ?? spare.shift());
}

function useRanking(rows: SpendRow[], keepPaid: boolean) {
	const [expanded, setExpanded] = useState(false);
	const total = tokenTotal(rows);
	const spend = spendTotal(rows);
	const ranked = rank(rows);
	// Models with very few tokens can account for most of the bill on a subscription-heavy project.
	const tail = total ? ranked.filter((row, i) => i >= 5 && row.tokens / total < 0.01 && !(keepPaid && row.cost > 0)) : [];
	const hidden = new Set(!expanded && tail.length > 1 ? tail : []);
	const visible = ranked.filter((row) => !hidden.has(row));
	const toggle =
		tail.length > 1 ? (
			<button
				type="button"
				aria-expanded={expanded}
				onClick={() => setExpanded(!expanded)}
				className="-mx-2 mt-1 flex min-h-8 flex-wrap items-center gap-x-2 rounded-control px-2 text-left text-small text-(--text-3) outline-none hover:bg-(--bg-hover) hover:text-(--text-2) focus-visible:shadow-(--focus)"
			>
				<Icon icon={ChevronDown} size={12} className={cn('transition-transform', expanded && 'rotate-180')} />
				<span>{expanded ? 'Show fewer' : `${tail.length} more under 1% each`}</span>
				{expanded ? null : (
					<span className="in-num ml-auto text-micro">
						{tokens(tokenTotal(tail))} tokens · {dollars(spendTotal(tail))}
					</span>
				)}
			</button>
		) : null;
	return { total, spend, ranked, visible, toggle };
}

const color = (index: number) => DATA_COLORS[index % DATA_COLORS.length];

function ModelRing({ ranked, total, active, onPreview }: { ranked: SpendRow[]; total: number; active?: SpendRow; onPreview: (row?: SpendRow) => void }) {
	let offset = 0;
	return (
		<div className="relative mx-auto size-44 shrink-0 @xl:size-52" aria-hidden>
			<svg viewBox="0 0 200 200" className="size-full" onPointerLeave={() => onPreview()}>
				{Array.from({ length: 100 }, (_, i) => (
					<path key={i} d={`M100 2v${i % 10 ? 3 : 6}`} transform={`rotate(${i * 3.6} 100 100)`} stroke={i % 10 ? 'var(--line-strong)' : 'var(--text-3)'} />
				))}
				<g transform="rotate(-90 100 100)" fill="none" strokeWidth={22}>
					{ranked.map((row, i) => {
						const length = share(row.tokens, total) * 100;
						const start = offset;
						offset += length;
						if (!length) return null;
						const gap = length === 100 ? 0 : Math.min(0.6, length / 4);
						return (
							<circle
								key={String(row.key)}
								cx={100}
								cy={100}
								r={75}
								pathLength={100}
								stroke={color(i)}
								strokeDasharray={`${length - gap} 100`}
								strokeDashoffset={-start - gap / 2}
								strokeWidth={active === row ? 28 : 22}
								opacity={!active || active === row ? 1 : 0.32}
								className="motion-safe:transition-[opacity,stroke-width]"
								onPointerEnter={() => onPreview(row)}
							/>
						);
					})}
				</g>
			</svg>
			<div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-1">
				<span className="in-figure text-h1 leading-8">{active ? percent(share(active.tokens, total)) : tokens(total)}</span>
				<span className="in-caption">{active ? `${tokens(active.tokens)} tokens` : 'Total tokens'}</span>
			</div>
		</div>
	);
}

export function ModelUsage({ rows, modelName, planOf, keepPaid = false }: { rows: SpendRow[]; modelName: (id: string | null) => string; planOf: (id: string | null) => boolean; keepPaid?: boolean }) {
	const { total, spend, ranked, visible, toggle } = useRanking(rows, keepPaid);
	const colors = new Map(ranked.map((row, i) => [row, color(i)]));
	const [preview, setPreview] = useState<SpendRow>();
	const [pinned, setPinned] = useState<string | null>();
	const active = preview ? ranked.find((row) => row.key === preview.key) : visible.find((row) => row.key === pinned);
	return (
		<Card
			icon={Coins}
			title="By model"
			sub="this month"
			className="@container"
			label="By model"
			status={
				rows.length ? (
					<span className="in-caption in-num">
						{dollars(spend)}
						<span className="hidden @sm:inline"> spent</span>
					</span>
				) : null
			}
			footer={<CardFooter caption="Each response counts toward the model that answered, including calls from helpers and the decision model." />}
		>
			<CardSection ruled={false} className={cn('pt-1', total > 0 && 'grid grid-cols-1 items-center gap-x-8 @2xl:grid-cols-[14rem_1fr]')}>
				{!rows.length ? <p className="in-caption">No model usage this month.</p> : null}
				{total ? <ModelRing ranked={ranked} total={total} active={active} onPreview={setPreview} /> : null}
				<div className="in-num flex min-w-0 flex-col text-small leading-4">
					{visible.map((row) => (
						<button
							key={String(row.key)}
							type="button"
							aria-pressed={row.key === pinned}
							disabled={!total}
							onPointerEnter={() => setPreview(row)}
							onPointerLeave={() => setPreview(undefined)}
							onFocus={() => setPreview(row)}
							onBlur={() => setPreview(undefined)}
							onClick={() => {
								setPinned(row.key === pinned ? undefined : row.key);
								setPreview(undefined);
							}}
							className={cn(
								'-mx-2 grid grid-cols-[auto_1fr_2rem_4rem] items-center gap-x-2 rounded-control px-2 py-1.5 text-left outline-none focus-visible:shadow-(--focus) @lg:grid-cols-[auto_1fr_6rem_3rem_4rem]',
								active === row && 'bg-(--bg-hover)',
							)}
						>
							<span className="size-2 rounded-mark" style={{ background: colors.get(row) }} />
							<span className="min-w-0 text-pretty wrap-anywhere text-(--text)" title={row.key ?? undefined}>
								{modelName(row.key)}
							</span>
							<span className="col-start-2 row-start-2 text-micro text-(--text-3) @lg:col-auto @lg:row-auto @lg:text-right">{tokens(row.tokens)} tokens</span>
							<span className="text-right font-medium">{percent(share(row.tokens, total))}</span>
							<span className="text-right text-(--text-3)">{row.cost === 0 && planOf(row.key) ? 'Plan' : dollars(row.cost)}</span>
						</button>
					))}
					{toggle}
				</div>
			</CardSection>
		</Card>
	);
}

const repoName = (row: SpendRow) => (row.key === '' ? 'Chats' : (row.key ?? 'Removed repository'));

export function UsageComparison<Row extends SpendRow>({ rows, title, icon, name }: { rows: Row[]; title: string; icon: typeof Folder; name: (row: Row) => string }) {
	const [expanded, setExpanded] = useState(false);
	const [preview, setPreview] = useState<SpendRow>();
	const [pinned, setPinned] = useState<string | null>();
	const active = preview ? preview.key : pinned;
	const byTokens = rank(rows);
	const bySpend = [...byTokens].sort((a, b) => b.cost - a.cost);
	// A small share of tokens can still be a large share of the bill. Keep both sets of leaders visible.
	const leaders = new Set([...byTokens.slice(0, 5), ...bySpend.slice(0, 5)]);
	const more = rows.length - leaders.size;
	const columns = [
		{ label: 'Tokens', field: 'tokens', sum: tokenTotal(rows), format: tokens, sorted: byTokens, tone: 'var(--data-1)' },
		{ label: 'Spend', field: 'cost', sum: spendTotal(rows), format: dollars, sorted: bySpend, tone: 'var(--info)' },
	] as const;
	return (
		<Card icon={icon} title={title} sub="this month" className="@container" label={title}>
			{!rows.length ? (
				<CardSection ruled={false} className="pt-1">
					<p className="in-caption">No repository or chat usage this month.</p>
				</CardSection>
			) : (
				<div className="in-num grid grid-cols-1 @xl:grid-cols-2">
					{columns.map(({ label, field, sum, format, sorted, tone }) => {
						const visible = expanded ? sorted : sorted.filter((row) => leaders.has(row));
						const shade = (i: number) => `color-mix(in srgb, ${tone} ${Math.max(28, 100 - 17 * i)}%, var(--bg-active))`;
						return (
							<section key={field} aria-label={label} className="min-w-0 px-4 pt-1 pb-3 last:border-t last:border-(--line) last:pt-4 @xl:last:border-t-0 @xl:last:border-l @xl:last:pt-1">
								<div className="flex items-baseline justify-between text-body font-medium">
									<h3>{label}</h3>
									<span className="in-figure text-h3">{format(sum)}</span>
								</div>
								<div aria-hidden className="mt-3 mb-2 flex h-2 overflow-hidden rounded-mark bg-(--bg-active)">
									{visible.map((row, i) =>
										row[field] > 0 ? (
											<span
												key={row.key}
												onPointerEnter={() => setPreview(row)}
												onPointerLeave={() => setPreview(undefined)}
												className={cn('shadow-[inset_-2px_0_var(--bg-surface)] last:shadow-none motion-safe:transition-opacity', active !== undefined && active !== row.key && 'opacity-35')}
												style={{ width: `${share(row[field], sum) * 100}%`, background: shade(i) }}
											/>
										) : null,
									)}
								</div>
								{visible.map((row, i) => (
									<button
										type="button"
										key={row.key}
										aria-pressed={pinned === row.key}
										onPointerEnter={() => setPreview(row)}
										onPointerLeave={() => setPreview(undefined)}
										onFocus={() => setPreview(row)}
										onBlur={() => setPreview(undefined)}
										onClick={() => {
											setPinned(pinned === row.key ? undefined : row.key);
											setPreview(undefined);
										}}
										className={cn(
											'-mx-2 flex min-h-8 w-[calc(100%+1rem)] items-center gap-2 rounded-control px-2 py-1 text-left text-small outline-none focus-visible:shadow-(--focus)',
											active === row.key && 'bg-(--bg-hover)',
										)}
									>
										<span className="size-2 shrink-0 rounded-full" style={{ background: shade(i) }} />
										<span className="min-w-0 flex-1 wrap-anywhere text-(--text-2)">{name(row)}</span>
										<span className="font-medium">{format(row[field])}</span>
										<span className="w-9 text-right text-(--text-3)">{sum ? percent(row[field] / sum) : '—'}</span>
									</button>
								))}
							</section>
						);
					})}
				</div>
			)}
			{more > 0 ? (
				<CardSection className="py-1">
					<button
						type="button"
						className="sg-btn sg-btn--ghost sg-btn--xs self-start"
						aria-expanded={expanded}
						onClick={() => {
							setExpanded(!expanded);
							setPinned(undefined);
						}}
					>
						<Icon icon={ChevronDown} size={12} className={cn('transition-transform', expanded && 'rotate-180')} />
						{expanded ? 'Show fewer' : `Show ${more} more`}
					</button>
				</CardSection>
			) : null}
		</Card>
	);
}

export function UsageBreakdowns({ usage, modelName, planOf }: { usage: UsageView; modelName: (id: string | null) => string; planOf: (id: string | null) => boolean }) {
	return (
		<>
			<ModelUsage rows={usage.byModel} modelName={modelName} planOf={planOf} />
			<UsageComparison rows={usage.byRepo} title="By repository" icon={Folder} name={repoName} />
		</>
	);
}
