import { keepPreviousData, useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { Blocks, ChevronDown, ChevronRight, FileText, Github, type IconComponent, Layers, List, Pin, Plus, Settings2, SlidersHorizontal, Star, Store, Trash2, X } from '@/lib/icons';
import { Popover as PopoverPrimitive } from 'radix-ui';
import { type ReactNode, useEffect, useState } from 'react';
import { Caption, Count, Segmented, SegmentedItem, Status } from '@/components/kit/instrument';
import { Btn, EmptyLine, EmptyState, Icon, IconBtn, InfoTip, Menu, MenuContent, MenuItem, MenuTrigger, SearchField, Spinner, Switch } from '@/components/kit/signal';
import { ADDED_FILES } from '@/lib/api/outputs';
import { api } from '@/lib/api';
import type { CatalogItem, GitHubSearch, Plugin, PluginPick } from '@/lib/api/plugins';
import { tokens } from '@/lib/format';
import { cn } from '@/lib/utils';
import { skillArt, SkillIllustration, SkillTile } from './skill-art';
import { SkillCommand } from './skill-command';
import { SkillUsageTab } from './skill-usage';
import { FIELD, Note } from './parts';

/** Cards shown at once on Discover; "Show more" adds as many again. */
const PAGE = 24;
/** GitHub is searched once typing pauses this long. */
const SEARCH_DELAY_MS = 400;

export type SkillsTab = 'installed' | 'discover' | 'usage';
export type ViewSearch = { marketplace?: string; name?: string; address?: string; plugin?: string; command?: string };

type PluginsView = { plugins: Plugin[]; marketplaces: string[]; alwaysOn?: string[] };

export function usePlugins() {
	return useQuery({ queryKey: ['plugins'], queryFn: api.plugins });
}

export function usePluginMutation<T>(run: (input: T) => Promise<{ plugins: Plugin[]; alwaysOn?: string[] }>, optimistic?: (plugins: Plugin[], input: T) => Plugin[]) {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: run,
		onMutate: async (input) => {
			if (!optimistic) return undefined;
			await queryClient.cancelQueries({ queryKey: ['plugins'] });
			const prev = queryClient.getQueryData<PluginsView>(['plugins']);
			if (prev) queryClient.setQueryData<PluginsView>(['plugins'], { ...prev, plugins: optimistic(prev.plugins, input) });
			return prev;
		},
		onError: (_, __, prev) => {
			if (prev !== undefined) queryClient.setQueryData(['plugins'], prev);
		},
		onSuccess: (result) => {
			queryClient.setQueryData<PluginsView>(['plugins'], (current) => current && { ...current, plugins: result.plugins, alwaysOn: result.alwaysOn ?? current.alwaysOn });
			void queryClient.invalidateQueries({ queryKey: ['catalog'] });
			void queryClient.invalidateQueries({ queryKey: ['plugin-preview'] });
			void queryClient.invalidateQueries({ queryKey: ['skills'] });
		},
	});
}

export function useAlwaysOnMutation() {
	const queryClient = useQueryClient();
	// Independent pin requests can finish in either order. Never replace another pin on success or rollback.
	function setPin(name: string, alwaysOn: boolean) {
		queryClient.setQueryData<PluginsView>(['plugins'], (current) => {
			if (!current) return current;
			const pins = new Set(current.alwaysOn);
			if (alwaysOn) pins.add(name);
			else pins.delete(name);
			return {
				...current,
				alwaysOn: [...pins],
				plugins: current.plugins.map((plugin) => ({
					...plugin,
					skills: plugin.skills.map((item) => (item.name === name ? { ...item, alwaysOn } : item)),
				})),
			};
		});
	}
	return useMutation({
		mutationFn: ({ skill, alwaysOn }: { skill: string; alwaysOn: boolean }) => api.setAlwaysOnSkill(skill, alwaysOn),
		onMutate: async ({ skill, alwaysOn }) => {
			await queryClient.cancelQueries({ queryKey: ['plugins'] });
			const prev = queryClient.getQueryData<PluginsView>(['plugins'])?.alwaysOn?.includes(skill) ?? false;
			setPin(skill, alwaysOn);
			return prev;
		},
		onError: (_, { skill }, prev) => {
			if (prev !== undefined) setPin(skill, prev);
		},
		onSuccess: (result, { skill }) => {
			setPin(skill, result.alwaysOn.includes(skill));
			void queryClient.invalidateQueries({ queryKey: ['plugin-preview'] });
			void queryClient.invalidateQueries({ queryKey: ['skills'] });
		},
	});
}

export function AlwaysOnButton({ name, alwaysOn, inactive, compact = false }: { name: string; alwaysOn: boolean; inactive?: string; compact?: boolean }) {
	const toggle = useAlwaysOnMutation();
	const blocked = Boolean(inactive) && !alwaysOn;
	const label = alwaysOn ? `Stop always loading /${name}` : `Always load /${name}`;
	const title = toggle.error ? toggle.error.message : blocked ? inactive : alwaysOn ? `Remove /${name} from the system prompt` : `Always include /${name} in the system prompt`;
	return (
		<button
			type="button"
			aria-pressed={alwaysOn}
			aria-label={label}
			title={title}
			disabled={toggle.isPending || blocked}
			onClick={() => toggle.mutate({ skill: name, alwaysOn: !alwaysOn })}
			className={cn(
				'relative inline-flex h-6 shrink-0 items-center gap-1 rounded-control border px-2 text-micro font-medium focus-visible:outline-hidden focus-visible:shadow-(--focus) disabled:opacity-50',
				alwaysOn
					? 'border-(--accent-line) bg-(--accent-soft) text-(--accent-text) enabled:hover:brightness-95'
					: 'border-(--line-strong) bg-transparent text-(--text-3) enabled:hover:bg-(--bg-hover) enabled:hover:text-(--text)',
			)}
		>
			<Icon icon={Pin} size={11} />
			{compact ? (alwaysOn ? <span className="hidden @sm/settings:inline">Always on</span> : null) : <span>Always on</span>}
		</button>
	);
}

