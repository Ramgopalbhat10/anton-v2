import { useState } from 'react';
import { DATA_COLORS } from '@/components/kit/data-colors';
import { Card, CardFooter, CardSection } from '@/components/kit/instrument';
import { Icon } from '@/components/kit/signal';
import type { SpendRow, UsageView } from '@/lib/api/settings';
import { dollars, tokens } from '@/lib/format';
import { ChevronDown, Coins, Folder, FolderMinus, MessageSquare } from '@/lib/icons';
import { cn } from '@/lib/utils';

const share = (value: number, total: number) => (total ? value / total : 0);
const percent = (value: number) => (value > 0 && value < 0.01 ? '<1%' : value < 1 && value > 0.99 ? '>99%' : `${Math.round(value * 100)}%`);
const tokenTotal = (rows: SpendRow[]) => rows.reduce((sum, row) => sum + row.tokens, 0);
const spendTotal = (rows: SpendRow[]) => rows.reduce((sum, row) => sum + row.cost, 0);

// Plan calls have no per-token price. Keep them in the ranking even when spend is zero.
const rank = (rows: SpendRow[]) => [...rows].sort((a, b) => b.tokens - a.tokens || b.cost - a.cost);

/** The 30-day leaders can differ from this month's. Keep matching models the same colour in both charts. */
export function modelPalette(rows: SpendRow[], label: (key: string | null) => string, names: string[]) {
	const monthly = rank(rows).slice(0, DATA_COLORS.length).map((row) => label(row.key));
	const spare = DATA_COLORS.filter((_, i) => !names.includes(monthly[i]));
	return names.map((name) => DATA_COLORS[monthly.indexOf(name)] ?? spare.shift());
}

function useRanking(rows: SpendRow[]) {
	const [expanded, setExpanded] = useState(false);
	const total = tokenTotal(rows);
	const spend = spendTotal(rows);
	const ranked = rank(rows);
	const tail = total ? ranked.filter((row, i) => i >= 5 && row.tokens / total < 0.01) : [];
	const visible = !expanded && tail.length > 1 ? ranked.slice(0, -tail.length) : ranked;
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

function Models({ rows, modelName, planOf }: { rows: SpendRow[]; modelName: (id: string | null) => string; planOf: (id: string | null) => boolean }) {
	const { total, spend, ranked, visible, toggle } = useRanking(rows);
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
					{visible.map((row, i) => (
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
							<span className="size-2 rounded-mark" style={{ background: color(i) }} />
							<span className="min-w-0 text-pretty wrap-anywhere text-(--text)">{modelName(row.key)}</span>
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

const tokenDot = 'inline-block size-2.5 shrink-0 rounded-full bg-(--data-1)';
const spendDot = 'inline-block size-1.5 shrink-0 rotate-45 bg-(--data-2)';

function Repositories({ rows }: { rows: SpendRow[] }) {
	const { total, spend, visible, toggle } = useRanking(rows);
	return (
		<Card icon={Folder} title="By repository" sub="this month" className="@container" label="By repository">
			<CardSection ruled={false} className="gap-0 pt-1">
				{!rows.length ? (
					<p className="in-caption">No repository or chat usage this month.</p>
				) : (
					<div className="in-caption in-num mb-2 flex flex-wrap items-center gap-x-5 gap-y-1">
						<span className="inline-flex items-center gap-2">
							<span className={tokenDot} />
							Tokens · {tokens(total)}
						</span>
						<span className="inline-flex items-center gap-2">
							<span className={spendDot} />
							Spend · {dollars(spend)}
						</span>
					</div>
				)}
				{visible.map((row) => {
					const volume = share(row.tokens, total);
					const cost = share(row.cost, spend);
					const name = row.key === '' ? 'Chats' : (row.key ?? 'Removed repository');
					return (
						<div key={String(row.key)} className="in-num grid grid-cols-1 items-center gap-x-6 gap-y-1 border-t border-(--line) py-3 text-small @xl:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)_8rem]">
							<span className="flex min-w-0 items-center gap-2">
								<Icon icon={row.key === '' ? MessageSquare : row.key === null ? FolderMinus : Folder} size={14} className="shrink-0 text-(--text-3)" />
								<span className="min-w-0 wrap-anywhere">{name}</span>
							</span>
							<div aria-hidden className="relative mx-1.5 flex h-6 items-center justify-between">
								<div className="absolute w-full border-t border-(--line-strong)" />
								{Array.from({ length: 21 }, (_, i) => (
									<span key={i} className={cn('w-px bg-(--line-strong)', i % 5 ? 'h-1' : 'h-3')} />
								))}
								{total && spend ? <span className="absolute h-0.5 bg-(--data-1) opacity-60" style={{ left: `${Math.min(volume, cost) * 100}%`, width: `${Math.abs(volume - cost) * 100}%` }} /> : null}
								{total ? <span className={cn(tokenDot, 'absolute -translate-x-1/2')} style={{ left: `${volume * 100}%` }} /> : null}
								{spend ? <span className={cn(spendDot, 'absolute -translate-x-1/2')} style={{ left: `${cost * 100}%` }} /> : null}
							</div>
							<div className="flex flex-wrap justify-between gap-x-3 gap-y-1 text-micro @xl:flex-col">
								<span className="flex items-center gap-2">
									<span className={tokenDot} />
									{tokens(row.tokens)}
									<span className="sr-only"> tokens, </span>
									<span className="ml-auto text-(--text-3)">{percent(volume)}</span>
								</span>
								<span className="flex items-center gap-2">
									<span className={cn(spendDot, 'mx-0.5')} />
									{dollars(row.cost)}
									<span className="sr-only"> spent, </span>
									<span className="ml-auto text-(--text-3)">{spend ? percent(cost) : '—'}</span>
								</span>
							</div>
						</div>
					);
				})}
				{toggle}
			</CardSection>
		</Card>
	);
}

export function UsageBreakdowns({ usage, modelName, planOf }: { usage: UsageView; modelName: (id: string | null) => string; planOf: (id: string | null) => boolean }) {
	return (
		<>
			<Models rows={usage.byModel} modelName={modelName} planOf={planOf} />
			<Repositories rows={usage.byRepo} />
		</>
	);
}
