import { useMutation, useQuery } from '@tanstack/react-query';
import { Check, Copy, ExternalLink, Plus, RotateCw, Search } from '@/lib/icons';
import { useState } from 'react';
import { Card, CardFooter, CardSection, SpecGrid, Status } from '@/components/kit/instrument';
import { AREA } from '@/components/settings/repo-settings';
import { Btn, Icon, InlineCode, Spinner } from '@/components/kit/signal';
import { api } from '@/lib/api';
import type { Subscription } from '@/lib/api/plans';
import { age, tokens, until } from '@/lib/format';
import { FIELD, Note, PageHeading, SaveState } from './parts';
import { day, Disconnect, Lead, Models, Named, pickerModelsStat, PlanSettings, STATUS, useSaved, useSignIn } from './subscriptions-parts';
import { RuntimePlan } from './subscriptions-runtime';
import { KeyPlan } from './subscriptions-key';
import { ProviderSwitchboard } from './provider-switchboard';
import { CustomPlan, ProviderDialog, type ProviderDialogState } from './custom-provider';
import { GatewayPlan } from './subscriptions-gateway';

function Pending({ subscription }: { subscription: Subscription }) {
	const saved = useSaved();
	const [address, setAddress] = useState('');
	const login = subscription.login!;
	const finish = useMutation({ mutationFn: () => api.finishSubscriptionLogin(subscription.id, address), onSuccess: saved });
	const cancel = useMutation({ mutationFn: () => api.cancelSubscriptionLogin(subscription.id), onSuccess: saved });
	return (
		<>
			<CardSection label="Finish signing in" hint={login.listening ? 'Listening on this computer' : 'Paste the address'}>
				<ol className="m-0 flex list-decimal flex-col gap-1.5 pl-5 text-small leading-[18px] text-(--text-2)">
					<li>
						Approve Anton in the {subscription.name} tab.{' '}
						<a href={login.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-(--accent-text) hover:underline">
							Open it again
							<Icon icon={ExternalLink} size={11} />
						</a>
					</li>
					<li>
						{subscription.name} then sends that tab to <InlineCode>{login.redirectUri}</InlineCode>.{' '}
						{login.listening
							? 'When Anton runs on this computer it catches that and finishes on its own. Otherwise the page will not load: copy its whole address and paste it here.'
							: 'That page will not load: copy its whole address from the address bar and paste it here.'}
					</li>
				</ol>
				<form
					className="flex flex-wrap items-center gap-2"
					onSubmit={(event) => {
						event.preventDefault();
						finish.mutate();
					}}
				>
					<input
						value={address}
						onChange={(event) => setAddress(event.target.value)}
						placeholder={`${login.redirectUri}?code=…`}
						aria-label="Address ChatGPT sent you back to"
						className={`${FIELD} min-w-[240px] flex-1 font-mono text-small`}
					/>
					<Btn type="submit" size="sm" variant="primary" disabled={!address.trim() || finish.isPending}>
						{finish.isPending ? 'Connecting…' : 'Connect'}
					</Btn>
				</form>
				<SaveState pending={finish.isPending} success={false} error={finish.error ?? cancel.error} />
			</CardSection>
			<CardFooter caption={`Started ${age(login.startedAt)} ago · expires after 10 min`}>
				<Btn size="sm" variant="ghost" disabled={cancel.isPending} onClick={() => cancel.mutate()}>
					Cancel
				</Btn>
			</CardFooter>
		</>
	);
}

/** What differs between sign-in plans; ChatGPT's copy is the original. */
const SIGN_IN: Record<string, { tier: string; approve: string; command: string | null; placeholder: string; note: string; footer: string }> = {
	chatgpt: {
		tier: 'Plus or Pro',
		approve: 'Approve Anton for your Plus or Pro plan in a new tab.',
		command: 'npx @earendil-works/pi-ai@latest login openai',
		placeholder: '{ "openai": { "type": "oauth", "refresh": "…", "clientId": "oaiapp_…" } }',
		note: 'Run this on a computer with a browser, approve it in {name}, then paste the auth.json it writes.',
		footer: 'Plus or Pro · through Sign in with ChatGPT',
	},
};
const signInCopy = (id: string) =>
	SIGN_IN[id] ?? { tier: '', approve: 'Approve Anton for your plan in a new tab.', command: null, placeholder: '', note: 'Paste a sign-in as JSON.', footer: '' };

function Connect({ subscription }: { subscription: Subscription }) {
	const saved = useSaved();
	const signIn = useSignIn(subscription);
	const copy = signInCopy(subscription.id);
	const [credential, setCredential] = useState('');
	const importing = useMutation({
		mutationFn: () => api.importSubscriptionLogin(subscription.id, credential),
		onSuccess: (result) => {
			setCredential('');
			saved(result);
		},
	});
	return (
		<>
			<CardSection label={subscription.state === 'expired' ? 'Sign in again' : `Option 1 · Sign in with ${subscription.name}`} hint="Recommended">
				<Note info={`${subscription.name} only sends you back to an address on your own computer, so when Anton is hosted elsewhere you paste that address here.`}>
					{copy.approve}
				</Note>
				<div className="flex flex-wrap items-center gap-3">
					<Btn size="sm" variant="primary" disabled={signIn.isPending} onClick={() => signIn.mutate(window.open('', '_blank'))}>
						{signIn.isPending ? 'Opening…' : `Sign in with ${subscription.name}`}
					</Btn>
					<SaveState pending={signIn.isPending} success={false} error={signIn.error} />
				</div>
			</CardSection>
			<CardSection label="Option 2 · Bring a sign-in from your computer">
				<Note info="Anton renews it at once and keeps it renewed from then on, so the copy on that computer stops working; delete it there.">
					{copy.note.replace('{name}', subscription.name)}
				</Note>
				{copy.command ? <Command text={copy.command} label={`Command that signs in to ${subscription.name} on your computer`} /> : null}
				<form
					className="flex flex-col gap-2"
					onSubmit={(event) => {
						event.preventDefault();
						importing.mutate();
					}}
				>
					<textarea
						value={credential}
						onChange={(event) => setCredential(event.target.value)}
						rows={3}
						spellCheck={false}
						placeholder={copy.placeholder || 'Paste the sign-in as JSON'}
						aria-label="Sign-in to import"
						className={`${AREA} font-mono text-small leading-[18px]`}
					/>
					<div className="flex flex-wrap items-center justify-end gap-3">
						<SaveState pending={importing.isPending} success={false} error={importing.error} />
						<Btn type="submit" size="sm" disabled={!credential.trim() || importing.isPending}>
							{importing.isPending ? 'Importing…' : 'Import sign-in'}
						</Btn>
					</div>
				</form>
			</CardSection>
			<CardFooter caption={copy.footer} />
		</>
	);
}

function Connected({ subscription }: { subscription: Subscription }) {
	const saved = useSaved();
	const refresh = useMutation({ mutationFn: () => api.refreshSubscriptionModels(subscription.id), onSuccess: saved });
	const { countAtApiPrices } = subscription.options;
	return (
		<>
			<SpecGrid
				items={[
					{ label: 'Account', value: subscription.email ?? 'Signed in', title: subscription.email ?? undefined },
					{ label: 'Connected', value: subscription.connectedAt ? day(subscription.connectedAt) : '—' },
					{ label: 'Token renews', value: subscription.expiresAt ? until(subscription.expiresAt) : '—', tone: 'success' },
					pickerModelsStat(subscription),
					{ label: 'This month', value: `${tokens(subscription.monthTokens)} tokens`, tone: 'accent' },
					{ label: 'Counted as', value: countAtApiPrices ? 'API prices' : '$0 per call' },
				]}
			/>
			<Models subscription={subscription} />
			<PlanSettings subscription={subscription} error={refresh.error} />
			<CardFooter caption={subscription.modelsAt ? `Models checked ${age(subscription.modelsAt)} ago` : 'Models not checked yet'}>
				<Btn size="sm" variant="ghost" icon={RotateCw} disabled={refresh.isPending} onClick={() => refresh.mutate()}>
					{refresh.isPending ? 'Checking…' : 'Check again'}
				</Btn>
			</CardFooter>
		</>
	);
}

function Plan({ subscription }: { subscription: Subscription }) {
	const status = subscription.login ? { tone: 'accent' as const, label: 'Signing in' } : STATUS[subscription.state];
	const connected = subscription.state === 'connected';
	return (
		<Card
			title={`${subscription.name} plan`}
			sub={subscription.email ?? (subscription.login ? 'waiting for approval' : signInCopy(subscription.id).tier || undefined)}
			label={`${subscription.name} plan`}
			status={
				<>
					<Status tone={status.tone} pulse={connected || Boolean(subscription.login)}>
						{status.label}
					</Status>
					{connected && <Disconnect subscription={subscription} />}
				</>
			}
		>
			{connected ? (
				<Lead
					title={`${subscription.models.length} ${subscription.models.length === 1 ? 'model' : 'models'} on your plan`}
					info={
						<>
							<Named gateway={subscription.gateway} /> Anton renews the sign-in on its own a few minutes before each token lapses.
						</>
					}
				>
					Billed to your {subscription.name} plan's usage, not per token.
				</Lead>
			) : subscription.login ? (
				<Lead title={`Waiting for ${subscription.name}`}>Approve Anton in the {subscription.name} tab, then finish here.</Lead>
			) : subscription.state === 'expired' ? (
				<Lead title="The sign-in stopped working">
					<span className="text-(--bad)">{subscription.problem}</span>
				</Lead>
			) : (
				<Lead
					title={`Run tasks on your ${subscription.name} plan`}
					info="Their models join the model picker, and their calls count toward the plan's limits instead of costing money per token."
				>
					{signInCopy(subscription.id).footer}
				</Lead>
			)}
			{connected ? <Connected subscription={subscription} /> : subscription.login ? <Pending subscription={subscription} /> : <Connect subscription={subscription} />}
		</Card>
	);
}

function Command({ text, label }: { text: string; label: string }) {
	const [copied, setCopied] = useState(false);
	return (
		<div className="flex items-start gap-2">
			<pre aria-label={label} className="m-0 min-w-0 flex-1 rounded-control bg-(--bg-raised) px-3 py-2 font-mono text-small leading-[18px] break-all whitespace-pre-wrap text-(--text)">
				{text}
			</pre>
			<Btn
				size="sm"
				variant="ghost"
				icon={copied ? Check : Copy}
				onClick={() => void navigator.clipboard?.writeText(text).then(() => setCopied(true))}
				onBlur={() => setCopied(false)}
			>
				{copied ? 'Copied' : 'Copy'}
			</Btn>
		</div>
	);
}

export function SubscriptionPlan({ subscription }: { subscription: Subscription }) {
	switch (subscription.kind) {
		case 'runtime': return <RuntimePlan subscription={subscription} />;
		case 'key': return <KeyPlan subscription={subscription} />;
		case 'gateway': return <GatewayPlan subscription={subscription} />;
		default: return <Plan subscription={subscription} />;
	}
}

export function SubscriptionsPage() {
	const view = useQuery({ queryKey: ['subscriptions'], queryFn: api.subscriptions });
	const [picked, setPicked] = useState<string | null>(null);
	const all = view.data?.subscriptions ?? [];
	const current = all.find((plan) => plan.id === picked) ?? all[0];
	const [dialog, setDialog] = useState<ProviderDialogState>();
	const browse = () => setDialog({ type: 'browse' });
	const select = (id: string) => {
		setPicked(id);
		setDialog(undefined);
	};
	return (
		<>
			<PageHeading
				title="Subscriptions"
				info="Plans use your subscription limits. API gateways and custom providers can bill per token."
				actions={<div className="flex flex-wrap items-center gap-2 @max-xs/settings:[&>button]:px-1.5 @max-xs/settings:[&>button]:text-small">
					<Btn icon={Search} onClick={browse}>Browse providers</Btn>
					<Btn icon={Plus} variant="primary" onClick={() => setDialog({ type: 'custom' })}>Custom provider</Btn>
				</div>}
			>
				Run tasks on a plan you already pay for, or use your own API key.
			</PageHeading>
			{view.isPending && <div className="py-2"><Spinner /></div>}
			{view.isError && <div role="alert" className="text-body text-(--bad)">{view.error.message}</div>}
			{current && (
				<section className="in-card">
					<ProviderSwitchboard plans={all} current={current} select={select} browse={browse} />
					<div id="provider-details" role="tabpanel" className="border-t border-(--line)" aria-labelledby={`plan-tab-${current.id}`}>
						{current.custom ? (
							<CustomPlan key={current.id} subscription={current} edit={() => setDialog({ type: 'edit', plan: current })} />
						) : <SubscriptionPlan key={current.id} subscription={current} />}
					</div>
				</section>
			)}
			{dialog && <ProviderDialog state={dialog} plans={all} close={() => setDialog(undefined)} select={select} />}
		</>
	);
}
