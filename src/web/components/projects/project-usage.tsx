import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { DailyTrend } from '@/components/kit/daily-trend';
import { Card, Segmented, SegmentedItem, StatRow } from '@/components/kit/instrument';
import { Spinner } from '@/components/kit/signal';
import { ModelUsage, UsageComparison } from '@/components/settings/usage-breakdowns';
import { api } from '@/lib/api';
import type { SpaceUsage } from '@/lib/api/spaces';
import { dollars, tokens } from '@/lib/format';
import { CalendarDays, MessageSquare } from '@/lib/icons';
import { useModels } from '@/lib/models';
import { shortName } from '@/lib/model-catalog';
import { projectUsageDays } from '@/lib/spaces';

function ProjectActivity({ data, spaceId }: { data: SpaceUsage; spaceId: string }) {
	const [metric, setMetric] = useState<'tokens' | 'cost'>('tokens');
	const days = projectUsageDays();
	const totals = days.map((day) => data.daily.find((row) => row.day === day)?.[metric] ?? 0);
	const volume = data.byThread.reduce((sum, row) => sum + row.tokens, 0);
	const total = totals.reduce((sum, value) => sum + value, 0);
	const format = metric === 'tokens' ? tokens : dollars;
	return (
		<Card
			icon={CalendarDays}
			title="Activity"
			sub={<><span className="@xs:hidden">14d</span><span className="hidden @xs:inline">14 days</span></>}
			label="Project activity"
			className="@container"
			status={
				<Segmented role="radiogroup" label="Show">
					<SegmentedItem role="radio" size="sm" on={metric === 'tokens'} onClick={() => setMetric('tokens')}>
						Tokens
					</SegmentedItem>
					<SegmentedItem role="radio" size="sm" on={metric === 'cost'} onClick={() => setMetric('cost')}>
						Spend
					</SegmentedItem>
				</Segmented>
			}
		>
			<DailyTrend
				days={days}
				totals={totals}
				label={`${metric === 'tokens' ? 'Tokens' : 'Spend'} per day over the last 14 days`}
				format={format}
				formatAverage={metric === 'tokens' ? (value) => tokens(Math.round(value)) : dollars}
				whole={metric === 'tokens'}
				summary={
					<span>
						<span className="in-figure mr-1 text-h2 text-(--text)">{format(total)}</span>
						{metric === 'tokens' ? ' tokens' : ''} in 14 days
					</span>
				}
			/>
			<div className="grid grid-cols-1 @xl:grid-cols-2">
				<StatRow
					stats={[
						{ label: 'Spent today', value: dollars(data.today) },
						{ label: 'Spent this month', value: dollars(data.month) },
					]}
				/>
				<StatRow
					className="@xl:border-l"
					stats={[
						{ label: 'Tokens this month', value: tokens(volume) },
						{ label: 'Threads this month', value: String(data.byThread.filter((row) => row.id !== spaceId).length) },
					]}
				/>
			</div>
		</Card>
	);
}

export function ProjectUsage({ spaceId }: { spaceId: string }) {
	const usage = useQuery({ queryKey: ['space-usage', spaceId], queryFn: () => api.spaceUsage(spaceId) });
	const catalog = useModels().data?.models;
	const data = usage.data;
	if (!data) return usage.isError ? <p className="in-caption">Could not load project usage: {usage.error.message}</p> : <Spinner size={12} />;
	if (!data.daily.length && !data.byThread.length && !data.byModel.length) return <p className="in-caption">No usage yet from the coordinator or project threads.</p>;

	const models = new Map(catalog?.map((entry) => [entry.id, entry]));
	function name(key: string | null) {
		if (!key) return 'Default';
		const model = models.get(key);
		return model ? shortName(model) : key.replace(/^openrouter\/~?/, '');
	}
	return (
		<div className="flex min-w-0 flex-col gap-4">
			<ProjectActivity data={data} spaceId={spaceId} />
			{data.byThread.length ? <UsageComparison title="By thread" icon={MessageSquare} rows={data.byThread.map(({ id, ...row }) => ({ key: id, ...row }))} name={(row) => row.title} /> : null}
			{data.byModel.length ? <ModelUsage keepPaid rows={data.byModel} modelName={name} planOf={(key) => Boolean(key && models.get(key)?.subscription)} /> : null}
		</div>
	);
}
