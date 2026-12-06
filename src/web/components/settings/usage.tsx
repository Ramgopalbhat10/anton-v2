import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Activity, ArrowUpRight, CalendarDays, ChevronDown, Coins, CreditCard, Folder, Gauge } from '@/lib/icons';
import { type ReactNode, useMemo, useState } from 'react';
import { dayKey, lastDays, shortDay, StackedDaysChart, type StackRow } from '@/components/kit/charts';
import { DATA_COLORS } from '@/components/kit/data-colors';
import { Card, CardFooter, CardSection, Figure, Segmented, SegmentedItem, ShareRow, SplitBar, StatRow, Status, TickGauge, usedTone } from '@/components/kit/instrument';
import { useModels } from '@/lib/models';
import { Btn, Icon } from '@/components/kit/signal';
import { api } from '@/lib/api';
import type { Budget, Limits, PlanUsage, SpendRow, UsageView } from '@/lib/api/settings';
import { age, dollars, tokens } from '@/lib/format';
import { FIELD, Note, PageHeading, SaveState } from './parts';
import { cn } from '@/lib/utils';

const toInput = (value: number | null) => (value === null ? '' : String(value));
const fromInput = (value: string) => (value.trim() === '' ? null : Math.max(0, Number(value)));

/** The series the daily chart stacks: the biggest models, then everything else as one. */
const CHART_SERIES = 4;

/** How many rows of a breakdown always show before its long tail folds. */
const TAIL_FROM = 5;

/** Without `limits` it holds its place, disabled, until they load; give it a new `key` then, so it starts from them. */
function Caps({ limits, failed, onRetry }: { limits: Limits | null; failed?: Error | null; onRetry?: () => void }) {
	const queryClient = useQueryClient();
	const [daily, setDaily] = useState(() => toInput(limits?.dailyUsd ?? null));
	const [task, setTask] = useState(() => toInput(limits?.taskUsd ?? null));
	const loading = limits === null;
	const save = useMutation({
		mutationFn: () => api.setLimits({ dailyUsd: fromInput(daily), taskUsd: fromInput(task) }),
		onMutate: async () => {
			await queryClient.cancelQueries({ queryKey: ['budget'] });
			const prev = queryClient.getQueryData<Budget>(['budget']);
			if (prev) {
				queryClient.setQueryData<Budget>(['budget'], {
					...prev,
					limits: { dailyUsd: fromInput(daily), taskUsd: fromInput(task) },
				});
			}
			return prev;
		},
		onError: (_, __, prev) => {
			if (prev !== undefined) queryClient.setQueryData(['budget'], prev);
		},
		onSuccess: (budget) => queryClient.setQueryData(['budget'], budget),
	});
	const invalid = [daily, task].some((value) => value.trim() !== '' && !(Number(value) >= 0));
	return (
		<form
			onSubmit={(event) => {
				event.preventDefault();
				if (!invalid && !loading) save.mutate();
			}}
		>
			<Card
				icon={Gauge}
				title="Spending caps"
				sub="what stops the agent"
				as="div"
				footer={
					<CardFooter
						caption={
							loading && failed ? (
								<span className="text-small text-(--bad)">Could not load the caps: {failed.message}</span>
							) : invalid ? (
								<span className="text-small text-(--bad)">Use a dollar amount, or leave it empty for no cap.</span>
							) : save.isSuccess || save.isError ? (
								<SaveState pending={save.isPending} success={save.isSuccess} error={save.error} />
							) : (
								'Empty means no cap'
							)
						}
					>
						{loading && failed ? (
							<Btn type="button" size="sm" onClick={onRetry}>
								Try again
							</Btn>
						) : (
							<Btn type="submit" size="sm" variant="primary" disabled={loading || save.isPending || invalid}>
								{save.isPending ? 'Saving…' : 'Save caps'}
							</Btn>
						)}
					</CardFooter>
				}
			>
				<CardSection ruled={false} className="pt-0">
					<Note info="Anton stops the reply that crossed it and takes no new messages until the next day or until you raise it. Automations start nothing while today's cap is reached.">
						A reached cap stops the agent.
					</Note>
					<div className="grid gap-3 sm:grid-cols-2">
						<label className="flex flex-col gap-1.5">
							<span className="in-caption">Per day, all tasks</span>
							<span className="relative flex items-center">
								<span className="in-num pointer-events-none absolute left-2.5 text-body text-(--text-4)">$</span>
								<input inputMode="decimal" value={daily} onChange={(event) => setDaily(event.target.value)} disabled={loading} placeholder={loading ? '' : 'No cap'} className={`${FIELD} in-num w-full pl-6`} />
							</span>
						</label>
						<label className="flex flex-col gap-1.5">
							<span className="in-caption">Per task</span>
							<span className="relative flex items-center">
								<span className="in-num pointer-events-none absolute left-2.5 text-body text-(--text-4)">$</span>
								<input inputMode="decimal" value={task} onChange={(event) => setTask(event.target.value)} disabled={loading} placeholder={loading ? '' : 'No cap'} className={`${FIELD} in-num w-full pl-6`} />
							</span>
						</label>
					</div>
				</CardSection>
			</Card>
		</form>
	);
}

