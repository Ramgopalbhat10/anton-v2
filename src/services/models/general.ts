import { registerRoutedModels } from '../../core/routed-models.ts';
import { config } from '../../config.ts';
import type { OpenRouterEffort, Reasoning } from '../../core/ports.ts';
import { announce } from '../../core/changes.ts';
import { ConflictError, InvalidInputError, NotFoundError } from '../../core/errors.ts';
import type { AgentModel, HelperAgent } from '../../core/types.ts';
import { getSetting, setSetting, setSettingsTogether } from '../../db/settings.ts';
import { getProviders } from '../../providers/index.ts';
import { findModel } from './models.ts';
import { isAgentProgram, runsInBackground } from '../../core/background-gateways.ts';
import { fixSeveritiesFrom, type Severity } from '../../core/findings.ts';
import { advisorOf, autoModelsOf, autoReady, type AutoModels, isAutoModel, NO_AUTO_MODELS } from '../../core/auto-models.ts';

export type GeneralSettings = {
	/** Null uses ANTON_MODEL. */
	model: string | null;
	/** Null uses the model's own default. */
	reasoning: Reasoning | null;
	planMode: boolean;
	/** The reviewer subagent reads a change before the agent pushes it (src/services/replies/pre-push-review.ts). */
	prePushReview: boolean;
	reviewPullRequests: boolean;
	/** How many times the pull request reviewer runs on its own on one pull request: when it opens, then after each push until this many. */
	maxReviews: number;
	/** The pull request reviewer's findings the agent fixes; the rest stay on the pull request for a person and never start a fix round. */
	fixSeverities: Severity[];
	codeMode: boolean;
	visualReplies: VisualReplies;
	pageNetwork: boolean;
	/** Pull requests Anton opens end with the skills the task used, so the record lives on the git host too. */
	skillsFooter: boolean;
	/** Null uses ANTON_IMAGE_MODEL. A task on an image model draws with its own. */
	imageModel: string | null;
	/** An OpenRouter model; null uses ANTON_TITLE_MODEL. */
	titleModel: string | null;
	/** Null uses the task's. */
	agentModels: Record<HelperAgent, AgentModel | null>;
	/** The roles Auto chooses among. */
	autoModels: AutoModels;
	backgroundModels: Record<BackgroundTask, string | null>;
	backgroundReasoning: Record<BackgroundTask, Reasoning | null>;
	/** In tokens; null waits for the window. Every call sends the whole conversation, so a late compaction on a 1M model costs up to a million tokens a call. */
	compactAt: CompactAt;
	/** Claude Code serves some models at 1M, and a thread compacted late spends more of the plan re-reading it than the summary costs. */
	claudeCodeCompactAt: CompactAt;
};

export const COMPACT_AT = [100_000, 200_000, 400_000] as const;
export type CompactAt = (typeof COMPACT_AT)[number] | null;
export const DEFAULT_COMPACT_AT: CompactAt = 200_000;
export const DEFAULT_CLAUDE_CODE_COMPACT_AT: CompactAt = 200_000;

/** Automatic pull request reviews: a fix that keeps drawing findings then waits for a person. */
export const DEFAULT_MAX_REVIEWS = 3;
export const MAX_REVIEW_RUNS = 10;

export const VISUAL_REPLIES = ['off', 'some', 'more'] as const;
export type VisualReplies = (typeof VISUAL_REPLIES)[number];

/** Shared with src/db/spaces.ts, which stores a project's own choices for them. */
export { HELPER_AGENTS, type AgentModel, type HelperAgent } from '../../core/types.ts';

