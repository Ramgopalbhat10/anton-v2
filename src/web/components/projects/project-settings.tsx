import { unrouted } from '../../../core/model-route';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { BookOpen, ChevronRight, Pin, Coins, FolderGit2, Gauge, Layers, type IconComponent, Plus, ScrollText, Settings2, Trash2, Waypoints, X } from '@/lib/icons';
import { useState } from 'react';
import { Caption } from '@/components/kit/instrument';
import { ModelPicker } from '@/components/composer/model-picker';
import { useModels } from '@/lib/models';
import { IconPicker } from '@/components/marks/project-icon-picker';
import { SpaceMark } from '@/components/projects/project-sidebar';
import { AREA } from '@/components/settings/repo-settings';
import { Block, FIELD, HelperModel, HELPERS, PageHeading, SaveState, Select, SettingRow, SubBlock } from '@/components/settings/parts';
import { useGeneralSettings } from '@/components/settings/general';
import { AutoRoles } from '@/components/settings/auto-models';
import { AUTO_MODEL } from '../../../core/auto-models';
import type { AutoOverride } from '@/lib/api/settings';
import { Btn, EmptyState, Icon, IconBtn, Kbd, Menu, MenuContent, MenuItem, MenuTrigger, SectionLabel, Spinner } from '@/components/kit/signal';
import { api } from '@/lib/api';
import type { Autonomy, Space, SpaceChange } from '@/lib/api/spaces';
import type { HelperAgent } from '@/lib/api/settings';
import type { ModelChoice } from '@/lib/api/plans';
import { ProjectSkills } from './project-skills';
import { ProjectUsage } from './project-usage';
import { useProjects } from '@/lib/projects';
import { closeProjectSettings, openProjectSettings, type ProjectSection } from '@/lib/project-settings-modal';
import { useSpace } from '@/lib/spaces';
import { cn } from '@/lib/utils';

const AUTONOMY: Array<{ value: Autonomy; label: string }> = [
	{ value: 'start', label: 'Starts threads on its own' },
	{ value: 'propose', label: 'Suggests threads for you to start' },
];

const PARALLEL = [1, 2, 3, 4, 5, 6, 8].map((value) => ({ value, label: `${value} at a time` }));

function useSave(space: Space) {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: (change: SpaceChange) => api.editSpace(space.id, change),
		onMutate: async (change) => {
			await Promise.all([queryClient.cancelQueries({ queryKey: ['space', space.id] }), queryClient.cancelQueries({ queryKey: ['spaces'] })]);
			const prevSpace = queryClient.getQueryData<Space>(['space', space.id]);
			const prevSpaces = queryClient.getQueryData<{ spaces: Space[] }>(['spaces']);
			queryClient.setQueryData<Space>(['space', space.id], (current) => (current ? { ...current, ...change } : current));
			queryClient.setQueryData<{ spaces: Space[] }>(['spaces'], (current) =>
				current && { ...current, spaces: current.spaces.map((item) => (item.id === space.id ? { ...item, ...change } : item)) },
			);
			return { prevSpace, prevSpaces };
		},
		onError: (_, __, context) => {
			if (!context) return;
			if (context.prevSpace !== undefined) queryClient.setQueryData(['space', space.id], context.prevSpace);
			if (context.prevSpaces !== undefined) queryClient.setQueryData(['spaces'], context.prevSpaces);
		},
		onSuccess: (saved) => {
			queryClient.setQueryData(['space', space.id], saved);
			queryClient.setQueryData<{ spaces: Space[] }>(['spaces'], (current) =>
				current && { ...current, spaces: current.spaces.map((item) => (item.id === saved.id ? { ...item, ...saved } : item)) },
			);
		},
	});
}