const today = () => new Date().toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' });

/** A card's frame at the height it has once loaded (a daily cap set, no models in the legend), so the cards below it stay put. */
function LoadingCard({ icon, title, sub, height, children }: { icon: typeof Coins; title: string; sub: string; height: number; children: ReactNode }) {
	return (
		<Card icon={icon} title={title} sub={sub} footer={<CardFooter />}>
			<CardSection ruled={false} className="pt-1">
				<div aria-hidden className="flex flex-col gap-3" style={{ height }}>
					{children}
				</div>
			</CardSection>
		</Card>
	);
}

function Allowance({ usage, budget }: { usage: UsageView; budget: Budget }) {
	const cap = budget.limits.dailyUsd;
	const used = cap ? usage.today / cap : 0;
	const month = new Date(usage.since).toLocaleDateString([], { month: 'long' });
	const dayOfMonth = new Date().getDate();
	const activeDays = new Set(usage.daily.filter((row) => row.cost > 0 && row.day >= dayKey(new Date(usage.since))).map((row) => row.day)).size;
	return (
		<Card
			icon={Activity}
			title="Today"
			sub={today()}
			status={
				cap === null ? (
					<Status>No daily cap</Status>
				) : used >= 1 ? (
					<Status tone="danger">Cap reached</Status>
				) : (
					<Status tone={usedTone(used)}>{Math.round(used * 100)}% used</Status>
				)
			}
			footer={<CardFooter caption={cap === null ? 'No daily cap is set' : used >= 1 ? 'New messages wait until tomorrow or a higher cap' : 'Resets at midnight, server time'} />}
		>
			<CardSection ruled={false} className="pt-1">
				<div className="flex flex-wrap items-end justify-between gap-3">
					<div className="flex flex-col gap-1">
						<span className="in-caption">{cap === null ? 'Spent' : 'Remaining'}</span>
						<Figure size="xl" value={cap === null ? dollars(usage.today) : dollars(Math.max(0, cap - usage.today))} tone={used >= 1 ? 'danger' : undefined} />
					</div>
					{cap !== null ? (
						<div className="in-num flex gap-4 text-micro text-(--text-3)">
							<span>
								SPENT <span className="text-(--text)">{dollars(usage.today)}</span>
							</span>
							<span>
								CAP <span className="text-(--text)">${cap}</span>
							</span>
						</div>
					) : null}
				</div>
				{cap !== null ? (
					<TickGauge
						label="Today's spend against the daily cap"
						value={usage.today}
						max={cap}
						tone={usedTone(used)}
						ticks={64}
						markers={[
							{ at: usage.today, label: 'spent', tone: usedTone(used) },
							{ at: cap * 0.8, label: '80%', tone: 'warning' },
						]}
						scale={['$0', `$${(cap / 2).toFixed(cap < 10 ? 1 : 0)}`, `$${cap}`]}
					/>
				) : null}
			</CardSection>
			<StatRow
				stats={[
					{ label: `since ${month} 1`, value: dollars(usage.month) },
					{ label: 'per active day', value: activeDays ? dollars(usage.month / activeDays) : '$0', title: `${activeDays} of ${dayOfMonth} days had spend` },
					{ label: 'cap per task', value: budget.limits.taskUsd === null ? 'None' : `$${budget.limits.taskUsd}` },
				]}
			/>
		</Card>
	);
}

type Metric = 'tokens' | 'spend';