export const BACKGROUND_TASKS = ['webDigest', 'vision', 'compaction', 'replyCheck', 'reviewBrief', 'secondOpinion'] as const;
export type BackgroundTask = (typeof BACKGROUND_TASKS)[number];
/** Compaction's null is the task's own model. */
export const backgroundDefaults = (): Record<BackgroundTask, string | null> => ({
	webDigest: config.webDigestModel,
	vision: config.visionModel,
	compaction: null,
	replyCheck: config.replyCheckModel,
	reviewBrief: config.reviewBriefModel,
	secondOpinion: config.secondOpinionModel,
});
/** These go through the TextModel and VisionModel ports, which reach OpenRouter and the gateways and plans in background-gateways.ts; compaction runs in the agent itself. */
const ON_PORTS: BackgroundTask[] = ['webDigest', 'vision', 'replyCheck', 'reviewBrief', 'secondOpinion'];
const NO_BACKGROUND_MODELS: Record<BackgroundTask, string | null> = { webDigest: null, vision: null, compaction: null, replyCheck: null, reviewBrief: null, secondOpinion: null };
const NO_BACKGROUND_REASONING: Record<BackgroundTask, Reasoning | null> = { webDigest: null, vision: null, compaction: null, replyCheck: null, reviewBrief: null, secondOpinion: null };

const KEY = 'general';

/** The agents render synchronously, so they read this from the settings last read; each message reads them first. */
let compactAtNow: CompactAt = DEFAULT_COMPACT_AT;
let claudeCodeCompactAtNow: CompactAt = DEFAULT_CLAUDE_CODE_COMPACT_AT;
export const compactionCeiling = (): CompactAt => compactAtNow;
/** Claude Code's own point for its models, else Compact at. */
export const compactionCeilingFor = (model: string, settings: Pick<GeneralSettings, 'compactAt' | 'claudeCodeCompactAt'> = { compactAt: compactAtNow, claudeCodeCompactAt: claudeCodeCompactAtNow }): CompactAt =>
	model.startsWith('claude-code/') ? settings.claudeCodeCompactAt : settings.compactAt;
/** A digest or a compaction cannot wait on the database. */
let backgroundNow: Record<BackgroundTask, string | null> = NO_BACKGROUND_MODELS;
let backgroundEffortNow: Record<BackgroundTask, Reasoning | null> = NO_BACKGROUND_REASONING;
/**
 * Each sends a model call of its own on every reply, pull request or review, so it runs only once turned on in Settings ›
 * General; turned on with no model picked, it runs on its default.
 */
export const OPT_IN_BACKGROUND: readonly BackgroundTask[] = ['replyCheck', 'reviewBrief', 'secondOpinion'];
export const backgroundModel = (task: BackgroundTask): string | null => backgroundNow[task] ?? (OPT_IN_BACKGROUND.includes(task) ? null : backgroundDefaults()[task]);
/** Its nearest level for the two Anton has and OpenRouter does not. */
export function textEffort(level: Reasoning | null): OpenRouterEffort | undefined {
	if (!level) return undefined;
	return level === 'max' ? 'xhigh' : level;
}

export const backgroundReasoning = (task: BackgroundTask): Reasoning | null => (backgroundNow[task] ? (backgroundEffortNow[task] ?? null) : null);

type StoredSettings = Partial<GeneralSettings> & { fixLowFindings?: boolean };

function normalizeSettings({ fixLowFindings, ...stored }: StoredSettings): GeneralSettings {
	// Before these were set one by one, both reviews followed Review pull requests, and Fix low-severity findings added low to the rest.
	const agentModels = { explorer: null, tester: null, browser: null, computer: null, reviewer: null, prePushReviewer: null, ...stored.agentModels };
	return {
		model: null,
		reasoning: null,
		planMode: false,
		prePushReview: stored.reviewPullRequests ?? true,
		reviewPullRequests: true,
		maxReviews: DEFAULT_MAX_REVIEWS,
		codeMode: true,
		visualReplies: 'some',
		pageNetwork: true,
		skillsFooter: false,
		imageModel: null,
		titleModel: null,
		compactAt: DEFAULT_COMPACT_AT,
		claudeCodeCompactAt: DEFAULT_CLAUDE_CODE_COMPACT_AT,
		...stored,
		fixSeverities: fixSeveritiesFrom({ fixSeverities: stored.fixSeverities, fixLowFindings }),
		agentModels,
		autoModels: autoModelsOf(stored.autoModels),
		backgroundModels: { ...NO_BACKGROUND_MODELS, ...stored.backgroundModels },
		backgroundReasoning: { ...NO_BACKGROUND_REASONING, ...stored.backgroundReasoning },
	};
}

