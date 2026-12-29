import { json, post, request } from './http';

export type Command = { name: string; prompt: string };

/** A null ref is the repository's default branch. */
export type PluginSource = { repo: string; path: string; ref: string | null };

export type Plugin = {
	id: string;
	name: string;
	description: string;
	source: PluginSource;
	sha: string;
	marketplace: string | null;
	/** A skill is inactive when its plugin is off, or an earlier plugin has a skill by that name. */
	skills: Array<{ name: string; description: string; active: boolean; alwaysOn?: boolean; tokens?: number }>;
	/** MCP servers the plugin declares; Anton does not run them. */
	mcpServers: string[];
	skipped: string[];
	enabled: boolean;
	installedAt: string;
	/** Where it was installed from, so it can be installed again to update it. */
	pick: PluginPick | null;
};

export type PluginPick = { marketplace: string; name: string } | { address: string } | { plugin: string };

export type PluginPreview = {
	id: string;
	name: string;
	description: string;
	source: PluginSource;
	sha: string;
	marketplace: string | null;
	pick: PluginPick;
	skills: Array<{ name: string; description: string; folder: string; license: string | null }>;
	mcpServers: string[];
	skipped: string[];
	files: string[];
	truncated: boolean;
	readme: string | null;
	installed: { sha: string; enabled: boolean } | null;
	/** A newer commit of an installed plugin. */
	update: string | null;
	/** For a skill installed from a file on the Artifacts page, that file's path there. */
	added?: string;
};

export type GitHubSkill = { address: string; repo: string; name: string; description: string };
export type GitHubRepo = { address: string; description: string; stars: number };
export type GitHubSearch = { skills: GitHubSkill[]; repos: GitHubRepo[]; problems: string[] };

export type CatalogItem = { id: string; name: string; description: string; source: PluginSource; skills: string[] | null; bundle?: string; browseable?: boolean; installed: boolean };

export type SkillSummary = { name: string; description: string; alwaysOn?: boolean };
/** A skill's part in one task; lines are split between the skills active when they were written. */
export type TaskSkillUsage = {
	skill: string;
	named: boolean;
	activated: boolean;
	trigger: 'user_named' | 'agent_chose' | 'subagent' | null;
	activations: number;
	resourceReads: number;
	scriptRuns: number;
	failedScripts: number;
	files: number;
	linesAdded: number;
	problems: number;
	/** Its share of the task's latest merged pull request's added lines, once that merged. */
	mergedShare: number | null;
};

type Ratio = { hits: number; of: number };

/** One skill's row in Settings › Skills › Usage; see src/services/insights/skill-insights.ts. */
export type SkillRow = {
	skill: string;
	source: 'repo' | 'installed' | null;
	versions: number;
	tasksOffered: number;
	tasksUsing: number;
	tasksPutToWork: number;
	activations: number;
	named: number;
	subagent: number;
	requests: Ratio;
	repos: number;
	repoNames: string[];
	mergedPrs: number;
	weeksActive: number;
	weeks: number;
	coUsed: string[];
	credit: number;
	mergedShaped: number;
	closedShaped: number;
	linesMerged: number;
	byFile: boolean;
	mergeRate: Ratio;
	lift: { used: Ratio; unused: Ratio; value: number | null };
	severeFindings: number;
	scriptRuns: number;
	failedScripts: number;
	problems: number;
	/** Dollars spent on model calls while it was active, split with the skills active beside it. */
	spend: number;
	costPerCredit: number | null;
	windowMinutes: number;
	/** Its instructions, added to the context at each activation. */
	loadTokens: number;
	/** Its listing line, times the model calls of tasks that were offered it and never used it. */
	idleListingTokens: number;
};

export type SkillInsights = {
	days: number;
	totals: { tasks: number; tasksWithSkills: number; mergedPrs: number; mergedWithSkills: number; credit: number; spend: number; idleListingTokens: number };
	skills: SkillRow[];
	dormant: Array<{ skill: string; source: 'repo' | 'installed' | null; tasksOffered: number; listingTokens: number; idleListingTokens: number }>;
};

export type SkillDetail = {
	skill: string;
	days: number;
	row: SkillRow | null;
	funnel: { offered: number; requested: number; invoked: number; used: number; shaped: number };
	weekly: Array<{ week: string; activations: number; credit: number }>;
	versions: Array<{ version: string; firstSeen: string | null; tasks: number; activations: number; mergedPrs: number }>;
	pulls: Array<{ url: string; title: string; repo: string; outcome: 'merged' | 'closed'; decidedAt: string }>;
	problems: Array<{ text: string; at: string; sessionId: string }>;
};

