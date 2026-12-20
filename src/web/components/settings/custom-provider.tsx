import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Dialog } from 'radix-ui';
import { useId, useRef, useState } from 'react';
import type { CustomEndpoint, ProviderPreset } from '../../../core/custom-provider';
import { Card, CardFooter, Segmented, SegmentedItem, Status } from '@/components/kit/instrument';
import { Btn, Icon, IconBtn, SearchField, Spinner } from '@/components/kit/signal';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { api } from '@/lib/api';
import type { Subscription } from '@/lib/api/plans';
import { ArrowLeft, ArrowUpRight, ChevronRight, Plus, X } from '@/lib/icons';
import { FIELD } from './parts';
import { ProviderMark } from './provider-switchboard';
import { GatewayModels } from './subscriptions-gateway';
import { Disconnect, Lead, PlanSettings, STATUS, useSaved } from './subscriptions-parts';

export type ProviderDialogState = { type: 'browse' } | { type: 'custom' } | { type: 'edit'; plan: Subscription };

function Docs({ preset }: { preset?: ProviderPreset }) {
	return preset?.doc ? (
		<a href={preset.doc} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-small text-(--accent-text) hover:underline">
			Provider docs <Icon icon={ArrowUpRight} size={12} />
		</a>
	) : null;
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
	const [models, setModels] = useState(existing?.modelIds.join(', ') ?? preset?.models[0]?.id ?? '');
	const modelIds = models.split(',').map((id) => id.trim()).filter(Boolean);
	const list = useId();
	const keep = plan?.state === 'connected' && baseUrl === existing?.baseUrl && auth === existing.auth;
	const connect = useMutation({
		mutationFn: () => api.saveCustomProvider({
			id: plan?.id, name, baseUrl, protocol, auth, key: auth === 'none' ? undefined : key,
			modelIds, preset: existing?.preset ?? preset?.id,
		}),
		onSuccess(result) {
			saved(result);
			select(result.id);
		},
	});
	const template = baseUrl.includes('${');
	return (
		<form onSubmit={(event) => { event.preventDefault(); if (!connect.isPending) connect.mutate(); }}>
			<fieldset disabled={connect.isPending} className="grid min-w-0 gap-3 p-4">
				<div className="flex items-center justify-between text-small text-(--text-3)">OpenAI-compatible API<Docs preset={preset} /></div>
				<label className="grid gap-1.5 font-medium">Name
					<input className={FIELD} value={name} maxLength={60} required placeholder="My gateway" onChange={(e) => setName(e.target.value)} />
				</label>
				<label className="grid gap-1.5 font-medium">Base URL
					<input className={FIELD} type="url" value={baseUrl} maxLength={2048} required placeholder="https://api.example.com/v1" onChange={(e) => setBase(e.target.value)} />
				</label>
				{template && <p className="text-small text-(--text-2)">Replace the placeholder in the URL with your account details.</p>}
				<div className="flex flex-wrap gap-3">
					<div className="grid flex-1 gap-1.5">
						<span className="font-medium">API format</span>
						<Select value={protocol} onValueChange={(value) => setProtocol(value as CustomEndpoint['protocol'])}>
							<SelectTrigger aria-label="API format" className="w-full"><SelectValue /></SelectTrigger>
							<SelectContent><SelectItem value="chat">Chat Completions</SelectItem><SelectItem value="responses">Responses API</SelectItem></SelectContent>
						</Select>
					</div>
					<div className="grid flex-1 gap-1.5">
						<span className="font-medium">Authentication</span>
						<Select value={auth} onValueChange={(value) => { setAuth(value as CustomEndpoint['auth']); setKey(''); }}>
							<SelectTrigger aria-label="Authentication" className="w-full"><SelectValue /></SelectTrigger>
							<SelectContent><SelectItem value="bearer">Bearer</SelectItem><SelectItem value="api-key">API key header</SelectItem><SelectItem value="none">None</SelectItem></SelectContent>
						</Select>
					</div>
				</div>
				<p className="-mt-1 text-small break-all text-(--text-3)">{baseUrl.trim().replace(/\/+$/, '') || 'https://api.example.com/v1'}/{protocol === 'chat' ? 'chat/completions' : 'responses'}</p>
				{auth !== 'none' && <label className="grid gap-1.5 font-medium">API key
					<input className={FIELD} type="password" autoComplete="off" value={key} required={!keep} maxLength={2000}
						placeholder={keep ? 'Leave blank to keep the current key' : 'Paste your key'} onChange={(e) => setKey(e.target.value)} />
				</label>}
				<label className="grid gap-1.5 font-medium">Model IDs
					<input className={FIELD} list={list} value={models} required placeholder="org/model, org/another-model" onChange={(e) => setModels(e.target.value)} />
				</label>
				<datalist id={list}>{preset?.models.map((model) => <option key={model.id} value={model.id}>{model.name}</option>)}</datalist>
				<p className="text-small text-(--text-3)">Separate IDs with commas. Choose models that support tools. Anton sends a short test to the first model, which may incur a charge. Only use endpoints you trust with your task data.</p>
				{connect.error && <p role="alert" className="text-small text-(--bad)">{connect.error.message}</p>}
			</fieldset>
			<div className="flex justify-end gap-2 border-t border-(--line) px-4 py-3">
				<Btn variant="ghost" onClick={cancel} disabled={connect.isPending}>Cancel</Btn>
				<Btn variant="primary" type="submit" disabled={connect.isPending || template || !name.trim() || !modelIds.length}>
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
	const back = () => choice ? setChoice(undefined) : close();
	return (
		<Dialog.Root open onOpenChange={(open) => { if (!open) close(); }}>
			<Dialog.Portal>
				<Dialog.Overlay className="fixed inset-0 z-50 grid place-items-center bg-(--bg-scrim) p-3">
					<Dialog.Content className={`in-pop in-pop--modal flex max-h-[90dvh] w-full min-w-0 flex-col overflow-hidden text-body outline-none ${browse ? 'max-w-[590px]' : 'max-w-[460px]'}`}
						onCloseAutoFocus={(event) => {
							event.preventDefault();
							if (returnFocus.current instanceof HTMLElement && returnFocus.current.isConnected) returnFocus.current.focus();
							else document.querySelector<HTMLElement>('.provider-map [aria-selected=true]')?.focus();
						}}>
						<div className="flex min-h-12 items-center gap-2 border-b border-(--line) pr-3 pl-4">
							{choice && <IconBtn label="Back to providers" icon={ArrowLeft} onClick={back} />}
							<Dialog.Title className="min-w-0 flex-1 truncate text-body-lg font-semibold">{browse ? 'Browse providers' : plan ? 'Edit provider' : preset?.name ?? 'Custom provider'}</Dialog.Title>
							<Dialog.Close asChild><IconBtn label="Close" icon={X} /></Dialog.Close>
						</div>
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
								<Btn icon={Plus} variant="primary" onClick={() => setChoice('manual')}>Custom provider</Btn>
							</div>
						</> : preset && !preset.compatible && !plan ? (
							<div className="grid gap-3 p-4">
								<p>models.dev lists a different adapter for {preset.name}. Check the provider’s docs for an OpenAI-compatible URL before adding it manually.</p>
								<Docs preset={preset} />
								<Btn icon={Plus} onClick={() => setChoice('manual')}>Custom provider</Btn>
							</div>
						) : <div className="overflow-y-auto"><Setup preset={preset} plan={plan} cancel={back} select={select} /></div>}
					</Dialog.Content>
				</Dialog.Overlay>
			</Dialog.Portal>
		</Dialog.Root>
	);
}