export const viewSearch = (pick: PluginPick): ViewSearch => ({ ...pick });

/** `owner/repo`, a deeper path or a GitHub URL, which can be opened as it is. */
export const looksLikeAddress = (text: string) => /^(https?:\/\/(www\.)?github\.com\/)?[\w.-]+\/[\w.-]+(\/\S*)?$/i.test(text.trim());

export const owner = (repo: string) => repo.split('/')[0] ?? repo;

const cardLink = 'min-w-0 truncate font-semibold text-(--text) focus-visible:outline-hidden after:absolute after:inset-0 after:rounded-dialog focus-visible:after:shadow-(--focus-inset)';
const rowLink = 'block truncate text-body font-medium text-(--text) focus-visible:outline-hidden after:absolute after:inset-y-px after:inset-x-0 after:rounded-control hover:after:bg-(--bg-hover) focus-visible:after:shadow-(--focus-inset)';

export function displayName(name: string) {
	const label = name.split('/').at(-1)?.replace(/[-_]/g, ' ') || name;
	return (label.charAt(0).toUpperCase() + label.slice(1)).replace(/\b(api|mcp|pdf|svg|ui|ux|html)\b/gi, (word) => word.toUpperCase());
}

function Grid({ children }: { children: ReactNode }) {
	return <div className="grid grid-cols-1 gap-x-7 gap-y-1 @xl/settings:grid-cols-2">{children}</div>;
}

function Source({ plugin }: { plugin: Plugin }) {
	const added = plugin.source.repo === ADDED_FILES;
	const label = added ? `Artifacts · ${plugin.source.path}` : plugin.marketplace ?? [plugin.source.repo, plugin.source.path].filter(Boolean).join('/');
	return (
		<span className="flex min-w-0 items-center gap-1 text-small text-(--text-3)" title={label}>
			<Icon icon={added ? FileText : plugin.marketplace ? Store : Github} size={12} />
			<span className="truncate">{label}</span>
		</span>
	);
}

function PluginControls({ plugin }: { plugin: Plugin }) {
	const toggle = usePluginMutation(
		(enabled: boolean) => api.setPluginEnabled(plugin.id, enabled),
		(plugins, enabled) => plugins.map((item) => (item.id === plugin.id ? { ...item, enabled } : item)),
	);
	const remove = usePluginMutation(() => api.removePlugin(plugin.id));
	const error = toggle.error ?? remove.error;
	const pending = toggle.isPending || remove.isPending;
	return (
		<div className="relative flex shrink-0 items-center gap-2">
			{error && <span role="alert" className="text-(--bad)"><InfoTip label={`Could not change skill: ${error.message}`}>{error.message}</InfoTip></span>}
			{plugin.source.repo === ADDED_FILES && (
				<IconBtn icon={Trash2} size="xs" label={`Remove ${plugin.name}`} disabled={pending} onClick={() => remove.mutate(undefined)} />
			)}
			<Switch checked={plugin.enabled} disabled={pending} onChange={(enabled) => toggle.mutate(enabled)}
				label={<span className="sr-only">Use {plugin.name}</span>} />
		</div>
	);
}

function Pack({ plugin }: { plugin: Plugin }) {
	const art = skillArt(plugin);
	const inactive = plugin.enabled ? plugin.skills.filter((skill) => !skill.active) : [];
	const alwaysOnCount = plugin.skills.filter((skill) => skill.alwaysOn).length;
	return (
		<article className="skill-cover flex min-h-42 min-w-0 snap-start flex-col items-start gap-2.5 p-4 @3xl/settings:p-5" style={art.style}>
			<SkillIllustration art={art} />
			<div className="flex w-3/5 items-center gap-2.5">
				<SkillTile art={art} />
				<Link to="/settings/skills/view" search={{ plugin: plugin.id }} title={plugin.name} aria-label={plugin.name}
					className={cn(cardLink, 'text-h3 tracking-tight @3xl/settings:text-h2')}>{displayName(plugin.name)}</Link>
			</div>
			<p className="m-0 line-clamp-3 w-3/5 text-small leading-relaxed text-pretty text-(--text-2) @3xl/settings:text-body">
				{plugin.description || plugin.skills.map((skill) => `/${skill.name}`).join(', ')}
			</p>
			<div className="mt-auto flex w-full items-center justify-between gap-2">
				<div className="flex flex-wrap items-center gap-2">
					<Link to="/settings/skills/view" search={{ plugin: plugin.id, command: '' }} aria-label={`Skills in ${plugin.name}`}
						className="relative inline-flex h-7 items-center gap-1.5 rounded-full bg-(--bg-active) px-2.5 text-small font-medium focus-visible:outline-hidden hover:bg-(--bg-overlay) focus-visible:shadow-(--focus)">
						<Icon icon={Layers} size={13} />{plugin.skills.length} skills<Icon icon={ChevronRight} size={13} />
					</Link>
					{alwaysOnCount > 0 && (
						<Link to="/settings/skills/view" search={{ plugin: plugin.id, command: '' }} aria-label={`${alwaysOnCount} always-on ${alwaysOnCount === 1 ? 'skill' : 'skills'} in ${plugin.name}`}
							className="relative inline-flex h-7 items-center gap-1 rounded-full border border-(--accent-line) bg-(--accent-soft) px-2.5 text-small font-medium text-(--accent-text) focus-visible:outline-hidden focus-visible:shadow-(--focus)">
							<Icon icon={Pin} size={12} />{alwaysOnCount} always on
						</Link>
					)}
					{inactive.length > 0 && (
						<span className="relative">
							<InfoTip label={`${inactive.length} overlapping ${inactive.length === 1 ? 'skill' : 'skills'}`}>An earlier plugin supplies {inactive.map((s) => `/${s.name}`).join(', ')}.</InfoTip>
						</span>
					)}
				</div>
				<PluginControls plugin={plugin} />
			</div>
		</article>
	);
}

