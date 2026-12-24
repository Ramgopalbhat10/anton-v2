import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Dialog } from 'radix-ui';
import { type ReactNode, useRef, useState } from 'react';
import { type CustomEndpoint, NO_MODELS_LISTED, type ProviderPreset } from '../../../core/custom-provider';
import { Card, CardFooter, Segmented, SegmentedItem, SpecGrid, Status } from '@/components/kit/instrument';
import { Btn, FloatingLayerContainer, Icon, IconBtn, SearchField, Spinner } from '@/components/kit/signal';
import { api } from '@/lib/api';
import type { Subscription } from '@/lib/api/plans';
import { age, tokens } from '@/lib/format';
import { ArrowLeft, ArrowUpRight, Braces, ChevronRight, KeyRound, Plus, RotateCw, X } from '@/lib/icons';
import { FIELD, Note, Select } from './parts';
import { ProviderMark } from './provider-switchboard';
import { GatewayModels } from './subscriptions-gateway';
import { day, Disconnect, Lead, pickerModelsStat, PlanSettings, STATUS, useSaved } from './subscriptions-parts';

export type ProviderDialogState = { type: 'browse' } | { type: 'custom' } | { type: 'edit'; plan: Subscription };

function Docs({ preset }: { preset?: ProviderPreset }) {
	return preset?.doc ? (
		<a href={preset.doc} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-small text-(--accent-text) hover:underline">
			Provider docs <Icon icon={ArrowUpRight} size={12} />
		</a>
	) : null;
}

const LABEL = 'text-small leading-4 font-medium text-(--text-3)';

const FORMATS: Array<{ value: CustomEndpoint['protocol']; label: string }> = [
	{ value: 'chat', label: 'Chat Completions' },
	{ value: 'responses', label: 'Responses API' },
];
const AUTH: Array<{ value: CustomEndpoint['auth']; label: string }> = [
	{ value: 'bearer', label: 'Bearer token' },
	{ value: 'api-key', label: 'API key header' },
	{ value: 'none', label: 'None' },
];

function Field({ label, children }: { label: string; children: ReactNode }) {
	return (
		<label className="flex min-w-0 flex-col gap-1.5">
			<span className={LABEL}>{label}</span>
			{children}
		</label>
	);
}