function stacked(entries: Array<{ day: string; name: string; value: number }>): { rows: StackRow[]; series: string[] } {
	const totals = new Map<string, number>();
	for (const entry of entries) totals.set(entry.name, (totals.get(entry.name) ?? 0) + entry.value);
	const ranked = [...totals.entries()]
		.filter(([, value]) => value > 0)
		.sort((a, b) => b[1] - a[1])
		.map(([name]) => name);
	const top = ranked.slice(0, CHART_SERIES);
	const topSet = new Set(top);
	const named = ranked.length > CHART_SERIES ? [...top, 'Other models'] : top;
	const merged = new Map<string, StackRow>();
	for (const entry of entries) {
		if (entry.value <= 0) continue;
		const series = topSet.has(entry.name) ? entry.name : 'Other models';
		const key = `${entry.day} ${series}`;
		const row = merged.get(key) ?? { day: entry.day, series, value: 0 };
		row.value += entry.value;
		merged.set(key, row);
	}
	return { rows: [...merged.values()], series: named };
}

/** Plan models count in tokens, since they cost nothing per token. */
function Daily({ usage, cap, modelName }: { usage: UsageView; cap: number | null; modelName: (id: string | null) => string }) {
	const [metric, setMetric] = useState<Metric>('tokens');
	const days = useMemo(() => lastDays(30), []);
	const { rows, series } = useMemo(
		() => stacked(usage.daily.map((row) => ({ day: row.day, name: modelName(row.model), value: metric === 'tokens' ? row.tokens : row.cost }))),
		[usage.daily, modelName, metric],
	);
	const format = metric === 'tokens' ? tokens : dollars;
	const total = rows.reduce((sum, row) => sum + row.value, 0);
	const busiest = [...days].sort((a, b) => sum(rows, b) - sum(rows, a))[0];
	return (
		<Card
			icon={CalendarDays}
			title="By day"
			sub="last 30 days · by model"
			status={
				<Segmented label="Show" role="radiogroup">
					{(['tokens', 'spend'] as const).map((entry) => (
						<SegmentedItem key={entry} role="radio" size="sm" on={metric === entry} onClick={() => setMetric(entry)}>
							{entry === 'tokens' ? 'Tokens' : 'Spend'}
						</SegmentedItem>
					))}
				</Segmented>
			}
			footer={
				<CardFooter
					caption={
						total > 0 ? (
							<span className="in-caption">
								{format(total)} in 30 days · busiest {shortDay(busiest)} · {format(sum(rows, busiest))}
							</span>
						) : metric === 'spend' ? (
							'Nothing spent in 30 days'
						) : (
							'No model calls in 30 days'
						)
					}
				/>
			}
		>
			<CardSection ruled={false} className="pt-1">
				{series.length ? (
					<div className="flex flex-wrap gap-x-4 gap-y-1">
						{series.map((name, index) => (
							<span key={name} className="inline-flex items-center gap-1.5 text-micro text-(--text-3)">
								<span className="size-2 rounded-mark" style={{ background: DATA_COLORS[index] }} />
								{name}
							</span>
						))}
					</div>
				) : null}
				<StackedDaysChart
					rows={rows}
					days={days}
					series={series.length ? series : ['Usage']}
					format={format}
					label={`${metric === 'tokens' ? 'Tokens' : 'Spend'} per day over the last 30 days, by model`}
					limit={metric === 'spend' && cap ? { value: cap, label: 'cap' } : null}
					height={184}
				/>
			</CardSection>
		</Card>
	);
}