function InstalledRow({ plugin, needle }: { plugin: Plugin; needle: string }) {
	const single = plugin.skills.length === 1;
	const skill = single ? plugin.skills[0] : plugin.skills.find((item) => item.name.toLowerCase().includes(needle));
	const open: ViewSearch = { plugin: plugin.id, command: single ? undefined : skill?.name };
	const inactive = !plugin.enabled ? 'This plugin is off' : !skill?.active ? 'An earlier plugin supplies this skill' : undefined;
	return (
		<article className="relative -mx-2 flex min-h-16 min-w-0 items-center gap-2.5 px-2 py-2 @xl/settings:gap-4">
			<SkillTile art={skillArt(plugin)} />
			<div className="min-w-0 flex-1">
				<Link to="/settings/skills/view" search={open} aria-label={plugin.name} title={plugin.name} className={rowLink}>{displayName(plugin.name)}</Link>
				{!single && skill ? <span className="block truncate font-mono text-micro text-(--accent-text)">/{skill.name}</span> : <Source plugin={plugin} />}
			</div>
			<p className="m-0 hidden min-w-0 flex-[1.35] text-small leading-relaxed text-(--text-2) @3xl/settings:line-clamp-2">{plugin.description}</p>
			<div className="hidden w-44 justify-end @lg/settings:flex">
				{single && skill ? <SkillCommand name={skill.name} inactive={inactive} /> : (
					<Link className="relative text-small text-(--text-2) hover:underline" to="/settings/skills/view" search={{ ...open, command: skill?.name ?? '' }}>{plugin.skills.length} skills</Link>
				)}
			</div>
			{single && skill && <AlwaysOnButton name={skill.name} alwaysOn={Boolean(skill.alwaysOn)} inactive={inactive} compact />}
			<PluginControls plugin={plugin} />
		</article>
	);
}

function ShelfMenu({ label, options, value, onSelect, icon }: {
	label: string; options: string[]; value: string; onSelect: (value: string) => void; icon: IconComponent;
}) {
	return (
		<Menu>
			<MenuTrigger asChild>
				<Btn size="sm" variant="ghost" icon={icon} aria-label={`${label}: ${value}`}>
					<span className="hidden @sm/settings:inline">{value}</span><Icon icon={ChevronDown} size={12} />
				</Btn>
			</MenuTrigger>
			<MenuContent align="end">
				{options.map((option) => <MenuItem key={option} checked={value === option} onSelect={() => onSelect(option)}>{option}</MenuItem>)}
			</MenuContent>
		</Menu>
	);
}

function AddAlwaysOn({ onAdded }: { onAdded?: () => void }) {
	const [name, setName] = useState('');
	const [open, setOpen] = useState(false);
	const toggle = useAlwaysOnMutation();
	return (
		<PopoverPrimitive.Root open={open} onOpenChange={(next) => { setOpen(next); if (!next) { setName(''); toggle.reset(); } }}>
			<PopoverPrimitive.Trigger asChild>
				<Btn size="xs" variant="ghost" icon={Plus}>Add by name</Btn>
			</PopoverPrimitive.Trigger>
			<PopoverPrimitive.Portal>
				<PopoverPrimitive.Content align="end" sideOffset={6} collisionPadding={12} className="in-pop z-50 flex w-[300px] max-w-[calc(100vw-24px)] flex-col gap-2.5 p-3 text-(--text) outline-none">
					<Caption>Always load a skill</Caption>
					<p className="m-0 text-small leading-[17px] text-(--text-3)">Enter any installed or repository skill name, such as <code>caveman</code> or <code>/ponytail</code>.</p>
					<form className="flex items-center gap-1.5" onSubmit={(event) => {
						event.preventDefault();
						const value = name.trim().replace(/^\/+/, '').toLowerCase();
						if (!value) return;
						toggle.mutate({ skill: value, alwaysOn: true }, { onSuccess: () => { setName(''); setOpen(false); onAdded?.(); } });
					}}>
						<input
							value={name}
							onChange={(event) => { setName(event.target.value); if (toggle.isError) toggle.reset(); }}
							placeholder="caveman"
							aria-label="Skill name to always load"
							className={cn(FIELD, 'h-7 flex-1 font-mono')}
						/>
						<Btn type="submit" size="sm" variant="primary" disabled={!name.trim() || toggle.isPending}>Add</Btn>
					</form>
					{toggle.isError ? <p role="alert" className="m-0 text-small text-(--bad)">{toggle.error.message}</p> : null}
				</PopoverPrimitive.Content>
			</PopoverPrimitive.Portal>
		</PopoverPrimitive.Root>
	);
}

