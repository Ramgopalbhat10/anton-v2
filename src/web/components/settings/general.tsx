import { unrouted } from '../../../core/model-route';
import { isAgentProgram, runsInBackground } from '../../../core/background-gateways';
import { useQuery } from '@tanstack/react-query';
import { useEffect } from 'react';
import { Bot, Braces, Cpu, RotateCcw, GitPullRequest, ImagePlus, LayoutPanelTop, ListChecks, Workflow } from '@/lib/icons';
import { Segmented, SegmentedItem, StatusDot } from '@/components/kit/instrument';
import { ModelPicker } from '@/components/composer/model-picker';
import { ModelLogo, ModelMark } from '@/components/marks/model-marks';
import { preloadLogos } from '@/lib/logo-registry';
import { useModels } from '@/lib/models';
import { Btn, FilterChip, IconBtn, Menu, MenuContent, MenuGroup, MenuItem, MenuLabel, MenuSeparator, MenuSub, MenuSubContent, MenuSubTrigger, MenuTrigger, PickerChip, Spinner, Switch } from '@/components/kit/signal';
import { SEVERITY, SeverityBars } from '@/components/workspace/bugs';
import type { Severity } from '@/lib/api/findings';
import { api, type GeneralProfiles } from '@/lib/api/general';
import type { BackgroundTask, GeneralSettings } from '@/lib/api/settings';
import type { ImageModelInfo, ModelInfo, Reasoning } from '@/lib/api/plans';
import { useGeneralSettings } from './general-settings';
import { PROFILE_KEY, ProfileControls, useProfileEditor } from './general-profiles';
import { Block, HelperModel, HELPERS, PageHeading, ReviewRulesLink, SaveState, SettingRow, SubBlock } from './parts';
import { AutoRoles } from './auto-models';
import { AUTO_MODEL } from '../../../core/auto-models';

const onOpenRouter = (model: ModelInfo) => model.id.startsWith('openrouter/');
/** One-off calls reach OpenRouter and the gateways and plans Anton can call itself; a compaction summary can come from any model. */
const inBackground = (model: ModelInfo) => runsInBackground(model.id);
/** A vendor's agent program cannot be handed a screenshot. */
const seesInBackground = (model: ModelInfo) => inBackground(model) && model.vision && !isAgentProgram(model.id);

const NO_BACKGROUND = { webDigest: null, vision: null, compaction: null, replyCheck: null, reviewBrief: null, secondOpinion: null };

/** `optIn`: off until turned on, as each makes a model call of its own on every reply, pull request or review. */
const BACKGROUND: Array<{ task: BackgroundTask; title: string; help: string; info: string; only?: (model: ModelInfo) => boolean; optIn?: boolean }> = [
	{
		task: 'webDigest',
		title: 'Web results',
		help: 'Reads long web results for the agent.',
		info: "A long web search or page is read against what the agent asked for, and the agent gets only what bears on it; the whole stays readable. It runs only when it costs less than the tokens it saves on the task's model, so never for cheap or plan models, which get the result cut instead.",
		only: inBackground,
	},
	{
		task: 'vision',
		title: 'Screen reading',
		help: "Sees the screen when the task's model cannot.",
		info: "For the computer helper: its own model reads the screen when it can see images, else the task's, else this one.",
		only: seesInBackground,
	},
	{
		task: 'compaction',
		title: 'Compaction summaries',
		help: 'Summarizes older turns when a conversation compacts.',
		info: "Off, each task's own model writes its summary at low effort, so the task waits less for it. A fast model makes compacting quicker; the summary is what the agent remembers of older turns, so keep it a capable one.",
	},
	{
		task: 'replyCheck',
		title: 'Reply check',
		help: 'Checks a change against its request when a reply ends.',
		info: "One call reads the request and the diff and lists what the change misses; the agent is sent back only for those. It runs when an agent's reply ends on a task that changed code. The task's own model does it when Anton can call it directly; this model does it for tasks on Claude Code, Cursor, Devin or Antigravity. Off, those tasks' agents are sent back to check their own change, a whole extra round of their conversation. Off until you turn it on. A fast, cheap model fits.",
		only: inBackground,
		optIn: true,
	},
	{
		task: 'reviewBrief',
		title: 'Pull request briefs',
		help: "Writes a pull request's brief and walkthrough on the Reviews page.",
		info: "One call reads the pull request's description and diff and writes what it does, how its claims hold up against the code, what changed without a test, what to check by hand, and its hunks grouped into chapters to read in order. It runs once for each commit you open, and answers questions you ask about the change. It runs only when you open a pull request on the Reviews page. Off until you turn it on; off, the Reviews page shows the diff without a brief. A fast model that reads long input fits.",
		only: inBackground,
		optIn: true,
	},
	{
		task: 'secondOpinion',
		title: 'Second opinion',
		help: "Reads a review's critical and high findings again, with fresh eyes.",
		info: "When a review of a pull request finds something critical or high, one call to this model reads the diff and those findings and says whether it agrees with each, and why. Bugs shows its answer beside the finding, so a fix round starts from findings two models agree on. You can also ask for one from the Bugs list. Off until you turn it on; off, it never runs and Bugs has no Second opinion button. A model of another family than the reviewer's catches more of what it misses.",
		only: inBackground,
		optIn: true,
	},
];