export function CustomPlan({ subscription, edit }: { subscription: Subscription; edit: () => void }) {
	const queryClient = useQueryClient();
	const [confirm, setConfirm] = useState(false);
	const remove = useMutation({
		mutationFn: () => api.removeCustomProvider(subscription.id),
		onSuccess: () => queryClient.invalidateQueries({ queryKey: ['subscriptions'] }),
	});
	const endpoint = subscription.custom!;
	const connected = subscription.state === 'connected';
	return (
		<Card title={subscription.name} label={subscription.name} status={<>
			<Status tone={STATUS[subscription.state].tone}>{STATUS[subscription.state].label}</Status>
			<Btn variant={connected ? 'secondary' : 'primary'} onClick={edit}>{connected ? 'Edit' : 'Reconnect'}</Btn>
			{connected && <Disconnect subscription={subscription} />}
		</>}>
			<Lead title={endpoint.protocol === 'chat' ? 'Chat Completions' : 'Responses API'}>
				<span className="break-all">{endpoint.baseUrl}</span>
				{connected && subscription.models.some((model) => !model.price) && ' · Models without pricing don’t count toward spending caps.'}
			</Lead>
			{connected ? <>
				<GatewayModels subscription={subscription} />
				<PlanSettings subscription={subscription} pricedAs={null} />
			</> : <CardFooter caption={remove.error?.message ?? 'Your key has been removed.'}>
				<Btn variant={confirm ? 'danger' : 'dangerGhost'} disabled={remove.isPending} onBlur={() => setConfirm(false)} onClick={() => confirm ? remove.mutate() : setConfirm(true)}>
					{confirm ? 'Click again to remove' : 'Remove provider'}
				</Btn>
			</CardFooter>}
		</Card>
	);
}
