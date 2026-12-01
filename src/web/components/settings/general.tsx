import { unrouted } from '../../../core/model-route';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Bot, Braces, Cpu, GitPullRequest, ImagePlus, LayoutPanelTop, ListChecks, Minus, Plus, Workflow } from '@/lib/icons';
import { Segmented, SegmentedItem, StatusDot } from '@/components/kit/instrument';
import { ModelPicker } from '@/components/composer/model-picker';
import { useModels } from '@/lib/models';
import { Btn, FilterChip, IconBtn, Menu, MenuContent, MenuItem, MenuSub, MenuSubContent, MenuSubTrigger, MenuTrigger, PickerChip, Spinner, Switch } from '@/components/kit/signal';
import { SEVERITY, SeverityBars } from '@/components/workspace/bugs';
import type { Severity } from '@/lib/api/findings';
import { api } from '@/lib/api';
import type { BackgroundTask, GeneralSettings } from '@/lib/api/settings';
import type { ImageModelInfo, ModelInfo, Reasoning } from '@/lib/api/plans';
import { useGeneralSettings } from './general-settings';
import { Block, HelperModel, HELPERS, PageHeading, SaveState, SettingRow } from './parts';

/** Web reading and screen reading go through Anton's OpenRouter ports; a compaction summary can come from any model. */
const onOpenRouter = (model: ModelInfo) => model.id.startsWith('openrouter/');
const seesOnOpenRouter = (model: ModelInfo) => onOpenRouter(model) && model.vision;

const NO_BACKGROUND = { webDigest: null, vision: null, compaction: null, replyCheck: null, reviewBrief: null, secondOpinion: null };

const BACKGROUND: Array<{ task: BackgroundTask; title: string; help: string; info: string; only?: (model: ModelInfo) => boolean }> = [
	{
		task: 'webDigest',
		title: 'Web results',
		help: 'Reads long web results for the agent.',
		info: "A long web search or page is read against what the agent asked for, and the agent gets only what bears on it; the whole stays readable. It runs only when it costs less than the tokens it saves on the task's model, so never for cheap or plan models, which get the result cut instead.",
		only: onOpenRouter,
	},
	{
		task: 'vision',
		title: 'Screen reading',
		help: "Sees the screen when the task's model cannot.",
		info: "For the computer helper: its own model reads the screen when it can see images, else the task's, else this one.",
		only: seesOnOpenRouter,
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
		info: "One call reads the request and the diff and lists what the change misses; the agent is sent back only for those. It is used when Anton cannot call the task's own model, as with Devin, Antigravity and plan models. Without one, the agent is sent back to check its own change, a whole extra round of its conversation. A fast, cheap OpenRouter model fits.",
		only: onOpenRouter,
	},
	{
		task: 'reviewBrief',
		title: 'Pull request briefs',
		help: "Writes a pull request's brief and walkthrough on the Reviews page.",
		info: "One call reads the pull request's description and diff and writes what it does, how its claims hold up against the code, what changed without a test, what to check by hand, and its hunks grouped into chapters to read in order. It runs once for each commit you open, and answers questions you ask about the change. A fast OpenRouter model that reads long input fits.",
		only: onOpenRouter,
	},
	{
		task: 'secondOpinion',
		title: 'Second opinion',
		help: "Reads a review's critical and high findings again, with fresh eyes.",
		info: "When a review of a pull request finds something critical or high, one call to this model reads the diff and those findings and says whether it agrees with each, and why. Bugs shows its answer beside the finding, so a fix round starts from findings two models agree on. You can also ask for one from the Bugs list. A model of another family than the reviewer's catches more of what it misses.",
		only: onOpenRouter,
	},
];

