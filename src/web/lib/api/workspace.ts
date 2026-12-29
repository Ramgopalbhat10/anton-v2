import type { Severity } from './findings';
import { json, post, request } from './http';
import type { Session } from './sessions';
import type { ReviewRule, ReviewRules } from '../../../core/review-rules';

export type { ReviewRule, ReviewRules };

/** Where a view's data came from: the running machine, the last checkpoint, or the starting commit. */
export type Source = 'live' | 'saved' | 'base';

export type FileChange = { path: string; status: 'A' | 'M' | 'D' };

export type FilesPayload = { source: Source; at: string | null; paths: string[]; changes: FileChange[] };

/** `unpushed`: what GitHub does not have yet; `branch`: everything since the task began. */
export type ChangesScope = 'unpushed' | 'branch';

export type ChangeFileSummary = { path: string; status: 'A' | 'M' | 'D'; added: number; removed: number; binary?: boolean };

export type ChangesSummaryPayload = {
	source: Source;
	at: string | null;
	branch: string;
	baseBranch: string;
	scope?: ChangesScope;
	pushedSha?: string | null;
	files: ChangeFileSummary[];
};

export type ChangesPayload = {
	source: Source;
	at: string | null;
	branch: string;
	baseBranch: string;
	/** Missing from older servers, which always sent the whole branch. */
	scope?: ChangesScope;
	/** The commit the unpushed diff starts from; null before anything was pushed. */
	pushedSha?: string | null;
	patch: string;
	/** `pushed` once anything was: whether GitHub has the commit. */
	log: Array<{ sha: string; subject: string; at: string; pushed?: boolean }>;
};

export type PullRequestState = 'open' | 'draft' | 'merged' | 'closed';

/** A pull request the task opened; `current` is the one it works on now. */
export type PullRequestItem = {
	url: string;
	repo: string;
	number: number;
	title: string;
	head: string;
	base: string;
	state: PullRequestState | null;
	openedAt: string;
	mergedAt: string | null;
	current: boolean;
};

export type CheckRun = { name: string; status: 'pending' | 'passed' | 'failed' | 'skipped'; summary: string; url: string };

export type DiscussionEntry = {
	id: string;
	kind: 'comment' | 'review' | 'line';
	author: string;
	body: string;
	path: string | null;
	line: number | null;
	at: string;
	verdict: string | null;
	replyTo?: string | null;
	side?: 'old' | 'new' | null;
	outdated?: boolean;
	resolved?: boolean;
	code?: string;
};

/** `mergeable` is null while GitHub works it out. */
export type PullRequestDetail = {
	url: string;
	number: number;
	repo: string;
	title: string;
	body: string;
	author: string;
	state: PullRequestState;
	draft: boolean;
	headBranch: string;
	headSha: string;
	baseBranch: string;
	createdAt: string;
	mergedAt: string | null;
	mergedBy: string | null;
	closedAt: string | null;
	additions: number;
	deletions: number;
	changedFiles: number;
	mergeable: boolean | null;
	approved: boolean;
	commits: Array<{ sha: string; subject: string }>;
	checks: CheckRun[];
	discussion: DiscussionEntry[];
};

export type PullRequest = { url: string; state: 'open' | 'draft' | 'merged' | 'closed' | null };

export type Preview = { port: number; url: string | null; listening: boolean };
export type PreviewsPayload = { live: boolean; previews: Preview[] };