export type EvalVerdict = 'with' | 'without' | 'tie';
export type EvalSummary = { judged: number; withWins: number; withoutWins: number; ties: number; activated: number; finished: number; costWith: number; costWithout: number; weak: boolean };
/** One pair of replays; which change had the skill (`isWith`) is told only once the pair is decided. */
export type EvalRunView = {
	id: string;
	position: number;
	caseKind: 'golden' | 'real';
	grader: 'model' | 'you';
	status: 'queued' | 'running' | 'judging' | 'waiting_you' | 'done' | 'failed';
	prompt: string;
	verdict: EvalVerdict | null;
	reason: string | null;
	error: string | null;
	a: { patch: string | null; cost: number | null; isWith: boolean | null };
	b: { patch: string | null; cost: number | null; isWith: boolean | null };
	withActivated: boolean | null;
};
export type GoldenCase = { id: string; projectId: string; prompt: string; expectation: string | null; createdAt: string };
export type SkillEvalView = {
	skill: string;
	judge: string | null;
	candidates: number;
	pairCost: number | null;
	golden: GoldenCase[];
	evals: Array<{ id: string; status: 'running' | 'done' | 'stopped'; createdAt: string; finishedAt: string | null; draftFix: string | null; summary: EvalSummary; runs: EvalRunView[] }>;
};

export const pluginsApi = {
	plugins: () => json<{ plugins: Plugin[]; marketplaces: string[]; alwaysOn?: string[] }>('/api/plugins'),
	saveMarketplaces: (marketplaces: string[]) =>
		json<{ marketplaces: string[] }>('/api/settings/marketplaces', { method: 'PUT', body: JSON.stringify({ marketplaces }) }),
	catalog: (repo: string, bundle?: string) => json<{ entries: CatalogItem[] }>(`/api/marketplaces/catalog?repo=${encodeURIComponent(repo)}${bundle ? `&bundle=${encodeURIComponent(bundle)}` : ''}`),
	installPlugin: (input: PluginPick) => post<{ plugins: Plugin[]; alwaysOn?: string[] }>('/api/plugins', input),
	previewPlugin: (pick: PluginPick) => json<PluginPreview>(`/api/plugins/preview?${new URLSearchParams(pick)}`),
	pluginFile: async (repo: string, sha: string, path: string) =>
		new Uint8Array(await (await request(`/api/plugins/file?${new URLSearchParams({ repo, sha, path })}`)).arrayBuffer()),
	searchGitHub: (q: string, signal?: AbortSignal) => json<GitHubSearch>(`/api/skills/search?q=${encodeURIComponent(q)}`, { signal }),
	setPluginEnabled: (id: string, enabled: boolean) =>
		json<{ plugins: Plugin[]; alwaysOn?: string[] }>(`/api/plugins/${id}`, { method: 'PATCH', body: JSON.stringify({ enabled }) }),
	setAlwaysOnSkill: (skill: string, alwaysOn: boolean) =>
		json<{ plugins: Plugin[]; alwaysOn: string[] }>('/api/plugins/always-on', { method: 'PUT', body: JSON.stringify({ skill, alwaysOn }) }),
	removePlugin: (id: string) => json<{ plugins: Plugin[]; alwaysOn?: string[] }>(`/api/plugins/${id}`, { method: 'DELETE' }),
	sessionSkills: (id: string) => json<{ skills: SkillSummary[] }>(`/api/sessions/${id}/skills`),
	skillUsage: (id: string) => json<{ skills: TaskSkillUsage[] }>(`/api/sessions/${id}/skill-usage`),
	skillInsights: (days: number) => json<SkillInsights>(`/api/insights/skills?days=${days}`),
	skillDetail: (name: string, days: number) => json<SkillDetail>(`/api/insights/skills/${encodeURIComponent(name)}?days=${days}`),
	skillEvals: (name: string) => json<SkillEvalView>(`/api/insights/skills/${encodeURIComponent(name)}/evals`),
	startSkillEval: (name: string, size: number) => post<{ id: string }>(`/api/insights/skills/${encodeURIComponent(name)}/evals`, { size }),
	stopSkillEval: (id: string) => post<{ ok: true }>(`/api/skill-evals/${id}/stop`, {}),
	judgeEvalRun: (id: string, pick: 'A' | 'B' | 'tie') => post<{ ok: true }>(`/api/skill-evals/runs/${id}/judge`, { pick }),
	draftSkillFix: (id: string) => post<{ draft: string }>(`/api/skill-evals/${id}/draft-fix`, {}),
	addGoldenCase: (name: string, input: { projectId: string; prompt: string; expectation: string }) =>
		post<GoldenCase>(`/api/insights/skills/${encodeURIComponent(name)}/golden`, input),
	removeGoldenCase: (name: string, id: string) => json<{ ok: true }>(`/api/insights/skills/${encodeURIComponent(name)}/golden/${id}`, { method: 'DELETE' }),
	commands: () => json<{ commands: Command[] }>('/api/settings/commands'),
	saveCommands: (commands: Command[]) =>
		json<{ commands: Command[] }>('/api/settings/commands', { method: 'PUT', body: JSON.stringify({ commands }) }),
	/** Installs a file you added as a skill: its front matter names it, whatever the file is called. */
	installAddedSkill: (path: string) => post<{ plugins: Plugin[] }>('/api/artifacts/skill', { path }),
};