function BackgroundModel({
	title,
	help,
	info,
	only,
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
	value: string | null;
	reasoning: Reasoning | null;
	fallback: string;
	fallbackLabel: string;
	disabled: boolean;
	onChange: (value: string | null, reasoning: Reasoning | null) => void;
}) {
	return (
		<SettingRow title={title} help={help} info={info}>
			{value ? (
				<ModelPicker
					value={{ model: value, reasoning }}
					// Picking another model starts from its own default effort, as everywhere else.
					onChange={(change) => onChange(change.model ?? value, change.reasoning !== undefined ? change.reasoning : reasoning)}
					height={28}
					side="bottom"
					only={only}
				/>
			) : (
				<span className="text-small text-(--text-3)">{fallbackLabel}</span>
			)}
			<Switch
				checked={value !== null}
				disabled={disabled || (!value && !fallback)}
				onChange={(on) => onChange(on ? fallback : null, null)}
				label={<span className="sr-only">{title} uses a model picked here</span>}
			/>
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

function ImageModelPicker({ value, onChange, disabled }: { value: string | null; onChange: (value: string | null) => void; disabled: boolean }) {
	const listed = useQuery({ queryKey: ['image-models'], queryFn: api.imageModels, staleTime: 5 * 60_000 });
	if (!listed.data) return listed.error ? <span className="text-small text-(--bad)">Could not list image models</span> : <Spinner size={12} />;
	if (!listed.data.available) return <span className="text-small text-(--text-3)">Needs an OpenRouter key</span>;
	const { models, default: fallback } = listed.data;
	const label = (id: string) => models.find((model) => model.id === unrouted(id))?.name ?? unrouted(id).replace(/^openrouter\//, '');
	const vendors = new Map<string, ImageModelInfo[]>();
	for (const model of models) vendors.set(model.vendor, [...(vendors.get(model.vendor) ?? []), model]);
	return (
		<Menu>
			<MenuTrigger asChild disabled={disabled}>
				<PickerChip icon={ImagePlus} label={value ? label(value) : `Default · ${label(fallback)}`} height={28} />
			</MenuTrigger>
			<MenuContent align="end" className="max-h-[min(420px,var(--radix-dropdown-menu-content-available-height))] overflow-y-auto">
				<MenuItem checked={value === null} hint={label(fallback)} onSelect={() => onChange(null)}>
					Default
				</MenuItem>
				{[...vendors].map(([vendor, list]) => (
					<MenuSub key={vendor}>
						<MenuSubTrigger hint={list.some((model) => model.id === value) ? label(value!) : undefined}>{vendor}</MenuSubTrigger>
						<MenuSubContent className="max-w-[320px]">
							{list.map((model) => (
								<MenuItem key={model.id} checked={model.id === value} title={model.description} onSelect={() => onChange(model.id)}>
									{model.name}
								</MenuItem>
							))}
						</MenuSubContent>
					</MenuSub>
				))}
			</MenuContent>
		</Menu>
	);
}

export { useGeneralSettings };

/** As src/services/models/general.ts bounds Settings › General › Pull request reviews. */
const MAX_REVIEW_RUNS = 10;
const DEFAULT_MAX_REVIEWS = 3;

/** How many times automatic pull request reviews run: a −/+ stepper that the arrow keys also move. */
function ReviewCount({ value, disabled, onChange }: { value: number; disabled?: boolean; onChange: (value: number) => void }) {
	const set = (next: number) => onChange(Math.min(MAX_REVIEW_RUNS, Math.max(1, next)));
	return (
		<div className="flex items-center gap-1">
			<IconBtn icon={Minus} size="sm" label="Fewer reviews" disabled={disabled || value <= 1} onClick={() => set(value - 1)} />
			<span
				role="spinbutton"
				tabIndex={0}
				aria-label="Pull request reviews"
				aria-valuemin={1}
				aria-valuemax={MAX_REVIEW_RUNS}
				aria-valuenow={value}
				aria-valuetext={value === 1 ? 'Once' : `${value} times`}
				className="min-w-14 rounded-control px-1 text-center text-body tabular-nums text-(--text) outline-none focus-visible:shadow-(--focus)"
				onKeyDown={(event) => {
					if (disabled) return;
					const step = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1 }[event.key];
					if (step) {
						event.preventDefault();
						set(value + step);
					} else if (event.key === 'Home' || event.key === 'End') {
						event.preventDefault();
						set(event.key === 'Home' ? 1 : MAX_REVIEW_RUNS);
					}
				}}
			>
				{value === 1 ? 'Once' : `${value} times`}
			</span>
			<IconBtn icon={Plus} size="sm" label="More reviews" disabled={disabled || value >= MAX_REVIEW_RUNS} onClick={() => set(value + 1)} />
		</div>
	);
}

const SEVERITY_CHOICES = (['critical', 'high', 'medium', 'low'] as Severity[]).map((value) => ({ value, ...SEVERITY[value] }));

/** Changes gather in a draft until Save; Cancel puts the page back as saved. */
function Form({ settings: savedSettings }: { settings: GeneralSettings }) {
	const queryClient = useQueryClient();
	const models = useModels();
	const [draft, setDraft] = useState<GeneralSettings | null>(null);
	const settings = draft ?? savedSettings;
	const dirty = draft !== null && JSON.stringify(draft) !== JSON.stringify(savedSettings);
	const edit = (patch: Partial<GeneralSettings>) => setDraft({ ...settings, ...patch });
	const save = useMutation({
		mutationFn: (next: GeneralSettings) => api.saveGeneralSettings(next),
		onSuccess: (saved) => {
			queryClient.setQueryData(['general-settings'], saved);
			void queryClient.invalidateQueries({ queryKey: ['models'] });
			setDraft(null);
		},
	});
	// Leaving the page with changes not saved asks first.
	useEffect(() => {
		if (!dirty) return;
		const warn = (event: BeforeUnloadEvent) => event.preventDefault();
		window.addEventListener('beforeunload', warn);
		return () => window.removeEventListener('beforeunload', warn);
	}, [dirty]);
	const model = settings.model ?? models.data?.default ?? '';
	const background = useQuery({ queryKey: ['background-models'], queryFn: api.backgroundModelDefaults, staleTime: 5 * 60_000 });
	// A server from before these were set one by one sends neither.
	const maxReviews = settings.maxReviews ?? DEFAULT_MAX_REVIEWS;
	const fixing = settings.fixSeverities ?? ['critical', 'high', 'medium'];
	const nameOf = (id: string) => models.data?.models.find((info) => info.id === unrouted(id))?.name ?? unrouted(id).replace(/^openrouter\//, '');
	return (
		<div className="flex flex-col gap-6">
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
					/>
				</SettingRow>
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
			</Block>
			<Block title="Agent" icon={Braces}>
				<SettingRow
					title="Title model"
					help="Names tasks and routines in a few words."
					info="From the first message, in the background; until it answers, the title is the start of the message. Any OpenRouter model works; a fast, cheap one is best. Its few tokens count toward the task's spend."
				>
					<ModelPicker
						value={{ model: settings.titleModel ?? settings.titleModelDefault ?? '', reasoning: null }}
						only={onOpenRouter}
						effort={false}
						onChange={(change) => {
							if (change.model) edit({ titleModel: change.model === settings.titleModelDefault ? null : change.model });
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
					info="Whatever model the task runs on; a task running on an image model draws with its own. Images show in the thread and are kept in the Library, and each is counted in the task's spend."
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
						fallback={model}
						disabled={save.isPending}
						onChange={(choice) => edit({ agentModels: { ...settings.agentModels, [helper.agent]: choice } })}
					/>
				))}
			</Block>
			<Block
				title="Background models"
				icon={Workflow}
				help="What Anton's own work behind the agents runs on."
				info="Each call counts in its task's spend. Off, each uses its default, set on the server."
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
					info="Before the agent pushes a code change, a reviewer subagent reads it with fresh eyes, once a reply, and the agent fixes the problems it confirms of the severities under Fix on its own. Catching them before the push is far cheaper than a fix round after the pull request's review."
				>
					<Switch
						checked={settings.prePushReview ?? settings.reviewPullRequests}
						disabled={save.isPending}
						onChange={(prePushReview) => edit({ prePushReview })}
						label={<span className="sr-only">Review before pushing</span>}
					/>
				</SettingRow>
				<SettingRow
					title="Review pull requests"
					help="A reviewer comments on the pull request."
					info="When the agent opens or updates a pull request, a reviewer agent reads the change and comments on GitHub; with follow-ups on, the agent then fixes what it found. It follows the repository's REVIEW.md if there is one."
				>
					<Switch
						checked={settings.reviewPullRequests}
						disabled={save.isPending}
						onChange={(reviewPullRequests) => edit({ reviewPullRequests })}
						label={<span className="sr-only">Review pull requests</span>}
					/>
				</SettingRow>
				<SettingRow
					title="Pull request reviews"
					help={maxReviews === 1 ? 'Once, when the pull request opens.' : `When it opens, then after pushes, up to ${maxReviews} times.`}
					info="Each push after the first review reviews the pull request again, reading only what changed since the last review, until it has been reviewed this many times. Once reviews it when it opens and leaves later pushes to you. Asking for a review from the task menu works either way."
				>
					<ReviewCount value={maxReviews} disabled={save.isPending} onChange={(next) => edit({ maxReviews: next })} />
				</SettingRow>
				<SettingRow
					title="Fix on its own"
					help="The rest wait in Bugs for you."
					info="Both reviews: the agent fixes findings of these severities in the reply that found them (before a push) or as a follow-up (on the pull request). Bugs shows them as being fixed until it answers them. The rest stay open for you to fix, quote or dismiss; a fix round after the pull request review re-reads the agent's whole conversation, so it costs about ten reviews. With none picked, you choose every fix."
				>
					<div role="group" aria-label="Severities the agent fixes" className="flex flex-wrap justify-end gap-1">
						{SEVERITY_CHOICES.map((choice) => {
							const on = fixing.includes(choice.value);
							return (
								<FilterChip
									key={choice.value}
									size="sm"
									label={choice.label}
									on={on}
									mark={<SeverityBars severity={choice.value} muted={!on} size={10} decorative />}
									onToggle={() =>
										edit({ fixSeverities: SEVERITY_CHOICES.map((item) => item.value).filter((value) => (value === choice.value ? !on : fixing.includes(value))) })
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
				className="flex items-center gap-3 self-stretch border-t border-(--line) pt-4"
			>
				<span className="min-w-0 flex-1 text-small">
					{dirty ? (
						<span className="inline-flex items-center gap-1.5 text-(--text-2)">
							<StatusDot tone="accent" />
							Unsaved changes
						</span>
					) : (
						<SaveState pending={save.isPending} success={save.isSuccess} error={save.error} saved="Saved." />
					)}
				</span>
				{dirty && save.error ? <span className="text-small text-(--bad)">{save.error.message}</span> : null}
				<Btn
					size="sm"
					variant="ghost"
					disabled={!dirty || save.isPending}
					onClick={() => {
						setDraft(null);
						save.reset();
					}}
				>
					Cancel
				</Btn>
				<Btn size="sm" variant="primary" disabled={!dirty || save.isPending} onClick={() => save.mutate(settings)}>
					{save.isPending ? 'Saving…' : 'Save'}
				</Btn>
			</div>
		</div>
	);
}

export function GeneralPage() {
	const settings = useGeneralSettings();
	return (
		<>
			<PageHeading title="General">How new tasks start and how the agent works.</PageHeading>
			{settings.data ? <Form settings={settings.data} /> : <Spinner size={12} />}
		</>
	);
}