function AlwaysOnBar({ plugins, alwaysOn }: { plugins: Plugin[]; alwaysOn: string[] }) {
	const toggle = useAlwaysOnMutation();
	const byName = new Map<string, { plugin: Plugin; active: boolean; tokens?: number }>();
	for (const plugin of plugins) {
		for (const skill of plugin.skills) {
			const prev = byName.get(skill.name);
			if (!prev || (!prev.active && skill.active)) byName.set(skill.name, { plugin, active: plugin.enabled && skill.active, tokens: skill.tokens });
		}
	}
	const totalTokens = alwaysOn.reduce((sum, name) => {
		const found = byName.get(name);
		return sum + (found?.active && found.tokens ? found.tokens : 0);
	}, 0);
	return (
		<section aria-label="Always in system prompt" className="in-card flex min-w-0 flex-col gap-2.5 px-3.5 py-3">
			<div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
				<span className="inline-flex min-w-0 items-center gap-1.5 text-small font-medium text-(--text)">
					<Icon icon={Pin} size={13} className="text-(--accent-text)" />
					Always in system prompt
					<InfoTip label="About always-on skills">
						Always-on skills are included in the system prompt at the start of every new chat and task without calling activate_skill. Repository skills (.agents/skills and .claude/skills) can be added by name and load whenever a task’s repository provides them.
					</InfoTip>
				</span>
				{totalTokens > 0 && <span className="in-num text-micro text-(--text-3)">~{tokens(totalTokens)} tokens</span>}
				<div className="ml-auto flex shrink-0 items-center gap-2">
					{toggle.isError && <span role="alert" className="text-(--bad)"><InfoTip label={`Could not update always-on skill: ${toggle.error.message}`}>{toggle.error.message}</InfoTip></span>}
					<AddAlwaysOn />
				</div>
			</div>
			{alwaysOn.length > 0 ? (
				<div className="flex flex-wrap items-center gap-1.5">
					{alwaysOn.map((name) => {
						const found = byName.get(name);
						const inactive = Boolean(found && !found.active);
						const repoOnly = !found;
						return (
							<span
								key={name}
								title={repoOnly ? `Loads automatically whenever a task’s repository defines /${name}` : inactive ? 'The installed plugin providing this skill is off' : undefined}
								className={cn(
									'inline-flex h-6 min-w-0 max-w-full items-center gap-1 rounded-control border pr-1 pl-2 font-mono text-micro',
									found && !inactive
										? 'border-(--accent-line) bg-(--accent-soft) text-(--accent-text)'
										: 'border-(--line-strong) bg-(--bg-hover) text-(--text-3)',
								)}
							>
								{found ? (
									<Link to="/settings/skills/view" search={{ plugin: found.plugin.id, command: found.plugin.skills.length > 1 ? name : undefined }} className="min-w-0 truncate focus-visible:outline-hidden hover:underline focus-visible:shadow-(--focus)">
										/{name}
									</Link>
								) : (
									<span className="min-w-0 truncate">/{name}</span>
								)}
								{found?.active && found.tokens ? <span className="font-sans text-(--text-3)">~{tokens(found.tokens)}</span> : null}
								{inactive ? <span className="font-sans">· off</span> : null}
								{repoOnly ? <span className="font-sans">· repo</span> : null}
								<button
									type="button"
									aria-label={`Remove /${name} from always-on skills`}
									disabled={toggle.isPending}
									onClick={() => toggle.mutate({ skill: name, alwaysOn: false })}
									className="inline-flex size-4 shrink-0 items-center justify-center rounded-inner text-(--text-3) focus-visible:outline-hidden hover:bg-(--bg-active) hover:text-(--text) focus-visible:shadow-(--focus) disabled:opacity-50"
								>
									<Icon icon={X} size={10} />
								</button>
							</span>
						);
					})}
				</div>
			) : (
				<p className="m-0 text-small text-(--text-3)">None yet. Pin any skill below — or add a repository skill by name — to include its instructions in every new chat.</p>
			)}
		</section>
	);
}