function applySettings(settings: GeneralSettings): GeneralSettings {
	compactAtNow = settings.compactAt;
	claudeCodeCompactAtNow = settings.claudeCodeCompactAt;
	registerRoutedModels('background', Object.values(settings.backgroundModels));
	backgroundNow = settings.backgroundModels;
	backgroundEffortNow = settings.backgroundReasoning;
	return settings;
}

export async function generalSettings(): Promise<GeneralSettings> {
	return applySettings(normalizeSettings(await getSetting<StoredSettings>(KEY, {})));
}

async function validateSettings(next: GeneralSettings): Promise<void> {
	for (const model of [isAutoModel(next.model) ? null : next.model, ...Object.values(next.agentModels).map((choice) => choice?.model)]) {
		if (model && !(await findModel(model))) throw new InvalidInputError(`Unknown model: ${model}`);
	}
	await checkAutoModels(next.autoModels);
	if (isAutoModel(next.model) && !autoReady(next.autoModels)) throw new InvalidInputError('Pick an everyday and a strong writer before making Auto the default.');
	for (const task of BACKGROUND_TASKS) {
		const model = next.backgroundModels[task];
		if (!model) continue;
		const info = await findModel(model);
		if (!info) throw new InvalidInputError(`Unknown model: ${model}`);
		if (ON_PORTS.includes(task) && !runsInBackground(model)) throw new InvalidInputError(`${model} cannot run ${task}: it needs a model on OpenRouter, Vercel, Gemini, a ChatGPT, OpenCode Go, Claude or Cursor plan`);
		if (task === 'vision' && !info.vision) throw new InvalidInputError(`${model} does not read images`);
		if (task === 'vision' && isAgentProgram(model)) throw new InvalidInputError(`${model} runs in its vendor's agent program, which Anton cannot hand a screenshot`);
	}
	const images = getProviders().images;
	if (next.imageModel && images && !(await images.list()).some((info) => info.id === next.imageModel)) {
		throw new InvalidInputError(`Unknown image model: ${next.imageModel}`);
	}
	// Titles are written over OpenRouter's plain chat API (src/providers/openrouter/text.ts), so a plan's model cannot write them.
	if (next.titleModel && !(next.titleModel.startsWith('openrouter/') && (await findModel(next.titleModel)))) {
		throw new InvalidInputError(`Titles are written by an OpenRouter model; ${next.titleModel} is not one.`);
	}
}

// The active profile lives only in `general`, so runtime reads never load inactive profiles.
const PROFILES = 'general-profiles';
type Profile = { id: string; name: string; settings: GeneralSettings };
type Directory = { activeId: string; revision: number; profiles: Array<{ id: string; name: string; settings: StoredSettings | null }> };
type Profiles = { activeId: string; revision: number; profiles: Profile[] };

type GeneralInput = Omit<GeneralSettings, 'autoModels'> & { autoModels?: AutoModels };
type ProfileChange =
	| { action: 'create'; name: string; settings: GeneralInput }
	| { action: 'save'; id?: string; settings: GeneralInput }
	| { action: 'rename'; id: string; name: string }
	| { action: 'activate' | 'delete'; id: string };

// Serialize the editor's read-modify-write cycle, including legacy writes to the active profile.
let pending = Promise.resolve();
function inOrder<T>(work: () => Promise<T>): Promise<T> {
	const run = pending.then(work);
	pending = run.then(() => undefined, () => undefined);
	return run;
}

async function readProfiles(): Promise<Profiles> {
	const [directory, active] = await Promise.all([
		getSetting<Directory>(PROFILES, { activeId: 'default', revision: 0, profiles: [{ id: 'default', name: 'Default', settings: null }] }),
		generalSettings(),
	]);
	return {
		...directory,
		profiles: directory.profiles.map((profile) => ({ ...profile, settings: profile.settings ? normalizeSettings(profile.settings) : active })),
	};
}

export const generalProfiles = () => inOrder(readProfiles);