function Setup({ plan, preset, cancel, select }: {
	plan?: Subscription;
	preset?: ProviderPreset;
	cancel: () => void;
	select: (id: string) => void;
}) {
	const saved = useSaved();
	const existing = plan?.custom;
	const [name, setName] = useState(plan?.name ?? preset?.name ?? '');
	const [baseUrl, setBase] = useState(existing?.baseUrl ?? preset?.baseUrl ?? '');
	const [protocol, setProtocol] = useState<CustomEndpoint['protocol']>(existing?.protocol ?? 'chat');
	const [auth, setAuth] = useState<CustomEndpoint['auth']>(existing?.auth ?? 'bearer');
	const [key, setKey] = useState('');
	const [model, setModel] = useState('');
	// Only an endpoint without a model list needs one ID to test against.
	const [unlisted, setUnlisted] = useState(false);
	const keep = plan?.state === 'connected' && baseUrl === existing?.baseUrl && auth === existing.auth;
	const connect = useMutation({
		mutationFn: () => api.saveCustomProvider({
			id: plan?.id, name, baseUrl, protocol, auth, key: auth === 'none' ? undefined : key,
			modelIds: model.trim() ? [model.trim()] : [], preset: existing?.preset ?? preset?.id,
		}),
		onSuccess(result) {
			saved(result);
			select(result.id);
		},
		onError(error) {
			if (error.message === NO_MODELS_LISTED) setUnlisted(true);
		},
	});
	const template = baseUrl.includes('${');
	return (
		<form onSubmit={(event) => { event.preventDefault(); if (!connect.isPending) connect.mutate(); }}>
			<fieldset disabled={connect.isPending} className="flex min-w-0 flex-col gap-3.5 px-4 py-3.5">
				<div className="flex items-center justify-between gap-3 text-small text-(--text-3)">OpenAI-compatible API<Docs preset={preset} /></div>
				<Field label="Name">
					<input className={FIELD} value={name} maxLength={60} required placeholder="My gateway" onChange={(e) => setName(e.target.value)} />
				</Field>
				<div className="flex flex-col gap-1.5">
					<Field label="Base URL">
						<input className={FIELD} type="url" value={baseUrl} maxLength={2048} required placeholder="https://api.example.com/v1" onChange={(e) => setBase(e.target.value)} />
					</Field>
					<Note className="break-all">
						{template ? 'Replace the placeholder in the URL with your account details.' : `${baseUrl.trim().replace(/\/+$/, '') || 'https://api.example.com/v1'}/${protocol === 'chat' ? 'chat/completions' : 'responses'}`}
					</Note>
				</div>
				<div className="grid grid-cols-[repeat(auto-fit,minmax(176px,1fr))] gap-x-4 gap-y-3.5">
					<Select label="API format" icon={Braces} value={protocol} options={FORMATS} onChange={setProtocol} />
					<Select label="Authentication" icon={KeyRound} value={auth} options={AUTH} onChange={(next) => { setAuth(next); setKey(''); }} />
				</div>
				{auth !== 'none' && <Field label="API key">
					<input className={FIELD} type="password" autoComplete="off" value={key} required={!keep} maxLength={2000}
						placeholder={keep ? 'Leave blank to keep the current key' : 'Paste your key'} onChange={(e) => setKey(e.target.value)} />
				</Field>}
				{unlisted && <Field label="Model ID">
					<input className={FIELD} value={model} required maxLength={148} placeholder="org/model" onChange={(e) => setModel(e.target.value)} />
				</Field>}
				<Note info="Anton sends a short test to one model, which may incur a small charge. Only use endpoints you trust with your task data.">
					Anton lists this endpoint’s models once it connects. Switch on the ones you want in the provider’s model list.
				</Note>
				{connect.error && <p role="alert" className="m-0 text-small text-(--bad)">{connect.error.message}</p>}
			</fieldset>
			<div className="flex justify-end gap-2 border-t border-(--line) px-4 py-3">
				<Btn size="sm" variant="ghost" onClick={cancel} disabled={connect.isPending}>Cancel</Btn>
				<Btn size="sm" variant="primary" type="submit" disabled={connect.isPending || template || !name.trim() || (unlisted && !model.trim())}>
					{connect.isPending ? 'Checking…' : plan?.state === 'connected' ? 'Save changes' : 'Connect'}
				</Btn>
			</div>
		</form>
	);
}

const row = 'flex w-full items-center gap-3 rounded-control px-2.5 py-2.5 text-left hover:bg-(--bg-hover) focus-visible:shadow-(--focus-inset)';
const group = 'px-2.5 pt-3 pb-1 text-small font-medium text-(--text-3)';