function Installed({ plugins, alwaysOn, query, onDiscover }: { plugins: Plugin[]; alwaysOn: string[]; query: string; onDiscover: () => void }) {
	const [filter, setFilter] = useState('All skills');
	const [sort, setSort] = useState('Recent');
	const needle = query.toLowerCase();
	const shown = plugins.filter((plugin) => {
		const source = plugin.source.repo === ADDED_FILES ? 'Artifacts' : plugin.marketplace ? 'Marketplace' : 'GitHub';
		if (filter === 'Always on') {
			if (!plugin.skills.some((skill) => skill.alwaysOn)) return false;
		} else if (!['All skills', source, plugin.enabled ? 'Enabled' : 'Disabled'].includes(filter)) return false;
		return !needle || [plugin.name, displayName(plugin.name), plugin.description, plugin.source.repo, plugin.source.path, plugin.marketplace,
			...plugin.skills.map((skill) => skill.name)].some((text) => text?.toLowerCase().includes(needle));
	});
	shown.sort((a, b) => {
		if (sort === 'Name') return displayName(a.name).localeCompare(displayName(b.name));
		if (sort === 'Source') return a.source.repo.localeCompare(b.source.repo);
		return b.installedAt.localeCompare(a.installedAt);
	});
	if (!plugins.length) {
		return (
			<div className="flex min-w-0 flex-col gap-5">
				<EmptyState icon={Blocks} title="No skills installed yet" body="Browse your marketplaces or preview a GitHub repository before installing.">
					<Btn size="sm" variant="primary" icon={Store} onClick={onDiscover}>Discover skills</Btn>
				</EmptyState>
				<AlwaysOnBar plugins={plugins} alwaysOn={alwaysOn} />
			</div>
		);
	}
	const packs = needle ? [] : shown.filter((plugin) => plugin.skills.length > 1);
	const rows = needle ? shown : shown.filter((plugin) => plugin.skills.length <= 1);
	const heading = needle || !shown.length ? 'Search results' : packs.length ? 'Skill packs' : 'Individual skills';
	return (
		<div className="flex min-w-0 flex-col gap-5">
			<AlwaysOnBar plugins={plugins} alwaysOn={alwaysOn} />
			<section aria-label={heading}>
				<div className="mb-3 flex items-center justify-between gap-1">
					<h2 className="flex items-center gap-2 text-body-lg font-semibold @sm/settings:text-h3">{heading}<Count>{packs.length || rows.length}</Count></h2>
					<div className="flex items-center gap-1">
						<ShelfMenu label="Filter" icon={SlidersHorizontal} options={['All skills', 'Always on', 'Enabled', 'Disabled', 'GitHub', 'Marketplace', 'Artifacts']} value={filter} onSelect={setFilter} />
						<ShelfMenu label="Sort" icon={List} options={['Recent', 'Name', 'Source']} value={sort} onSelect={setSort} />
					</div>
				</div>
				{packs.length > 0 ? (
					<div data-noscrollbar className={cn('grid snap-x snap-mandatory grid-flow-col gap-3 overflow-x-auto @xl/settings:grid-flow-row @xl/settings:grid-cols-2 @xl/settings:overflow-visible', packs.length === 1 ? 'auto-cols-[100%]' : 'auto-cols-[88%]')}>
						{packs.map((plugin) => <Pack key={plugin.id} plugin={plugin} />)}
					</div>
				) : null}
				{!shown.length && (
					<EmptyState title="No matching skills">
						{filter !== 'All skills' && <Btn onClick={() => setFilter('All skills')}>Clear filter</Btn>}
						<Btn onClick={onDiscover}>Search Discover instead</Btn>
					</EmptyState>
				)}
				{packs.length > 0 && rows.length > 0 && <h2 className="mt-6 mb-1 flex items-center gap-2 text-body-lg font-semibold @sm/settings:text-h3">Individual skills<Count>{rows.length}</Count></h2>}
				{rows.length > 0 && <div className="flex flex-col gap-0.5">{rows.map((plugin) => <InstalledRow key={plugin.id} plugin={plugin} needle={needle} />)}</div>}
			</section>
			<Note info="Type / and a skill’s name in a task to ask for it. If two enabled plugins provide the same skill, the earlier installation takes precedence. Sorting here only changes the display.">
				A repository’s own <code>.agents/skills</code> and <code>.claude/skills</code> come first.
			</Note>
		</div>
	);
}

export function InstallButton({ pick, name }: { pick: PluginPick; name: string }) {
	const install = usePluginMutation(() => api.installPlugin(pick));
	if (install.isPending) return <Spinner size={14} />;
	return (
		<Btn variant="secondary" size="sm" className="relative rounded-full px-3" aria-label={`Install ${name}`}
			title={install.error?.message} onClick={() => install.mutate(undefined)}>
			{install.isError ? <span role="alert" className="text-(--bad)">Retry<span className="sr-only">: {install.error.message}</span></span> : 'Install'}
		</Btn>
	);
}

function CatalogCard({ item, marketplace, featured = false }: {
	item: Pick<CatalogItem, 'name' | 'id' | 'description'> & Partial<Pick<CatalogItem, 'bundle' | 'installed' | 'skills'>>;
	marketplace?: string;
	featured?: boolean;
}) {
	const pick = marketplace ? { marketplace, name: item.name } : { address: item.id };
	const title = item.bundle ? item.name.slice(item.bundle.length + 1) : item.name;
	const art = skillArt(item);
	const link = (
		<Link to="/settings/skills/view" search={viewSearch(pick)} aria-label={title} title={item.name}
			className={featured ? cn(cardLink, 'text-h3 tracking-tight') : rowLink}>{displayName(title)}</Link>
	);
	const action = item.installed ? <Status tone="success">Installed</Status> : <InstallButton pick={pick} name={item.name} />;
	if (featured) return (
		<article className="skill-cover flex min-h-44 snap-start flex-col items-start gap-2.5 p-4" style={art.style}>
			<div className="grid w-3/5 min-w-0 gap-2.5">
				{link}
				<p className="m-0 line-clamp-4 text-small leading-relaxed text-pretty text-(--text-2)">{item.description || marketplace}</p>
			</div>
			<SkillIllustration art={art} />
			<div className="mt-auto flex items-center gap-3 text-small text-(--text-3)">{action}{item.skills?.length} skills</div>
		</article>
	);
	return (
		<article className="relative -mx-2 flex min-h-18 min-w-0 items-center gap-3 px-2 py-3">
			<SkillTile art={art} />
			<div className="min-w-0 flex-1">
				{link}
				<span className="block truncate text-micro text-(--text-3)">
					{item.bundle && `${item.bundle} · `}{marketplace ?? item.id}
					{item.skills && item.skills.length > 1 && ` · ${item.skills.length} skills`}
				</span>
				{item.description && <p className="m-0 line-clamp-2 text-small text-(--text-2)">{item.description}</p>}
			</div>
			{action}
		</article>
	);
}

