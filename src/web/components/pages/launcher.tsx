import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { ArrowUp, BookOpen, CalendarClock, ChartNoAxesColumn, Compass, EyeOff, FileText, FlaskConical, Folder, GitBranch, GitPullRequest, Globe, Home, type IconComponent, MessageSquare, Plus, Settings, TriangleAlert } from '@/lib/icons';
import { Dialog, Tabs } from 'radix-ui';
import { lazy, Suspense, useRef, useState } from 'react';
import type { DraftHandle } from '@/components/composer/draft-input';
import { PlanToggle } from '@/components/composer/plan-toggle';
import { HomeDashboard, homeSummary } from '@/components/pages/home-dashboard';
import { TopBar } from '@/components/kit/page-frame';
import { ErrorBoundary, LazyPart } from '@/components/kit/error-boundary';
import { useOnboarding } from './onboarding/progress';

const SetupCard = lazy(() => import('@/components/pages/setup-card').then((module) => ({ default: module.SetupCard })));
const Explore = lazy(() => import('@/components/home/explore'));
const FeaturedTemplates = lazy(() => import('@/components/home/templates').then(({ FeaturedTemplates }) => ({ default: FeaturedTemplates })));
const Onboarding = lazy(() => import('./onboarding/studio').then((module) => ({ default: module.Studio })));
import { ComposerPlus } from '@/components/composer/composer-plus';
import { AttachmentTray, useAttachments } from '@/components/composer/attachments';
import { ComposerInput } from '@/components/composer/composer-input';
import { Mascot, useMascotMood } from '@/components/marks/mascot';
import { ModelPicker } from '@/components/composer/model-picker';
import { useModels } from '@/lib/models';
import { useGeneralSettings } from '@/components/settings/general-settings';
import { Btn, Icon, IconBtn, Menu, MenuContent, MenuItem, MenuLabel, MenuSeparator, MenuTrigger, PickerChip, Spinner } from '@/components/kit/signal';
import { api, SAFETY_NET_MS } from '@/lib/api';
import type { ModelChoice } from '@/lib/api/plans';
import type { Project } from '@/lib/api/projects';
import type { RunOn } from '@/lib/api/sessions';
import { expandCommand } from '@/lib/completion';
import { useCreateChat } from '@/lib/create-chat';
import { useDraftWake } from '@/lib/wake';
import { chooseProject, NO_REPO, useProjects } from '@/lib/projects';
import { parseRouted } from '../../../core/model-route';

let workspaceWarmed = false;
function warmWorkspace() {
	if (workspaceWarmed) return;
	workspaceWarmed = true;
	void import('@/components/shell/task-workspace').catch(() => {
		workspaceWarmed = false;
	});
}

let incognitoWarmed = false;
function warmIncognito() {
	if (incognitoWarmed) return;
	incognitoWarmed = true;
	void import('@/components/pages/incognito').catch(() => {
		incognitoWarmed = false;
	});
}

function RepoPicker({ projects, value, onChange, onAdd }: { projects: Project[]; value?: Project; onChange: (id: string) => void; onAdd: () => void }) {
	const navigate = useNavigate();
	return (
		<Menu>
			<MenuTrigger asChild>
				<PickerChip icon={value ? Folder : MessageSquare} label={value ? value.repoFullName.split('/').pop()! : 'General task'} aria-label={value ? `Repository: ${value.repoFullName}` : 'Task type: general task'} />
			</MenuTrigger>
			<MenuContent align="start" className="min-w-[240px]">
				<MenuItem icon={MessageSquare} checked={!value} hint="no code" onSelect={() => onChange(NO_REPO)}>
					General task
				</MenuItem>
				{projects.length > 0 ? <MenuLabel>Repositories change code and can open PRs</MenuLabel> : null}
				{projects.map((project) => (
					<MenuItem key={project.id} checked={project.id === value?.id} onSelect={() => onChange(project.id)}>
						{project.repoFullName}
					</MenuItem>
				))}
				<MenuSeparator />
				<MenuItem icon={Plus} onSelect={onAdd}>
					Add a repository
				</MenuItem>
				{value ? (
					<MenuItem icon={Settings} onSelect={() => void navigate({ to: '/settings/repos/$projectId', params: { projectId: value.id } })}>
						Repository settings
					</MenuItem>
				) : null}
			</MenuContent>
		</Menu>
	);
}