export function ProviderDialog({ state, plans, close, select }: {
	state: ProviderDialogState;
	plans: Subscription[];
	close: () => void;
	select: (id: string) => void;
}) {
	const [query, setQuery] = useState('');
	const [compatible, setCompatible] = useState(true);
	const [choice, setChoice] = useState<ProviderPreset | 'manual'>();
	const browse = state.type === 'browse' && !choice;
	const plan = state.type === 'edit' ? state.plan : undefined;
	const directory = useQuery({
		queryKey: ['provider-directory'], queryFn: api.providerDirectory, staleTime: 3_600_000, retry: false,
		enabled: browse || !!plan?.custom?.preset,
	});
	const list = directory.data?.providers ?? [];
	const preset = choice === 'manual' ? undefined : choice ?? list.find((item) => item.id === plan?.custom?.preset);
	const matches = (item: { name: string; id: string }) => `${item.name} ${item.id}`.toLowerCase().includes(query.toLowerCase().trim());
	const builtIn = plans.filter(matches);
	const results = list.filter((item) => (!compatible || item.compatible) && matches(item));
	const returnFocus = useRef(document.activeElement);
	const [layer, setLayer] = useState<HTMLDivElement | null>(null);
	const back = () => choice ? setChoice(undefined) : close();
	return (
		<Dialog.Root open onOpenChange={(open) => { if (!open) close(); }}>
			<Dialog.Portal>
				<Dialog.Overlay className="fixed inset-0 z-50 grid place-items-center bg-(--bg-scrim) p-3">
					<Dialog.Content ref={setLayer} className={`in-pop in-pop--modal flex max-h-[90dvh] w-full min-w-0 flex-col overflow-hidden text-body outline-none ${browse ? 'max-w-[590px]' : 'max-w-[460px]'}`}
						onCloseAutoFocus={(event) => {
							event.preventDefault();
							if (returnFocus.current instanceof HTMLElement && returnFocus.current.isConnected) returnFocus.current.focus();
							else document.querySelector<HTMLElement>('.provider-map [aria-selected=true]')?.focus();
						}}>
						<header className="flex shrink-0 items-center gap-2 border-b border-(--line) px-4 py-3">
							{choice && <IconBtn size="sm" label="Back to providers" icon={ArrowLeft} onClick={back} />}
							<Dialog.Title className="min-w-0 flex-1 truncate text-body-lg font-medium">{browse ? 'Browse providers' : plan ? 'Edit provider' : preset?.name ?? 'Custom provider'}</Dialog.Title>
							<Dialog.Close asChild><IconBtn size="sm" label="Close" icon={X} /></Dialog.Close>
						</header>
						<Dialog.Description className="sr-only">{browse ? 'Choose a provider in Anton or a preset from models.dev.' : 'Configure an OpenAI-compatible endpoint.'}</Dialog.Description>
						{browse ? <>
							<div className="flex flex-wrap items-center gap-2 px-4 pt-4 pb-1">
								<SearchField className="min-w-36 flex-1" placeholder="Search providers" value={query} onChange={setQuery} autoFocus />
								<Segmented label="Catalog filter" role="group">
									<SegmentedItem role="button" on={compatible} onClick={() => setCompatible(true)}>OpenAI-compatible</SegmentedItem>
									<SegmentedItem role="button" on={!compatible} onClick={() => setCompatible(false)}>All</SegmentedItem>
								</Segmented>
							</div>
							<div key={`${query}-${compatible}`} className="h-[440px] min-h-0 overflow-y-auto px-2 pb-2">
								{builtIn.length > 0 && <h3 className={group}>In Anton · {builtIn.length}</h3>}
								<div className="grid sm:grid-cols-2">
									{builtIn.map((item) => <button key={item.id} className={`${row} min-w-0`} onClick={() => select(item.id)}>
										<ProviderMark plan={item} /><span className="flex-1 truncate" title={item.name}>{item.name}</span>
										<Status tone={STATUS[item.state].tone}>{STATUS[item.state].label}</Status><Icon icon={ChevronRight} />
									</button>)}
								</div>
								<h3 className={group}>models.dev · {results.length}</h3>
								{directory.isPending ? <div className="p-3"><Spinner /></div> : directory.isError ? (
									<div role="alert" className="p-2 text-small">{directory.error.message} <Btn size="sm" onClick={() => void directory.refetch()}>Retry</Btn></div>
								) : results.length === 0 ? <p className="p-2 text-(--text-3)">No matching providers. You can add an endpoint manually.</p> : null}
								{results.map((item) => <button key={item.id} className={row} onClick={() => setChoice(item)}>
									<ProviderMark preset={item.id} /><span className="flex-1 truncate">{item.name}</span>
									<span className="text-small text-(--text-3)">{!item.compatible ? 'Details' : item.models.length ? `${item.models.length} ${item.models.length === 1 ? 'model' : 'models'}` : 'Enter model ID'}</span>
									<Icon icon={item.compatible ? Plus : ChevronRight} />
								</button>)}
							</div>
							<div className="flex flex-wrap items-center justify-between gap-2 border-t border-(--line) px-4 py-3">
								<a href="https://models.dev/providers" target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-(--accent-text)">models.dev <Icon icon={ArrowUpRight} /></a>
								<Btn size="sm" icon={Plus} variant="primary" onClick={() => setChoice('manual')}>Custom provider</Btn>
							</div>
						</> : preset && !preset.compatible && !plan ? (
							<div className="grid gap-3 p-4">
								<p>models.dev lists a different adapter for {preset.name}. Check the provider’s docs for an OpenAI-compatible URL before adding it manually.</p>
								<Docs preset={preset} />
								<div><Btn size="sm" icon={Plus} onClick={() => setChoice('manual')}>Custom provider</Btn></div>
							</div>
						) : (
							<FloatingLayerContainer.Provider value={layer}>
								<div className="overflow-y-auto"><Setup preset={preset} plan={plan} cancel={back} select={select} /></div>
							</FloatingLayerContainer.Provider>
						)}
					</Dialog.Content>
				</Dialog.Overlay>
			</Dialog.Portal>
		</Dialog.Root>
	);
}