export type ReviewGroup = 'failing' | 'checking' | 'ready' | 'merged' | 'closed' | 'unknown';
/** Why a pull request is listed: a task of Anton's has it, it was asked of you, or you opened it. */
export type ReviewReason = 'anton' | 'requested' | 'authored';
/** Anton's own reading of the pull request; `open` counts the findings that still need settling, by severity. */
export type ReviewState = {
	state: 'none' | 'running' | 'reviewed' | 'outdated';
	head: string | null;
	reviews: number;
	open: Record<Severity, number>;
	fixing: number;
	/** Shadow approval after its latest review: whether Anton would approve it, and why not. It never approves. */
	verdict: { approve: boolean; reasons: string[]; head: string | null; at: string } | null;
};
export type ReviewItem = {
	/** The task that opened or reviews it; null until Anton is asked to review one GitHub's search found. */
	sessionId: string | null;
	title: string;
	repo: string;
	url: string;
	number: number;
	author: string | null;
	group: ReviewGroup;
	draft: boolean;
	/** Someone else's pull request, which the task reviews; its author's login. */
	reviewing: string | null;
	conflicts: boolean;
	/** Null when only the checks' combined state is known; `group` carries it. */
	checks: { passed: number; failed: number; pending: number } | null;
	comments: number;
	additions: number | null;
	deletions: number | null;
	reasons: ReviewReason[];
	createdAt: string;
	updatedAt: string;
	review: ReviewState;
};
/** `repos` are the repositories Anton knows; `gate` whether the git host takes commit statuses. */
export type ReviewRulesView = { rules: ReviewRules; repos: string[]; gate: boolean };

export type InsightRow = {
	key: string;
	reviews: number;
	cost: number;
	findings: number;
	fixed: number;
	invalid: number;
	open: number;
	precision: number | null;
	costPerReview: number | null;
	costPerFixed: number | null;
	pulls: number;
	merged: number;
	mergeHours: number | null;
};
export type ShadowInsight = { verdicts: number; wouldApprove: number; mergedAsIs: number; changedAfter: number; heldBack: number };
export type InsightDay = { day: string; repo: string; reviews: number; cost: number };
export type OutcomeDay = { day: string; status: 'fixed' | 'invalid' | 'open'; count: number };
export type SeverityOutcome = { severity: Severity; fixed: number; invalid: number; open: number };
export type ReviewInsights = {
	days: number;
	through?: string;
	since: string;
	total: InsightRow;
	byRepo: InsightRow[];
	byReviewer: InsightRow[];
	shadow: ShadowInsight;
	daily: InsightDay[];
	outcomes: OutcomeDay[];
	bySeverity: SeverityOutcome[];
	mergeHours: number[];
};

export type ReviewQueue = { viewer: string | null; inboxError: string | null; reviews: ReviewItem[] };
export type ReviewVerdict = 'comment' | 'approve' | 'request-changes';
export type ClaimVerdict = 'done' | 'partly' | 'missing' | 'unclear';
export type BriefChapter = { title: string; summary: string; hunks: string[] };
/** Mirrors `ReviewBrief` in `src/services/git/review-brief.ts`. Hunks are named `path#index` (`src/core/patch-hunks.ts`). */
export type ReviewBrief = {
	url: string;
	head: string;
	model: string;
	cost: number;
	createdAt: string;
	summary: string;
	risk: 'low' | 'medium' | 'high';
	riskWhy: string;
	claims: Array<{ claim: string; verdict: ClaimVerdict; note: string }>;
	untested: Array<{ path: string; what: string }>;
	checks: string[];
	chapters: BriefChapter[];
	unread: number;
};
export type BriefView = { brief: ReviewBrief | null; current: boolean; available: boolean };
export type AskTurn = { role: 'you' | 'anton'; text: string };
export type AskAnswer = { answer: string; model: string; cost: number };
export type ReviewSubmission = {
	url: string;
	verdict: ReviewVerdict;
	body: string;
	sha?: string;
	comments: Array<{ path: string; line: number; startLine?: number; side: 'old' | 'new'; body: string }>;
};

export type BrowserPage = { url: string; title: string; canGoBack: boolean; canGoForward: boolean };
export type BrowserView = {
	/** False until KERNEL_API_KEY is set. */
	available: boolean;
	browser: {
		liveViewUrl: string;
		viewport: { width: number; height: number };
		openedAt: string;
		page: BrowserPage | null;
		/** The agent is acting in this browser, or did a moment ago. */
		agentBusy: boolean;
		/** Why the agent stopped for you here (a sign-in or a human check), until the page moves on. */
		needsYou: string | null;
	} | null;
};
export type AgentScreenAction = { action: string; x?: number; y?: number; label?: string; at: number };
export type ComputerTransport = 'novnc' | 'selkies';