function BranchPicker({ project, value, onChange }: { project?: Project; value: string; onChange: (branch: string) => void }) {
	const [query, setQuery] = useState('');
	const branches = useQuery({
		queryKey: ['branches', project?.id],
		queryFn: () => api.branches(project!.id),
		enabled: Boolean(project),
	});
	return (
		<Menu>
			<MenuTrigger asChild>
				<PickerChip icon={GitBranch} label={value || 'main'} disabled={!project} aria-label={`Branch: ${value || 'main'}`} />
			</MenuTrigger>
			<MenuContent align="start" className="max-h-[320px] min-w-[240px] overflow-hidden">
				{(branches.data?.branches.length ?? 0) > 8 ? (
					<div className="sticky-veil -mx-1 -mt-1 shrink-0 border-b border-(--line) px-2 pt-2 pb-2">
						<input
							value={query}
							onChange={(event) => setQuery(event.target.value)}
							onKeyDown={(event) => event.stopPropagation()}
							placeholder="Search branches"
							aria-label="Search branches"
							className="sg-field h-7 w-full px-2 text-small"
						/>
					</div>
				) : null}
				<div className="min-h-0 flex-1 overflow-y-auto pt-1">
				{branches.isPending ? <MenuLabel>Loading branches</MenuLabel> : null}
				{branches.isError ? <MenuLabel>Could not list branches</MenuLabel> : null}
				{(branches.data?.branches ?? []).filter((branch) => branch.toLowerCase().includes(query.trim().toLowerCase())).map((branch) => (
					<MenuItem key={branch} icon={GitBranch} checked={branch === value} onSelect={() => onChange(branch)} className="h-8">
						{branch}
					</MenuItem>
				))}
				{branches.isSuccess && query.trim() && !(branches.data?.branches ?? []).some((branch) => branch.toLowerCase().includes(query.trim().toLowerCase())) ? <MenuLabel>No branches match</MenuLabel> : null}
				</div>
			</MenuContent>
		</Menu>
	);
}

const REPOS_SHOWN = 8;

export function AddRepo({ onAdded, onCancel }: { onAdded: (project: Project) => void; onCancel: () => void }) {
	const [name, setName] = useState('');
	const queryClient = useQueryClient();
	const reachable = useQuery({ queryKey: ['addable-repos'], queryFn: api.addableRepos, staleTime: 60_000 });
	const add = useMutation({
		mutationFn: (repo: string) => api.addProject(repo),
		onSuccess: (project) => {
			queryClient.setQueryData<{ projects: Project[] }>(['projects'], (current) =>
				current ? { projects: [project, ...current.projects.filter((item) => item.id !== project.id)] } : { projects: [project] },
			);
			queryClient.setQueryData<{ repos: string[] }>(['addable-repos'], (current) =>
				current ? { repos: current.repos.filter((repo) => repo !== project.repoFullName) } : current,
			);
			onAdded(project);
		},
	});
	const query = name.trim().toLowerCase();
	const matches = (reachable.data?.repos ?? []).filter((repo) => repo.toLowerCase().includes(query)).slice(0, REPOS_SHOWN);
	return (
		<form
			className="flex flex-col gap-1.5"
			onSubmit={(event) => {
				event.preventDefault();
				if (name.trim()) add.mutate(name.trim());
			}}
		>
			<div className="flex items-center gap-1.5">
				<input
					autoFocus
					value={name}
					onChange={(event) => setName(event.target.value)}
					onKeyDown={(event) => event.key === 'Escape' && onCancel()}
					placeholder="Search your repositories, or type owner/repository"
					aria-label="Repository"
					className="sg-field h-7 min-w-0 flex-1 px-2.5 text-body"
				/>
				<Btn type="submit" size="sm" disabled={add.isPending || !name.trim()}>
					{add.isPending ? 'Adding…' : 'Add'}
				</Btn>
				<Btn size="sm" variant="ghost" onClick={onCancel}>
					Cancel
				</Btn>
			</div>
			{matches.length > 0 ? (
				<div className="flex flex-col gap-px" role="list" aria-label="Your repositories">
					{matches.map((repo) => (
						<button
							type="button"
							key={repo}
							disabled={add.isPending}
							onClick={() => add.mutate(repo)}
							className="flex h-7 items-center gap-2 rounded-control px-2 text-left text-small text-(--text-2) outline-none hover:bg-(--bg-hover) hover:text-(--text) focus-visible:shadow-(--focus)"
						>
							<Icon icon={Folder} size={12} className="text-(--text-3)" />
							<span className="min-w-0 flex-1 truncate">{repo}</span>
						</button>
					))}
				</div>
			) : null}
			{add.isError ? <p className="m-0 text-small text-(--bad)">{add.error.message}</p> : null}
		</form>
	);
}

