/**
 * The API the profiled page talks to, as a Vite plugin: a task with a real
 * file tree (this repository and part of node_modules), a real diff, files
 * read from disk, three subagents at work, and `/api/events` announcing
 * changes as the server does while a turn runs (subagents every 400 ms, a
 * tool event every 300 ms, the task's state every few seconds).
 */
import type { MessageQueue, QueuedMessage } from '../../src/core/queued-messages.ts';
import { execFileSync, execSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join, relative } from 'node:path';
import type { Plugin } from 'vite';
import * as v from 'valibot';
import { type Channel, PROJECT_DEFAULTS, type SpaceChannels } from '../../src/core/space-channels.ts';
import type { SpaceTodo } from '../../src/core/space-todos.ts';
import type { DigestView } from '../../src/core/project-digest.ts';
import { hunkId, isTestPath, splitPatch } from '../../src/core/patch-hunks.ts';
import { videoContentType } from '../../src/core/outputs.ts';
import { CREATE_TODO, EDIT_TODO } from '../../src/routes/space-todo-input.ts';
import { videoResponse } from '../../src/routes/video-response.ts';
import { PHASES, runsAt, SESSION_ID } from './scenario.ts';
import { mockSetup } from './mock-setup.ts';
import { skillFixture } from './skill-fixture.ts';
import { pageFixtureHtml, viewerArtifacts as staticViewerArtifacts, viewerModulePath, viewerPdfPath, viewerVideoPaths } from '../ui/artifact-fixture.ts';

const root = new URL('../..', import.meta.url).pathname;
const MAX_TODO_BODY_BYTES = 256 * 1024;
const viewerArtifacts = new Map<string, { type: string; body: string | Buffer }>(staticViewerArtifacts);
for (const path of viewerVideoPaths) {
	const name = path.split('/').pop()!;
	viewerArtifacts.set(path, { type: videoContentType(path)!, body: readFileSync(new URL(`../ui/fixtures/${name}`, import.meta.url)) });
}

function walk(dir: string, out: string[], limit: number) {
	for (const name of readdirSync(dir)) {
		if (out.length >= limit) return;
		const full = join(dir, name);
		if (statSync(full).isDirectory()) walk(full, out, limit);
		else out.push(relative(root, full));
	}
}

function paths(): string[] {
	const tracked = execSync('git ls-files', { cwd: root, encoding: 'utf8' }).trim().split('\n');
	const vendored: string[] = [];
	for (const dir of ['node_modules/@tanstack', 'node_modules/radix-ui', 'node_modules/@radix-ui', 'node_modules/@keyline-icons/react/dist']) walk(join(root, dir), vendored, 3000 + vendored.length);
	return [...tracked, ...vendored.slice(0, 3000)].sort();
}

const session = {
	id: SESSION_ID,
	projectId: 'perf-project',
	repo: 'ramgopalbhat10/anton-v2',
	title: 'Make the app fast while agents stream',
	model: 'openrouter/~deepseek/deepseek-flash-latest',
	reasoning: null,
	branch: 'anton/perf',
	baseBranch: 'main',
	baseSha: 'abc123',
	status: 'running',
	working: true,
	workspace: true,
	planMode: false,
	prUrl: null,
	errorMessage: null,
	checkpointAt: null,
	createdAt: '2026-10-13T00:00:00.000Z',
	pinnedAt: null,
	pullRequest: null,
	usage: { inputTokens: 300_000, outputTokens: 20_000, cost: 0.4 },
	lastInput: 'Make the app fast while agents stream.',
	lastInputAt: '2026-10-13T00:00:00.000Z',
	spaceId: null,
	threadState: null,
};

const others = Array.from({ length: 30 }, (_, index) => ({
	...session,
	id: `other-${index}`,
	title: `Earlier task number ${index}`,
	working: index < 2,
	status: index < 4 ? 'running' : 'stopped',
	createdAt: new Date(Date.parse(session.createdAt) - index * 3_600_000).toISOString(),
}));

/* Projects and their threads, so the Projects page and a project's Overview have something to show. */
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

/** An added line in the patch's first file, distinct there, seven lines below another line the diff shows, with its new line number. */
function movedLine(patch: string): { line: number; code: string } | null {
	const lines = (patch.split(/^diff --git /m)[1] ?? '').split('\n');
	const shown = new Map<number, string>();
	const added: number[] = [];
	let number = 0;
	for (const line of lines) {
		const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(line);
		if (hunk) number = Number(hunk[1]);
		else if (number && (line.startsWith('+') || line.startsWith(' '))) {
			shown.set(number, line.slice(1));
			if (line.startsWith('+')) added.push(number);
			number++;
		}
	}
	const texts = [...shown.values()].map((text) => text.trim());
	for (const line of added) {
		const code = shown.get(line)!;
		if (shown.has(line - 7) && code.trim().length > 12 && texts.filter((text) => text === code.trim()).length === 1) return { line, code };
	}
	return null;
}
const thread = (id: string, spaceId: string, title: string, threadState: string, patch: Record<string, unknown> = {}) => ({
	...session,
	id,
	spaceId,
	title,
	threadState,
	repo: '',
	branch: '',
	baseBranch: '',
	baseSha: '',
	prUrl: null,
	pullRequest: null,
	status: threadState === 'working' ? 'running' : 'stopped',
	working: threadState === 'working',
	createdAt: ago(60 * 24 * 3),
	lastInputAt: ago(30),
	checkpointAt: null,
	resolvedAt: null,
	...patch,
});
const onRepo = (projectId: string, repo: string, slug: string) => ({ projectId, repo, branch: `anton/${slug}`, baseBranch: 'main', baseSha: 'abc123' });
/** The one pull request the Reviews page lists, as GitHub would describe it. */
const pull = {
	url: 'https://github.com/acme/billing-api/pull/12',
	number: 12,
	repo: 'acme/billing-api',
	title: 'Expose invoices over the API',
	body: 'Adds `GET /invoices` and `GET /invoices/:id`, paged by cursor, behind the billing scope.',
	author: 'anton',
	state: 'open',
	draft: false,
	headBranch: 'anton/invoices-api',
	headSha: 'abcdef1234567',
	baseBranch: 'main',
	createdAt: ago(95),
	mergedAt: null,
	mergedBy: null,
	closedAt: null,
	additions: 118,
	deletions: 50,
	changedFiles: 2,
	mergeable: true,
	approved: false,
	commits: [{ sha: 'abcdef1234567', subject: 'Expose invoices over the API' }],
	checks: [
		{ name: 'test', status: 'passed', summary: 'Passed in 2m', url: 'https://github.com/acme/billing-api/actions' },
		{ name: 'types', status: 'passed', summary: 'Passed in 41s', url: 'https://github.com/acme/billing-api/actions' },
	],
	discussion: [{ id: 'c1', kind: 'comment', author: 'perf', body: 'Should the list be paged by cursor or by offset?', path: null, line: null, at: ago(60), verdict: null }],
};
const noBugs = { critical: 0, high: 0, medium: 0, low: 0 };
const notReviewed = { state: 'none', head: null, reviews: 0, open: noBugs, fixing: 0, verdict: null };
const review = {
	sessionId: 'th-api', title: pull.title, repo: pull.repo, url: pull.url, number: 12, author: 'anton', group: 'ready', draft: false, reviewing: null, conflicts: false,
	checks: { passed: 2, failed: 0, pending: 0 }, comments: 1, additions: 118, deletions: 50, reasons: ['anton', 'authored'], createdAt: pull.createdAt, updatedAt: ago(30),
	review: { state: 'reviewed', head: 'abcdef1234567', reviews: 1, open: { critical: 0, high: 1, medium: 1, low: 1 }, fixing: 1, verdict: { approve: false, reasons: ['2 open findings of medium or worse'], head: 'abcdef1234567', at: '2026-11-30T10:00:00Z' } },
};
/** What GitHub's search finds for the account beside Anton's own: asked of you, and opened by you. */
const inboxPull = (repo: string, number: number, title: string, author: string, group: string, reasons: string[], minutes: number, extra: Record<string, unknown> = {}) => ({
	sessionId: null, title, repo, url: `https://github.com/${repo}/pull/${number}`, number, author, group, draft: false, reviewing: null, conflicts: false, checks: null, comments: 0,
	additions: 40 + number, deletions: number, reasons, createdAt: ago(minutes + 600), updatedAt: ago(minutes), review: notReviewed, ...extra,
});
const reviewQueue = {
	viewer: 'perf',
	inboxError: null,
	reviews: [
		inboxPull('acme/web', 31, 'Cache the catalog per region', 'grace', 'checking', ['requested'], 12),
		inboxPull('acme/billing-api', 40, 'Retry webhooks with backoff', 'linus', 'failing', ['requested'], 50, { conflicts: true }),
		review,
		inboxPull('acme/web', 28, 'Settings page for billing', 'perf', 'ready', ['authored'], 240),
		inboxPull('acme/web', 22, 'Drop the legacy invoice exporter', 'perf', 'merged', ['anton'], 3000, { sessionId: 'th-api' }),
	],
};
const spaceThreads = [
	thread('th-invoices', 'space-billing', 'Name the invoices table', 'waiting', { ...onRepo('p-billing', 'acme/billing-api', 'invoices-table'), asking: 'Invoices or billing for the table name?', lastReply: 'The schema is in. Before I write the migration: should the table be `invoices` or `billing_documents`?', lastInputAt: ago(42) }),
	thread('th-schema', 'space-billing', 'Migrate the ledger schema', 'working', { ...onRepo('p-billing', 'acme/billing-api', 'ledger-schema'), working: true, status: 'running', lastReply: 'Rerunning the migration tests against the new ledger columns.', lastInputAt: ago(4) }),
	thread('th-api', 'space-billing', 'Expose invoices over the API', 'review', { ...onRepo('p-billing', 'acme/billing-api', 'invoices-api'), prUrl: 'https://github.com/acme/billing-api/pull/12', pullRequest: { state: 'open', checks: 'passed', runs: [] }, lastReply: 'Opened PR #12 with the invoices endpoints; checks are green.', lastInputAt: ago(95) }),
	thread('th-settings', 'space-billing', 'Settings page for billing', 'idle', { ...onRepo('p-billing', 'acme/billing-api', 'billing-settings'), lastReply: 'The settings page is up for review whenever you want a look.', lastInputAt: ago(60 * 26) }),
	thread('th-cleanup', 'space-billing', 'Prune stale webhook retries', 'resolved', { ...onRepo('p-billing', 'acme/billing-api', 'webhook-retries'), resolvedAt: ago(60 * 30), lastInputAt: ago(60 * 31), lastReply: 'Done: retries are pruned after 7 days.', asking: 'Want me to prune the dead-letter queue too?' }),
	thread('th-docs-audit', 'space-docs', 'Audit the getting-started guide', 'idle', { lastReply: 'Read through the guide; a few sections still describe the old CLI.', lastInputAt: ago(60 * 50) }),
	thread('th-docs-voice', 'space-docs', 'Tighten the docs voice', 'resolved', { resolvedAt: ago(60 * 70), lastInputAt: ago(60 * 71), lastReply: 'Rewrote the voice section in the imperative.' }),
	thread('th-mobile-shell', 'space-mobile', 'App shell and navigation', 'resolved', { ...onRepo('p-mobile', 'acme/mobile', 'app-shell'), resolvedAt: ago(60 * 24 * 20), lastInputAt: ago(60 * 24 * 20), lastReply: 'Shell is in with tab navigation.' }),
	thread('th-mobile-theme', 'space-mobile', 'Dark theme pass', 'resolved', { ...onRepo('p-mobile', 'acme/mobile', 'dark-theme'), resolvedAt: ago(60 * 24 * 18), lastInputAt: ago(60 * 24 * 18), lastReply: 'Theme tokens applied across screens.' }),
];
const counts = (threads: typeof spaceThreads) =>
	threads.reduce(
		(acc, item) => {
			acc[item.threadState as keyof typeof acc] += 1;
			return acc;
		},
		{ waiting: 0, working: 0, queued: 0, review: 0, landing: 0, idle: 0, resolved: 0 },
	);