function General({ space }: { space: Space }) {
	const models = useModels();
	const general = useGeneralSettings();
	const save = useSave(space);
	const [name, setName] = useState(space.name);
	const [icon, setIcon] = useState<string | null>(space.icon);
	const [goal, setGoal] = useState(space.goal);
	const [coordinator, setCoordinator] = useState<ModelChoice>({ model: space.coordinatorModel ?? '', reasoning: space.coordinatorReasoning });
	const [thread, setThread] = useState<ModelChoice>({ model: space.threadModel ?? '', reasoning: space.threadReasoning });
	const [agentModels, setAgentModels] = useState<Space['agentModels']>(space.agentModels);
	const [autoModels, setAutoModels] = useState<AutoOverride>(space.autoModels ?? {});
	const [maxParallel, setMaxParallel] = useState(space.maxParallel);
	const [autonomy, setAutonomy] = useState(space.autonomy);
	const serverDefault = models.data?.default ?? '';
	// The coordinator and helpers never run on Auto: under an Auto default they start on its everyday writer.
	const fallback = serverDefault === AUTO_MODEL ? (models.data?.auto?.everyday ?? '') : serverDefault;
	const generalAuto = general.data?.autoModels;
	const autoLabel = (role: 'everyday' | 'strong' | 'advisor') => {
		const choice = generalAuto?.[role];
		if (choice) return `Default · ${nameOf(choice.model)}`;
		return role === 'advisor' ? "Default · strong writer's model" : 'Default · not set';
	};
	const nameOf = (id: string) => models.data?.models.find((model) => model.id === unrouted(id))?.name ?? unrouted(id).replace(/^openrouter\//, '');
	/** What a helper follows with its switch off: the choice in Settings › General, else the thread's own model. */
	const inherited = (agent: HelperAgent) => {
		const choice = general.data?.agentModels?.[agent];
		// Unset, the pre-push reviewer runs on the Reviewer's model, this project's or Settings › General's.
		const reviewer = agent === 'prePushReviewer' && !choice && (agentModels.reviewer ?? general.data?.agentModels?.reviewer);
		if (general.data && reviewer) return "Default · Reviewer's model";
		return general.data ? (choice ? `Default · ${nameOf(choice.model)}` : "Default · thread's model") : 'Default';
	};
	return (
		<form
			onSubmit={(event) => {
				event.preventDefault();
				save.mutate({
					name: name.trim(),
					icon,
					goal,
					coordinatorModel: coordinator.model || null,
					coordinatorReasoning: coordinator.reasoning,
					threadModel: thread.model || null,
					threadReasoning: thread.reasoning,
					agentModels,
					...(space.autoModels ? { autoModels } : {}),
					maxParallel,
					autonomy,
				});
			}}
		>
			<Block
				title="Project"
				icon={Settings2}
				help="What the coordinator works toward, and how it runs threads."
				footer={
					<>
						<SaveState pending={save.isPending} success={save.isSuccess} error={save.error} />
						<Btn type="submit" size="sm" variant="primary" disabled={save.isPending || !name.trim()}>
							{save.isPending ? 'Saving…' : 'Save'}
						</Btn>
					</>
				}
			>
				<div className="flex items-center gap-2.5">
					<IconPicker value={icon} name={name} onChange={setIcon} size={28} />
					<input aria-label="Name" value={name} onChange={(event) => setName(event.target.value)} placeholder="Project name" className={`${FIELD} h-9 flex-1`} />
				</div>
				<textarea
					aria-label="Goal"
					value={goal}
					onChange={(event) => setGoal(event.target.value)}
					rows={2}
					placeholder="What this project is for: ship the billing rewrite, keep the docs current…"
					className={`${AREA} text-body leading-[19px]`}
				/>
				<SubBlock label="Models">
					<SettingRow title="Coordinator" help="Plans, starts and tracks threads." info="A small, fast model is enough; low reasoning by default.">
						<ModelPicker value={{ model: coordinator.model || fallback, reasoning: coordinator.reasoning ?? 'low' }} onChange={(change) => setCoordinator((current) => ({ ...current, ...change }))} side="bottom" />
					</SettingRow>
					<SettingRow title="Threads" help="Each thread's agent." info="Unless a thread or routine picks its own.">
						<ModelPicker value={{ model: thread.model || serverDefault, reasoning: thread.reasoning }} onChange={(change) => setThread((current) => ({ ...current, ...change }))} side="bottom" offerAuto />
					</SettingRow>
				</SubBlock>
				<SubBlock label="Helper agents" help="Each can run on its own model for this project's threads." info="The agents that work for a thread's agent. Off, one follows Settings › General.">
					{HELPERS.map((helper) => (
						<HelperModel
							key={helper.agent}
							title={helper.title}
							help={helper.help}
							info={helper.info}
							value={agentModels[helper.agent]}
							fallback={thread.model && thread.model !== AUTO_MODEL ? thread.model : fallback}
							fallbackLabel={inherited(helper.agent)}
							disabled={save.isPending}
							onChange={(choice) => setAgentModels((current) => ({ ...current, [helper.agent]: choice }))}
						/>
					))}
				</SubBlock>
				{space.autoModels ? (
					<SubBlock label="Auto" help="What this project's threads on Auto pick among." info="Off, a role follows Settings › General.">
						<AutoRoles
							value={autoModels}
							fallback={fallback}
							disabled={save.isPending}
							inherit={{ labelOf: autoLabel, advisorCalls: generalAuto?.advisorCalls ?? 3, escalateAfter: generalAuto?.escalateAfter ?? 2 }}
							onChange={(next) => setAutoModels(next as AutoOverride)}
						/>
					</SubBlock>
				) : null}
				<SubBlock label="Running threads">
					<div className="grid gap-3 sm:grid-cols-2">
						<Select label="At once" icon={Layers} value={maxParallel} options={PARALLEL} onChange={setMaxParallel} info="More wait as queued and start when one finishes." />
						<Select label="The coordinator" icon={Waypoints} value={autonomy} options={AUTONOMY} onChange={setAutonomy} info="Suggested threads show as cards to start with one click." />
					</div>
				</SubBlock>
			</Block>
		</form>
	);
}

function TextBlock({
	space,
	field,
	title,
	icon,
	help,
	info,
	placeholder,
}: {
	space: Space;
	field: 'instructions' | 'memory';
	title: string;
	icon: typeof BookOpen;
	help: string;
	info?: string;
	placeholder: string;
}) {
	const save = useSave(space);
	const [draft, setDraft] = useState<string | null>(null);
	// What the coordinator remembered since the page loaded shows up, unless you are editing.
	const text = draft ?? space[field];
	return (
		<Block
			title={title}
			icon={icon}
			help={help}
			info={info}
			footer={
				<>
					<SaveState pending={save.isPending} success={save.isSuccess} error={save.error} />
					<Btn size="sm" disabled={save.isPending || text === space[field]} onClick={() => save.mutate({ [field]: text }, { onSuccess: () => setDraft(null) })}>
						{save.isPending ? 'Saving…' : 'Save'}
					</Btn>
				</>
			}
		>
			<textarea
				value={text}
				onChange={(event) => setDraft(event.target.value === space[field] ? null : event.target.value)}
				rows={6}
				placeholder={placeholder}
				className={`${AREA} text-body leading-[19px]`}
			/>
		</Block>
	);
}

function Repositories({ space }: { space: Space }) {
	const save = useSave(space);
	const projects = useProjects();
	const repoIdSet = new Set(space.repoIds);
	const others = (projects.data?.projects ?? []).filter((project) => !repoIdSet.has(project.id));
	return (
		<Block
			title="Repositories"
			icon={FolderGit2}
			help="Each thread works on one, on its own branch."
			info="Without any, threads work as chats with a scratch sandbox. Removing one keeps its threads."
			aside={
				<Menu>
					<MenuTrigger asChild>
						<Btn size="sm" variant="secondary" icon={Plus} disabled={others.length === 0 || save.isPending}>
							Add
						</Btn>
					</MenuTrigger>
					<MenuContent align="end" className="min-w-[240px]">
						{others.map((project) => (
							<MenuItem key={project.id} icon={FolderGit2} onSelect={() => save.mutate({ repoIds: [...space.repoIds, project.id] })}>
								{project.repoFullName}
							</MenuItem>
						))}
					</MenuContent>
				</Menu>
			}
		>
			<div className="flex flex-col">
				{space.repos.map((repo) => (
					<div key={repo.id} className="flex h-10 items-center gap-2.5 border-t border-(--line) first:border-t-0">
						<FolderGit2 aria-hidden size={14} strokeWidth={1.5} className="text-(--text-3)" />
						<span className="min-w-0 flex-1 truncate text-body">{repo.repoFullName}</span>
						<Caption>{repo.defaultBranch}</Caption>
						<IconBtn
							icon={X}
							size="xs"
							label={`Remove ${repo.repoFullName}`}
							disabled={save.isPending}
							onClick={() => save.mutate({ repoIds: space.repoIds.filter((id) => id !== repo.id) })}
						/>
					</div>
				))}
				{space.repos.length === 0 ? (
					<div className="flex h-10 items-center text-body text-(--text-3)">
						{others.length || projects.isPending ? (
							'None. Threads work as chats until you add one.'
						) : (
							<span>
								None. Threads work as chats until you{' '}
								<Link to="/settings/$section" params={{ section: 'repos' }} className="text-(--accent-text) hover:underline">
									add a repository in Settings
								</Link>
								.
							</span>
						)}
					</div>
				) : null}
			</div>
			{save.isError ? <span className="text-small text-(--bad)">{save.error.message}</span> : null}
		</Block>
	);
}

function Skills({ space }: { space: Space }) {
	const save = useSave(space);
	return (
		<ProjectSkills
			spaceId={space.id}
			pinned={space.alwaysOnSkills ?? []}
			saving={save.isPending}
			error={save.error?.message}
			onChange={(alwaysOnSkills) => save.mutate({ alwaysOnSkills })}
		/>
	);
}

/** Pause or archive keeps everything; delete removes the project but keeps its threads as tasks. */
function Lifecycle({ space }: { space: Space }) {
	const queryClient = useQueryClient();
	const navigate = useNavigate();
	const save = useSave(space);
	const [confirming, setConfirming] = useState(false);
	const remove = useMutation({
		mutationFn: () => api.deleteSpace(space.id),
		onMutate: async () => {
			await Promise.all([queryClient.cancelQueries({ queryKey: ['spaces'] }), queryClient.cancelQueries({ queryKey: ['sessions'] })]);
			const prevSpaces = queryClient.getQueryData<{ spaces: Space[] }>(['spaces']);
			const prevSpace = queryClient.getQueryData<Space>(['space', space.id]);
			queryClient.setQueryData<{ spaces: Space[] }>(['spaces'], (current) =>
				current ? { ...current, spaces: current.spaces.filter((item) => item.id !== space.id) } : current,
			);
			closeProjectSettings();
			void navigate({ to: '/projects' });
			return { prevSpaces, prevSpace };
		},
		onError: (_, __, context) => {
			if (!context) return;
			if (context.prevSpaces !== undefined) queryClient.setQueryData(['spaces'], context.prevSpaces);
			if (context.prevSpace !== undefined) queryClient.setQueryData(['space', space.id], context.prevSpace);
		},
		onSuccess: () => {
			queryClient.removeQueries({ queryKey: ['space', space.id] });
			void queryClient.invalidateQueries({ queryKey: ['sessions'] });
		},
	});
	return (
		<Block
			title="Pause, archive or delete"
			icon={Trash2}
			className="border-(--bad-line)"
			help="Pause, archive or delete the project."
			info="Paused projects queue new threads instead of starting them. Archived ones leave the sidebar. Deleting removes the project, its coordinator conversation and its files; its threads stay as ordinary tasks."
			footer={
				<>
					{remove.isError ? <span className="text-small text-(--bad)">{remove.error.message}</span> : null}
					<Btn size="sm" variant="ghost" disabled={save.isPending} onClick={() => save.mutate({ state: space.state === 'paused' ? 'active' : 'paused' })}>
						{space.state === 'paused' ? 'Resume' : 'Pause'}
					</Btn>
					<Btn size="sm" variant="ghost" disabled={save.isPending} onClick={() => save.mutate({ state: space.state === 'archived' ? 'active' : 'archived' })}>
						{space.state === 'archived' ? 'Unarchive' : 'Archive'}
					</Btn>
					<Btn variant="danger" size="sm" disabled={remove.isPending} onClick={() => (confirming ? remove.mutate() : setConfirming(true))} onBlur={() => setConfirming(false)}>
						{remove.isPending ? 'Deleting…' : confirming ? 'Click again to delete' : 'Delete project'}
					</Btn>
				</>
			}
		/>
	);
}

const SECTIONS: Array<{ id: ProjectSection; label: string; icon: IconComponent }> = [
	{ id: 'general', label: 'General', icon: Settings2 },
	{ id: 'instructions', label: 'Instructions', icon: ScrollText },
	{ id: 'memory', label: 'Memory', icon: BookOpen },
	{ id: 'repositories', label: 'Repositories', icon: FolderGit2 },
	{ id: 'skills', label: 'Skills', icon: Pin },
	{ id: 'usage', label: 'Usage', icon: Coins },
	{ id: 'lifecycle', label: 'Pause, archive or delete', icon: Trash2 },
];

const NAV_ITEM =
	'group/nav relative flex h-7 shrink-0 items-center gap-2 rounded-control px-2 text-body font-medium text-(--text-2) outline-none hover:bg-(--bg-hover) hover:text-(--text) focus-visible:shadow-(--focus) data-[active=true]:bg-(--bg-active) data-[active=true]:text-(--text)';

function Section({ space, section }: { space: Space; section: ProjectSection }) {
	switch (section) {
		case 'general':
			return (
				<>
					<PageHeading title="General" info="Threads already running keep their model until their next message.">
						For the coordinator and every thread in this project.
					</PageHeading>
					<General key={`general-${space.id}`} space={space} />
				</>
			);
		case 'instructions':
			return (
				<TextBlock
					space={space}
					field="instructions"
					title="Instructions"
					icon={ScrollText}
					help="Read by the coordinator and every thread."
					info="After each repository's own AGENTS.md."
					placeholder="- Keep pull requests small; one concern each."
				/>
			);
		case 'memory':
			return (
				<TextBlock
					space={space}
					field="memory"
					title="Memory"
					icon={BookOpen}
					help="What the coordinator and threads learned."
					info="They add to it; edit or remove anything."
					placeholder="Decisions, conventions and facts a new thread should know."
				/>
			);
		case 'repositories':
			return <Repositories space={space} />;
		case 'skills':
			return <Skills space={space} />;
		case 'usage':
			return <ProjectUsage spaceId={space.id} />;
		case 'lifecycle':
			return <Lifecycle space={space} />;
	}
}

export function ProjectSettingsCard({ spaceId, section }: { spaceId: string; section: ProjectSection }) {
	const space = useSpace(spaceId);
	const current = SECTIONS.find((item) => item.id === section) ?? SECTIONS[0];
	return (
		<div className="flex min-h-0 flex-1 flex-col">
			<header className="flex h-12 shrink-0 items-center gap-2 border-b border-(--line) pr-2 pl-4 text-body font-medium">
				{space.data ? <SpaceMark space={space.data} size={16} /> : null}
				<span className="min-w-0 truncate text-(--text-2)">{space.data?.name ?? 'Project'}</span>
				<Icon icon={ChevronRight} size={12} className="shrink-0 text-(--text-4)" />
				<span className="shrink-0 text-(--text-2)">Settings</span>
				<Icon icon={ChevronRight} size={12} className="shrink-0 text-(--text-4)" />
				<span className="min-w-0 truncate text-(--text)">{current.label}</span>
				<span className="flex-1" />
				<Kbd keys="esc" size="sm" />
				<IconBtn icon={X} size="sm" label="Close project settings" onClick={closeProjectSettings} />
			</header>
			<div className="flex min-h-0 flex-1 flex-col md:flex-row">
				<nav
					aria-label="Project settings"
					data-noscrollbar
					className="flex shrink-0 gap-0.5 overflow-x-auto border-b border-(--line) px-2 py-2 md:w-[220px] md:flex-col md:gap-px md:overflow-y-auto md:border-r md:border-b-0 md:bg-(--bg-panel) md:pt-3 md:pb-4"
				>
					<SectionLabel className="hidden h-6 items-center px-2 md:flex">Project</SectionLabel>
					{SECTIONS.map((item) => (
						<button
							key={item.id}
							type="button"
							data-active={item.id === current.id}
							aria-current={item.id === current.id ? 'page' : undefined}
							onClick={() => openProjectSettings(spaceId, item.id)}
							className={cn(NAV_ITEM, item.id === 'lifecycle' && 'md:mt-3')}
						>
							<span
								className={cn(
									'inline-flex shrink-0 text-(--text-3) group-hover/nav:text-(--text-2)',
									item.id === current.id && 'text-(--text) group-hover/nav:text-(--text)',
									item.id === 'lifecycle' && item.id === current.id && 'text-(--bad) group-hover/nav:text-(--bad)',
								)}
							>
								<Icon icon={item.icon} size={14} />
							</span>
							<span className="min-w-0 truncate whitespace-nowrap">{item.label}</span>
						</button>
					))}
				</nav>
				<div className="min-h-0 min-w-0 flex-1 overflow-y-auto px-4 pb-12 md:px-6">
					<div className="flex max-w-[880px] flex-col gap-6 pt-4">
						{space.isError ? <EmptyState icon={Gauge} title="No such project" body={space.error.message} /> : null}
						{space.data ? <Section key={current.id} space={space.data} section={current.id} /> : <Spinner size={12} />}
					</div>
				</div>
			</div>
		</div>
	);
}
