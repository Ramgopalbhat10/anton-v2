import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Activity, CalendarDays, Gauge } from '@/lib/icons';
import { type ReactNode, useMemo, useState } from 'react';
import { dayKey } from '@/components/kit/charts';
import { Card, CardFooter, CardSection, Figure, StatRow, Status, TickGauge, usedTone } from '@/components/kit/instrument';
import { useModels } from '@/lib/models';
import { Btn, Icon } from '@/components/kit/signal';
import { api } from '@/lib/api';
import type { Budget, Limits, UsageView } from '@/lib/api/settings';
import { dollars } from '@/lib/format';
import { FIELD, Note, PageHeading, SaveState } from './parts';
import { UsageHistory } from './usage-history';
import { UsageBreakdowns } from './usage-breakdowns';

const toInput = (value: number | null) => (value === null ? '' : String(value));
const fromInput = (value: string) => (value.trim() === '' ? null : Math.max(0, Number(value)));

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
function LoadingCard({ icon, title, sub, height, children }: { icon: typeof Activity; title: string; sub: string; height: number; children: ReactNode }) {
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
					<UsageHistory usage={usage.data} cap={budget.data.limits.dailyUsd} modelName={modelName} />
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
					<LoadingCard icon={CalendarDays} title="By day" sub="last 30 days" height={184}>
						<span className="in-pulse flex-1 rounded-card bg-(--bg-hover)" />
					</LoadingCard>
				</>
			)}
			{usage.data ? <UsageBreakdowns usage={usage.data} modelName={modelName} planOf={(key) => Boolean(catalog?.find((model) => model.id === key)?.subscription)} /> : null}
		</>
	);
}