function BackgroundModel({
	title,
	help,
	info,
	only,
	optIn,
	value,
	reasoning,
	fallback,
	fallbackLabel,
	disabled,
	onChange,
}: {
	title: string;
	help: string;
	info: string;
	only?: (model: ModelInfo) => boolean;
	optIn?: boolean;
	value: string | null;
	reasoning: Reasoning | null;
	fallback: string;
	fallbackLabel: string;
	disabled: boolean;
	onChange: (value: string | null, reasoning: Reasoning | null) => void;
}) {
	const picker = value ? (
		<ModelPicker
			value={{ model: value, reasoning }}
			// Picking another model starts from its own default effort, as everywhere else.
			onChange={(change) => onChange(change.model ?? value, change.reasoning !== undefined ? change.reasoning : reasoning)}
			height={28}
			side="bottom"
			only={only}
		/>
	) : null;
	// On and off for real: turned on, it starts on its default model, which the picker then changes.
	if (optIn)
		return (
			<SettingRow title={title} help={help} info={info}>
				{picker ?? <span className="text-small text-(--text-3)">Off</span>}
				<Switch
					checked={value !== null}
					disabled={disabled || (!value && !fallback)}
					onChange={(on) => onChange(on ? fallback : null, null)}
					label={<span className="sr-only">{title}</span>}
				/>
			</SettingRow>
		);
	return (
		<SettingRow title={title} help={help} info={info}>
			{/* It always says what it runs on: the default until a model is picked, which "Use the default" undoes. */}
			{value ? (
				<>
					{picker}
					<IconBtn icon={RotateCcw} size="sm" label={`${title}: use the default`} disabled={disabled} onClick={() => onChange(null, null)} />
				</>
			) : fallback ? (
				<PickerChip icon={Cpu} label={fallbackLabel} height={28} title="Runs on this until you pick another" disabled={disabled} onClick={() => onChange(fallback, null)} />
			) : (
				<span className="text-small text-(--text-3)">{fallbackLabel}</span>
			)}
		</SettingRow>
	);
}

const VISUAL_LEVELS: Array<{ value: GeneralSettings['visualReplies']; label: string }> = [
	{ value: 'off', label: 'Off' },
	{ value: 'some', label: 'Some' },
	{ value: 'more', label: 'More' },
];

const COMPACT_POINTS: Array<{ value: GeneralSettings['compactAt']; label: string }> = [
	{ value: 100_000, label: '100K' },
	{ value: 200_000, label: '200K' },
	{ value: 400_000, label: '400K' },
	{ value: null, label: 'Full' },
];

const IMAGE_SOURCES: Record<string, string> = {
	openrouter: 'OpenRouter',
	google: 'Gemini API',
	vercel: 'Vercel AI Gateway',
};

function imageSourceOf(model: { id: string; vendor?: string; source?: string }): string {
	if (model.source) return model.source;
	const gateway = unrouted(model.id).split('/')[0];
	return IMAGE_SOURCES[gateway] ?? gateway;
}