function ManageMarketplaces({ saved }: { saved: string[] }) {
	const queryClient = useQueryClient();
	const [adding, setAdding] = useState('');
	const save = useMutation({
		mutationFn: api.saveMarketplaces,
		onSuccess: (result) => queryClient.setQueryData<PluginsView>(['plugins'], (current) => current && { ...current, marketplaces: result.marketplaces }),
	});
	return (
		<PopoverPrimitive.Root>
			<PopoverPrimitive.Trigger asChild>
				<IconBtn icon={Settings2} size="sm" label="Manage marketplaces" />
			</PopoverPrimitive.Trigger>
			<PopoverPrimitive.Portal>
				<PopoverPrimitive.Content
					align="end"
					sideOffset={6}
					collisionPadding={12}
					className="in-pop z-50 flex w-[320px] max-w-[calc(100vw-24px)] flex-col gap-2 p-3 text-(--text) outline-none"
				>
					<Caption>Marketplaces</Caption>
					<p className="m-0 text-small leading-[17px] text-(--text-3)">Repositories that list plugins, in Claude Code’s marketplace.json or Devin’s format.</p>
					<div className="flex flex-col gap-0.5">
						{saved.map((marketplace) => (
							<div key={marketplace} className="flex h-7 items-center gap-2 rounded-control pr-0.5 pl-2 hover:bg-(--bg-hover)">
								<Icon icon={Store} size={12} className="text-(--text-3)" />
								<span className="min-w-0 flex-1 truncate text-small">{marketplace}</span>
								<IconBtn icon={X} size="xs" label={`Remove ${marketplace}`} onClick={() => save.mutate(saved.filter((item) => item !== marketplace))} />
							</div>
						))}
					</div>
					<form
						className="flex items-center gap-1.5"
						onSubmit={(event) => {
							event.preventDefault();
							if (adding.trim()) save.mutate([...saved, adding.trim()], { onSuccess: () => setAdding('') });
						}}
					>
						<input
							value={adding}
							onChange={(event) => setAdding(event.target.value)}
							placeholder="owner/repo"
							aria-label="Marketplace to add"
							className={cn(FIELD, 'h-7 flex-1 font-mono')}
						/>
						<Btn type="submit" size="sm" icon={Plus} disabled={!adding.trim() || save.isPending}>
							Add
						</Btn>
					</form>
					{save.isError ? <p className="m-0 text-small text-(--bad)">{save.error.message}</p> : null}
				</PopoverPrimitive.Content>
			</PopoverPrimitive.Portal>
		</PopoverPrimitive.Root>
	);
}

const SKELETONS = Array.from({ length: 6 }, (_, index) => index);

export function useCatalogs(marketplaces: string[]) {
	return useQueries({
		queries: marketplaces.map((marketplace) => ({
			queryKey: ['catalog', marketplace],
			queryFn: () => api.catalog(marketplace),
			staleTime: 5 * 60_000,
			retry: 1,
		})),
		combine: (results) => ({
			items: results.flatMap((result, index) => (result.data?.entries ?? []).map((item) => ({ item, marketplace: marketplaces[index] as string }))),
			pending: results.some((result) => result.isPending),
			failures: results.flatMap((result, index) => (result.isError ? [{ marketplace: marketplaces[index] as string, error: result.error, retry: result.refetch }] : [])),
		}),
	});
}

/** The value, once it has stopped changing for `delay`; empty until then. */
function useSettled(value: string, delay: number) {
	const [settled, setSettled] = useState('');
	useEffect(() => {
		const timer = setTimeout(() => setSettled(value), delay);
		return () => clearTimeout(timer);
	}, [value, delay]);
	return settled;
}

function GitHubResults({ query }: { query: string }) {
	const settled = useSettled(query.trim(), SEARCH_DELAY_MS);
	const search = useQuery({
		queryKey: ['github-skills', settled.toLowerCase()],
		queryFn: ({ signal }) => api.searchGitHub(settled, signal),
		enabled: settled.length >= 2,
		staleTime: 10 * 60_000,
		placeholderData: keepPreviousData,
	});
	const typing = query.trim() !== settled || search.isFetching;
	const result: GitHubSearch | undefined = search.data;
	const empty = result && !result.skills.length && !result.repos.length;
	return (
		<section className="flex flex-col gap-2.5" aria-label="On GitHub">
			<div className="flex items-center gap-2">
				<Icon icon={Github} size={13} className="text-(--text-3)" />
				<Caption>On GitHub</Caption>
				{typing ? <Spinner size={12} /> : null}
			</div>
			{search.isError ? <p className="m-0 text-small text-(--bad)">{search.error.message}</p> : null}
			{result?.problems.map((problem) => (
				<p key={problem} className="m-0 text-small text-(--warn)">
					{problem}
				</p>
			))}
			{result?.skills.length ? (
				<Grid>
					{result.skills.map((skill) => (
						<CatalogCard key={skill.address} item={{ ...skill, id: skill.address }} />
					))}
				</Grid>
			) : null}
			{result?.repos.length ? (
				<div className="in-card gap-0.5 p-1" aria-label="Repositories">
					{result.repos.map((repo) => (
						<Link
							key={repo.address}
							to="/settings/skills/view"
							search={{ address: repo.address }}
						className="flex min-h-10 items-center gap-3 rounded-card px-2.5 py-1.5 focus-visible:outline-hidden hover:bg-(--bg-hover) focus-visible:shadow-(--focus)"
						>
							<Icon icon={Github} size={14} className="text-(--text-3)" />
							<div className="flex min-w-0 flex-1 flex-col">
								<span className="truncate text-small text-(--text)">{repo.address}</span>
								{repo.description ? <span className="truncate text-small text-(--text-3)">{repo.description}</span> : null}
							</div>
							<span className="in-num flex shrink-0 items-center gap-1 text-micro text-(--text-4)">
								<Icon icon={Star} size={11} />
								{repo.stars.toLocaleString()}
							</span>
						</Link>
					))}
				</div>
			) : null}
			{empty && !typing && !result.problems.length ? <EmptyLine className="p-0">Nothing on GitHub matches “{settled}”.</EmptyLine> : null}
		</section>
	);
}