/** The vendor does not share how much of the plan is left, so the card links to where it does. */
function Plan({ plan, modelName }: { plan: PlanUsage; modelName: (id: string | null) => string }) {
	const days = useMemo(() => lastDays(30), []);
	const { rows, series } = useMemo(() => stacked(plan.daily.map((row) => ({ day: row.day, name: modelName(row.model), value: row.tokens }))), [plan.daily, modelName]);
	const limitRecent = plan.limitHitAt !== null && Date.now() - new Date(plan.limitHitAt).getTime() < 24 * 3600_000;
	return (
		<Card
			icon={CreditCard}
			title={`${plan.name} plan`}
			sub="as Anton used it"
			status={
				limitRecent ? (
					<Status tone="danger">Limit reached {age(plan.limitHitAt!)} ago</Status>
				) : plan.connected ? (
					<Status tone="success" pulse>
						Connected
					</Status>
				) : (
					<Status>Not connected</Status>
				)
			}
			footer={
				<CardFooter
					caption={
						<span className="block py-0.5 text-small leading-[18px] text-pretty text-(--text-4)">
							{plan.name} does not tell apps how much of the plan is left; its limits are only in {plan.name}.
						</span>
					}
				>
					{plan.usagePage ? (
						<a className="sg-btn sg-btn--secondary sg-btn--sm" href={plan.usagePage} target="_blank" rel="noreferrer">
							Limits in {plan.name}
							<Icon icon={ArrowUpRight} size={13} />
						</a>
					) : null}
				</CardFooter>
			}
		>
			<CardSection ruled={false} className="pt-1">
				<div className="flex flex-wrap items-end justify-between gap-3">
					<div className="flex flex-col gap-1">
						<span className="in-caption">This month</span>
						<Figure size="xl" value={tokens(plan.tokens.month)} unit="tokens" />
					</div>
					<div className="flex flex-col items-end gap-1 text-right" title="What the same calls would have cost at the vendor's API prices, cached input at its lower price. On the plan you pay nothing per token.">
						<span className="in-caption">At API prices</span>
						<span className="in-figure text-h2 leading-6 text-(--ok)">{plan.apiValue === null ? 'unknown' : `≈ ${dollars(plan.apiValue)}`}</span>
					</div>
				</div>
			</CardSection>
			<StatRow
				stats={[
					{ label: 'today', value: tokens(plan.tokens.today) },
					{ label: 'last 7 days', value: tokens(plan.tokens.week) },
					{ label: 'calls this month', value: plan.calls.toLocaleString() },
				]}
			/>
			<CardSection label="Tokens by day" hint="last 30 days">
				<StackedDaysChart
					rows={rows}
					days={days}
					series={series.length ? series : ['Tokens']}
					format={tokens}
					label={`Tokens on the ${plan.name} plan per day over the last 30 days, by model`}
					height={140}
				/>
			</CardSection>
		</Card>
	);
}

const sum = (rows: StackRow[], day: string) => rows.filter((row) => row.day === day).reduce((total, row) => total + row.value, 0);

function Breakdown({
	title,
	sub,
	icon,
	rows,
	label,
	empty,
	note,
	planOf,
}: {
	title: string;
	sub: string;
	icon: typeof Coins;
	rows: SpendRow[];
	label: (key: string | null) => string;
	empty: string;
	note?: string;
	/** Whether a row is a model on a plan, shown as PLAN rather than $0. */
	planOf?: (key: string | null) => boolean;
}) {
	const total = rows.reduce((sum, row) => sum + row.cost, 0);
	const totalTokens = rows.reduce((sum, row) => sum + row.tokens, 0);
	// Ranked by tokens, so models on a plan, which cost nothing per token, still show what they did.
	const ranked = [...rows].sort((a, b) => b.tokens - a.tokens || b.cost - a.cost);
	const top = ranked[0]?.tokens || 1;
	const [showAll, setShowAll] = useState(false);
	// The first few rows always show; past them, rows under 1% of the tokens fold into one, unless that would hide a single row.
	const folded = ranked.filter((row, index) => index >= TAIL_FROM && totalTokens > 0 && row.tokens / totalTokens < 0.01);
	const tail = folded.length > 1 ? folded : [];
	const tailSet = new Set(tail);
	const shown = ranked.filter((row) => !tailSet.has(row));
	return (
		<Card
			icon={icon}
			title={title}
			sub={sub}
			status={totalTokens > 0 ? <Status>{`${tokens(totalTokens)} tokens · ${dollars(total)}`}</Status> : undefined}
			footer={
				note ? (
					<CardFooter caption={<span className="block py-0.5 text-small leading-[18px] text-pretty text-(--text-4)">{note}</span>} />
				) : undefined
			}
		>
			{rows.length === 0 ? (
				<CardSection ruled={false} className="pt-1">
					<p className="m-0 text-small text-(--text-3)">{empty}</p>
				</CardSection>
			) : (
				<>
					<CardSection ruled={false} className="pt-1">
						<SplitBar
							label={`${title}, share of this month's tokens`}
							parts={ranked.slice(0, DATA_COLORS.length).map((row, index) => ({ key: String(row.key), label: label(row.key), value: row.tokens, color: DATA_COLORS[index] }))}
							format={(_, share) => `${Math.round(share * 100)}%`}
						/>
					</CardSection>
					<CardSection className="gap-0 py-1.5">
						{(showAll ? ranked : shown).map((row, index) => (
							<ShareRow
								key={String(row.key)}
								label={label(row.key)}
								sub={`${tokens(row.tokens)} tokens · ${totalTokens ? Math.round((row.tokens / totalTokens) * 100) : 0}%`}
								share={row.tokens / top}
								color={DATA_COLORS[index] ?? DATA_COLORS[DATA_COLORS.length - 1]}
								value={row.cost > 0 || !planOf?.(row.key) ? dollars(row.cost) : <span className="text-micro text-(--accent-text)">Plan</span>}
							/>
						))}
						{tail.length ? (
							<button
								type="button"
								aria-expanded={showAll}
								onClick={() => setShowAll(!showAll)}
								className="-mx-2 mt-1 flex h-8 items-center gap-2 rounded-card px-2 text-left text-small text-(--text-3) outline-none hover:bg-(--bg-hover) hover:text-(--text-2) focus-visible:shadow-(--focus)"
							>
								<Icon icon={ChevronDown} size={12} className={cn('transition-transform', showAll && 'rotate-180')} />
								<span className="flex-1">{showAll ? 'Show fewer' : `${tail.length} more under 1% each`}</span>
								{showAll ? null : (
									<span className="in-num text-micro">
										{tokens(tail.reduce((sum, row) => sum + row.tokens, 0))} tokens · {dollars(tail.reduce((sum, row) => sum + row.cost, 0))}
									</span>
								)}
							</button>
						) : null}
					</CardSection>
				</>
			)}
		</Card>
	);
}