export function CustomPlan({ subscription, edit }: { subscription: Subscription; edit: () => void }) {
	const queryClient = useQueryClient();
	const saved = useSaved();
	const [confirm, setConfirm] = useState(false);
	const refresh = useMutation({ mutationFn: () => api.refreshSubscriptionModels(subscription.id), onSuccess: saved });
	const remove = useMutation({
		mutationFn: () => api.removeCustomProvider(subscription.id),
		onSuccess: () => {
			void queryClient.invalidateQueries({ queryKey: ['subscriptions'] });
			void queryClient.invalidateQueries({ queryKey: ['models'] });
			void queryClient.invalidateQueries({ queryKey: ['image-models'] });
		},
	});
	const endpoint = subscription.custom!;
	const connected = subscription.state === 'connected';
	const format = FORMATS.find((item) => item.value === endpoint.protocol)!.label;
	const unpriced = subscription.models.some((model) => !model.price);
	return (
		<Card
			title={subscription.name}
			sub="OpenAI-compatible"
			label={subscription.name}
			status={
				<>
					<Status tone={STATUS[subscription.state].tone} pulse={connected}>
						{STATUS[subscription.state].label}
					</Status>
					{connected && <Btn size="sm" variant="secondary" onClick={edit}>Edit</Btn>}
					{connected && <Disconnect subscription={subscription} />}
				</>
			}
		>
			{connected ? (
				<Lead
					title={`${subscription.models.length} ${subscription.models.length === 1 ? 'model' : 'models'} from this endpoint`}
					info={unpriced ? 'Models without pricing don’t count toward the spending caps.' : undefined}
				>
					Switch on the models you want in the model picker.
				</Lead>
			) : (
				<Lead title={`Reconnect ${subscription.name}`}>Your key has been removed. Reconnect to use its models again.</Lead>
			)}
			{connected ? (
				<>
					<SpecGrid
						items={[
							{ label: 'Endpoint', value: new URL(endpoint.baseUrl).host, title: endpoint.baseUrl },
							{ label: 'API format', value: format },
							{ label: 'Connected', value: subscription.connectedAt ? day(subscription.connectedAt) : '—' },
							pickerModelsStat(subscription),
							{ label: 'This month', value: `${tokens(subscription.monthTokens)} tokens`, tone: 'accent' },
							{ label: 'Counted as', value: 'Listed prices' },
						]}
					/>
					<GatewayModels subscription={subscription} />
					<PlanSettings subscription={subscription} error={refresh.error} pricedAs={null} />
					<CardFooter caption={subscription.modelsAt ? `Models checked ${age(subscription.modelsAt)} ago` : undefined}>
						<Btn size="sm" variant="ghost" icon={RotateCw} disabled={refresh.isPending} onClick={() => refresh.mutate()}>
							{refresh.isPending ? 'Checking…' : 'Check again'}
						</Btn>
					</CardFooter>
				</>
			) : (
				<CardFooter caption={remove.error?.message ?? `${format} · ${endpoint.baseUrl}`}>
					<Btn size="sm" variant={confirm ? 'danger' : 'dangerGhost'} disabled={remove.isPending} onBlur={() => setConfirm(false)} onClick={() => confirm ? remove.mutate() : setConfirm(true)}>
						{confirm ? 'Click again to remove' : 'Remove provider'}
					</Btn>
					<Btn size="sm" variant="primary" onClick={edit}>Reconnect</Btn>
				</CardFooter>
			)}
		</Card>
	);
}