function Discover({ marketplaces, query }: { marketplaces: string[]; query: string }) {
	const [selected, setSource] = useState<string | null>(null);
	const source = selected && marketplaces.includes(selected) ? selected : null;
	const [limit, setLimit] = useState(PAGE);
	const catalogs = useCatalogs(marketplaces);
	const needle = query.toLowerCase();
	useEffect(() => setLimit(PAGE), [needle, source]);
	const shown = catalogs.items
		.filter(({ marketplace }) => !source || marketplace === source)
		// A bundle's own skills show on its page, or when searching.
		.filter(({ item }) => (needle ? `${item.name} ${item.description}`.toLowerCase().includes(needle) : !item.bundle));
	const featured = needle || source ? [] : shown.filter(({ item }) => !item.installed && (item.skills?.length ?? 0) > 1).slice(0, 3);
	const browse = shown.filter((entry) => !featured.includes(entry));
	return (
		<div className="flex flex-col gap-5">
			{looksLikeAddress(query) ? (
				<Link
					to="/settings/skills/view"
					search={{ address: query.trim() }}
					className="flex items-center gap-3 rounded-control border border-(--accent-line) bg-(--accent-soft) px-3.5 py-3 focus-visible:outline-hidden hover:bg-(--accent-soft) focus-visible:shadow-(--focus)"
				>
					<Icon icon={Github} size={16} className="text-(--accent-text)" />
					<div className="flex min-w-0 flex-1 flex-col">
						<span className="truncate text-body font-medium text-(--text)">Open {query.trim()}</span>
						<span className="text-small text-(--text-3)">Look through its skills and files before installing.</span>
					</div>
				</Link>
			) : null}
			<section className="flex flex-col gap-2.5" aria-label="From your marketplaces">
				<div className="flex items-center gap-2 border-b border-(--line) pb-3">
					<div data-noscrollbar className="flex min-w-0 flex-1 gap-1 overflow-x-auto" role="group" aria-label="Filter by marketplace">
						{[null, ...marketplaces].map((marketplace) => (
							<button key={marketplace ?? 'all'} type="button" aria-pressed={source === marketplace} onClick={() => setSource(marketplace)}
								className="flex h-8 shrink-0 items-center gap-1.5 rounded-full px-3 text-small font-medium whitespace-nowrap text-(--text-2) hover:bg-(--bg-hover) focus-visible:outline-hidden focus-visible:-outline-offset-2 focus-visible:shadow-(--focus-inset) aria-pressed:bg-(--bg-inverse) aria-pressed:text-(--text-inverse) aria-pressed:underline underline-offset-4">
								{marketplace && <Icon icon={Store} size={13} />}{marketplace ?? 'All'}
							</button>
						))}
					</div>
					<ManageMarketplaces saved={marketplaces} />
				</div>
				{catalogs.failures.map(({ marketplace, error, retry }) => (
					<div key={marketplace} className="flex items-center gap-2 rounded-card bg-(--bad-soft) px-3 py-2 text-small text-(--bad)">
						<span className="min-w-0 flex-1">
							Could not read {marketplace}: {error.message}
						</span>
						<Btn size="xs" variant="ghost" onClick={() => void retry()}>
							Try again
						</Btn>
					</div>
				))}
				{featured.length > 0 && (
					<section aria-label="Featured packs" className="my-2 flex flex-col gap-3">
						<h2 className="text-h3 font-semibold">Featured packs</h2>
						<div data-noscrollbar className="grid snap-x snap-mandatory auto-cols-[88%] grid-flow-col gap-3 overflow-x-auto @sm/settings:auto-cols-[46%] @xl/settings:grid-flow-row @xl/settings:grid-cols-2 @xl/settings:overflow-visible">
							{featured.map(({ item, marketplace }) => <CatalogCard key={`${marketplace}:${item.name}`} item={item} marketplace={marketplace} featured />)}
						</div>
					</section>
				)}
				{browse.length ? (
					<section>
						<h2 className="flex items-center gap-2 text-h3 font-semibold">{needle ? 'Marketplace results' : 'Browse skills'}<Count>{browse.length}</Count></h2>
						<Grid>
							{browse.slice(0, limit).map(({ item, marketplace }) => (
								<CatalogCard key={`${marketplace}:${item.name}`} item={item} marketplace={marketplace} />
							))}
						</Grid>
					</section>
				) : catalogs.pending ? (
					<Grid>
						{SKELETONS.map((index) => (
							<div key={index} className="in-card h-[118px] animate-pulse" />
						))}
					</Grid>
				) : !featured.length ? (
					<p className="m-0 text-small text-(--text-3)">{needle ? 'Nothing in your marketplaces matches.' : 'Add a marketplace to browse it.'}</p>
				) : null}
				{browse.length > limit ? (
					<Btn size="sm" variant="ghost" className="self-center" onClick={() => setLimit((current) => current + PAGE)}>
						Show more ({browse.length - limit})
					</Btn>
				) : null}
			</section>
			{needle.length >= 2 && !looksLikeAddress(query) ? <GitHubResults query={query} /> : null}
			{!needle && <Note>Search by name to include GitHub, or paste an owner/repo address.</Note>}
		</div>
	);
}