function bareImageModelId(id: string): string {
	return unrouted(id).replace(/^(?:openrouter|vercel|google)\//, '');
}

function ImageModelPicker({ value, onChange, disabled }: { value: string | null; onChange: (value: string | null) => void; disabled: boolean }) {
	const listed = useQuery({ queryKey: ['image-models'], queryFn: api.imageModels, staleTime: 5 * 60_000 });
	if (!listed.data) return listed.error ? <span className="text-small text-(--bad)">Could not list image models</span> : <Spinner size={12} />;
	if (!listed.data.available) return <span className="text-small text-(--text-3)">Needs an OpenRouter, Gemini API, or Vercel AI Gateway key</span>;
	const { models, default: fallback } = listed.data;
	if (!models.length) return <span className="text-small text-(--text-3)">No image models listed by connected providers</span>;
	const bySource = new Map<string, ImageModelInfo[]>();
	for (const model of models) {
		const source = imageSourceOf(model);
		bySource.set(source, [...(bySource.get(source) ?? []), model]);
	}
	const multiSource = bySource.size > 1;
	const nameOf = (id: string) => models.find((model) => model.id === unrouted(id))?.name ?? bareImageModelId(id);
	const sourceOf = (id: string) => {
		const found = models.find((model) => model.id === unrouted(id));
		return found ? imageSourceOf(found) : imageSourceOf({ id });
	};
	const display = (id: string) => (multiSource ? `${nameOf(id)} · ${sourceOf(id)}` : nameOf(id));
	const missing = Boolean(value && !models.some((model) => model.id === unrouted(value)));
	const activeId = value ?? fallback;
	const activeModel = activeId ? models.find((model) => model.id === unrouted(activeId)) : undefined;
	const triggerMark = activeModel ? <ModelMark model={activeModel} size={16} /> : activeId ? <ModelLogo model={unrouted(activeId)} size={16} /> : undefined;
	const warmLogos = () => void preloadLogos();
	return (
		<Menu onOpenChange={(open) => { if (open) warmLogos(); }}>
			<MenuTrigger asChild disabled={disabled}>
				<PickerChip
					icon={ImagePlus}
					mark={triggerMark}
					onMouseEnter={warmLogos}
					onFocus={warmLogos}
					label={value ? (missing ? `${display(value)} (unavailable)` : display(value)) : `Default · ${display(fallback)}`}
					title={value ? `${sourceOf(value)}: ${nameOf(value)}` : `${sourceOf(fallback)}: ${nameOf(fallback)}`}
					height={28}
				/>
			</MenuTrigger>
			<MenuContent align="end" className="max-h-[min(420px,var(--radix-dropdown-menu-content-available-height))] overflow-y-auto">
				<MenuItem icon={ImagePlus} textValue="Default" checked={value === null} hint={display(fallback)} onSelect={() => onChange(null)}>
					Default
				</MenuItem>
				{[...bySource].map(([source, sourceModels]) => {
					const sourceGateway = unrouted(sourceModels[0].id).split('/')[0];
					const vendors = new Map<string, ImageModelInfo[]>();
					for (const model of sourceModels) vendors.set(model.vendor, [...(vendors.get(model.vendor) ?? []), model]);
					return (
						<MenuGroup key={source}>
							<MenuSeparator />
							<MenuLabel className="flex items-center gap-2">
								<ModelLogo model={`${sourceGateway}/`} size={14} bare />
								<span className="truncate">{source}</span>
							</MenuLabel>
							{vendors.size === 1
								? sourceModels.map((model) => (
										<MenuItem key={model.id} textValue={model.name} mark={<ModelMark model={model} size={14} bare />} checked={model.id === value} title={model.description} onSelect={() => onChange(model.id)}>
											{model.name}
										</MenuItem>
									))
								: [...vendors].map(([vendor, list]) => (
										<MenuSub key={`${source}:${vendor}`}>
											<MenuSubTrigger textValue={vendor} mark={<ModelMark model={list[0]} size={14} bare />} hint={list.some((model) => model.id === value) ? nameOf(value!) : undefined}>
												{vendor}
											</MenuSubTrigger>
											<MenuSubContent className="max-w-[320px]">
												{list.map((model) => (
													<MenuItem key={model.id} textValue={model.name} mark={<ModelMark model={model} size={14} bare />} checked={model.id === value} title={model.description} onSelect={() => onChange(model.id)}>
														{model.name}
													</MenuItem>
												))}
											</MenuSubContent>
										</MenuSub>
									))}
						</MenuGroup>
					);
				})}
			</MenuContent>
		</Menu>
	);
}

export { useGeneralSettings };


const SEVERITY_CHOICES = (['critical', 'high', 'medium', 'low'] as Severity[]).map((value) => ({ value, ...SEVERITY[value] }));

/** Changes gather in a draft until Save; Cancel puts the page back as saved. */
function Form({ profiles }: { profiles: GeneralProfiles }) {
	const editor = useProfileEditor(profiles);
	const { action } = editor;
	const dirty = editor.dirty || action === 'create';
	// Leaving the page with changes not saved asks first.
	useEffect(() => {
		if (!dirty) return;
		const warn = (event: BeforeUnloadEvent) => event.preventDefault();
		window.addEventListener('beforeunload', warn);
		return () => window.removeEventListener('beforeunload', warn);
	}, [dirty]);
	return (
		<div className="flex flex-col gap-6">
			<ProfileControls editor={editor} />
			<ProfileSettings editor={editor} />
		</div>
	);
}

function ProfileSettings({ editor }: { editor: ReturnType<typeof useProfileEditor> }) {
	const models = useModels();
	const { settings, view: profiles, edit, save, action, cancel, submit, canSubmit } = editor;
	const dirty = editor.dirty || action === 'create';
	const model = settings.model ?? profiles.modelDefault;
	// What a helper or an Auto role starts on when switched on: never Auto itself.
	// The picker above offers Auto as this form has it, so turning the writers on makes it pickable before saving.
	const roles = settings.autoModels;
	const draftAuto = roles
		? { ready: Boolean(roles.everyday && roles.strong), everyday: roles.everyday?.model ?? null, strong: roles.strong?.model ?? null, advisor: (roles.advisor ?? roles.strong)?.model ?? null }
		: undefined;
	const plainModel = model === AUTO_MODEL ? (settings.autoModels?.everyday?.model ?? settings.autoModels?.strong?.model ?? models.data?.models[0]?.id ?? '') : model;
	const background = useQuery({ queryKey: ['background-models'], queryFn: api.backgroundModelDefaults, staleTime: 5 * 60_000 });
	// A server from before these were set one by one sends neither.
	const fixing = settings.fixSeverities ?? ['critical', 'high', 'medium'];
	const fixingSet = new Set(fixing);
	const nameOf = (id: string) => models.data?.models.find((info) => info.id === unrouted(id))?.name ?? unrouted(id).replace(/^openrouter\//, '');
	return (
		<div className="flex flex-col gap-6" inert={action === 'rename' || action === 'delete' || save.isPending}>
			<Block title="Models" icon={Cpu}>
				<SettingRow
					title="Default model"
					help="What new tasks and automations start on."
					info="With its reasoning level, unless a task or automation picks its own. Each task can change its own."
				>
					<ModelPicker
						value={{ model, reasoning: settings.reasoning }}
						onChange={(change) => edit({ model: change.model ?? model, reasoning: change.reasoning !== undefined ? change.reasoning : settings.reasoning })}
						height={28}
						side="bottom"
						offerAuto
						autoView={draftAuto}
					/>
				</SettingRow>
				{settings.autoModels ? (
					<SubBlock
						label="Auto"
						help="Pick Auto in any model picker and Anton picks among these for each task."
						info="One writer edits the code at a time, so nothing is read twice. Easy and contained requests go to the everyday writer; a risky one, or a task whose checks keep sending it back, goes to the strong writer in the same conversation. The writer can ask the advisor, which reads a copy of its conversation. Every switch shows in the thread."
					>
						<AutoRoles
							value={settings.autoModels}
							fallback={plainModel}
							disabled={save.isPending}
							onChange={(autoModels) => edit({ autoModels: autoModels as NonNullable<GeneralSettings['autoModels']> })}
						/>
					</SubBlock>
				) : null}
			</Block>
			<Block title="New tasks" icon={ListChecks}>
				<SettingRow
					title="Start in plan mode"
					help="Changes nothing until you approve a plan."
					info="The agent reads the code and proposes a plan first. The launcher can still turn it off for a task."
				>
					<Switch
						checked={settings.planMode}
						disabled={save.isPending}
						onChange={(planMode) => edit({ planMode })}
						label={<span className="sr-only">Start in plan mode</span>}
					/>
				</SettingRow>
				<SettingRow
					title="List skills in pull requests"
					help="Ends each pull request with the skills it used."
					info="Pull requests Anton opens get a last line such as “Skills used: tdd, frontend-design”, so the record stays on GitHub. Anton writes it, not the agent. Settings › Skills › Usage shows how much each skill wrote."
				>
					<Switch
						checked={settings.skillsFooter}
						disabled={save.isPending}
						onChange={(skillsFooter) => edit({ skillsFooter })}
						label={<span className="sr-only">List skills in pull requests</span>}
					/>
				</SettingRow>
			</Block>
			<Block title="Agent" icon={Braces}>
				<SettingRow
					title="Title model"
					help="Names tasks and routines in a few words."
					info="From the first message, in the background; until it answers, the title is the start of the message. Any OpenRouter model works; a fast, cheap one is best. Its few tokens count toward the task's spend."
				>
					<ModelPicker
						value={{ model: settings.titleModel ?? profiles.titleModelDefault, reasoning: null }}
						only={onOpenRouter}
						effort={false}
						onChange={(change) => {
							if (change.model) edit({ titleModel: change.model === profiles.titleModelDefault ? null : change.model });
						}}
						height={28}
						side="bottom"
					/>
				</SettingRow>
				<SettingRow
					title="Code mode"
					help="Calls many tools in one short program."
					info="The agent writes one program that calls repo reads and searches, MCP servers and the decision model, and reads back only its result, which saves turns and tokens on jobs with many lookups. MCP servers are reached only this way unless a server opts out. Programs run on Anton, not in the sandbox, and can reach nothing else."
				>
					<Switch
						checked={settings.codeMode}
						disabled={save.isPending}
						onChange={(codeMode) => edit({ codeMode })}
						label={<span className="sr-only">Code mode</span>}
					/>
				</SettingRow>
				<SettingRow
					title="Compact at"
					help="Summarizes older turns past this context."
					info="Every model call sends the whole conversation again, tool results included, so a long thread on a 1M-token model can send hundreds of thousands of tokens a call. Past this size the agent folds older turns into a summary and keeps the latest work word for word. Full waits until the model's window is nearly full. A model with a smaller window compacts before it fills either way."
				>
					<Segmented label="Compact at" role="radiogroup">
						{COMPACT_POINTS.map((point) => (
							<SegmentedItem key={point.label} role="radio" on={settings.compactAt === point.value} onClick={() => edit({ compactAt: point.value })}>
								{point.label}
							</SegmentedItem>
						))}
					</Segmented>
				</SettingRow>
				<SettingRow
					title="Compact Claude Code at"
					help="The same, for models on your Claude plan."
					info="Claude Code's models run on your plan's limits, and some come with a 1M window. Each call re-reads the whole conversation, so a long thread compacted late uses more of the plan than its summaries cost: on a long Opus thread, compacting at 200K paid for itself within about 25 calls. Other models follow Compact at."
				>
					<Segmented label="Compact Claude Code at" role="radiogroup">
						{COMPACT_POINTS.map((point) => (
							<SegmentedItem
								key={point.label}
								role="radio"
								on={settings.claudeCodeCompactAt === point.value}
								onClick={() => edit({ claudeCodeCompactAt: point.value })}
							>
								{point.label}
							</SegmentedItem>
						))}
					</Segmented>
				</SettingRow>
			</Block>
			<Block title="Replies" icon={LayoutPanelTop}>
				<SettingRow
					title="Visual replies"
					help="Cards, charts and small pages in replies."
					info="Figures, tables, charts, timelines, buttons and forms, and small pages it draws. Some uses them when they say it better than text; More reaches for them whenever a reply has numbers or choices; Off keeps replies to text. Questions for you still come with options to tap."
				>
					<Segmented label="Visual replies" role="radiogroup">
						{VISUAL_LEVELS.map((level) => (
							<SegmentedItem key={level.value} role="radio" on={settings.visualReplies === level.value} onClick={() => edit({ visualReplies: level.value })}>
								{level.label}
							</SegmentedItem>
						))}
					</Segmented>
				</SettingRow>
				<SettingRow
					title="Pages reach the web"
					help="Pages the agent draws can call web APIs."
					info="Such as a dashboard fetching live prices. Anton makes each request for the page, so it works whatever the API's CORS rules, reaches only the public internet (never this machine or its network) and carries no cookies. Off, pages have no network at all."
				>
					<Switch
						checked={settings.pageNetwork}
						disabled={save.isPending}
						onChange={(pageNetwork) => edit({ pageNetwork })}
						label={<span className="sr-only">Pages reach the web</span>}
					/>
				</SettingRow>
				<SettingRow
					title="Image model"
					help="Draws and edits images you ask for."
					info="Choose from any connected image provider (OpenRouter, Gemini API, or Vercel AI Gateway). Whatever model the task runs on, it uses this choice; a task running on an image model draws with its own. Images show in the thread and are kept in the Library, and each is counted in the task's spend."
				>
					<ImageModelPicker value={settings.imageModel} disabled={save.isPending} onChange={(imageModel) => edit({ imageModel })} />
				</SettingRow>
			</Block>
			<Block
				title="Helper agents"
				icon={Bot}
				help="Each can run on its own, cheaper or faster model."
				info="The agents that work for the main one. Off, they use the task's model."
			>
				{HELPERS.map((helper) => (
					<HelperModel
						key={helper.agent}
						title={helper.title}
						help={helper.help}
						info={helper.info}
						value={settings.agentModels[helper.agent]}
						{...(helper.agent === 'prePushReviewer' && settings.agentModels.reviewer ? { fallback: settings.agentModels.reviewer.model, fallbackLabel: "Reviewer's model" } : { fallback: plainModel })}
						disabled={save.isPending}
						onChange={(choice) => edit({ agentModels: { ...settings.agentModels, [helper.agent]: choice } })}
					/>
				))}
			</Block>
			<Block
				title="Background models"
				icon={Workflow}
				help="What Anton's own work behind the agents runs on."
				info="Each call counts in its task's spend. Reply check, Pull request briefs and Second opinion run only once turned on. Each runs on its default, set on the server, until you pick another model: one on OpenRouter, Vercel, Gemini, or a ChatGPT, OpenCode Go, Claude or Cursor plan."
			>
				{BACKGROUND.map((row) => {
					const fallback = background.data?.defaults[row.task] ?? null;
					return (
						<BackgroundModel
							key={row.task}
							title={row.title}
							help={row.help}
							info={row.info}
							only={row.only}
							optIn={row.optIn}
							value={settings.backgroundModels?.[row.task] ?? null}
							reasoning={settings.backgroundReasoning?.[row.task] ?? null}
							fallback={fallback && fallback !== 'off' ? fallback : model}
							fallbackLabel={fallback === 'off' ? 'Off' : fallback ? `Default · ${nameOf(fallback)}` : "Task's model"}
							disabled={save.isPending}
							onChange={(choice, reasoning) =>
								edit({
									backgroundModels: { ...NO_BACKGROUND, ...settings.backgroundModels, [row.task]: choice },
									backgroundReasoning: { ...NO_BACKGROUND, ...settings.backgroundReasoning, [row.task]: reasoning },
								})
							}
						/>
					);
				})}
			</Block>
			<Block title="Reviews" icon={GitPullRequest} help="What reads the agent's change for bugs, and what it fixes on its own." info="What each review finds shows as Bugs in the thread and on the pull request, where you can have the agent fix one, quote it in chat, mark it fixed or invalid, or post it to GitHub.">
				<SettingRow
					title="Review before pushing"
					help="A reviewer subagent reads each change first."
					info="Before the agent pushes a code change, a reviewer subagent reads it with fresh eyes, once a reply, and the agent fixes the problems it confirms of the severities under Fix on its own. Catching them before the push is far cheaper than a fix round after the pull request's review. Its model is under Helper agents › Pre-push reviewer."
				>
					<Switch
						checked={settings.prePushReview ?? settings.reviewPullRequests}
						disabled={save.isPending}
						onChange={(prePushReview) => edit({ prePushReview })}
						label={<span className="sr-only">Review before pushing</span>}
					/>
				</SettingRow>
				<SettingRow
					title="Pull request reviews"
					help="Whose pull requests Anton reviews, how often, how hard and for how much is set in Reviews › Rules."
					info="Rules can differ by repository: Anton's own pull requests and other people's, paths, labels, drafts, reviews per pull request, effort, a spend cap, the Anton Review status check and shadow approval."
				>
					<ReviewRulesLink />
				</SettingRow>
				<SettingRow
					title="Fix on its own"
					help="The rest wait in Bugs for you."
					info="Both reviews: the agent fixes findings of these severities in the reply that found them (before a push) or as a follow-up (on the pull request). Bugs shows them as being fixed until it answers them. The rest stay open for you to fix, quote or dismiss; a fix round after the pull request review re-reads the agent's whole conversation, so it costs about ten reviews. With none picked, you choose every fix."
				>
					<div role="group" aria-label="Severities the agent fixes" className="flex flex-wrap justify-end gap-1">
						{SEVERITY_CHOICES.map((choice) => {
							const on = fixingSet.has(choice.value);
							return (
								<FilterChip
									key={choice.value}
									size="sm"
									label={choice.label}
									on={on}
									mark={<SeverityBars severity={choice.value} muted={!on} size={10} decorative />}
									onToggle={() =>
										edit({ fixSeverities: SEVERITY_CHOICES.map((item) => item.value).filter((value) => (value === choice.value ? !on : fixingSet.has(value))) })
									}
								/>
							);
						})}
					</div>
				</SettingRow>
			</Block>
			{/* The page's own footer, after the last card, so it never covers one. */}
			<div
				role="group"
				aria-label="Save changes"
				className="flex flex-wrap items-center gap-3 self-stretch border-t border-(--line) pt-4"
			>
				<span className="min-w-0 flex-1 basis-32 text-small wrap-anywhere" role="status">
					{dirty ? (
						<span className="inline-flex items-center gap-1.5 text-(--text-2)">
							<StatusDot tone="accent" />
							{action === 'create' ? `New profile: ${editor.name.trim() || 'Enter a name above'}` : 'Unsaved changes'}
						</span>
					) : (
						<SaveState pending={save.isPending} success={save.isSuccess} error={null} saved={editor.selected === editor.active ? 'Saved.' : `Saved. “${editor.active.name}” is still active.`} />
					)}
				</span>
				{dirty && save.error ? <span role="alert" className="text-small text-(--bad) wrap-anywhere">{save.error.message}</span> : null}
				{editor.dirty && !action && <Btn size="sm" disabled={save.isPending} onClick={() => editor.begin('create')}>Save as new profile</Btn>}
				<Btn size="sm" variant="ghost" disabled={!dirty || save.isPending} onClick={cancel}>Cancel</Btn>
				<Btn size="sm" variant="primary" disabled={!dirty || !canSubmit} onClick={submit}>
					{save.isPending ? 'Saving…' : action === 'create' ? 'Save profile' : 'Save'}
				</Btn>
			</div>
		</div>
	);
}

export function GeneralPage() {
	const profiles = useQuery({ queryKey: PROFILE_KEY, queryFn: api.generalProfiles });
	return (
		<>
			<PageHeading title="General">How new tasks start and how the agent works.</PageHeading>
			{profiles.data ? <Form profiles={profiles.data} /> : profiles.error ? <span role="alert" className="text-small text-(--bad)">{profiles.error.message}</span> : <Spinner size={12} />}
		</>
	);
}