function greeting(name?: string | null): string {
	const hour = new Date().getHours();
	const part = hour < 5 ? 'Good evening' : hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
	const first = name?.trim().split(/\s+/)[0];
	return first ? `${part}, ${first}` : part;
}

const STARTERS: Record<'task' | 'chat', Array<{ icon: IconComponent; label: string; prompt: string }>> = {
	task: [
		{ icon: GitPullRequest, label: 'Review my open pull requests', prompt: 'Review my open pull requests in this repository and tell me which are ready to merge.' },
		{ icon: TriangleAlert, label: 'Fix the failing checks', prompt: 'Find the checks failing on the default branch, fix what breaks them and open a pull request.' },
		{ icon: BookOpen, label: 'Explain how the code is laid out', prompt: 'Explain how this repository is laid out: its main parts, how they fit together, and where to start reading.' },
		{ icon: FlaskConical, label: 'Add tests where they are thin', prompt: 'Find the part of this repository with the thinnest tests and add tests for it.' },
	],
	chat: [
		{ icon: Globe, label: 'Research a topic on the web', prompt: 'Research this on the web and give me a short brief with sources: ' },
		{ icon: FileText, label: 'Draft a document', prompt: 'Draft a document about ' },
		{ icon: ChartNoAxesColumn, label: 'Build a small page or chart', prompt: 'Build a small interactive page that shows ' },
		{ icon: CalendarClock, label: 'Plan my week', prompt: 'Help me plan my week. Here is what I have on: ' },
	],
};

function Starters({ chat, onPick }: { chat: boolean; onPick: (prompt: string) => void }) {
	return (
		<div aria-label="Ways to begin" role="group" className="flex flex-wrap items-center gap-1.5 pt-1">
			{STARTERS[chat ? 'chat' : 'task'].map((starter) => (
				<button
					key={starter.label}
					type="button"
					title={`Fill the prompt: ${starter.label}`}
					aria-label={`Fill the prompt: ${starter.label}`}
					onClick={() => onPick(starter.prompt)}
					className="inline-flex h-6 items-center gap-1.5 rounded-control px-2 text-small whitespace-nowrap text-(--text-2) shadow-[inset_0_0_0_1px_var(--line-strong)] outline-none transition-colors duration-(--t-fast) hover:bg-(--bg-hover) hover:text-(--text) focus-visible:shadow-(--focus)"
				>
					<Icon icon={starter.icon} size={13} className="text-(--text-3)" />
					{starter.label}
				</button>
			))}
		</div>
	);
}

