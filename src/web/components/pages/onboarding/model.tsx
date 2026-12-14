import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Card, Segmented, SegmentedItem, Status } from '@/components/kit/instrument';
import { Btn, Icon, Spinner } from '@/components/kit/signal';
import { ProviderSvg } from '@/components/marks/model-marks';
import { SlotBody } from '@/components/settings/connections';
import { SubscriptionPlan } from '@/components/settings/subscriptions';
import { api } from '@/lib/api';
import type { SetupView } from '@/lib/api/settings';
import { ChevronRight } from '@/lib/icons';
import { logoFor } from '@/lib/provider-logos';
import { openSettings } from '@/lib/settings-modal';

export function providerNames(setup: SetupView) {
	const slot = setup.slots.find((item) => item.id === 'models');
	const gateway = slot?.options.find((option) => option.id === slot.provider);
	return gateway ? [...setup.plans, gateway.label] : setup.plans;
}

export function ModelStep({ setup }: { setup: SetupView }) {
	const slot = setup.slots.find((item) => item.id === 'models');
	const plans = useQuery({ queryKey: ['subscriptions'], queryFn: api.subscriptions, enabled: !setup.canRunTasks });
	const [method, setMethod] = useState<'plan' | 'gateway'>('plan');
	const [picked, setPicked] = useState<string>();
	const choices = plans.data?.subscriptions.filter((plan) => plan.kind !== 'gateway') ?? [];
	const selected = choices.find((plan) => plan.id === picked);
	if (setup.canRunTasks) return (
		<Card title={providerNames(setup).join(', ') || 'Model provider'} status={<Status tone="success">Connected</Status>}>
			<div className="flex flex-wrap items-center justify-between gap-2 px-4 pb-4 text-small text-(--text-2)">
				Choose a model in the composer.
				<Btn size="sm" onClick={() => openSettings('/settings/subscriptions')}>Manage subscriptions</Btn>
			</div>
		</Card>
	);
	return (
		<div className="flex min-w-0 flex-col items-start gap-3">
			<Segmented label="Model access" role="radiogroup">
				<SegmentedItem role="radio" on={method === 'plan'} onClick={() => setMethod('plan')}>Subscription</SegmentedItem>
				<SegmentedItem role="radio" on={method === 'gateway'} onClick={() => setMethod('gateway')}>API gateway</SegmentedItem>
			</Segmented>
			{method === 'gateway' ? slot?.options.length ? (
				<Card title="Pay per token" className="w-full"><SlotBody slot={slot} failing={null} /></Card>
			) : <Btn onClick={() => openSettings('/settings/connections')}>Open Connections</Btn> : plans.isPending ? <Spinner /> : plans.isError ? (
				<div role="alert" className="text-small text-(--bad)">{plans.error.message} <Btn size="sm" onClick={() => void plans.refetch()}>Retry</Btn></div>
			) : selected ? (
				<div className="flex w-full min-w-0 flex-col gap-2">
					<Btn variant="ghost" className="self-start" onClick={() => setPicked(undefined)}>Choose another plan</Btn>
					<SubscriptionPlan key={selected.id} subscription={selected} />
				</div>
			) : choices.length ? (
				<div className="grid w-full gap-2 @lg:grid-cols-2">
					{choices.map((plan) => {
						const logo = logoFor({ id: `${plan.gateway}/` });
						return (
							<Btn key={plan.id} className="h-auto min-h-14 justify-start gap-3 rounded-card px-4 py-3" onClick={() => setPicked(plan.id)}>
								{logo && <ProviderSvg svg={logo} className="flex text-h2" />}
								<span className="flex min-w-0 flex-1 flex-col items-start gap-0.5">
									{plan.name}
									<span className="text-small font-normal text-(--text-2)">{plan.login ? 'Finish signing in' : plan.kind === 'key' ? 'Use a plan key' : 'Sign in'}</span>
								</span>
								<Icon icon={ChevronRight} className="text-(--text-3)" />
							</Btn>
						);
					})}
				</div>
			) : <p className="text-body text-(--text-2)">No plans available. Use an API gateway instead.</p>}
		</div>
	);
}
