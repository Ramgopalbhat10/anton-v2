import type { ReactNode } from 'react';
import { Status } from '@/components/kit/instrument';
import { Btn, Icon, Spinner } from '@/components/kit/signal';
import { MarkTile } from '@/components/marks/brand-marks';
import { OnSwitch, StateBadge, useConnectors } from '@/components/settings/connector-parts';
import { useMarketApps } from '@/components/settings/connectors';
import { SkillTile, skillArt } from '@/components/settings/skill-art';
import { displayName, InstallButton, useCatalogs, usePlugins } from '@/components/settings/skills';
import { ArrowUpRight, Sparkles } from '@/lib/icons';
import { openSettings } from '@/lib/settings-modal';
import type { Goal } from './progress';

const tools = ['github', 'linear', 'figma', 'notion', 'vercel', 'slack'];
const suggestions = {
	build: { apps: ['github', 'linear', 'vercel'], skills: /\b(code|coding|test(s|ing)?|debug(ging)?|api|git(hub)?|prototype|developer)\b/i },
	design: { apps: ['figma', 'github', 'linear'], skills: /\b(ui|ux|frontend|design|interface|layout|typography|animation|accessibility)\b/i },
	plan: { apps: ['notion', 'linear', 'googlecalendar'], skills: /\b(plan(ning)?|projects?|specs?|writing|docs|documents?|diagrams?|workflows?)\b/i },
};

function Choice({ name, description, suggested, mark, onOpen, children }: {
	name: string; description: string; suggested: boolean; mark: ReactNode; onOpen: () => void; children: ReactNode;
}) {
	return (
		<div className="in-card flex-row items-center gap-2.5 p-3 hover:bg-(--bg-raised)">
			{mark}
			<div className="min-w-0 flex-1">
				<button type="button" onClick={onOpen} className="flex max-w-full items-center gap-1 text-body font-medium outline-none after:absolute after:inset-0 after:rounded-card focus-visible:after:shadow-(--focus-inset)">
					<span className="truncate" title={name}>{name}</span>
					{suggested && <><Icon icon={Sparkles} size="sm" className="text-(--accent-text)" /><span className="sr-only"> (suggested)</span></>}
				</button>
				<p className="mt-0.5 line-clamp-2 text-small leading-4 text-(--text-2) wrap-anywhere" title={description}>{description}</p>
			</div>
			{children}
		</div>
	);
}

function Browse({ kind, suggested }: { kind: 'skills' | 'connectors'; suggested: boolean }) {
	return (
		<div className="flex flex-wrap items-center justify-between gap-2">
			{suggested && <span className="inline-flex items-center gap-1.5 text-small text-(--accent-text)"><Icon icon={Sparkles} size="sm" />Suggested for your goal</span>}
			<Btn variant="ghost" size="sm" className="ml-auto" onClick={() => openSettings(`/settings/${kind}?tab=discover`)}>Browse all {kind} <Icon icon={ArrowUpRight} size="sm" /></Btn>
		</div>
	);
}

export function ConnectorStep({ goal }: { goal: Goal | null }) {
	const connectors = useConnectors();
	const { byId } = useMarketApps(connectors.data);
	const suggested = goal ? suggestions[goal].apps : [];
	const ids = [...new Set([...suggested, ...tools])].slice(0, 6);
	return (
		<div className="grid gap-3">
			<Browse kind="connectors" suggested={!!goal} />
			{connectors.isPending ? <Spinner /> : connectors.isError ? (
				<div role="alert" className="text-small text-(--bad)">{connectors.error.message} <Btn size="sm" onClick={() => void connectors.refetch()}>Retry</Btn></div>
			) : (
				<div className="grid gap-2.5 @xl:grid-cols-2">
					{ids.map((id) => {
						const app = byId.get(id);
						if (!app) return null;
						const { item, name, open, mark, tagline } = app;
						return (
							<Choice key={id} name={name} suggested={suggested.includes(id)} description={tagline} mark={<MarkTile mark={mark} size="lg" />}
								onOpen={() => openSettings(`/settings/connectors/view?${new URLSearchParams(open)}`)}>
								{!item ? <span aria-hidden className="pointer-events-none text-small text-(--text-2)">Connect</span> : item.state === 'needs-sign-in' ? <StateBadge state={item.state} /> : (
									<div className="relative flex max-w-1/2 items-center gap-1 wrap-anywhere"><OnSwitch item={item} /></div>
								)}
							</Choice>
						);
					})}
				</div>
			)}
		</div>
	);
}

export function SkillStep({ goal }: { goal: Goal | null }) {
	const plugins = usePlugins();
	const catalogs = useCatalogs(plugins.data?.marketplaces ?? []);
	const items = catalogs.items.filter(({ item }) => !item.bundle).map(({ item, marketplace }) => ({
		item, marketplace,
		suggested: !!goal && suggestions[goal].skills.test(`${item.name.replaceAll('_', ' ')} ${item.description}`),
	})).sort((a, b) => Number(b.suggested) - Number(a.suggested)).slice(0, 6);
	return (
		<div className="grid gap-3">
			<Browse kind="skills" suggested={items.some(({ suggested }) => suggested)} />
			{plugins.isError && <div role="alert" className="text-small text-(--bad)">{plugins.error.message} <Btn size="sm" onClick={() => void plugins.refetch()}>Retry</Btn></div>}
			{catalogs.failures.map(({ marketplace, retry }) => (
				<div key={marketplace} role="alert" className="text-small text-(--bad)">Could not load {marketplace}. <Btn size="sm" onClick={() => void retry()}>Retry</Btn></div>
			))}
			{plugins.isPending || catalogs.pending ? <Spinner /> : !items.length && plugins.data && !catalogs.failures.length ? (
				<p className="text-body text-(--text-2)">No marketplace skills found. Browse Skills to add a source or install from GitHub.</p>
			) : null}
			<div className="grid gap-2.5 @xl:grid-cols-2">
				{items.map(({ item, marketplace, suggested }) => {
					const pick = { marketplace, name: item.name };
					const installed = plugins.data?.plugins.find((plugin) => plugin.id === item.id);
					return (
						<Choice key={`${marketplace}:${item.id}`} name={displayName(item.name)} description={item.description || marketplace} suggested={suggested}
							mark={<SkillTile art={skillArt(item)} />} onOpen={() => openSettings(`/settings/skills/view?${new URLSearchParams(pick)}`)}>
							{installed || item.installed ? <Status tone={installed?.enabled === false ? 'neutral' : 'success'}>{installed?.enabled === false ? 'Off' : 'Installed'}</Status> : <InstallButton name={item.name} pick={pick} />}
						</Choice>
					);
				})}
			</div>
		</div>
	);
}