const space = (id: string, name: string, goal: string, state: string, repoIds: string[], repos: Array<{ id: string; repoFullName: string; defaultBranch: string }>, threads: typeof spaceThreads, createdDaysAgo: number) => ({
	id,
	name,
	icon: null,
	goal,
	instructions: '',
	memory: '',
	coordinatorModel: null,
	coordinatorReasoning: null,
	threadModel: null,
	threadReasoning: null,
	agentModels: { explorer: null, tester: null, browser: null, computer: null, reviewer: null, prePushReviewer: null },
	maxParallel: 3,
	autonomy: 'start',
	state,
	repoIds,
	repos,
	counts: counts(threads),
	threads: threads.length,
	activeAt: threads.map((item) => item.lastInputAt).sort().at(-1) ?? ago(60 * 24 * createdDaysAgo),
	createdAt: ago(60 * 24 * createdDaysAgo),
	updatedAt: ago(30),
});
const todo = (id: string, title: string, description: string, patch: Partial<SpaceTodo> = {}): SpaceTodo => ({
	id, spaceId: 'space-billing', title, description, attachments: [], threadModel: null, repos: [], runOn: 'sandbox', status: 'open', assignee: null, createdBy: 'user', threads: 0, createdAt: ago(60 * 5), updatedAt: ago(60 * 5), completedAt: null, ...patch,
});
const billingTodos = [
	todo('todo-proration', 'Prorate mid-cycle plan changes', 'Charge the difference the day a plan changes, not at renewal.', {
		repos: ['p-billing'],
		attachments: [
			{ name: 'plan-change.png', path: 'plan-change.png', kind: 'PNG image', size: 184_320 },
			{ name: 'proration-rules.md', path: 'proration-rules.md', kind: 'Markdown', size: 2_150 },
		],
	}),
	todo('todo-tax', 'Show tax on invoices', 'Per line, with the rate used.', { status: 'in_progress', assignee: 'coordinator' }),
	todo('todo-ledger', 'Ledger schema', '', { status: 'done', threads: 1, completedAt: ago(60) }),
];

const spaces = [
	space('space-billing', 'Billing v2', 'Ship billing v2: invoices, proration, and the settings page.', 'active', ['p-billing', 'p-billing-web'], [{ id: 'p-billing', repoFullName: 'acme/billing-api', defaultBranch: 'main' }, { id: 'p-billing-web', repoFullName: 'acme/billing-web', defaultBranch: 'main' }], spaceThreads.filter((item) => item.spaceId === 'space-billing'), 12),
	space('space-docs', 'Docs refresh', 'Refresh the docs for the new CLI and tighten the voice.', 'active', [], [], spaceThreads.filter((item) => item.spaceId === 'space-docs'), 30),
	space('space-mobile', 'Mobile app', 'First pass at the mobile app shell and theme.', 'archived', ['p-mobile'], [{ id: 'p-mobile', repoFullName: 'acme/mobile', defaultBranch: 'main' }], spaceThreads.filter((item) => item.spaceId === 'space-mobile'), 60),
];
// The server lists newest first (created_at DESC); keep this in that order.
// The server lists newest first (created_at DESC); keep this in that order.
const notifications = [
	{ id: 'n-ask', kind: 'question', category: 'needs-you', sessionId: 'th-invoices', spaceId: 'space-billing', title: 'Name the invoices table', body: 'The schema is in. Before I write the migration: should the table be `invoices` or `billing_documents`?', url: '/projects/space-billing/threads/th-invoices', createdAt: ago(12), read: false },
	{ id: 'n-plan', kind: 'plan', category: 'needs-you', sessionId: 'th-proration', spaceId: 'space-billing', title: 'Prorate plan changes', body: 'Plan ready. Approve it or ask for changes.', url: '/projects/space-billing/threads/th-proration', createdAt: ago(30), read: false },
	{ id: 'n-checks', kind: 'checks-failed', category: 'failures', sessionId: 'th-api', spaceId: 'space-billing', title: 'Expose invoices over the API', body: 'Checks failed on pull request #12: `ui-tests`.', url: '/projects/space-billing/threads/th-api', createdAt: ago(140), read: false },
	{ id: 'n-reply', kind: 'replied', category: 'replies', sessionId: 'th-schema', spaceId: 'space-billing', title: 'Migrate the ledger schema', body: 'Reran the migration tests against the new ledger columns — all green now. The `ledger_entries` backfill takes about 40s on the fixture dataset.', url: '/projects/space-billing/threads/th-schema', createdAt: ago(300), read: false },
	{ id: 'n-merged', kind: 'merged', category: 'done', sessionId: 'perf-task', spaceId: null, title: 'Make the app fast while agents stream', body: 'Merged: the perf branch landed on main.', url: '/agents/perf-task', createdAt: ago(60 * 26), read: true },
	{ id: 'n-done', kind: 'done', category: 'done', sessionId: 'th-cleanup', spaceId: 'space-billing', title: 'Prune stale webhook retries', body: 'Done: retries are pruned after 7 days.', url: '/projects/space-billing/threads/th-cleanup', createdAt: ago(60 * 30), read: true },
	{ id: 'n-sandbox', kind: 'sandbox-stopped', category: 'sandboxes', sessionId: 'th-mobile-shell', spaceId: 'space-mobile', title: 'App shell and navigation', body: 'Sandbox stopped after 5 idle minutes.', url: '/projects/space-mobile/threads/th-mobile-shell', createdAt: ago(60 * 50), read: true },
];
const notificationsView = () => ({
	notifications,
	unread: notifications.reduce<Record<string, number>>((acc, item) => {
		if (!item.read) acc[item.category] = (acc[item.category] ?? 0) + 1;
		return acc;
	}, { 'needs-you': 0, replies: 0, done: 0, failures: 0, sandboxes: 0 }),
});
/** The perf task's queued messages. Nothing sends them here: the server does that as a reply ends. */
const messageQueue = (() => {
	type Input = { text: string; message: string; files: QueuedMessage['files'] };
	let messages: QueuedMessage[] = [];
	let made = 0;
	const view = (): MessageQueue => ({ messages, held: null });
	return {
		view,
		add: ({ text, message, files }: Input) => {
			messages = [...messages, { id: `queued-${++made}`, text, message, element: false, files, images: [], error: null, sending: false, unsure: false, createdAt: new Date().toISOString() }];
			return view();
		},
		edit: (id: string, { text, message }: Input) => {
			messages = messages.map((item) => (item.id === id ? { ...item, text, message } : item));
			return view();
		},
		order: (ids: string[]) => {
			messages = [...messages].sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
			return view();
		},
		remove: (id: string) => {
			messages = messages.filter((item) => item.id !== id);
			return view();
		},
	};
})();

/** A plan waiting on approval, known only to the Inbox: the project board keeps its threads as they are. */
const planThread = thread('th-proration', 'space-billing', 'Prorate plan changes', 'waiting', {
	...onRepo('p-billing', 'acme/billing-api', 'proration'),
	planMode: true,
	plan: '1. Add `prorated_amount` to invoice lines\n2. Compute it from the days left in the period when a plan changes\n3. Show the credit on the next invoice, with a test for mid-month upgrades',
	lastInputAt: ago(31),
});
/** The Inbox reads the options of the question the latest reply asked with the ask tool. */
const askHistory = {
	messages: [
		{ id: 'inv-u', role: 'user', parts: [{ type: 'text', text: 'Add the invoices table.' }] },
		{
			id: 'inv-a',
			role: 'assistant',
			parts: [
				{ type: 'text', text: 'The schema is in. Before I write the migration:' },
				{ type: 'dynamic-tool', toolName: 'ask', toolCallId: 'ask-1', state: 'output-available', input: { question: 'Should the table be `invoices` or `billing_documents`?', options: [{ label: 'invoices', detail: 'Matches the API and the UI copy' }, { label: 'billing_documents', detail: 'Leaves room for credit notes and receipts' }], recommended: 0 } },
			],
		},
	],
};
const artifact = (sessionId: string, task: { title: string; spaceId: string | null; chat: boolean }, path: string, title: string, size: number, daysAgo: number, added = false) => ({
	sessionId,
	path,
	title,
	size,
	mtimeMs: Date.now() - daysAgo * 86_400_000,
	task,
	...(added ? { added: true } : {}),
});
const billing = { title: 'Expose invoices over the API', spaceId: 'space-billing', chat: false };
const artifacts = [
	artifact(SESSION_ID, { title: session.title, spaceId: null, chat: false }, viewerPdfPath, 'resume-final-expanded.pdf', viewerArtifacts.get(viewerPdfPath)!.body.length, 0.1),
	...viewerVideoPaths.map((path) => artifact(SESSION_ID, { title: session.title, spaceId: null, chat: false }, path, path.split('/').pop()!, viewerArtifacts.get(path)!.body.length, 0.15)),
	artifact(SESSION_ID, { title: session.title, spaceId: null, chat: false }, viewerModulePath, 'build.mts', viewerArtifacts.get(viewerModulePath)!.body.length, 0.2),
	artifact('th-api', billing, 'renders/invoice-dashboard.html', 'Invoice dashboard', 84_000, 0.2),
	artifact('th-schema', { title: 'Migrate the ledger schema', spaceId: 'space-billing', chat: false }, 'reports/migration-plan.md', 'Migration plan', 12_400, 0.8),
	artifact('th-invoices', billing, 'charts/revenue-by-plan.png', 'Revenue by plan', 220_000, 1.4),
	artifact('th-cleanup', billing, 'exports/invoices-2026.csv', 'Invoices export', 96_000, 2.1),
	artifact('th-settings', billing, 'scripts/proration.py', 'Proration calculator', 8_300, 3.5),
	artifact('th-docs-audit', { title: 'Audit the getting-started guide', spaceId: 'space-docs', chat: false }, 'notes/guide-gaps.md', 'Guide gaps', 5_100, 4.2),
	artifact('perf-task', { title: 'Make the app fast while agents stream', spaceId: null, chat: false }, 'benchmarks/stream-latency.json', 'Stream latency bench', 41_000, 5.0),
	artifact('added-files', { title: 'Added by you', spaceId: null, chat: false }, 'skills/day-trading/SKILL.md', 'SKILL.md', 3_200, 6.0, true),
];
const projects = [
	{ id: 'p-billing', repoFullName: 'acme/billing-api', defaultBranch: 'main', memory: '', warmedAt: ago(60 * 24), envKeys: [], setupScript: '', checkCommand: '', previewPorts: [], baseImage: null, followUps: true, reviewOthers: false, fullVm: false },
	{ id: 'p-mobile', repoFullName: 'acme/mobile', defaultBranch: 'main', memory: '', warmedAt: ago(60 * 24 * 5), envKeys: [], setupScript: '', checkCommand: '', previewPorts: [], baseImage: null, followUps: true, reviewOthers: false, fullVm: false },
];