function AddSkill({ onDiscover }: { onDiscover: () => void }) {
	const [address, setAddress] = useState('');
	const navigate = useNavigate();
	return (
		<PopoverPrimitive.Root onOpenChange={(open) => { if (!open) setAddress(''); }}>
			<PopoverPrimitive.Trigger asChild><Btn icon={Plus} className="h-8 rounded-full">Add skill</Btn></PopoverPrimitive.Trigger>
			<PopoverPrimitive.Portal>
				<PopoverPrimitive.Content align="end" sideOffset={8} collisionPadding={12} className="in-pop z-50 flex w-90 max-w-[calc(100vw-24px)] flex-col gap-3 p-4 outline-none">
					<h2 className="text-body-lg font-semibold">Add a skill</h2>
					<form className="flex flex-col gap-2" onSubmit={(event) => {
						event.preventDefault();
						if (looksLikeAddress(address)) void navigate({ to: '/settings/skills/view', search: { address: address.trim() } });
					}}>
						<label className="flex flex-col gap-1 text-small text-(--text-2)">
							GitHub repository or folder
							<input className={cn(FIELD, 'h-8')} value={address} onChange={(event) => setAddress(event.target.value)} placeholder="owner/repo or GitHub URL" />
						</label>
						<Btn type="submit" variant="primary" disabled={!looksLikeAddress(address)}>Preview</Btn>
					</form>
					<PopoverPrimitive.Close asChild><Btn variant="ghost" icon={Store} onClick={onDiscover}>Browse marketplaces</Btn></PopoverPrimitive.Close>
					<p className="m-0 text-small text-(--text-3)">Have a ZIP or SKILL.md? Add it from the Artifacts page.</p>
				</PopoverPrimitive.Content>
			</PopoverPrimitive.Portal>
		</PopoverPrimitive.Root>
	);
}

export function SkillsPage() {
	const plugins = usePlugins();
	const search = useSearch({ strict: false });
	const navigate = useNavigate();
	const [query, setQuery] = useState(search.q ?? '');
	const searchTerm = query.trim().replace(/^\//, '');
	const tab: SkillsTab = search.tab ?? (plugins.data && !plugins.data.plugins.length ? 'discover' : 'installed');
	function go(next: SkillsTab, q = query) {
		setQuery(q);
		void navigate({ to: '/settings/$section', params: { section: 'skills' }, search: { tab: next, q: q || undefined }, replace: true });
	}
	return (
		<>
			<header className="flex flex-wrap items-center justify-between gap-3 border-b border-(--line) pb-4">
				<h1 className="m-0 flex items-center gap-1.5 text-h2 font-semibold tracking-tight @sm/settings:text-h1">
					Skills
					<InfoTip label="About Skills">Anton loads these instructions when a task needs them. Install Agent Skills or plugins for Claude Code, Devin, Codex or Cursor. One switch controls every skill in a pack.</InfoTip>
				</h1>
				<Segmented label="Skills" className="shrink-0 rounded-full p-1">
					<SegmentedItem className="h-7 rounded-full @sm/settings:px-4" on={tab === 'installed'} onClick={() => go('installed')}>
						Installed
						{plugins.data && <Count tone={tab === 'installed' ? 'accent' : 'neutral'}>{plugins.data.plugins.length}</Count>}
					</SegmentedItem>
					<SegmentedItem className="h-7 rounded-full @sm/settings:px-4" on={tab === 'discover'} onClick={() => go('discover')}>Discover</SegmentedItem>
					<SegmentedItem className="h-7 rounded-full @sm/settings:px-4" on={tab === 'usage'} onClick={() => go('usage', '')}>Usage</SegmentedItem>
				</Segmented>
				{tab !== 'usage' ? <div className="flex w-full min-w-0 items-center gap-2 @2xl/settings:w-auto">
					<SearchField label="Search skills" value={query} onChange={(value) => go(tab, value)}
						placeholder={tab === 'installed' ? 'Search installed skills' : 'Search skills or paste a repo'}
						className="h-8 flex-1 rounded-full px-3 @2xl/settings:w-56 @2xl/settings:flex-none" />
					<AddSkill onDiscover={() => go('discover')} />
				</div> : null}
			</header>
			{tab === 'usage' ? (
				<SkillUsageTab onFind={(name) => go('installed', name)} />
			) : plugins.data ? (
				tab === 'installed' ? (
					<Installed plugins={plugins.data.plugins} alwaysOn={plugins.data.alwaysOn ?? []} query={searchTerm} onDiscover={() => go('discover')} />
				) : (
					<Discover marketplaces={plugins.data.marketplaces} query={searchTerm} />
				)
			) : plugins.isError ? (
				<p role="alert" className="m-0 text-small text-(--bad)">{plugins.error.message}</p>
			) : (
				<Spinner size={12} />
			)}
		</>
	);
}