export function UsagePage() {
	const budget = useQuery({ queryKey: ['budget'], queryFn: () => api.budget() });
	const usage = useQuery({ queryKey: ['usage'], queryFn: api.usage });
	const models = useModels();
	const catalog = models.data?.models;
	const modelName = useMemo(
		() => (id: string | null) =>
			id === null
				? 'Not recorded'
				: (catalog?.find((model) => model.id === id)?.name ?? (/typesafe\/jev/.test(id) ? 'Jev (decision model)' : id.replace(/^openrouter\//, ''))),
		[catalog],
	);
	return (
		<>
			<PageHeading
				title="Usage and limits"
				info="Spend is from OpenRouter's listed prices, including its cache prices, so the real bill may differ slightly. Models on a plan you connected cost nothing per token and count in tokens. Sandbox and storage costs are billed by Modal and Tigris and are not counted here."
			>
				Model spend, and the caps that stop it.
			</PageHeading>
			{/* First, so the cards that load after it, as many plans as are connected, never move it. */}
			<Caps key={budget.data ? 'loaded' : 'loading'} limits={budget.data?.limits ?? null} failed={budget.error} onRetry={() => void budget.refetch()} />
			{usage.data && budget.data ? (
				<>
					<Allowance usage={usage.data} budget={budget.data} />
					{(usage.data.plans ?? [])
						.filter((plan) => plan.connected || plan.tokens.month > 0)
						.map((plan) => (
							<Plan key={plan.id} plan={plan} modelName={modelName} />
						))}
					<Daily usage={usage.data} cap={budget.data.limits.dailyUsd} modelName={modelName} />
				</>
			) : usage.isError || budget.isError ? (
				<div className="flex items-center gap-2 rounded-card bg-(--bad-soft) px-3 py-2 text-small text-(--bad)">
					<span className="min-w-0 flex-1">Could not load usage: {(usage.error ?? budget.error)?.message}</span>
					<Btn size="xs" variant="ghost" onClick={() => void Promise.all([usage.isError && usage.refetch(), budget.isError && budget.refetch()])}>
						Try again
					</Btn>
				</div>
			) : (
				<>
					<LoadingCard icon={Activity} title="Today" sub={today()} height={195}>
						<span className="in-pulse mt-5 h-[38px] w-40 rounded-control bg-(--bg-active)" />
						<span className="in-pulse h-2.5 rounded-full bg-(--bg-active)" />
					</LoadingCard>
					<LoadingCard icon={CalendarDays} title="By day" sub="last 30 days · by model" height={184}>
						<span className="in-pulse flex-1 rounded-card bg-(--bg-hover)" />
					</LoadingCard>
				</>
			)}
			{usage.data ? (
				<>
					<Breakdown
						title="By model"
						sub="this month"
						icon={Coins}
						rows={usage.data.byModel}
						label={modelName}
						empty="Nothing spent this month."
						note="Each response counts against the model that gave it, so helper agents on their own model and the decision model show up on their own."
						planOf={(key) => Boolean(catalog?.find((model) => model.id === key)?.subscription)}
					/>
					<Breakdown title="By repository" sub="this month" icon={Folder} rows={usage.data.byRepo} label={(key) => (key === '' ? 'Chats' : (key ?? 'Removed repository'))} empty="Nothing spent this month." />
				</>
			) : null}
		</>
	);
}