const antigravityModels = [
	{
		id: 'antigravity/gemini-4-neon',
		name: 'Gemini 4 Neon',
		vendor: 'Google',
		description: 'Gemini 4 Neon',
		createdAt: 1_700_000_301,
		contextLength: 1_048_576,
		maxOutput: 65_536,
		price: { input: 0, output: 0 },
		vision: true,
		reasoning: ['low', 'medium', 'high', 'xhigh'],
		defaultReasoning: 'medium',
		subscription: 'Antigravity',
	},
	{
		id: 'antigravity/gemini-pro-orchestrator-neon',
		name: 'Orchestrator (Neon)',
		vendor: 'Google',
		description: 'Orchestrator (Neon)',
		createdAt: 1_700_000_302,
		contextLength: 1_048_576,
		maxOutput: 65_536,
		price: { input: 0, output: 0 },
		vision: true,
		reasoning: [],
		defaultReasoning: 'off',
		subscription: 'Antigravity',
	},
	{
		id: 'antigravity/claude-opus-5-5',
		name: 'Claude Opus 5.5',
		vendor: 'Anthropic',
		description: 'Claude Opus 5.5',
		createdAt: 1_700_000_303,
		contextLength: 204_800,
		maxOutput: 32_768,
		price: { input: 0, output: 0 },
		vision: true,
		reasoning: ['low', 'medium', 'high'],
		defaultReasoning: 'medium',
		subscription: 'Antigravity',
	},
];

const openRouterModels = Array.from({ length: 300 }, (_, index) => ({
	id: index === 0 ? session.model : `openrouter/vendor-${index % 20}/model-${index}`,
	name: `Model ${index}`,
	vendor: `vendor-${index % 20}`,
	description: 'A model',
	createdAt: 1_700_000_000 + index,
	contextLength: 200_000,
	maxOutput: 32_000,
	price: { input: 1, output: 4 },
	vision: true,
	reasoning: ['off', 'low', 'high'],
	defaultReasoning: 'low',
}));

const models = [...antigravityModels, ...openRouterModels];