export function changeGeneralProfile(change: ProfileChange, revision?: number): Promise<Profiles> {
	return inOrder(async () => {
		const state = await readProfiles();
		if (revision !== undefined && revision !== state.revision) throw new ConflictError('Profiles changed elsewhere. Reload before saving.');
		if ('name' in change) {
			const name = change.name.trim();
			if (!name || name.length > 60) throw new InvalidInputError('Use 1 to 60 characters for the profile name.');
			if (state.profiles.some((p) => (change.action !== 'rename' || p.id !== change.id) && p.name.toLowerCase() === name.toLowerCase())) {
				throw new InvalidInputError('A profile with that name already exists.');
			}
		}
		let next: GeneralSettings | undefined;
		if (change.action === 'create') {
			if (state.profiles.length >= 50) throw new InvalidInputError('Delete a profile before adding another. You can save up to 50.');
			const settings = normalizeSettings({ ...change.settings, autoModels: change.settings.autoModels ?? NO_AUTO_MODELS });
			await validateSettings(settings);
			state.profiles.push({ id: crypto.randomUUID(), name: change.name.trim(), settings });
		} else {
			const profile = state.profiles.find((p) => p.id === (change.id ?? state.activeId));
			if (!profile) throw new NotFoundError('Profile not found.');
			switch (change.action) {
				case 'rename':
					profile.name = change.name.trim();
					break;
				case 'delete':
					if (profile.id === state.activeId) throw new InvalidInputError('Make another profile active before deleting this one.');
					state.profiles = state.profiles.filter((p) => p !== profile);
					break;
				case 'save':
					// Clients predating Auto omit the roles. Only the target profile can supply them.
					profile.settings = normalizeSettings({ ...change.settings, autoModels: change.settings.autoModels ?? profile.settings.autoModels });
					await validateSettings(profile.settings);
					if (profile.id === state.activeId) next = profile.settings;
					break;
				case 'activate':
					// A saved provider may have been disconnected since this profile was last used.
					await validateSettings(profile.settings);
					state.activeId = profile.id;
					next = profile.settings;
			}
		}
		state.revision++;
		const directory: Directory = {
			...state,
			profiles: state.profiles.map((p) => p.id === state.activeId ? { ...p, settings: null } : p),
		};
		if (next) {
			await setSettingsTogether({ [KEY]: next, [PROFILES]: directory });
			applySettings(next);
		} else await setSetting(PROFILES, directory);
		announce({ kind: 'general' });
		return state;
	});
}

export async function setGeneralSettings(settings: GeneralInput): Promise<GeneralSettings> {
	const state = await changeGeneralProfile({ action: 'save', settings });
	return state.profiles.find((p) => p.id === state.activeId)!.settings;
}

/** Each role is a model Anton knows; the advisor is called like a background model, so it must be one Anton can call itself. */
/** The advisor is one call with no tools, made the way background checks are. */
export const advisesDirectly = (model: string): boolean => runsInBackground(model) && Boolean(getProviders().text?.runs(model));

export async function checkAutoModels(models: AutoModels): Promise<void> {
	for (const choice of [models.everyday, models.strong, models.advisor]) {
		if (choice && !(await findModel(choice.model))) throw new InvalidInputError(`Unknown model: ${choice.model}`);
	}
	// Any model a background check can run on can advise, plans included. A strong writer that cannot (Devin,
	// Antigravity) only leaves Auto without an advisor; one picked as the advisor is refused.
	const advisor = models.advisor?.model;
	if (advisor && !advisesDirectly(advisor)) {
		throw new InvalidInputError(`${advisor} cannot advise: pick a model on OpenRouter, Vercel, Gemini, or a ChatGPT, OpenCode Go, Claude or Cursor plan that is connected under Settings › Subscriptions.`);
	}
}

export async function titleModel(): Promise<string> {
	return (await generalSettings()).titleModel ?? config.titleModel;
}

export async function defaultModel(): Promise<string> {
	return (await generalSettings()).model ?? config.model;
}

/** The default for work that does not route (a project's coordinator): Auto's everyday writer when the default is Auto. */
export async function plainDefaultModel(): Promise<string> {
	const general = await generalSettings();
	if (isAutoModel(general.model)) return general.autoModels.everyday?.model ?? config.model;
	return general.model ?? config.model;
}