export type ComputerView = {
	/** The task's sandbox runs. */
	live: boolean;
	running: boolean;
	browser: boolean;
	screen: { width: number; height: number };
	agentBusy: boolean;
	/** You took over: the agent's steps wait until you hand it back. */
	userControl: boolean;
	lastAction?: AgentScreenAction;
};

export type ComputerConnection = ComputerView & { url: string; transport?: ComputerTransport };

export type PickedElement = {
	tag: string;
	selector: string;
	text: string;
	html: string;
	rect: { x: number; y: number; width: number; height: number };
	styles: Record<string, string>;
	components: Array<{ name: string; source: string | null }>;
	url: string;
	title: string;
	/** PNG, base64. */
	image: string | null;
};

export type DiffFileContents = { oldText: string | null; newText: string | null };

export const workspaceApi = {
	reviews: () => json<ReviewQueue>('/api/reviews'),
	reviewAnyPullRequest: (url: string) => post<Session>('/api/reviews', { url }),
	reviewRules: () => json<ReviewRulesView>('/api/reviews/rules'),
	saveReviewRules: (rules: { default: ReviewRule; repos: Record<string, ReviewRule> }) => json<{ rules: ReviewRules }>('/api/reviews/rules', { method: 'PUT', body: JSON.stringify(rules) }),
	reviewInsights: (days: number) => json<ReviewInsights>(`/api/reviews/insights?days=${days}`),
	/** Any pull request by its link, read from GitHub without a task. */
	reviewPull: (url: string) => json<PullRequestDetail>(`/api/reviews/pull?${new URLSearchParams({ url })}`),
	reviewPullDiff: (url: string) => json<{ patch: string }>(`/api/reviews/pull/diff?${new URLSearchParams({ url })}`),
	reviewPullDiffFiles: (url: string, path: string, prevPath?: string) => {
		const params = new URLSearchParams({ url, path });
		if (prevPath) params.set('prevPath', prevPath);
		return json<DiffFileContents>(`/api/reviews/pull/diff-files?${params}`);
	},
	/** Your own review on GitHub: a verdict, a summary and line comments. */
	submitReview: (review: ReviewSubmission) => post<PullRequestDetail>('/api/reviews/pull/review', review),
	reviewBrief: (url: string, head?: string) => json<BriefView>(`/api/reviews/pull/brief?${new URLSearchParams(head ? { url, head } : { url })}`),
	writeReviewBrief: (url: string, fresh = false) => post<ReviewBrief>('/api/reviews/pull/brief', { url, fresh }),
	askPullRequest: (input: { url: string; question: string; quote?: string; history: AskTurn[] }) => post<AskAnswer>('/api/reviews/pull/ask', input),
	/** `to: 'pushed'` keeps what was pushed and drops only the edits since. */
	revertFile: async (id: string, path: string, to: 'base' | 'pushed' = 'base') => void (await post(`/api/sessions/${id}/revert`, { path, to })),
	previews: (id: string) => json<PreviewsPayload>(`/api/sessions/${id}/previews`),
	browser: (id: string) => json<BrowserView>(`/api/sessions/${id}/browser`),
	openBrowser: (id: string, url?: string) => post<BrowserView>(`/api/sessions/${id}/browser`, { url }),
	closeBrowser: async (id: string) => void (await request(`/api/sessions/${id}/browser`, { method: 'DELETE' })),
	navigateBrowser: (id: string, to: { url: string } | { action: 'back' | 'forward' | 'reload' }) => post<BrowserPage>(`/api/sessions/${id}/browser/navigate`, to),
	inspectBrowser: (id: string, point: { x: number; y: number; pick: boolean }) =>
		post<{ element: PickedElement | null }>(`/api/sessions/${id}/browser/inspect`, point),
	clearBrowserHighlight: async (id: string) => void (await post(`/api/sessions/${id}/browser/highlight/clear`)),
	browserScreenshot: (id: string) => post<{ data: string; width: number; height: number }>(`/api/sessions/${id}/browser/screenshot`),
	watchBrowser: (id: string) => post<BrowserView>(`/api/sessions/${id}/browser/watch`),
	computer: (id: string) => json<ComputerView>(`/api/sessions/${id}/computer`),
	startComputer: (id: string) => post<ComputerConnection>(`/api/sessions/${id}/computer`),
	connectComputer: (id: string) => post<ComputerConnection>(`/api/sessions/${id}/computer/connect`),
	connectSandboxBrowser: (id: string) => post<ComputerConnection>(`/api/sessions/${id}/computer/browser`),
	stopComputer: (id: string) => post<ComputerView>(`/api/sessions/${id}/computer/stop`),
	setComputerControl: (id: string, driver: 'user' | 'agent') => post<ComputerView>(`/api/sessions/${id}/computer/control`, { driver }),
	computerScreenshot: (id: string) => post<{ data: string; width: number; height: number }>(`/api/sessions/${id}/computer/screenshot`),
	pullRequest: (id: string) => json<PullRequest | null>(`/api/sessions/${id}/pull-request`),
	reviewPullRequest: (id: string) => post<{ started: boolean }>(`/api/sessions/${id}/review`),
	changes: (id: string, scope: ChangesScope = 'unpushed') => json<ChangesPayload>(`/api/sessions/${id}/changes${scope === 'branch' ? '?scope=branch' : ''}`),
	changesSummary: (id: string, scope: ChangesScope = 'unpushed') => json<ChangesSummaryPayload>(`/api/sessions/${id}/changes/summary${scope === 'branch' ? '?scope=branch' : ''}`),
	diffFiles: (id: string, path: string, scope: ChangesScope = 'unpushed', prevPath?: string) => {
		const params = new URLSearchParams({ path, scope });
		if (prevPath) params.set('prevPath', prevPath);
		return json<DiffFileContents>(`/api/sessions/${id}/diff-files?${params}`);
	},
	pulls: (id: string) => json<{ pulls: PullRequestItem[] }>(`/api/sessions/${id}/pulls`),
	pullMetadata: (id: string, number: number) => json<Pick<PullRequestDetail, 'url' | 'headBranch' | 'baseBranch' | 'additions' | 'deletions'>>(`/api/sessions/${id}/pulls/${number}/metadata`),
	pull: (id: string, number: number) => json<PullRequestDetail>(`/api/sessions/${id}/pulls/${number}`),
	pullDiff: (id: string, number: number) => json<{ patch: string }>(`/api/sessions/${id}/pulls/${number}/diff`),
	pullDiffFiles: (id: string, number: number, path: string, prevPath?: string) => {
		const params = new URLSearchParams({ path });
		if (prevPath) params.set('prevPath', prevPath);
		return json<DiffFileContents>(`/api/sessions/${id}/pulls/${number}/diff-files?${params}`);
	},
	checkpointDiffFiles: (id: string, at: string, path: string, prevPath?: string) => {
		const params = new URLSearchParams({ path });
		if (prevPath) params.set('prevPath', prevPath);
		return json<DiffFileContents>(`/api/sessions/${id}/checkpoints/${encodeURIComponent(at)}/diff-files?${params}`);
	},
	/** Squashes by default; `sha` refuses the merge when the head moved since you looked. */
	mergePull: (id: string, number: number, input: { method?: 'squash' | 'merge' | 'rebase'; sha?: string } = {}) =>
		post<PullRequestDetail>(`/api/sessions/${id}/pulls/${number}/merge`, input),
	files: (id: string) => json<FilesPayload>(`/api/sessions/${id}/files`),
	file: async (id: string, path: string) =>
		new Uint8Array(await (await request(`/api/sessions/${id}/file?path=${encodeURIComponent(path)}`)).arrayBuffer()),
};