export function mockApi({ working = true }: { working?: boolean } = {}): Plugin {
	const defaults = {
		model: session.model, reasoning: null, planMode: false, prePushReview: true, reviewPullRequests: true, maxReviews: 3,
		fixSeverities: ['critical', 'high', 'medium'], codeMode: true, visualReplies: 'some', pageNetwork: true, skillsFooter: false,
		imageModel: null, titleModel: null, compactAt: null, claudeCodeCompactAt: null,
		agentModels: { explorer: null, tester: null, browser: null, computer: null, reviewer: null, prePushReviewer: null },
		backgroundModels: { webDigest: null, vision: null, compaction: null },
		backgroundReasoning: { webDigest: null, vision: null, compaction: null },
	};
	const general = {
		revision: 0, modelDefault: session.model, titleModelDefault: session.model,
		activeId: 'default', profiles: [{ id: 'default', name: 'Default', settings: defaults }],
	};
	const activeSettings = () => general.profiles.find((p) => p.id === general.activeId)!.settings;
	const skills = skillFixture();
	const spaceTodos = new Map<string, SpaceTodo[]>([['space-billing', billingTodos.map((item) => ({ ...item }))]]);
	const channel = (id: string, name: string, groupId: string | null, position: number, archivedAt: string | null = null): Channel => ({ id, spaceId: 'space-billing', groupId, name, description: '', position, archivedAt, ...PROJECT_DEFAULTS });
	const spaceChannels = new Map<string, SpaceChannels>([
		[
			'space-billing',
			{
				groups: [{ id: 'grp-eng', spaceId: 'space-billing', name: 'Engineering', position: 0 }, { id: 'grp-product', spaceId: 'space-billing', name: 'Product', position: 1 }],
				channels: [
					{ ...channel('ch-invoices', 'invoices', 'grp-eng', 0), description: 'Invoice emails, receipts and ledger migrations', maxParallel: 2 },
					{ ...channel('ch-api', 'api', 'grp-eng', 1), description: 'Public endpoints and client libraries', autonomy: 'propose' },
					channel('ch-pricing', 'pricing', 'grp-product', 2), channel('ch-launch', 'launch', null, 3), channel('ch-legacy', 'legacy-exporter', null, 4, ago(60 * 24)),
				],
				threads: { 'th-invoices': 'ch-invoices', 'th-schema': 'ch-invoices', 'th-api': 'ch-api', 'th-cleanup': 'ch-api' },
				todos: { 'todo-proration': 'ch-pricing', 'todo-tax': 'ch-invoices' },
			},
		],
	]);
	const enabledModels = new Set<string>();
	const digest: DigestView = {
		defaultModel: session.model, settings: { mode: 'lands', timeZone: 'UTC', model: null, excluded: ['ch-launch'] },
		nextAt: null, error: null, skippedAt: null,
		posts: [{
			at: Date.now() - 120_000, model: session.model, manual: false, changes: 3,
			summary: 'The ledger migration in #invoices needs a table name before the receipt emails can go out. PR #12 in #api is ready for review.',
			items: [
				{ section: 'Needs you', channel: 'invoices', channelId: 'ch-invoices', threadId: 'th-invoices', title: 'Name the invoices table', detail: 'Use the name from #12?' },
				{ section: 'Ready for review', channel: 'api', channelId: 'ch-api', threadId: 'th-api', title: 'Expose invoices over the API in PR #12', detail: 'Checks passed' },
				{ section: 'Landed', channel: 'api', channelId: 'ch-api', threadId: 'th-cleanup', title: 'Prune stale webhook retries', detail: 'Resolved' },
			],
		}],
	};
	const subscriptionEnabled = new Map<string, { enabled: boolean; countAtApiPrices: boolean }>([
		['antigravity', { enabled: true, countAtApiPrices: false }],
		['openrouter', { enabled: true, countAtApiPrices: true }],
		['custom-00000000-0000-4000-8000-000000000001', { enabled: true, countAtApiPrices: true }],
	]);
	const customModels = [
		{ id: 'deepseek-flash', name: 'DeepSeek Flash', price: { input: 0.27, output: 1.1, cacheRead: 0.07, cacheWrite: 0 } },
		{ id: 'deepseek-reasoner', name: 'DeepSeek Reasoner', price: { input: 0.55, output: 2.19, cacheRead: 0.14, cacheWrite: 0 } },
		{ id: 'deepseek-coder-lite', name: 'deepseek-coder-lite' },
	].map((model) => ({ ...model, id: `custom/00000000-0000-4000-8000-000000000001/${model.id}` }));
	enabledModels.add(customModels[0].id);
	const subscriptionsView = () => {
		const antiOpts = subscriptionEnabled.get('antigravity')!;
		const orOpts = subscriptionEnabled.get('openrouter')!;
		const available = (id: string, name: string, kind: string, gateway = id) => ({
			id, name, kind, gateway, state: 'signed-out', email: null, connectedAt: null, problem: null, expiresAt: null,
			options: { enabled: true, countAtApiPrices: kind === 'gateway' }, models: [], monthTokens: 0, modelsAt: null,
			login: null, plan: null, version: null, signIn: null, limitHitAt: null, extraUsageAt: null,
		});
		return [
			{
				id: 'antigravity',
				name: 'Antigravity',
				kind: 'runtime',
				gateway: 'antigravity',
				state: 'connected',
				email: 'dev@example.com',
				connectedAt: null,
				problem: null,
				expiresAt: null,
				options: antiOpts,
				models: antigravityModels.map((model, index) => ({
					id: model.id,
					name: model.name,
					contextLength: model.contextLength,
					vision: model.vision,
					reasoning: model.reasoning,
					defaultReasoning: model.defaultReasoning,
					tokens: index === 0 ? 116_300_000 : index === 1 ? 30_000_000 : 0,
					options: [],
					enabled: enabledModels.has(model.id),
				})),
				monthTokens: 146_300_000,
				modelsAt: new Date().toISOString(),
				login: null,
				plan: 'Pro',
				version: '1.0.0',
				signIn: null,
				limitHitAt: null,
				extraUsageAt: null,
				keyPage: null,
				keyHint: null,
				windows: [
					{ label: 'Claude & GPT (shared) · Weekly', usedPercent: 0, resetsAt: null, limited: false },
					{ label: 'Claude & GPT (shared) · 5-hour', usedPercent: 0, resetsAt: null, limited: false },
				],
				isolation: 'sidecar',
				oauthClient: null,
			},
			available('chatgpt', 'ChatGPT', 'oauth', 'openai'),
			available('claude', 'Claude', 'runtime', 'claude-code'),
			available('devin', 'Devin', 'runtime'),
			available('opencode-go', 'OpenCode Go', 'key'),
			{
				id: 'openrouter',
				name: 'OpenRouter',
				kind: 'gateway',
				gateway: 'openrouter',
				state: 'connected',
				email: null,
				connectedAt: null,
				problem: null,
				expiresAt: null,
				options: orOpts,
				models: openRouterModels.map((model) => ({
					id: model.id,
					name: model.name,
					vendor: model.vendor,
					contextLength: model.contextLength,
					vision: model.vision,
					reasoning: model.reasoning,
					defaultReasoning: model.defaultReasoning,
					tokens: 0,
					options: [],
					enabled: enabledModels.has(model.id),
					price: model.price,
				})),
				monthTokens: 0,
				modelsAt: new Date().toISOString(),
				login: null,
				plan: null,
				version: null,
				signIn: null,
				limitHitAt: null,
				extraUsageAt: null,
				keyPage: 'https://openrouter.ai/settings/keys',
				keyHint: '9999',
				windows: null,
				keySource: 'environment',
				envVar: 'OPENROUTER_API_KEY',
			},
			available('cursor', 'Cursor', 'key'),
			available('vercel', 'Vercel AI Gateway', 'gateway'),
			available('gemini', 'Gemini API', 'gateway', 'google'),
			available('fireworks', 'Fireworks Nexus', 'gateway'),
			{
				...available('custom-00000000-0000-4000-8000-000000000001', 'DeepSeek', 'gateway', 'custom'),
				state: 'connected', connectedAt: new Date(Date.now() - 86_400_000).toISOString(), modelsAt: new Date().toISOString(),
				options: subscriptionEnabled.get('custom-00000000-0000-4000-8000-000000000001')!, keyPage: null, keyHint: null, windows: null,
				custom: { preset: 'deepseek', baseUrl: 'https://api.deepseek.com', protocol: 'chat', auth: 'bearer', modelIds: customModels.map((model) => model.id.split('/').slice(2).join('/')) },
				models: customModels.map((model, index) => ({
					...model, vendor: 'DeepSeek', contextLength: 128_000, vision: false, reasoning: [], defaultReasoning: 'off',
					tokens: index === 0 ? 2_400_000 : 0, options: [], enabled: enabledModels.has(model.id),
				})),
				monthTokens: 2_400_000,
			},
		];
	};
	const enabledPickerList = () =>
		subscriptionsView()
			.filter((sub) => sub.options.enabled)
			.flatMap((sub) => sub.models.filter((model) => model.enabled).map((model) => model.id));
	const tree = paths();
	const patch = execSync('git diff HEAD~10 HEAD -- src/web/components/thread/thread.tsx src/web/components/thread/subagents.tsx src/web/components/workspace/files-tab.tsx src/web/lib', { cwd: root, encoding: 'utf8', maxBuffer: 64 << 20 });
	// Anchor scripted review threads to lines the generated patch really shows, so they render inline in the PR tab.
	const anchorFile = /diff --git a\/(\S+) b\//.exec(patch)?.[1];
	const anchorHunk = /@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(patch);
	if (anchorFile && anchorHunk && pull.discussion.length === 1) {
		const line = Number(anchorHunk[1]) + 2;
		pull.discussion = [
			...pull.discussion,
			{ id: 'line-50', kind: 'line', author: 'anaisgit', body: 'This guard drops the empty-filter case — was that deliberate? It changes what the sidebar shows after archiving.', path: anchorFile, line, at: ago(42), verdict: null, side: 'new' },
			{ id: 'line-51', kind: 'line', author: 'perf', body: 'Fixed: the filter now keeps empty results and the sidebar test covers it.', path: anchorFile, line, at: ago(30), verdict: null, side: 'new', replyTo: 'line-50' },
			{ id: 'line-52', kind: 'line', author: 'reviewbot', body: 'Nit: this rename makes the call sites harder to grep.', path: anchorFile, line: line + 4, at: ago(25), verdict: null, side: 'new', resolved: true },
			{ id: 'line-53', kind: 'line', author: 'anaisgit', body: 'This hunk was rewritten in the meantime — the original note no longer applies cleanly.', path: anchorFile, line: 99999, at: ago(20), verdict: null, side: 'new', outdated: true },
		];
		// As GitHub sends a thread after new commits: the line number of the commit it was left on, and that line's text, now further down.
		const moved = movedLine(patch);
		if (moved) {
			pull.discussion = [
				...pull.discussion,
				{ id: 'line-54', kind: 'line', author: 'reviewbot', body: `**Bug · medium**\n\nThis line moved since the review.\n\n${Array.from({ length: 30 }, (_, at) => `Detail ${at + 1} of a long finding.`).join('\n\n')}\n<!-- anton-answer -->`, path: anchorFile, line: moved.line - 7, at: ago(15), verdict: null, side: 'new', outdated: true, code: moved.code },
				// A current thread on the line number the outdated one above still carries.
				{ id: 'line-55', kind: 'line', author: 'anaisgit', body: 'Current note on this very line.', path: anchorFile, line: moved.line - 7, at: ago(10), verdict: null, side: 'new' },
			];
		}
	}
	const changed = [...patch.matchAll(/^\+\+\+ b\/(.+)$/gm)].map((match) => ({ path: match[1], status: 'M' }));
	let startedAt = 0;
	const elapsed = () => (startedAt ? Date.now() - startedAt : -1);
	const clients = new Set<ServerResponse>();
	let ticks = 0;
	setInterval(() => {
		const at = elapsed();
		if (at < 0 || at > PHASES.end + 1000) return;
		ticks++;
		const send = (change: object) => {
			for (const client of clients) client.write(`data: ${JSON.stringify(change)}\n\n`);
		};
		const inSubagents = at >= PHASES.subagents[0] && at <= PHASES.subagents[1] + 500;
		if (inSubagents && ticks % 4 === 0) send({ kind: 'task', id: SESSION_ID, what: 'subagents' });
		if ((inSubagents || at >= PHASES.answer[0]) && ticks % 3 === 0) send({ kind: 'task', id: SESSION_ID, what: 'files' });
		if (ticks % 30 === 0) send({ kind: 'task', id: SESSION_ID, what: 'state' });
	}, 100).unref();

	/** Names of the secrets added in the composer. */
	const chatSecrets = new Set<string>();
	const attachments = new Map<string, { bytes: Buffer; type: string }>();
	const readGitRef = (ref: string, filePath: string): string | null => {
		try {
			return execFileSync('git', ['show', `${ref}:${filePath}`], { cwd: root, encoding: 'utf8', maxBuffer: 8 << 20 });
		} catch {
			return null;
		}
	};
	// The Billing to-do's screenshot, as its Library holds it.
	attachments.set('plan-change.png', { bytes: readFileSync(join(root, 'src/web/public/icons/icon-192.png')), type: 'image/png' });
	const json = (res: ServerResponse, body: unknown) => {
		res.setHeader('content-type', 'application/json');
		res.end(JSON.stringify(body));
	};

	// The `?approvals` conversation's connector calls: one ran with a long result, one waits on Run.
	const longResult = JSON.stringify({ manifest: { chunks: [], format: 'JSON_ARRAY', schema: { column_count: 0, columns: [] }, total_chunk_count: 0, total_row_count: 0, truncated: false }, result: {}, statement_id: '01f1e6ee-4a84-1c09-9e8f-8412cd433acc', status: { state: 'SUCCEEDED' } }, null, 2);
	const statement = { warehouse_id: '9dd690415eb5faad', wait_timeout: '10s', on_wait_timeout: 'CONTINUE' };
	const toolApprovals: Array<Record<string, unknown> & { id: string }> = [
		{ id: 'tool_ran', connector: 'composio:databricks', tool: 'composio__databricks__sql_statement_exec_execute_statement', args: { ...statement, statement: "CREATE SCHEMA workspace.intranet_news_poc COMMENT 'Private ServiceNow news POC'" }, state: 'done', result: longResult, error: null, createdAt: new Date(Date.now() - 600_000).toISOString(), decidedAt: new Date(Date.now() - 540_000).toISOString() },
		{ id: 'tool_wait', connector: 'composio:databricks', tool: 'composio__databricks__sql_statement_exec_execute_statement', args: { ...statement, statement: 'CREATE TABLE workspace.intranet_news_poc.bronze_news_synthetic\nUSING DELTA\nCOMMENT \'Fictional examples that model portal news publication and audience rules\'' }, state: 'pending', result: null, error: null, createdAt: new Date().toISOString(), decidedAt: null },
	];

	// The `?bugs` conversation's reviewer run, and what it and the pull request's review found.
	let bugsOn = false;
	let advanced = { bgrep: false };
	// `/__fixture/bugs?working` shows the findings while the task works, as Anton fixing some of them.
	let workingNow = working;
	const reviewerRun = (at: number) => ({
		id: 'run-review',
		agent: 'reviewer',
		prompt: 'The change caches the marketplace catalog and refreshes it in the background. It is `git diff 0123456789ab` in the repository.',
		description: 'Review catalog speedup',
		toolCallId: 'task-review',
		status: 'done',
		startedAt: new Date(at - 98_000).toISOString(),
		durationMs: 98_000,
		model: 'openrouter/~anthropic/claude-sonnet-latest',
		tokens: 182_000,
		calls: 14,
		steps: [{ id: 'review-0', tool: 'bash', input: { command: 'git diff 0123456789ab' }, state: 'done', at: new Date(at - 96_000).toISOString(), durationMs: 900 }],
		writing: null,
		result: 'bug-1 Medium src/services/settings/plugins.ts:83: external skills can stay stale indefinitely. bug-2 Medium src/services/sandbox/repo-snapshot.ts:134: recovery races concurrent readers. bug-3 Low src/services/sandbox/repo-snapshot.ts:66: eviction mistakes valid snapshots for partial builds.',
	});
	const finding = (number: number, patch: Record<string, unknown>) => ({
		id: `finding-${number}`, ref: `bug-${number}`, number, source: 'pre-push', runId: 'run-review', prUrl: null, kind: 'bug', exploit: null, evidence: 'traced', repro: null, second: null,
		status: 'open', resolvedBy: null, note: null, commentId: null, postedAt: null, claimedAt: null, url: null, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), ...patch,
	});
	const findings: Array<Record<string, unknown> & { number: number }> = [
		finding(1, { severity: 'medium', claimedAt: new Date().toISOString(), title: 'External skills can stay stale indefinitely', path: 'src/services/settings/plugins.ts', line: 83, body: 'The unchanged-marketplace fast path keeps expanded children pinned to the external commit seen during the first browse. If that source follows a branch, `current=true` still installs the old commit after the TTL and even after a restart. Cache the marketplace manifest separately from bundle expansions, and revalidate movable bundle refs when they expire.' }),
		finding(2, { severity: 'medium', title: 'Recovery races concurrent readers', path: 'src/services/sandbox/repo-snapshot.ts', line: 134, body: 'The missing-file handler clears `loaded` before deleting the directory, so another request can reload the old index while deletion is underway. Serialize removal and rebuild per key, and invalidate only the generation that failed.', status: 'fixed', resolvedBy: 'agent', note: 'Removal and rebuild now hold a per-key lock; added a concurrent reader test.' }),
		finding(3, { severity: 'low', title: 'Eviction mistakes valid snapshots for partial builds', path: 'src/services/sandbox/repo-snapshot.ts', line: 66, body: 'A repo named `tools.partial-kit` matches the substring check. Match the generated partial-directory suffix instead.' }),
		finding(4, { severity: 'high', kind: 'security', title: 'Catalog URL reaches internal hosts', source: 'pr', runId: null, path: 'src/services/settings/plugins.ts', line: 129, body: 'A marketplace URL is fetched as given, so a link to `http://169.254.169.254/` reads cloud metadata from the server. Resolve the host and refuse private ranges before fetching.', exploit: 'Anyone who can add a marketplace link can read the server\'s cloud credentials.', commentId: 'line-41', url: 'https://github.com/acme/web/pull/12#discussion_r41', evidence: 'reproduced', repro: "curl -s 'localhost:3000/api/settings/plugins/catalog?url=http://169.254.169.254/latest/meta-data/'\n{\"ok\":true,\"entries\":[\"ami-id\",\"iam/\",…]}", second: { verdict: 'agree', note: 'fetchCatalog passes the URL straight to fetch on line 129 with no host check.', model: 'openrouter/anthropic/claude-sonnet-5.5' } }),
		finding(6, { severity: 'low', kind: 'check', title: 'Catalog cache key ignores the branch', source: 'pr', runId: null, path: 'src/services/settings/plugins.ts', line: 71, body: 'The cache key is the URL alone. If two projects follow different branches of one marketplace they may share an entry; I could not confirm whether branch is part of the URL here.', evidence: null }),
		finding(5, { severity: 'medium', title: 'Refresh announces before it saves', source: 'pr', runId: null, path: 'src/services/settings/plugins.ts', line: 92, body: 'Pages refetch on the announcement and read the old catalog. Announce after the write.', status: 'invalid', resolvedBy: 'agent', note: 'The write happens first; the announcement is after `setSetting` on line 95.', url: 'https://github.com/acme/web/pull/12/files' }),
	];

	const mcpServers: Array<{
		name: string;
		url: string;
		tools: string[];
		hasAuth: boolean;
		headerNames: string[];
		signIn: { state: 'none'; since: null; problem: null; clientId: null; pastedClient: false };
		codeMode?: boolean;
		enabled: boolean;
		addedAt: string;
	}> = [];
	const handle = (req: IncomingMessage, res: ServerResponse, next: () => void) => {
		const url = new URL(req.url ?? '/', 'http://local');
		let path = url.pathname;
		if (path.startsWith('/__setup/') || path === '/api/connections' || path.startsWith('/api/setup')) {
			void mockSetup(req, res, path, json).then((handled) => (handled ? undefined : next()));
			return;
		}
		// The `?bugs` conversation turns its findings on as the page opens (the app drops the query from the address).
		if (path === '/__fixture/bugs') {
			bugsOn = true;
			if (url.searchParams.has('working')) workingNow = true;
			for (const client of clients) for (const what of ['findings', 'subagents', 'state', 'todos']) client.write(`data: ${JSON.stringify({ kind: 'task', id: SESSION_ID, what })}\n\n`);
			return json(res, { ok: true });
		}
		if (path === '/__perf/start') {
			startedAt = Date.now();
			return json(res, { ok: true });
		}
		if (!path.startsWith('/api/')) return next();
		if (path === '/api/events') {
			res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
			res.write(': hello\n\n');
			clients.add(res);
			req.on('close', () => clients.delete(res));
			return;
		}
		// Attached files land after a beat, and a stored picture loads after one, as over a real network.
		const stored = path.match(/^\/api\/fixture\/attachments\/([^/]+)$/)?.[1];
		const attaching = /^\/api\/(spaces|sessions)\/[^/]+\/attachments$/.test(path) && req.method === 'POST';
		if ((stored && req.method === 'POST') || attaching) {
			const chunks: Buffer[] = [];
			req.on('data', (chunk: Buffer) => chunks.push(chunk));
			req.on('end', () => {
				const name = stored ? decodeURIComponent(stored) : (url.searchParams.get('name') ?? 'file');
				const bytes = Buffer.concat(chunks);
				attachments.set(name, { bytes, type: String(req.headers['content-type'] ?? 'application/octet-stream') });
				const kind = /\.(png|jpe?g|gif|webp)$/i.test(name) ? `${name.split('.').pop()!.toUpperCase()} image` : 'File';
				setTimeout(() => json(res, { name, path: name, size: bytes.length, kind, text: null, cut: null }), stored ? 0 : 1200);
			});
			return;
		}
		const libraryFile = /^\/api\/spaces\/[^/]+\/file$/.test(path) && req.method === 'GET' ? attachments.get(url.searchParams.get('path') ?? '') : undefined;
		if (libraryFile) {
			res.writeHead(200, { 'content-type': libraryFile.type });
			return void res.end(libraryFile.bytes);
		}
		if (stored) {
			const file = attachments.get(decodeURIComponent(stored));
			setTimeout(() => {
				if (!file) return void res.writeHead(404).end();
				res.setHeader('content-type', file.type);
				res.end(file.bytes);
			}, 700);
			return;
		}
		// A delete takes a few seconds, as stopping a sandbox and keeping its files does; the thread is gone after.
		const deleting = req.method === 'DELETE' ? /^\/api\/sessions\/([^/]+)$/.exec(path)?.[1] : undefined;
		if (deleting) {
			setTimeout(() => {
				const at = spaceThreads.findIndex((item) => item.id === deleting);
				if (at >= 0) spaceThreads.splice(at, 1);
				json(res, { kept: [] });
			}, 3000);
			return;
		}
		const task = `/api/sessions/${SESSION_ID}`;
		// The Reviews page's pull request #12 is this thread's; its bugs show there whatever the conversation does.
		if (path === '/api/sessions/th-api/findings') return json(res, { findings: findings.map((item) => ({ ...item, prUrl: item.source === 'pr' ? pull.url : null })) });
		// Any other task (an incognito chat's, one the UI fixture opens) is answered as the scripted one.
		if (path === '/api/sessions/th-proration') return json(res, planThread);
		if (path === '/api/agents/coder/th-invoices' && url.searchParams.get('view') === 'history') return json(res, askHistory);
		const answered = path.match(/^\/api\/notifications\/([^/]+)\/answer$/);
		if (answered && req.method === 'POST') {
			const item = notifications.find((row) => row.id === answered[1]);
			if (item) item.read = true;
			return json(res, notificationsView());
		}
		const other = path.match(/^\/api\/sessions\/([^/]+)(\/.*)?$/);
		if (other && other[1] !== SESSION_ID && !other[2]) return json(res, spaceThreads.find((item) => item.id === other[1]) ?? { ...session, working, id: other[1] });
		if (other && other[1] !== SESSION_ID) path = `${task}${other[2]}`;
		if (path === '/api/health') return json(res, { ok: true, openRouter: true, providers: { sandbox: 'local', store: 'disk', git: 'github' } });
		if (path === '/api/runners') return json(res, { sandbox: 'modal', host: true });
		if (path === '/api/sessions' && req.method === 'GET') return json(res, { sessions: [{ ...session, working: workingNow }, ...spaceThreads, ...others] });
		if (path === task) return json(res, { ...session, working: workingNow });
		if (path === `${task}/files`) return json(res, { source: 'live', at: null, paths: tree, changes: changed });
		if (path === `${task}/file`) {
			const file = url.searchParams.get('path') ?? '';
			try {
				res.end(readFileSync(join(root, file)));
			} catch {
				res.statusCode = 404;
				res.end('{"error":"missing"}');
			}
			return;
		}
		if (path === `${task}/changes`) return json(res, { source: 'live', at: null, branch: 'anton/perf', baseBranch: 'main', patch, log: [{ sha: 'abcdef1234567', subject: 'Work in progress', at: session.createdAt }] });
		if (path === `${task}/changes/summary`) return json(res, { source: 'live', at: null, branch: 'anton/perf', baseBranch: 'main', scope: 'unpushed', pushedSha: null, files: changed.map((file) => ({ ...file, added: 1, removed: 0 })) });
		if (path === `${task}/diff-files` || path === `${task}/pulls/12/diff-files`) {
			const filePath = url.searchParams.get('path') ?? '';
			const prevPath = url.searchParams.get('prevPath') || filePath;
			return json(res, { oldText: readGitRef('HEAD~10', prevPath), newText: readGitRef('HEAD', filePath) });
		}
		if (path === `${task}/subagents`) {
			const all = [...runsAt(elapsed(), startedAt), ...(bugsOn ? [reviewerRun(Date.now())] : [])];
			if (url.searchParams.get('view') === 'summary') {
				return json(res, {
					runs: all.map((run) => {
						const last = run.steps[run.steps.length - 1];
						const prompt = run.toolCallId && run.prompt.length > 200 ? `${run.prompt.slice(0, 200)}…` : run.prompt;
						const result = run.result && run.result.length > 600 ? `${run.result.slice(0, 600)}…` : run.result;
						return {
							...run,
							prompt,
							result,
							stepCount: run.steps.length,
							steps: last ? [{ id: last.id, tool: last.tool, input: last.input, state: last.state, at: last.at, durationMs: last.durationMs }] : [],
						};
					}),
				});
			}
			return json(res, { runs: all });
		}
		if (path === `${task}/scripts`) return json(res, { scripts: {} });
		if (path === `${task}/findings`) return json(res, { findings: bugsOn ? findings : [] });
		if (path === `${task}/todos`)
			return json(res, {
				list: bugsOn
					? {
							updatedAt: new Date().toISOString(),
							todos: [
								{ content: 'Cache the marketplace catalog', status: 'completed', evidence: 'Catalog reads from the saved copy; 12 tests pass.' },
								{ content: 'Refresh it in the background', status: 'completed' },
								{ content: 'Fix what the reviewer confirmed', status: 'in_progress' },
								{ content: 'Push and open the pull request', status: 'pending' },
							],
						}
					: null,
			});
		if (path === `${task}/outputs`) return json(res, { source: 'live', at: null, outputs: [...viewerArtifacts].map(([path, file]) => ({ path, size: file.body.length, mtimeMs: 1 })) });
		if (path === `${task}/output`) {
			const file = viewerArtifacts.get(url.searchParams.get('path') ?? '');
			if (file) {
				if (Buffer.isBuffer(file.body)) {
					const response = videoResponse(file.body, file.type, req.headers.range);
					res.statusCode = response.status;
					response.headers.forEach((value, name) => res.setHeader(name, value));
					void response.arrayBuffer().then((body) => res.end(Buffer.from(body)));
					return;
				}
				res.setHeader('content-type', file.type);
				return res.end(file.body);
			}
		}
		if (path === `${task}/render-frame`) {
			res.setHeader('content-type', 'text/html; charset=utf-8');
			return res.end(pageFixtureHtml);
		}
		if (path.startsWith(`${task}/secrets`)) {
			const removed = req.method === 'DELETE' ? decodeURIComponent(path.slice(`${task}/secrets/`.length)) : null;
			if (removed) chatSecrets.delete(removed);
			const names = () => json(res, { names: [...chatSecrets].sort() });
			if (req.method !== 'PUT') return names();
			const chunks: Buffer[] = [];
			req.on('data', (chunk: Buffer) => chunks.push(chunk));
			req.on('end', () => {
				for (const name of Object.keys((JSON.parse(Buffer.concat(chunks).toString()) as { secrets: object }).secrets)) chatSecrets.add(name);
				names();
			});
			return;
		}
		if (path === `${task}/previews`) return json(res, { live: true, previews: [] });
		if (path === `${task}/checkpoints`) return json(res, { checkpoints: [] });
		if (path === `${task}/pull-request`) return json(res, null);
		if (path === `${task}/context`) return json(res, { model: session.model, window: 200_000, used: 64_000, autocompactAt: 180_000, parts: [{ key: 'messages', tokens: 50_000 }, { key: 'tools', tokens: 14_000 }], at: null });
		if (path === `${task}/browser`) return json(res, { available: false, browser: null });
		if (path === `${task}/skills`) return json(res, { skills: [] });
		if (path === `${task}/skill-usage`) {
			const usage = (skill: string, fields: Record<string, unknown>) => ({ skill, named: false, activated: true, trigger: 'agent_chose', activations: 1, resourceReads: 0, scriptRuns: 0, failedScripts: 0, files: 0, linesAdded: 0, problems: 0, mergedShare: null, ...fields });
			return json(res, { skills: [usage('tdd', { named: true, trigger: 'user_named', files: 3, linesAdded: 120, resourceReads: 2 }), usage('frontend-design', { files: 1, linesAdded: 40 })] });
		}
		if (path === '/api/budget') return json(res, { limits: { dailyUsd: 20, taskUsd: null }, today: 1.2, task: 0.4, blocked: null });
		if (path === '/api/usage') return json(res, { since: session.createdAt, today: 1.2, month: 20, byRepo: [], byModel: [], daily: [], plans: [] });
		if (path === '/api/models') return json(res, { models, default: activeSettings().model, pinned: [], enabled: enabledPickerList() });
		if (path === '/api/subscriptions') return json(res, { subscriptions: subscriptionsView() });
		if (path === '/api/subscriptions/directory') return json(res, { providers: [
			{ id: 'deepseek', name: 'DeepSeek', compatible: true, baseUrl: 'https://api.deepseek.com', models: [{ id: 'deepseek-flash', name: 'DeepSeek Flash' }] },
			{ id: 'moonshotai', name: 'Moonshot AI', compatible: true, baseUrl: 'https://api.moonshot.ai/v1', models: [{ id: 'kimi-k3', name: 'Kimi K3' }] },
			{ id: 'anthropic', name: 'Anthropic', compatible: false, models: [] },
		] });
		const readJsonObject = (onReady: (body: Record<string, unknown>) => void) => {
			const chunks: Buffer[] = [];
			req.on('data', (chunk: Buffer) => chunks.push(chunk));
			req.on('end', () => {
				let parsed: unknown;
				try {
					parsed = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
				} catch {
					parsed = null;
				}
				if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
					res.statusCode = 400;
					return json(res, { error: 'Expected a JSON object' });
				}
				onReady(parsed as Record<string, unknown>);
			});
		};
		if (path === '/api/sessions' && req.method === 'POST') {
			return readJsonObject(({ id, title, model, projectId, titleFrom }) => json(res, {
				...session, id, title, model: model ?? session.model, working, lastInput: titleFrom ?? '',
				projectId: projectId ?? null, repo: projectId ? session.repo : '', workspace: Boolean(projectId),
			}));
		}
		if (path === `${task}/findings/claim` && req.method === 'POST') {
			readJsonObject((body) => {
				const numbers = Array.isArray(body.numbers) ? body.numbers : [];
				for (const item of findings) if (numbers.includes(item.number)) Object.assign(item, { status: 'open', resolvedBy: null, claimedAt: new Date().toISOString() });
				json(res, { findings });
			});
			return;
		}
		const settling = path.match(new RegExp(`^${task}/findings/(\\d+)(/post)?$`));
		if (settling) {
			const found = findings.find((item) => item.number === Number(settling[1]));
			if (settling[2] && found) Object.assign(found, { postedAt: new Date().toISOString(), url: 'https://github.com/acme/web/pull/12/files' });
			if (settling[2]) return json(res, { findings });
			readJsonObject((body) => {
				if (found) Object.assign(found, { status: body.status, resolvedBy: body.status === 'open' ? null : 'user', claimedAt: null });
				json(res, { findings });
			});
			return;
		}
		const subModelMatch = path.match(/^\/api\/subscriptions\/([^/]+)\/models$/);
		if (subModelMatch && req.method === 'PUT') {
			const subId = decodeURIComponent(subModelMatch[1]);
			readJsonObject((body) => {
				const model = typeof body.model === 'string' ? body.model : '';
				if (model) {
					if (body.enabled) enabledModels.add(model);
					else enabledModels.delete(model);
				}
				const found = subscriptionsView().find((item) => item.id === subId);
				if (!found) {
					res.statusCode = 404;
					return json(res, { error: 'Not found' });
				}
				json(res, found);
			});
			return;
		}
		const subOptsMatch = path.match(/^\/api\/subscriptions\/([^/]+)$/);
		if (subOptsMatch && req.method === 'PUT') {
			const subId = decodeURIComponent(subOptsMatch[1]);
			readJsonObject((body) => {
				const current = subscriptionEnabled.get(subId);
				if (current) {
					subscriptionEnabled.set(subId, {
						enabled: typeof body.enabled === 'boolean' ? body.enabled : current.enabled,
						countAtApiPrices: typeof body.countAtApiPrices === 'boolean' ? body.countAtApiPrices : current.countAtApiPrices,
					});
				}
				const found = subscriptionsView().find((item) => item.id === subId);
				if (!found) {
					res.statusCode = 404;
					return json(res, { error: 'Not found' });
				}
				json(res, found);
			});
			return;
		}
		if (path === '/api/settings/commands') return json(res, { commands: [] });
		if (path === '/api/settings/background-models') return json(res, { defaults: { webDigest: null, vision: null, compaction: null } });
		if (path === '/api/settings/general') return json(res, { ...activeSettings(), titleModelDefault: session.model });
		if (path === '/api/settings/general/profiles') {
			if (req.method !== 'PUT') return json(res, general);
			return readJsonObject((body) => {
				const change = body.change as { action: string; id: string; name: string; settings: typeof defaults };
				const profile = general.profiles.find((p) => p.id === change.id);
				general.revision++;
				if (change.action === 'create') general.profiles.push({ id: String(general.revision), name: change.name, settings: change.settings });
				if (profile && change.action === 'save') profile.settings = change.settings;
				if (profile && change.action === 'rename') profile.name = change.name;
				if (profile && change.action === 'activate') general.activeId = profile.id;
				if (profile && change.action === 'delete') general.profiles = general.profiles.filter((p) => p !== profile);
				json(res, general);
			});
		}
		if (path === '/api/profile') return json(res, { name: 'Perf' });
		if (path === '/api/spaces') return json(res, { spaces });
		if (path === '/api/spaces/space-billing/digest') {
			if (req.method === 'PUT') {
				const chunks: Buffer[] = [];
				req.on('data', (chunk: Buffer) => chunks.push(chunk));
				req.on('end', () => {
					digest.settings = JSON.parse(Buffer.concat(chunks).toString());
					json(res, digest);
				});
				return;
			}
			if (req.method === 'POST') digest.skippedAt = Date.now();
			return json(res, digest);
		}
		if (/^\/api\/spaces\/[^/]+\/usage$/.test(path)) return json(res, { today: 0, month: 0, byThread: [], byModel: [], daily: [] });
		if (/^\/api\/spaces\/[^/]+\/skills$/.test(path)) {
			return json(res, {
				skills: [
					{ name: 'house-style', description: 'How this repository writes code.', from: 'acme/billing-api', tokens: 1_240 },
					...skills.view().plugins.flatMap((plugin) => plugin.skills.map((skill) => ({ name: skill.name, description: skill.description, from: 'Installed', tokens: 420 }))),
				],
			});
		}
		const channelsRoute = path.match(/^\/api\/spaces\/([^/]+)\/(channels|channel-groups)(?:\/([^/]+))?$/);
		if (channelsRoute) {
			const [, spaceId, resource, rest] = channelsRoute;
			const view = spaceChannels.get(spaceId) ?? { groups: [], channels: [], threads: {}, todos: {} };
			spaceChannels.set(spaceId, view);
			if (req.method === 'GET' && !rest) return json(res, view);
			if (req.method === 'DELETE' && rest) {
				if (resource === 'channel-groups') {
					view.groups = view.groups.filter((item) => item.id !== rest);
					for (const item of view.channels) if (item.groupId === rest) item.groupId = null;
					return json(res, view);
				}
				view.channels = view.channels.filter((item) => item.id !== rest);
				for (const homes of [view.threads, view.todos]) for (const [id, home] of Object.entries(homes)) if (home === rest) delete homes[id];
				return json(res, view);
			}
			const chunks: Buffer[] = [];
			req.on('data', (chunk: Buffer) => chunks.push(chunk));
			req.on('end', () => {
				const input = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as Record<string, unknown>;
				if (resource === 'channel-groups') {
					if (req.method === 'POST' && !rest) {
						view.groups.push({ id: `grp-${randomUUID()}`, spaceId, name: String(input.name).trim(), position: view.groups.length });
					} else if (req.method === 'PATCH') {
						const group = view.groups.find((item) => item.id === rest);
						if (group && typeof input.name === 'string') group.name = input.name.trim();
					}
					return json(res, view);
				}
				if (rest === 'assign') {
					for (const [list, homes] of [[input.threads, view.threads], [input.todos, view.todos]] as const) {
						for (const id of (list as string[]) ?? []) {
							if (input.channelId) homes[id] = String(input.channelId);
							else delete homes[id];
						}
					}
					return json(res, view);
				}
				if (req.method === 'POST' && !rest) {
					const created = { ...channel(`ch-${randomUUID()}`, String(input.name).replace(/^#+/, '').trim(), (input.groupId as string | null) ?? null, view.channels.length), spaceId };
					view.channels.push(created);
					return json(res, { channel: created, view });
				}
				const found = view.channels.find((item) => item.id === rest);
				if (req.method === 'PATCH' && found) {
					if (typeof input.name === 'string') found.name = input.name.replace(/^#+/, '').trim();
					if (typeof input.archived === 'boolean') found.archivedAt = input.archived ? new Date().toISOString() : null;
					if (typeof input.description === 'string') found.description = input.description;
					if (input.groupId !== undefined) found.groupId = (input.groupId as string | null) ?? null;
					for (const key of Object.keys(PROJECT_DEFAULTS) as Array<keyof typeof PROJECT_DEFAULTS>) if (input[key] !== undefined) Object.assign(found, { [key]: input[key] });
					return json(res, view);
				}
				res.statusCode = 404;
				json(res, { error: 'Not found' });
			});
			return;
		}
		const todosRoute = path.match(/^\/api\/spaces\/([^/]+)\/todos(?:\/([^/]+))?$/);
		if (todosRoute) {
			const [, spaceId, todoId] = todosRoute;
			if (req.method === 'GET' && !todoId) return json(res, { todos: spaceTodos.get(spaceId) ?? [] });
			if ((req.method === 'POST' && !todoId) || (req.method === 'PATCH' && todoId)) {
				const chunks: Buffer[] = [];
				let size = 0;
				req.on('data', (chunk: Buffer) => {
					if (res.writableEnded) return;
					size += chunk.length;
					if (size > MAX_TODO_BODY_BYTES) {
						chunks.length = 0;
						res.statusCode = 413;
						return json(res, { error: 'To-do request body is too large' });
					}
					chunks.push(chunk);
				});
				req.on('end', () => {
					if (res.writableEnded) return;
					let input: unknown;
					try {
						input = JSON.parse(Buffer.concat(chunks, size).toString('utf8'));
					} catch {
						input = null;
					}
					const change = input && typeof input === 'object' && !Array.isArray(input) ? v.safeParse(todoId ? EDIT_TODO : CREATE_TODO, input, { abortEarly: true }) : null;
					if (!change?.success) {
						res.statusCode = 400;
						return json(res, { error: 'Expected a JSON object with valid to-do fields' });
					}
					const updatedAt = new Date().toISOString();
					const todos = spaceTodos.get(spaceId) ?? [];
					const index = todoId ? todos.findIndex((item) => item.id === todoId) : todos.length;
					if (index < 0) return void res.writeHead(404).end();
					const item = todos[index] ?? todo(`todo_${randomUUID()}`, '', '', { spaceId, createdAt: updatedAt });
					const { channelId, ...fields } = change.output as typeof change.output & { channelId?: string | null };
					const saved = { ...item, ...fields, updatedAt };
					todos[index] = saved;
					const homes = spaceChannels.get(spaceId);
					if (channelId && homes) homes.todos[saved.id] = channelId;
					else if (channelId === null && homes) delete homes.todos[saved.id];
					spaceTodos.set(spaceId, todos);
					json(res, saved);
				});
				return;
			}
		}
		const spaceId = path.match(/^\/api\/spaces\/([^/]+)$/)?.[1];
		if (spaceId) {
			const found = spaces.find((item) => item.id === spaceId);
			if (found && req.method === 'PATCH') return readJsonObject((body) => json(res, Object.assign(found, body)));
			if (found) return json(res, found);
			res.statusCode = 404;
			return json(res, { error: 'No such project' });
		}
		if (path === '/api/compute') return json(res, { provider: 'local', app: null, running: [], others: 0 });
		if (path === '/api/projects') return json(res, { projects });
		if (path === '/api/reviews/rules') {
			const rule = { own: true, others: false, othersSince: null, authors: [], paths: [], labels: [], skipLabels: [], drafts: false, maxReviews: 3, effort: null, spendCap: null, gate: false, gateAt: 'high', shadowApprove: true };
			return json(res, {
				rules: { default: rule, repos: { 'acme/billing-api': { ...rule, others: true, othersSince: ago(60 * 24 * 9), paths: ['src/**', '*.sql'], skipLabels: ['no-review'], effort: 'high', spendCap: 2, gate: true } } },
				repos: ['acme/billing-api', 'acme/web', 'acme/mobile'],
				gate: true,
			});
		}
		if (path === '/api/reviews/insights') {
			const row = (key: string, reviews: number, findings: number, fixed: number, invalid: number, cost: number, mergeHours: number | null) => ({
				key, reviews, cost, findings, fixed, invalid, open: findings - fixed - invalid, precision: fixed + invalid ? Math.round((fixed / (fixed + invalid)) * 1000) / 1000 : null,
				costPerReview: reviews ? cost / reviews : null, costPerFixed: fixed ? cost / fixed : null, pulls: Math.ceil(reviews / 2), merged: Math.floor(reviews / 3), mergeHours,
			});
			return json(res, {
				days: 30,
				since: ago(60 * 24 * 30),
				total: row('All', 41, 63, 38, 9, 14.62, 19.4),
				byRepo: [row('acme/billing-api', 24, 41, 26, 5, 9.1, 22.5), row('acme/web', 13, 17, 9, 3, 4.12, 11.2), row('acme/mobile', 4, 5, 3, 1, 1.4, 60)],
				byReviewer: [row('openrouter/anthropic/claude-sonnet-5.5', 29, 47, 30, 6, 11.3, 18), row('openrouter/openai/gpt-5.5-codex', 12, 16, 8, 3, 3.32, 23)],
				shadow: { verdicts: 18, wouldApprove: 11, mergedAsIs: 8, changedAfter: 3, heldBack: 2 },
				...insightSeries(),
			});
		}
		if (path === '/api/insights/skills') {
			const row = (skill: string, source: string, credit: number, mergedShaped: number, tasksUsing: number, tasksOffered: number, named: number, fields: Record<string, unknown> = {}) => ({
				skill, source, versions: 1, tasksOffered, tasksUsing, tasksPutToWork: Math.max(0, tasksUsing - 1), activations: tasksUsing + 2, named, subagent: 1,
				requests: { hits: named, of: named }, repos: 2, repoNames: source === 'repo' ? ['acme/billing-api'] : ['acme/billing-api', 'acme/web'], mergedPrs: mergedShaped, weeksActive: 3, weeks: 4, coUsed: [], credit, mergedShaped, closedShaped: 0, linesMerged: Math.round(credit * 180),
				byFile: false, mergeRate: { hits: mergedShaped, of: tasksUsing }, lift: { used: { hits: mergedShaped, of: tasksUsing }, unused: { hits: 3, of: 9 }, value: null },
				severeFindings: 0, scriptRuns: 0, failedScripts: 0, problems: 0,
				spend: credit * 2.4 + 0.3, costPerCredit: credit ? 2.4 + 0.3 / credit : null, windowMinutes: 9, loadTokens: 1800, idleListingTokens: 0, ...fields,
			});
			return json(res, {
				days: 30,
				totals: { tasks: 46, tasksWithSkills: 29, mergedPrs: 21, mergedWithSkills: 14, credit: 7.3, spend: 19.02, idleListingTokens: 412_000 },
				skills: [
					row('tdd', 'repo', 3.4, 9, 14, 30, 6, { lift: { used: { hits: 11, of: 14 }, unused: { hits: 6, of: 12 }, value: 0.29 }, severeFindings: 1, coUsed: ['frontend-design'] }),
					row('frontend-design', 'installed', 2.1, 6, 11, 30, 2, { problems: 2 }),
					row('db-migrations', 'repo', 1.2, 3, 4, 12, 0),
					row('pdf', 'installed', 0.6, 1, 3, 30, 3, { scriptRuns: 4, failedScripts: 1 }),
					row('changelog', 'installed', 0, 0, 2, 30, 0),
				],
				dormant: [{ skill: 'xlsx', source: 'installed', tasksOffered: 30, listingTokens: 52, idleListingTokens: 238_000 }, { skill: 'brand-voice', source: 'repo', tasksOffered: 18, listingTokens: 38, idleListingTokens: 104_000 }],
			});
		}
		if (path.startsWith('/api/insights/skills/') && path.endsWith('/evals')) {
			const skill = decodeURIComponent(path.slice('/api/insights/skills/'.length, -'/evals'.length));
			const side = (patch: string, cost: number, isWith: boolean | null) => ({ patch, cost, isWith });
			return json(res, {
				skill, judge: 'claude-sonnet-5-5', candidates: 7, pairCost: 0.84,
				golden: [{ id: 'case_1', projectId: 'p-billing', prompt: 'Make the invoice clock test stop flaking', expectation: 'Fake timers, no sleeps', createdAt: ago(60 * 24 * 9) }],
				evals: [{
					id: 'eval_1', status: 'running', createdAt: ago(90), finishedAt: null, draftFix: null,
					summary: { judged: 3, withWins: 2, withoutWins: 0, ties: 1, activated: 4, finished: 4, costWith: 3.1, costWithout: 2.4, weak: false },
					runs: [
						{ id: 'run_1', position: 0, caseKind: 'golden', grader: 'model', status: 'done', prompt: 'Make the invoice clock test stop flaking', verdict: 'with', reason: 'A replaces the sleep with fake timers and covers the retry; B only raises the timeout.', error: null, a: side('@@ tests/invoice.test.ts\n-await sleep(500)\n+vi.useFakeTimers()\n+vi.advanceTimersByTime(500)', 0.71, true), b: side('@@ tests/invoice.test.ts\n-}, 2000)\n+}, 8000)', 0.52, false), withActivated: true },
						{ id: 'run_2', position: 1, caseKind: 'real', grader: 'model', status: 'done', prompt: 'Retry failed invoice webhooks with backoff', verdict: 'with', reason: 'Both retry; only A tests the backoff.', error: null, a: side('+retry(send, { backoff })', 0.88, false), b: side('+retry(send, { backoff })\n+it(\'backs off\')', 0.97, true), withActivated: true },
						{ id: 'run_3', position: 2, caseKind: 'real', grader: 'model', status: 'done', prompt: 'Cover the plan picker with tests', verdict: 'tie', reason: 'Same tests, different names.', error: null, a: side('+it(\'picks a plan\')', 0.6, true), b: side('+it(\'chooses the plan\')', 0.55, false), withActivated: true },
						{ id: 'run_4', position: 3, caseKind: 'real', grader: 'you', status: 'waiting_you', prompt: 'Stop double-charging when the card retries', verdict: null, reason: null, error: null, a: side('@@ src/billing/charge.ts\n+if (await seen(key)) return\n+await remember(key)', 0.81, null), b: side('@@ src/billing/charge.ts\n+const key = idempotencyKey(card)\n+if (await seen(key)) return\n+it(\'charges once\')', 0.93, null), withActivated: true },
						{ id: 'run_5', position: 4, caseKind: 'real', grader: 'model', status: 'running', prompt: 'Paginate the invoices export', verdict: null, reason: null, error: null, a: side('', 0, null), b: side('', 0, null), withActivated: null },
						{ id: 'run_6', position: 5, caseKind: 'real', grader: 'model', status: 'queued', prompt: 'Show refunds on the receipt', verdict: null, reason: null, error: null, a: side('', 0, null), b: side('', 0, null), withActivated: null },
					],
				}],
			});
		}
		if (path.startsWith('/api/insights/skills/')) {
			const skill = decodeURIComponent(path.slice('/api/insights/skills/'.length));
			return json(res, {
				skill, days: 30,
				row: {
					skill, source: 'repo', versions: 2, tasksOffered: 30, tasksUsing: 14, tasksPutToWork: 12, activations: 16, named: 6, subagent: 1,
					requests: { hits: 5, of: 6 }, repos: 2, repoNames: ['acme/billing-api', 'acme/web'], mergedPrs: 9, weeksActive: 3, weeks: 4, coUsed: ['frontend-design'], credit: 3.4, mergedShaped: 9, closedShaped: 0, linesMerged: 612,
					byFile: false, mergeRate: { hits: 11, of: 14 }, lift: { used: { hits: 11, of: 14 }, unused: { hits: 6, of: 12 }, value: 0.29 }, severeFindings: 1,
					scriptRuns: 4, failedScripts: 1, problems: 1, spend: 8.46, costPerCredit: 2.49, windowMinutes: 9, loadTokens: 1800, idleListingTokens: 0,
				},
				funnel: { offered: 30, requested: 6, invoked: 14, used: 12, shaped: 9 },
				weekly: [],
				versions: [{ version: 'a1b2c3d4e5f60718', firstSeen: ago(60 * 24 * 6), tasks: 6, activations: 8, mergedPrs: 5 }, { version: '0f1e2d3c4b5a6978', firstSeen: ago(60 * 24 * 25), tasks: 8, activations: 9, mergedPrs: 4 }],
				pulls: [
					{ url: 'https://github.com/acme/billing-api/pull/412', title: 'Retry failed invoice webhooks with backoff', repo: 'acme/billing-api', outcome: 'merged', decidedAt: ago(60 * 24 * 2) },
					{ url: 'https://github.com/acme/web/pull/88', title: 'Cover the plan picker with tests', repo: 'acme/web', outcome: 'merged', decidedAt: ago(60 * 24 * 5) },
				],
				problems: [{ text: 'The test runner needs a database that the sandbox does not have', at: ago(60 * 24 * 3), sessionId: 'perf-task' }],
			});
		}
		if (path === '/api/reviews') return json(res, reviewQueue);
		if (path.startsWith('/api/reviews/pull')) {
			const link = url.searchParams.get('url') ?? pull.url;
			const listed = reviewQueue.reviews.find((item) => item.url === link);
			if (path === '/api/reviews/pull') return json(res, { ...pull, url: link, number: listed?.number ?? pull.number, repo: listed?.repo ?? pull.repo, title: listed?.title ?? pull.title, author: listed?.author ?? pull.author, discussion: link === pull.url ? pull.discussion : [] });
			if (path === '/api/reviews/pull/diff') return json(res, { patch });
			if (path === '/api/reviews/pull/diff-files') {
				const filePath = url.searchParams.get('path') ?? '';
				return json(res, { oldText: readGitRef('HEAD~10', url.searchParams.get('prevPath') || filePath), newText: readGitRef('HEAD', filePath) });
			}
			if (path === '/api/reviews/pull/review') return json(res, pull);
			if (path === '/api/reviews/pull/brief') {
				// Chapters by folder, as a model might group them: the thread first, then the workspace, then the shared lib.
				const groups = new Map<string, string[]>();
				for (const file of splitPatch(patch)) {
					const folder = isTestPath(file.path) ? 'tests' : file.path.split('/').slice(0, -1).join('/');
					groups.set(folder, [...(groups.get(folder) ?? []), ...file.hunks.map((_, index) => hunkId(file.path, index))]);
				}
				const titles: Record<string, string> = {
					'src/web/components/thread': 'The thread keeps its place while subagents stream',
					'src/web/components/workspace': 'The Files tab follows the thread',
					'src/web/lib': 'Shared helpers the two lean on',
				};
				const brief = {
					url: link,
					head: pull.headSha,
					model: 'openrouter/anthropic/claude-haiku-5.5',
					cost: 0.0142,
					createdAt: ago(3),
					summary: 'Keeps the conversation pinned to where you are reading while subagents stream into it, and has the Files tab follow the file the thread last touched. The scroll anchor moves from the thread into a shared hook so both panes use it.',
					risk: 'medium',
					riskWhy: 'Scroll anchoring runs on every streamed token, so a mistake shows as jitter in every task.',
					claims: [
						{ claim: 'The thread no longer jumps when a subagent posts', verdict: 'done', note: 'useStickToBottom now holds the anchor while a subagent row grows (thread.tsx).' },
						{ claim: 'Files follows the thread', verdict: 'partly', note: 'It follows edits, but not files the agent only read.' },
						{ claim: 'No change for chats', verdict: 'unclear', note: 'Chats share the hook; the diff cannot show whether they pass the new option.' },
					],
					untested: [
						{ path: 'src/web/components/workspace/files-tab.tsx', what: 'Following the last edited file when the tab is already open' },
						{ path: 'src/web/lib/stick-to-bottom.ts', what: 'Releasing the anchor once you scroll up' },
					],
					checks: ['Open a task with two subagents running and scroll up mid-stream: the view should stay put.', 'Switch to Files while the agent edits: it should open the edited file.', 'Resize the window narrow and check the anchor survives.'],
					chapters: [...groups.entries()].map(([folder, hunks]) => ({ title: titles[folder] ?? `Changes in ${folder}`, summary: titles[folder] ? 'Read these hunks together: they make one change.' : '', hunks })),
					unread: 0,
				};
				return json(res, req.method === 'POST' ? brief : { brief, current: true, available: true });
			}
			if (path === '/api/reviews/pull/ask') return json(res, { answer: 'It moves the scroll anchor into `useStickToBottom` (src/web/lib/stick-to-bottom.ts:12), so the thread and the Files tab share it.\n\n- The thread passes `follow: false` while you are scrolled up.\n- Nothing in this diff tests the release on scroll.', model: 'openrouter/anthropic/claude-haiku-5.5', cost: 0.003 });
		}
		if (path === `${task}/pulls`) return json(res, { pulls: [{ url: pull.url, repo: pull.repo, number: pull.number, title: pull.title, head: pull.headBranch, base: pull.baseBranch, state: 'open', openedAt: pull.createdAt, mergedAt: null, current: true }] });
		if (path === `${task}/pulls/12` || path === `${task}/pulls/12/metadata`) return json(res, pull);
		if (path === `${task}/pulls/12/diff`) return json(res, { patch });
		if (/^\/api\/projects\/[^/]+\/branches$/.test(path)) return json(res, { branches: ['main'] });
		if (path === '/api/storage') return json(res, { objects: 1284, bytes: 412_000_000, lastCleanup: { at: ago(60 * 9), removed: 37, freedBytes: 18_400_000 } });
		if (path === '/api/connectors') return json(res, {
			accounts: [{ id: 'google', name: 'Google', client: null, email: null, connectedAt: null, scopes: [], problem: null, callbackPath: '/api/connectors/google/callback' }],
			mailboxes: [{ id: 'gmail', name: 'Gmail', account: 'google', options: { enabled: true, draft: true, send: true }, canDraft: false, access: null }],
			mcpServers,
			composio: { configured: false, keyFromEnv: false, accounts: [] },
		});
		if (path === '/api/mcp-servers' && req.method === 'POST') {
			const chunks: Buffer[] = [];
			req.on('data', (chunk: Buffer) => chunks.push(chunk));
			req.on('end', () => {
				const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as {
					name?: string;
					url?: string;
					auth?: string | null;
					headers?: Record<string, string | null>;
					tools?: string[];
					codeMode?: boolean;
				};
				const name = String(body.name ?? '').trim();
				const headerNames = Object.keys(body.headers ?? {}).sort((a, b) => a.localeCompare(b));
				mcpServers.push({
					name,
					url: String(body.url ?? ''),
					tools: body.tools ?? [],
					hasAuth: Boolean(body.auth),
					headerNames,
					signIn: { state: 'none', since: null, problem: null, clientId: null, pastedClient: false },
					...(body.codeMode === false ? { codeMode: false } : {}),
					enabled: true,
					addedAt: new Date().toISOString(),
				});
				json(res, { mcpServers });
			});
			return;
		}
		const mcpTools = path.match(/^\/api\/mcp-servers\/([^/]+)\/tools$/);
		if (mcpTools) return json(res, { tools: [] });
		const mcpOne = path.match(/^\/api\/mcp-servers\/([^/]+)$/);
		if (mcpOne && req.method === 'PUT') {
			const name = decodeURIComponent(mcpOne[1]);
			const chunks: Buffer[] = [];
			req.on('data', (chunk: Buffer) => chunks.push(chunk));
			req.on('end', () => {
				const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as {
					url?: string;
					auth?: string | null;
					headers?: Record<string, string | null>;
					tools?: string[];
					codeMode?: boolean;
				};
				const at = mcpServers.findIndex((item) => item.name === name);
				if (at >= 0) {
					const current = mcpServers[at];
					const headerNames = body.headers !== undefined ? Object.keys(body.headers).sort((a, b) => a.localeCompare(b)) : current.headerNames;
					mcpServers[at] = {
						...current,
						url: body.url ?? current.url,
						tools: body.tools ?? current.tools,
						hasAuth: body.auth === '' ? false : body.auth ? true : current.hasAuth,
						headerNames,
						codeMode: body.codeMode,
					};
				}
				json(res, { mcpServers });
			});
			return;
		}
		if (path === '/api/artifacts') return json(res, { artifacts });
		if (path === '/api/outputs') {
			const ids = (url.searchParams.get('ids') ?? '').split(',').filter(Boolean);
			return json(res, { outputs: Object.fromEntries(ids.map((id) => [id, artifacts.filter((item) => item.sessionId === id).map(({ path, size, mtimeMs }) => ({ path, size, mtimeMs }))])) });
		}
		if (path === '/api/settings/sandbox') return json(res, { settings: { cpu: 2, memoryMiB: 4096, idleMinutes: 15, lifetimeHours: 8, region: null, allowedDomains: ['registry.npmjs.org'], baseImage: null, warmImageDays: 7 }, defaultBaseImage: 'node:22-bookworm', provider: 'modal' });
		if (path === '/api/settings/advanced') {
			if (req.method === 'PUT') return readJsonObject((body) => {
				advanced = { bgrep: body.bgrep === true };
				json(res, advanced);
			});
			return json(res, advanced);
		}
		if (path === '/api/settings/guardrails') return json(res, { hideSecrets: true });
		if (path === '/api/secrets') return json(res, { shared: ['NPM_TOKEN', 'SENTRY_DSN'], repos: [{ projectId: 'p-billing', repo: 'acme/billing-api', names: ['STRIPE_KEY'] }] });
		if (path === '/api/push') return json(res, { publicKey: '', devices: [], finished: false });
		if (path === '/api/plugins' && req.method === 'GET') return json(res, skills.view());
		if (path === '/api/skills/search') return json(res, skills.search(url.searchParams.get('q') ?? ''));
		if (path === '/api/settings/marketplaces') return readJsonObject((body) => json(res, skills.saveSources(body.marketplaces)));
		if (path === '/api/marketplaces/catalog') return json(res, { entries: skills.catalog(url.searchParams.get('repo')) });
		if (path === '/api/plugins/preview') {
			const preview = skills.preview(url.searchParams);
			if (!preview) res.statusCode = 404;
			return json(res, preview ?? { error: 'Not in the fixture catalog' });
		}
		if (path === '/api/plugins/file') return res.end(`# ${url.searchParams.get('path')}\n\nExample skill instructions.`);
		const plugin = path.match(/^\/api\/plugins\/([^/]+)$/)?.[1];
		if ((plugin && req.method === 'PATCH') || (path === '/api/plugins' && req.method === 'POST')) {
			return readJsonObject((body) => json(res, skills.change(plugin, body)));
		}
		if (plugin && req.method === 'DELETE') {
			skills.plugins.delete(plugin);
			return json(res, skills.view());
		}
		if (path === '/api/logs') return json(res, { logs: [] });
		if (path === '/api/image-models') {
			const openRouterOn = subscriptionEnabled.get('openrouter')?.enabled !== false;
			const models = [
				...(openRouterOn
					? [
							{ id: 'openrouter/openai/gpt-image-2.5-flare', name: 'GPT Image 2.5 Flare', vendor: 'OpenAI', source: 'OpenRouter', description: 'Fast image generation and editing via OpenRouter.', references: 16, aspectRatios: ['1:1', '16:9', '9:16'], transparent: true },
							{ id: 'openrouter/google/gemini-3.1-flash-image', name: 'Gemini 3.1 Flash Image', vendor: 'Google', source: 'OpenRouter', description: 'Gemini image model via OpenRouter.', references: 4, aspectRatios: ['1:1', '16:9', '9:16'], transparent: false },
						]
					: []),
				{ id: 'google/gemini-3.1-flash-lite-image', name: 'Gemini 3.1 Flash Lite Image', vendor: 'Google', source: 'Gemini API', description: 'Direct Gemini API image generation.', references: 4, aspectRatios: ['1:1', '16:9', '9:16'], transparent: false },
				{ id: 'google/gemini-nano-banana-3', name: 'Nano Banana 3', vendor: 'Google', source: 'Gemini API', description: 'Direct Gemini image generation with transparency.', references: 4, aspectRatios: ['1:1', '16:9', '9:16'], transparent: true },
				{ id: 'vercel/openai/gpt-image-2', name: 'GPT Image 2', vendor: 'OpenAI', source: 'Vercel AI Gateway', description: 'OpenAI image model via Vercel AI Gateway.', references: 4, aspectRatios: ['1:1', '16:9', '9:16'], transparent: true },
				{ id: 'vercel/bfl/flux-2-pro', name: 'FLUX.2 Pro', vendor: 'Black Forest Labs', source: 'Vercel AI Gateway', description: 'FLUX image model via Vercel AI Gateway.', references: 4, aspectRatios: ['1:1', '16:9', '9:16'], transparent: false },
			];
			const def = models[0]?.id ?? '';
			return json(res, { models, default: def, available: models.length > 0 });
		}
		if (path === '/api/notifications' || path === '/api/notifications/read') return json(res, notificationsView());
		if (path === `${task}/waiting`) return json(res, { messages: [] });
		if (path === `${task}/queue` && req.method === 'POST') return readJsonObject((body) => json(res, messageQueue.add(body as never)));
		if (path === `${task}/queue`) return json(res, messageQueue.view());
		if (path === `${task}/queue/order`) return readJsonObject((body) => json(res, messageQueue.order(body.ids as string[])));
		const queued = path.match(new RegExp(`^${task}/queue/([^/]+)(/send|/editing)?$`));
		if (queued?.[2] === '/editing') return json(res, { ok: true });
		if (queued && req.method === 'PATCH') return readJsonObject((body) => json(res, messageQueue.edit(queued[1], body as never)));
		if (queued) return json(res, messageQueue.remove(queued[1]));
		if (path === `${task}/joins`) return json(res, { joins: [] });
		if (path === `${task}/tool-approvals`) return json(res, { approvals: toolApprovals });
		const decided = path.match(new RegExp(`^${task}/tool-approvals/([^/]+)$`));
		if (decided && req.method === 'POST') {
			const chunks: Buffer[] = [];
			req.on('data', (chunk: Buffer) => chunks.push(chunk));
			req.on('end', () => {
				const { run } = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as { run?: boolean };
				const at = toolApprovals.findIndex((item) => item.id === decided[1]);
				toolApprovals[at] = { ...toolApprovals[at], state: run ? 'done' : 'declined', result: run ? '{\n  "status": { "state": "SUCCEEDED" }\n}' : null, decidedAt: new Date().toISOString() };
				json(res, toolApprovals[at]);
			});
			return;
		}
		if (path === `${task}/todos`) return json(res, { list: null });
		if (path === `${task}/now`) return json(res, { now: null });
		if (path === '/api/push/presence') return json(res, { ok: true });
		console.warn(`[perf] unmocked ${req.method} ${path}`);
		return json(res, {});
	};

	return {
		name: 'anton-perf-mock-api',
		configureServer: (server) => void server.middlewares.use(handle),
		configurePreviewServer: (server) => void server.middlewares.use(handle),
	};
}

/** Thirty days of review activity for the insights charts: a steady pattern, quieter at weekends, so screenshots stay the same run to run. */
function insightSeries() {
	const repos = ['acme/billing-api', 'acme/web', 'acme/mobile'];
	const daily: Array<{ day: string; repo: string; reviews: number; cost: number }> = [];
	const outcomes: Array<{ day: string; status: 'fixed' | 'invalid' | 'open'; count: number }> = [];
	for (let back = 29; back >= 0; back -= 1) {
		const date = new Date(Date.now() - back * 86_400_000);
		const day = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
		const weekend = date.getDay() === 0 || date.getDay() === 6;
		repos.forEach((repo, index) => {
			const reviews = weekend ? (index === 0 && back % 3 === 0 ? 1 : 0) : Math.max(0, ((back * 7 + index * 3) % 4) - index);
			if (reviews) daily.push({ day, repo, reviews, cost: Math.round(reviews * (0.28 + ((back + index) % 5) * 0.04) * 100) / 100 });
		});
		if (weekend) continue;
		const found = 1 + ((back * 5) % 4);
		const open = back < 4 ? found - 1 : back % 6 === 0 ? 1 : 0;
		const invalid = back % 4 === 1 ? 1 : 0;
		const fixed = Math.max(0, found - open - invalid);
		for (const [status, count] of [['fixed', fixed], ['invalid', invalid], ['open', open]] as const) if (count) outcomes.push({ day, status, count });
	}
	return {
		daily,
		outcomes,
		bySeverity: [
			{ severity: 'critical', fixed: 4, invalid: 0, open: 1 },
			{ severity: 'high', fixed: 15, invalid: 2, open: 4 },
			{ severity: 'medium', fixed: 14, invalid: 4, open: 6 },
			{ severity: 'low', fixed: 5, invalid: 3, open: 5 },
		],
		mergeHours: [0.4, 0.8, 2.1, 3.5, 3.9, 6, 9.5, 14, 18.2, 19.4, 22, 26, 31, 44, 52, 70, 98, 190],
	};
}