export function Launcher() {
	const navigate = useNavigate();
	const profile = useQuery({ queryKey: ['profile'], queryFn: api.profile, staleTime: Number.POSITIVE_INFINITY });
	const sessions = useQuery({ queryKey: ['sessions'], queryFn: api.sessions, refetchInterval: SAFETY_NET_MS });
	const { progress, update } = useOnboarding();
	const setup = useQuery({ queryKey: ['setup'], queryFn: api.setup, staleTime: 60_000 });
	const needsSetup = setup.data ? !setup.data.canRunTasks : false;
	const [prompt, setPrompt] = useState('');
	const input = useRef<DraftHandle>(null);
	const scroll = useRef<HTMLDivElement>(null);
	const [tab, setTab] = useState('home');
	const [pending, setPending] = useState<string | null>(null);
	const returnFocus = useRef<HTMLElement | null>(null);
	const exploreTab = useRef<HTMLButtonElement>(null);
	const [choice, setChoice] = useState<Partial<ModelChoice>>({});
	const [projectId, setProjectId] = useState('');
	const [branch, setBranch] = useState('');
	const [planChoice, setPlanMode] = useState<boolean | null>(null);
	const [runOn, setRunOn] = useState<RunOn>('sandbox');
	const [adding, setAdding] = useState(false);
	const attachments = useAttachments();
	const queryClient = useQueryClient();
	const create = useCreateChat();
	const [starting, setStarting] = useState(false);
	const mood = useMascotMood({ busy: starting, waiting: false, stir: prompt });
	const models = useModels();
	const projects = useProjects();
	const project = chooseProject(projects.data?.projects ?? [], projectId);
	const general = useGeneralSettings();
	const specifier = choice.model ?? models.data?.default ?? '';
	const { model, route } = parseRouted(specifier);
	// Picking a model sets its reasoning to null, so the default level only rides with the default model.
	const reasoning = choice.reasoning !== undefined ? choice.reasoning : (general.data?.reasoning ?? null);
	// No repository picked (or none added yet): the task is a chat, with no branch to pick or plan to make.
	const chat = projects.isSuccess && !project;
	const planMode = !chat && (planChoice ?? general.data?.planMode ?? false);
	const chosenBranch = branch || project?.defaultBranch || '';
	// A task that will edit code gets its sandbox started as you type, so it is ready when you start the task.
	const takeTaskId = useDraftWake({ projectId: project?.id, branch: chosenBranch, typed: prompt.trim().length > 0, enabled: !chat && !planMode && runOn === 'sandbox' });
	const chosenModel = models.data?.models.find((item) => item.id === model);
	const blind = attachments.images.length > 0 && chosenModel !== undefined && !chosenModel.vision;

	function chooseModel(change: Partial<ModelChoice>) {
		setChoice((current) => ({ ...current, ...change }));
	}

	function pick(id: string) {
		setProjectId(id);
		setBranch('');
	}

	const hasContent = prompt.trim().length > 0 || attachments.images.length > 0 || attachments.files.length > 0;

	function onPromptChange(next: string) {
		setPrompt(next);
		if (next.trim()) warmWorkspace();
	}
	function switchTab(next: string) {
		setTab(next);
		if (scroll.current) scroll.current.scrollTop = 0;
	}

	function fillPrompt(next: string) {
		returnFocus.current = null;
		setPending(null);
		onPromptChange(next);
		if (scroll.current) scroll.current.scrollTop = 0;
		requestAnimationFrame(() => {
			input.current?.focus();
			input.current?.setSelectionRange(next.length, next.length);
		});
	}

	function pickPrompt(next: string) {
		if (prompt.trim() && next !== prompt) {
			returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
			setPending(next);
		} else fillPrompt(next);
	}

	async function start() {
		warmWorkspace();
		if (starting || !projects.isSuccess || !hasContent) return;
		setStarting(true);
		// Saved commands are read only for a prompt that starts with one, so any other opens its task without a round trip.
		const saved = prompt.trim().startsWith('/') ? await queryClient.fetchQuery({ queryKey: ['commands'], queryFn: api.commands, staleTime: 60_000 }).catch(() => ({ commands: [] })) : { commands: [] };
		const { images, files } = attachments;
		// The task opens at once; it is made behind its page.
		create({
			id: takeTaskId(),
			prompt: expandCommand(prompt, saved.commands, true),
			images,
			files,
			projectId: project?.id,
			repo: project?.repoFullName,
			branch: project ? chosenBranch || undefined : undefined,
			model: model || undefined,
			reasoning: reasoning ?? undefined,
			route,
			planMode,
			runOn,
		});
	}

	const empty = sessions.data?.sessions.length === 0 && projects.data?.projects.length === 0;
	const existing = sessions.data?.sessions.length || projects.data?.projects.length;
	const deciding = !progress && !existing && !needsSetup && (sessions.isPending || projects.isPending || setup.isPending);
	if (deciding || (progress && progress !== 'done' && setup.isPending)) {
		return <div className="grid flex-1 place-items-center"><Spinner tone="neutral" /></div>;
	}
	if (setup.data && progress !== 'done' && (progress || needsSetup || empty) && !hasContent && !starting) {
		return (
			<LazyPart label="Setup" className="m-4">
				<Onboarding setup={setup.data} progress={progress ?? { step: 'goal', goal: 'build' }} onChange={update}
					onFinish={(starter) => {
						update('done');
						if (starter !== undefined) {
							pick(NO_REPO);
							setPrompt(starter);
						}
					}} />
			</LazyPart>
		);
	}

	const activeTab = needsSetup ? 'home' : tab;
	const explore = activeTab === 'explore';
	const summary = needsSetup ? 'Connect what Anton needs, then start a task here.' : sessions.data ? homeSummary(sessions.data.sessions) : chat ? 'Ask anything, or hand off a job on the web.' : 'What should Anton work on?';
	const headings = [
		{ value: 'home', title: greeting(profile.data?.name), description: summary },
		{ value: 'explore', title: 'What will you make?', description: 'Choose a template or start from scratch.' },
	];
	const tabs = !needsSetup && (
		<Tabs.List aria-label="New task" className="flex h-full gap-4">
			{(['home', 'explore'] as const).map((value) => (
				<Tabs.Trigger key={value} ref={value === 'explore' ? exploreTab : undefined} value={value} className="relative inline-flex items-center gap-1.5 text-body font-medium text-(--text-3) outline-none hover:text-(--text) focus-visible:shadow-(--focus-inset) data-[state=active]:text-(--text) data-[state=active]:after:absolute data-[state=active]:after:inset-x-0 data-[state=active]:after:bottom-0 data-[state=active]:after:h-px data-[state=active]:after:bg-current">
					<Icon icon={value === 'home' ? Home : Compass} size={15} className="max-sm:hidden" />
					{value === 'home' ? 'Home' : 'Explore'}
				</Tabs.Trigger>
			))}
		</Tabs.List>
	);
	return (
		<Tabs.Root value={activeTab} onValueChange={switchTab} className="relative flex min-h-0 flex-1 flex-col">
			<TopBar leading={tabs}>
				{setup.data && (needsSetup || empty) && !hasContent && <Btn variant="ghost" size="sm" onClick={() => update({ step: 'goal', goal: 'build' })}>Guided setup</Btn>}
				<IconBtn size="sm" variant="ghost" icon={EyeOff} label="Start a chat that keeps nothing" onMouseEnter={warmIncognito} onFocus={warmIncognito} onClick={() => void navigate({ to: '/incognito' })} />
			</TopBar>
			<div ref={scroll} className="min-h-0 flex-1 overflow-y-auto px-4 pb-12 md:px-6">
				<div className="mx-auto flex max-w-[1060px] flex-col gap-11 pt-8 md:pt-[min(11vh,88px)]">
					<div className="mx-auto flex w-full max-w-[760px] flex-col gap-3">
						{/* Share a grid cell so a wrapping greeting can't shift the composer between tabs. */}
						<div className="mb-2 grid grid-cols-1">
							{headings.map(({ value, title, description }) => (
								<div key={value} className="col-start-1 row-start-1 flex flex-col gap-1 wrap-anywhere" style={{ visibility: value === activeTab ? 'visible' : 'hidden' }}>
									<h1 className="m-0 text-h1 leading-[30px] font-semibold tracking-[-0.02em] text-(--text)">{title}</h1>
									<p className="m-0 pr-14 text-body-lg leading-5 text-(--text-2)">{description}</p>
								</div>
							))}
						</div>

						{needsSetup && setup.data ? (
							<Suspense fallback={null}>
								<SetupCard setup={setup.data} />
							</Suspense>
						) : null}
						<form
							hidden={needsSetup}
							className="home-composer in-enter relative flex flex-col"
							onPointerDown={warmWorkspace}
							onSubmit={(event) => {
								event.preventDefault();
								void start();
							}}
							{...attachments.dropZone}
						>
							<Mascot mood={mood} className="absolute right-6 bottom-[calc(100%-1px)]" />
							<AttachmentTray attachments={attachments} className="px-3.5 pt-3" />
							<ComposerInput
								inputRef={input}
								autoFocus
								value={prompt}
								onChange={onPromptChange}
								projectId={project?.id}
								branch={chosenBranch}
								submitOn="mod-enter"
								suggestionsPosition="below"
								onPaste={attachments.onPaste}
								placeholder={chat ? 'Ask anything, or hand off a job on the web' : 'Ask Anton to build a feature, fix a bug, or explain the code'}
								className="min-h-[64px] px-3.5 pt-3 text-body-lg leading-[21px]"
							/>
							{attachments.notice || blind ? (
								<div className="px-3.5 pt-2 text-small text-(--warn)">
									{blind ? `${chosenModel?.name ?? 'This model'} cannot see images. Pick a model marked Vision to send them.` : attachments.notice}
								</div>
							) : null}
							<div className="home-composer-controls flex flex-wrap items-center gap-1 px-2 pt-1.5 pb-2">
								<ComposerPlus attachments={attachments} side="bottom" run={{ value: runOn, onChange: setRunOn }} />
								<RepoPicker projects={projects.data?.projects ?? []} value={project} onChange={pick} onAdd={() => setAdding(true)} />
								{chat ? null : <BranchPicker project={project} value={chosenBranch} onChange={setBranch} />}
								<ModelPicker value={{ model: specifier, reasoning }} onChange={chooseModel} side="bottom" />
								{chat ? null : <PlanToggle on={planMode} onChange={setPlanMode} />}
								<div className="min-w-0 flex-[1_1_8px]" />
								<button
									type="submit"
									aria-label={chat ? 'Start chat' : 'Start task'}
									title={chat ? 'Start chat (⌘↵)' : 'Start task (⌘↵)'}
									disabled={starting || !projects.isSuccess || blind || !hasContent}
									className="sg-btn sg-btn--inverse sg-icon-btn"
								>
									<Icon icon={ArrowUp} size={15} />
								</button>
							</div>
						</form>
						{adding ? (
							<AddRepo
								onAdded={(added) => {
									pick(added.id);
									setAdding(false);
								}}
								onCancel={() => setAdding(false)}
							/>
						) : null}
						{needsSetup || explore ? null : <Starters chat={chat} onPick={pickPrompt} />}
					</div>

					<Tabs.Content value="home" forceMount hidden={explore} className="mx-auto w-full max-w-[760px] data-[state=inactive]:hidden">
						<HomeDashboard templates={!needsSetup && (
							<ErrorBoundary label="Templates">
								<Suspense fallback={<div className="@container"><div className="h-96 @min-[696px]:h-36" /></div>}>
									<FeaturedTemplates chat={chat} onPick={pickPrompt} onExplore={() => exploreTab.current?.focus()} />
								</Suspense>
							</ErrorBoundary>
						)} />
					</Tabs.Content>
					<Tabs.Content value="explore">
						<LazyPart label="Explore"><Explore chat={chat} onPick={pickPrompt} /></LazyPart>
					</Tabs.Content>
				</div>
			</div>
			{pending !== null && (
				<Dialog.Root open onOpenChange={(open) => !open && setPending(null)}>
					<Dialog.Portal>
						<Dialog.Overlay className="fixed inset-0 z-40 bg-(--bg-scrim)" />
						<Dialog.Content className="in-pop in-pop--modal fixed inset-x-0 top-[15dvh] z-50 mx-auto flex max-h-[75dvh] w-[calc(100%-2rem)] max-w-[480px] flex-col gap-4 overflow-auto p-5" onCloseAutoFocus={(event) => {
							event.preventDefault();
							returnFocus.current?.focus();
						}}>
							<Dialog.Title className="text-h3 font-semibold">Use this prompt?</Dialog.Title>
							<Dialog.Description className="text-body leading-5 text-(--text-2)">{pending}</Dialog.Description>
							<div className="flex flex-wrap justify-end gap-2">
								<Dialog.Close asChild><Btn variant="ghost">Cancel</Btn></Dialog.Close>
								<Btn onClick={() => fillPrompt(pending)}>Replace draft</Btn>
								<Btn variant="primary" onClick={() => fillPrompt(`${prompt.trimEnd()}\n\n${pending}`)}>Add to draft</Btn>
							</div>
						</Dialog.Content>
					</Dialog.Portal>
				</Dialog.Root>
			)}
		</Tabs.Root>
	);
}
