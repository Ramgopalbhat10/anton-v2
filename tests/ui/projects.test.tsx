import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, createRootRoute, createRoute, createRouter, Outlet, RouterProvider } from '@tanstack/react-router';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { type ReactNode, useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { sessionsApi, type Session } from '@/lib/api/sessions';
import type { Space } from '@/lib/api/spaces';
import { deleteInBackground, dismissFailure, isDeleting } from '@/lib/deleting';
import { prTone } from '@/components/marks/pr-status';
import { TooltipProvider } from '@/components/ui/tooltip';
import type { DigestItem, DigestView } from '../../src/core/project-digest';
import { taskRows } from '../../src/core/task-rows';
import { reportLine, reportMessage } from '../../src/core/thread-reports';
import { PROJECT_DEFAULTS } from '../../src/core/space-channels';
import { session } from './render';

const api = vi.hoisted(() => ({
	modelEndpoints: vi.fn(async () => ({ endpoints: [] })),
	sessions: vi.fn(),
	spaces: vi.fn(),
	projects: vi.fn(),
	createSpace: vi.fn(),
	nudgeThread: vi.fn(async () => ({})),
	stopAgent: vi.fn(async () => undefined),
	models: vi.fn(async () => ({ models: [], default: 'openrouter/test/cheap' })),
	startThread: vi.fn(async () => ({ id: 'new' })),
	attachToProject: vi.fn(),
	budget: vi.fn(async () => ({ limits: { dailyUsd: null, taskUsd: null }, today: 0, task: 0, blocked: null })),
	commands: vi.fn(async () => ({ commands: [] as Array<{ name: string; prompt: string }> })),
	plugins: vi.fn(async () => ({ plugins: [] })),
	todos: vi.fn(async (_id: string) => ({ list: null as { todos: Array<{ content: string; status: 'pending' | 'in_progress' | 'completed' }>; updatedAt: string } | null })),
	now: vi.fn(async (_id: string) => ({ now: null })),
	outputs: vi.fn(async (_id: string) => ({ source: 'saved', at: null, outputs: [] as Array<{ path: string; size: number; mtimeMs: number }> })),
	// The saved Library the project page reads for many threads at once: the same files as `outputs`.
	storedOutputs: vi.fn(async (id: string) => ({ outputs: (await api.outputs(id)).outputs })),
	pullMetadata: vi.fn(async (): Promise<any> => null),
	spaceUsage: vi.fn(),
	spaceChannels: vi.fn(async () => ({ groups: [], channels: [], threads: {} as Record<string, string>, todos: {} })),
	spaceAutomations: vi.fn(),
	subscriptions: vi.fn(async () => ({ subscriptions: [] })),
	editSpace: vi.fn(),
	addSpaceAutomation: vi.fn(async () => ({})),
}));
vi.mock('@/lib/api', async (original) => ({ ...(await original<typeof import('@/lib/api')>()), api }));
const { ThreadChip, ThreadRow, ThreadPeek, nextSteps } = await import('@/components/projects/thread-card');
const { InlineLinks, Markdown } = await import('@/components/content/markdown');
const { ProjectSidebarBody, ProjectSwitcher } = await import('@/components/projects/project-sidebar-body');
const { parseReports, groupByState, useThreads } = await import('@/lib/spaces');
const { StateSplit, countKinds, activity, dailyActivity, ProjectPulse, BurnCard, ticks, tickLabel } = await import('@/components/projects/project-viz');
const { ProjectRoutines } = await import('@/components/projects/project-panel');
const { ProjectIcon, parseIcon } = await import('@/components/marks/project-icon');
const { IconPicker, suggestIcon } = await import('@/components/marks/project-icon-picker');
const { chipReports, NewThreadForm, ProjectFeed } = await import('@/components/projects/project-feed');
const { DigestPosts } = await import('@/components/projects/project-digest');
const { OutputViewerHost } = await import('@/components/content/output-viewer');
const { ProjectReposChip } = await import('@/components/projects/project-page');
const { ProjectsPage } = await import('@/components/projects/projects-page');
const { readDefaultView } = await import('@/components/projects/workspace-views');

const thread = (patch: Partial<Session>): Session => session({ spaceId: 'space_1', threadState: 'idle', ...patch });

const space: Space = {
	id: 'space_1',
	name: 'Billing',
	icon: null,
	goal: 'Ship billing v2',
	instructions: '',
	memory: '',
	coordinatorModel: null,
	coordinatorReasoning: null,
	threadModel: null,
	threadReasoning: null,
	agentModels: { explorer: null, tester: null, browser: null, computer: null, reviewer: null, prePushReviewer: null },
	maxParallel: 3,
	autonomy: 'start',
	state: 'active',
	repoIds: ['p1'],
	repos: [{ id: 'p1', repoFullName: 'acme/demo', defaultBranch: 'main' }],
	counts: { waiting: 1, working: 1, queued: 0, review: 1, landing: 0, idle: 0, resolved: 1 },
	threads: 4,
	activeAt: '2026-10-03T00:00:00Z',
	createdAt: '2026-10-01T00:00:00Z',
	updatedAt: '2026-10-03T00:00:00Z',
};

const threads = [
	thread({ id: 'asks', title: 'Pick a name', threadState: 'waiting', asking: 'Billing or invoices?' }),
	thread({ id: 'runs', title: 'Add the table', threadState: 'working', working: true, status: 'running' }),
	thread({
		id: 'pr',
		title: 'Add the endpoint',
		threadState: 'review',
		prUrl: 'https://github.com/acme/demo/pull/12',
		pullRequest: { state: 'open', checks: 'passed', runs: [] },
	}),
	thread({ id: 'done', title: 'Old cleanup', threadState: 'resolved', resolvedAt: '2026-10-02T00:00:00Z' }),
];

/** Renders inside a router with the project's routes, starting at `path`. */
function withRouter(ui: () => ReactNode, path = '/projects/space_1', client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
	const root = createRootRoute({ component: ui });
	const tree = root.addChildren([
		createRoute({ getParentRoute: () => root, path: '/', component: () => null }),
		createRoute({ getParentRoute: () => root, path: '/projects', component: () => null }),
		createRoute({ getParentRoute: () => root, path: '/projects/$spaceId', component: () => null }),
		createRoute({ getParentRoute: () => root, path: '/projects/$spaceId/settings', component: () => null }),
		createRoute({ getParentRoute: () => root, path: '/projects/$spaceId/threads/$threadId', component: () => null }),
		createRoute({ getParentRoute: () => root, path: '/agents/$sessionId', component: () => null }),
	]);
	const router = createRouter({ routeTree: tree, history: createMemoryHistory({ initialEntries: [path] }) });
	render(
		<QueryClientProvider client={client}>
			<TooltipProvider><RouterProvider router={router} /></TooltipProvider>
		</QueryClientProvider>,
	);
	return router;
}

function withProjectsPage() {
	const root = createRootRoute({ component: () => <Outlet /> });
	const tree = root.addChildren([
		createRoute({ getParentRoute: () => root, path: '/projects', component: ProjectsPage }),
		createRoute({ getParentRoute: () => root, path: '/projects/$spaceId', component: () => null }),
		createRoute({ getParentRoute: () => root, path: '/projects/$spaceId/threads/$threadId', component: () => null }),
	]);
	const router = createRouter({ routeTree: tree, history: createMemoryHistory({ initialEntries: ['/projects'] }) });
	render(
		<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
			<TooltipProvider><RouterProvider router={router} /></TooltipProvider>
		</QueryClientProvider>,
	);
	return router;
}

describe('project digests', () => {
	const channel = { ...PROJECT_DEFAULTS, spaceId: space.id, id: 'ch_api', name: 'API', groupId: null, position: 0, description: '', archivedAt: null };
	const review = { section: 'Ready for review', channelId: channel.id, channel: channel.name, title: 'Add the endpoint', threadId: 'pr', detail: 'Checks passed' } as const;
	function digest(summary: string, items: DigestItem[] = [review], channels = [channel]) {
		const view: DigestView = {
			settings: { mode: 'off', model: null, timeZone: 'UTC', excluded: [] }, defaultModel: 'test', nextAt: null, error: null, skippedAt: null,
			posts: [{ at: 1, model: 'test', manual: false, changes: items.length, summary, items }],
		};
		withRouter(() => <DigestPosts view={view} spaceId={space.id} channels={channels} threads={threads} />);
	}

	it('links old prose to the matching PR and channel without changing links, code or unrelated numbers', async () => {
		digest('In #API, PR #12 is ready. See [notes #12](https://example.org/notes) and `#12`, not #123.');
		const pr = await screen.findByRole('link', { name: /Pull request #12/ });
		expect(pr.getAttribute('href')).toBe(threads[2].prUrl);
		expect(pr.getAttribute('target')).toBe('_blank');
		expect(pr.querySelector('.icon-git-pull-request')).toBeTruthy();
		expect(screen.getByRole('link', { name: 'notes #12' }).getAttribute('href')).toBe('https://example.org/notes');
		expect(screen.getByRole('article').querySelector('code')?.textContent).toBe('#12');
		expect(screen.getByRole('article').textContent).toContain('not #123.');
		expect(screen.getAllByRole('link', { name: '#API' }).map((a) => a.getAttribute('href'))).toEqual(Array(2).fill('/projects/space_1?view=channels&channel=ch_api'));
		expect(screen.getByRole('link', { name: review.title }).getAttribute('href')).toBe('/projects/space_1/threads/pr');
	});

	it('matches full project channel names even when only their prefix appears in posted rows', async () => {
		digest('Ask #api.v2 to review. Not #api.v3. Then ask #api.', [review], [channel, { ...channel, id: 'ch_v2', name: 'api.v2' }]);
		const summary = within(await screen.findByRole('paragraph'));
		expect(summary.getAllByRole('link').map((a) => a.getAttribute('href'))).toEqual([
			'/projects/space_1?view=channels&channel=ch_v2', '/projects/space_1?view=channels&channel=ch_api',
		]);
	});

	it('leaves a numeric channel and PR collision unlinked except for explicit PR mentions', async () => {
		digest('In #12, the endpoint is ready. Review PR #12 in #98.', [{ ...review, title: 'Update #12', detail: 'Does #12 look right?' }],
			[channel, { ...channel, name: '12', id: 'ch_12' }, { ...channel, name: '98', id: 'ch_98' }]);
		await screen.findByRole('article');
		expect(screen.getAllByRole('link', { name: /Pull request #12/ })).toHaveLength(1);
		expect(screen.getByRole('link', { name: '#98' }).getAttribute('href')).toContain('channel=ch_98');
		expect(screen.getByRole('link', { name: 'Update #12' })).toBeTruthy();
	});

	it.each(['---', '![Screenshot](https://example.org/chart.png)'])('preserves literal project titles and details: %s', async (title) => {
		digest('A question.', [{ ...review, title, detail: title, section: 'Needs you' }, { ...review, title, threadId: undefined }]);
		await screen.findByRole('article');
		expect(screen.getByRole('link', { name: title }).getAttribute('href')).toBe('/projects/space_1/threads/pr');
		expect(screen.getAllByText(title)).toHaveLength(3);
	});

	it('toggles a status label by touch and keyboard', async () => {
		const user = userEvent.setup();
		digest('Ready for review.');
		const status = await screen.findByLabelText('Checks passed');
		const tap = () => user.pointer({ keys: '[TouchA]', target: status });
		await tap();
		expect((await screen.findByRole('tooltip')).textContent).toBe('Checks passed');
		await tap();
		expect(screen.queryByRole('tooltip')).toBeNull();
		expect(screen.getByRole('button', { name: 'Checks passed' })).toBe(status);
		act(() => status.focus());
		await user.keyboard('{Escape}{Enter}');
		expect((await screen.findByRole('tooltip')).textContent).toBe('Checks passed');
		await user.keyboard(' ');
		expect(screen.queryByRole('tooltip')).toBeNull();
	});

	it('keeps a bare reference linked to the saved PR after the thread moves on', async () => {
		const prUrl = 'https://github.com/acme/demo/pull/421';
		digest('Review #421.', [{ ...review, prUrl }]);
		expect((await screen.findByRole('link', { name: /Pull request #421/ })).getAttribute('href')).toBe(prUrl);
	});

	it('uses explicit PR links without guessing between repositories', async () => {
		const url = 'https://github.com/acme/demo/pull/421';
		const other = 'https://github.com/acme/web/pull/421';
		digest(`Review #421, [PR #421](${url}) and ${other}.`, [{ ...review, prUrl: url }, { ...review, threadId: 'old', prUrl: other }]);
		const prs = await screen.findAllByRole('link', { name: /Pull request #421/ });
		expect(prs.map((a) => a.getAttribute('href'))).toEqual([url, other]);
		expect(screen.getByRole('article').textContent).toContain('Review #421,');
	});

	it('links PRs in titles and freeform details independently of the thread and other rows', async () => {
		const prUrl = 'https://github.com/acme/demo/pull/421';
		const other = 'https://github.com/acme/web/pull/421';
		digest('Review the changes.', [
			{ ...review, section: 'Needs you', title: 'Review PR #421', detail: 'Does #421 match the [spec](https://example.org/spec)?', prUrl },
			{ ...review, title: 'Update #421', threadId: undefined, prUrl: other },
		]);
		const prs = await screen.findAllByRole('link', { name: /Pull request #421/ });
		expect(prs.map((a) => a.getAttribute('href'))).toEqual([prUrl, prUrl, other]);
		expect(screen.getByRole('link', { name: 'spec' }).getAttribute('href')).toBe('https://example.org/spec');
		expect(screen.getByRole('link', { name: /Open thread:/ }).getAttribute('href')).toBe('/projects/space_1/threads/pr');
		expect(screen.getByRole('article').querySelector('a a')).toBeNull();
	});

	it('keeps questions visible and exposes status icons to hover and keyboard focus', async () => {
		const user = userEvent.setup();
		digest('A decision is needed.', [review, { ...review, title: 'Plan', section: 'Progress', detail: 'In progress' }, { ...review, section: 'Needs you', title: 'Table', detail: 'Which table name?' }]);
		const passed = await screen.findByRole('button', { name: 'Checks passed' });
		expect(screen.queryByText('Checks passed')).toBeNull();
		expect(screen.getByText('Which table name?')).toBeTruthy();
		await user.hover(passed);
		expect((await screen.findByRole('tooltip')).textContent).toBe('Checks passed');
		await user.unhover(passed);
		act(() => screen.getByRole('button', { name: 'In progress' }).focus());
		expect((await screen.findByRole('tooltip')).textContent).toBe('In progress');
	});
});

describe('threads', () => {
	it('renders Markdown links and merged PR metadata in a thread peek', async () => {
		const url = 'https://github.com/acme/demo/pull/12';
		api.pullMetadata = vi.fn(async () => ({ url, state: 'merged', headBranch: 'anton/fix', baseBranch: 'main', additions: 12, deletions: 3 }));
		withRouter(() => <ThreadPeek thread={thread({ id: 'pr', prUrl: url, pullRequest: { state: 'merged', checks: null, runs: [] }, lastReply: 'Opened **changes** in [PR #12](https://github.com/acme/demo/pull/12).' })} />);
		expect((await screen.findByRole('link', { name: 'PR #12' })).getAttribute('href')).toBe(url);
		expect(screen.getByText('changes').tagName).toBe('STRONG');
		expect(await screen.findByLabelText('Source branch: anton/fix')).toBeTruthy();
		expect(screen.getByLabelText('Target branch: main')).toBeTruthy();
		expect(screen.getByLabelText('12 additions, 3 deletions')).toBeTruthy();
	});

	it('renders Markdown in the thread card and keeps links independent of thread navigation', async () => {
		const router = withRouter(() => <ThreadRow thread={thread({ id: 'pr', title: 'Update', threadState: 'review', lastReply: 'Opened **changes** in [PR #12](https://github.com/acme/demo/pull/12).' })} />);
		const link = await screen.findByRole('link', { name: 'PR #12' });
		expect(link.getAttribute('href')).toBe('https://github.com/acme/demo/pull/12');
		expect(screen.getByText('changes').tagName).toBe('STRONG');
		fireEvent.click(link, { button: 1 });
		expect(router.state.location.pathname).toBe('/projects/space_1');
	});
	it('shows open PR metadata and a separate checks indicator in the peek', async () => {
		const url = 'https://github.com/acme/demo/pull/12';
		api.pullMetadata.mockResolvedValueOnce({ url, state: 'open', headBranch: 'anton/fix', baseBranch: 'main', additions: 12, deletions: 3 });
		withRouter(() => <ThreadPeek thread={thread({ id: 'pr', prUrl: url, pullRequest: { state: 'open', checks: 'passed', runs: [] } })} />);
		expect((await screen.findByLabelText('Pull request #12 open · checks pass')).textContent).toBe('#12');
		expect(await screen.findByLabelText('Source branch: anton/fix')).toBeTruthy();
		expect(screen.getByLabelText('Target branch: main')).toBeTruthy();
		expect(screen.getByText('Checks passed').querySelector('.icon-circle-check')).toBeTruthy();
	});

	it('shows failing draft checks in the thread peek', async () => {
		const url = 'https://github.com/acme/demo/pull/12';
		withRouter(() => <ThreadPeek thread={thread({ id: 'pr', prUrl: url, pullRequest: { state: 'draft', checks: 'failed', runs: [] } })} />);
		expect(await screen.findByText('Checks failing')).toBeTruthy();
	});

	beforeEach(() => {
		vi.clearAllMocks();
		localStorage.clear();
		api.sessions.mockResolvedValue({ sessions: threads });
		api.spaces.mockResolvedValue({ spaces: [space] });
	});

	it('opens a new project in its chosen default view with the selected repositories and first message', async () => {
		api.projects.mockResolvedValueOnce({ projects: [{ id: 'web', repoFullName: 'acme/web' }, { id: 'api', repoFullName: 'acme/api' }] });
		api.createSpace.mockResolvedValueOnce({ ...space, id: 'new' });
		const router = withProjectsPage();
		await userEvent.click((await screen.findAllByRole('button', { name: 'New project' }))[0]!);
		const dialog = within(await screen.findByRole('dialog', { name: 'New project' }));
		const submit = dialog.getByRole('button', { name: 'Create project' });
		expect(submit.hasAttribute('disabled')).toBe(true);
		expect(dialog.getByRole('radio', { name: 'Classic', checked: true })).toBeTruthy();
		await userEvent.type(dialog.getByLabelText('Project name'), 'Billing v2');
		await userEvent.type(dialog.getByLabelText(/^Goal/), 'Ship billing');
		await userEvent.click(dialog.getByRole('button', { name: /Repositories:/ }));
		await userEvent.click(await screen.findByRole('button', { name: 'acme/web' }));
		await userEvent.type(screen.getByRole('searchbox', { name: 'Search repositories' }), 'api');
		expect(screen.queryByRole('button', { name: 'acme/web' })).toBeNull();
		await userEvent.click(screen.getByRole('button', { name: 'acme/api' }));
		await userEvent.click(screen.getByRole('button', { name: 'Done' }));
		await userEvent.type(dialog.getByLabelText(/^First message/), 'Plan the work');
		await userEvent.click(dialog.getByRole('radio', { name: 'List' }));
		await userEvent.keyboard('{ArrowRight}');
		expect(dialog.getByRole('radio', { name: 'Channels', checked: true })).toBeTruthy();
		await userEvent.click(submit);
		await waitFor(() => expect(router.state.location.pathname).toBe('/projects/new'));
		expect(api.createSpace).toHaveBeenCalledWith({ name: 'Billing v2', icon: suggestIcon('Billing v2'), goal: 'Ship billing', repoIds: ['web', 'api'] });
		expect(router.state.location.search).toEqual({ view: 'channels', ask: 'Plan the work' });
		expect(readDefaultView('new')).toBe('channels');
	});

	it('keeps the chosen view on failure and can retry without a repository or first message', async () => {
		api.projects.mockResolvedValueOnce({ projects: [] });
		api.createSpace.mockRejectedValueOnce(new Error('Try again')).mockResolvedValueOnce({ ...space, id: 'retry' });
		const router = withProjectsPage();
		await userEvent.click((await screen.findAllByRole('button', { name: 'New project' }))[0]!);
		const dialog = within(await screen.findByRole('dialog', { name: 'New project' }));
		await userEvent.type(dialog.getByLabelText('Project name'), 'Research');
		await userEvent.click(dialog.getByRole('radio', { name: 'List' }));
		const submit = dialog.getByRole('button', { name: 'Create project' });
		await userEvent.click(submit);
		expect((await dialog.findByRole('alert')).textContent).toBe('Try again');
		expect(dialog.getByRole('radio', { name: 'List', checked: true })).toBeTruthy();
		await userEvent.click(submit);
		await waitFor(() => expect(router.state.location.pathname).toBe('/projects/retry'));
		expect(api.createSpace).toHaveBeenLastCalledWith(expect.objectContaining({ name: 'Research', repoIds: [] }));
		expect(router.state.location.search).toEqual({ view: 'list' });
		expect(readDefaultView('retry')).toBe('list');
	});

	it('opens a thread straight from its project card row', async () => {
		const router = withProjectsPage();
		await userEvent.click(await screen.findByRole('link', { name: 'Open thread Pick a name' }));
		expect(router.state.location.pathname).toBe('/projects/space_1/threads/asks');
	});

	it('shows a project card\'s threads by state, its last two weeks, and two of its open threads', async () => {
		withProjectsPage();
		const split = await screen.findByRole('img', { name: '1 needs you, 1 working, 1 review, 1 done' });
		const card = split.closest('.in-card') as HTMLElement;
		for (const label of ['Needs you', 'Working', 'Review', 'Done']) expect(within(card).getAllByText(label).length).toBeGreaterThan(0);
		expect(within(card).getByRole('img', { name: /^Activity over the last 14 days/ })).toBeTruthy();
		expect(within(card).getAllByRole('link', { name: /^Open thread / })).toHaveLength(2);
	});

	it('offers the next step each state calls for', () => {
		expect(nextSteps(threads[0]).map((step) => step.label)).toEqual(['Answer']);
		expect(nextSteps(threads[1]).map((step) => step.label)).toEqual(['Stop']);
		expect(nextSteps(threads[2]).map((step) => step.label)).toEqual(['Review', 'PR']);
		expect(nextSteps(thread({ status: 'error', threadState: 'waiting' })).map((step) => step.label)).toEqual(['Try again']);
		expect(
			nextSteps(thread({ threadState: 'waiting', prUrl: 'https://github.com/acme/demo/pull/3', pullRequest: { state: 'open', checks: 'failed', runs: [] } })).map((step) => step.label),
		).toEqual(['Fix CI']);
		expect(nextSteps(thread({ threadState: 'queued', brief: 'Later' }))).toEqual([]);
	});

	it('shows a thread on one line with its chips, a waiting one with its question, and sends a step to the thread', async () => {
		const router = withRouter(() => (
			<div>
				<ThreadRow thread={threads[0]} />
				<ThreadRow thread={threads[2]} />
				<ThreadRow thread={thread({ id: 'fail', title: 'Flaky', threadState: 'waiting', prUrl: 'https://github.com/acme/demo/pull/3', pullRequest: { state: 'open', checks: 'failed', runs: [] } })} />
			</div>
		));
		const row = await screen.findByRole('article', { name: 'Pick a name' });
		expect(within(row).getByText('Billing or invoices?')).toBeTruthy();
		expect(within(row).getByText('Needs you')).toBeTruthy();

		// A pull request is a chip; its checks say themselves in its colour, not as another word.
		const ready = screen.getByRole('article', { name: 'Add the endpoint' });
		expect(within(ready).getByTitle('#12 open · checks pass').textContent).toBe('#12');
		const failing = screen.getByRole('article', { name: 'Flaky' });
		expect(within(failing).getByTitle('#3 open · checks failing').getAttribute('style')).toContain('--ok');
		expect(within(failing).queryByText('Needs you')).toBeNull();
		await userEvent.click(within(failing).getByRole('button', { name: 'Fix CI' }));
		expect(api.nudgeThread).toHaveBeenCalledWith('space_1', 'fail', expect.stringContaining('Checks are failing'));
		expect(router.state.location.pathname).toBe('/projects/space_1');

		await userEvent.click(row);
		await waitFor(() => expect(router.state.location.pathname).toBe('/projects/space_1/threads/asks'));
	});

	it('follows a working thread live with the step it is on, and opens a thread that asks something of you into a card with its buttons', async () => {
		let todos = [
			{ content: 'Read the billing schema', status: 'completed' as const },
			{ content: 'Add the invoices table', status: 'in_progress' as const },
			{ content: 'Write the migration test', status: 'pending' as const },
		];
		api.todos.mockImplementation(async () => ({ list: { todos, updatedAt: '2026-10-03T00:00:00Z' } }));
		const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
		const root = createRootRoute({
			component: () => (
				<div>
					<ThreadRow thread={threads[1]} />
					<ThreadRow thread={threads[2]} />
					<ThreadRow thread={threads[3]} />
				</div>
			),
		});
		const tree = root.addChildren([createRoute({ getParentRoute: () => root, path: '/projects/$spaceId/threads/$threadId', component: () => null })]);
		const router = createRouter({ routeTree: tree, history: createMemoryHistory({ initialEntries: ['/'] }) });
		render(
			<QueryClientProvider client={client}>
				<TooltipProvider><RouterProvider router={router} /></TooltipProvider>
			</QueryClientProvider>,
		);
		const working = await screen.findByRole('article', { name: 'Add the table' });
		expect(await within(working).findByText('Add the invoices table')).toBeTruthy();
		expect(within(working).getByTitle('1 of 3 steps done').textContent).toBe('1/3');
		// Only a working thread asks for its list.
		expect(api.todos).toHaveBeenCalledTimes(1);
		expect(api.todos).toHaveBeenCalledWith('runs');

		// The agent ticks a step off: the live update refetches the list, and the card moves on.
		todos = todos.map((todo, index) => ({ ...todo, status: index < 2 ? 'completed' : index === 2 ? 'in_progress' : todo.status }) as (typeof todos)[number]);
		await client.invalidateQueries({ queryKey: ['todos', 'runs'] });
		expect(await within(working).findByText('Write the migration test')).toBeTruthy();
		expect(within(working).getByTitle('2 of 3 steps done')).toBeTruthy();
		expect(within(working).getByRole('button', { name: 'Add the table' })).toBeTruthy();

		// A finished thread keeps to one line with what it last said; one ready for review opens out with its buttons.
		const done = screen.getByRole('article', { name: 'Old cleanup' });
		expect(within(done).getByRole('button', { name: 'Old cleanup' })).toBeTruthy();
		const ready = screen.getByRole('article', { name: 'Add the endpoint' });
		expect(within(ready).getByRole('button', { name: 'Review' })).toBeTruthy();
		await userEvent.click(within(ready).getByRole('button', { name: 'View thread' }));
		await waitFor(() => expect(router.state.location.pathname).toBe('/projects/space_1/threads/pr'));
	});

	it('opens a compact thread from its keyboard-accessible title', async () => {
		const router = withRouter(() => <ThreadRow thread={threads[3]} />);
		const title = await screen.findByRole('button', { name: 'Old cleanup' });
		title.focus();
		await userEvent.keyboard('{Enter}');
		await waitFor(() => expect(router.state.location.pathname).toBe('/projects/space_1/threads/done'));
	});

	it('shows a retryable error when a thread action fails', async () => {
		api.nudgeThread.mockRejectedValueOnce(new Error('Network unavailable'));
		const failedThread = thread({ id: 'broken', title: 'Failed work', threadState: 'waiting', status: 'error' });
		withRouter(() => <ThreadRow thread={failedThread} />);
		await userEvent.click(await screen.findByRole('button', { name: 'Try again' }));
		expect((await screen.findByRole('alert')).textContent).toBe('Action failed. Try again.');
	});

	it('shows the rest of a thread on hover: its state, where it works, what it asks and its next steps', async () => {
		withRouter(() => <ThreadRow thread={{ ...threads[0], prUrl: 'https://github.com/acme/demo/pull/9', pullRequest: { state: 'open', checks: 'pending', runs: [] } }} />);
		const row = await screen.findByRole('article', { name: 'Pick a name' });
		fireEvent.pointerEnter(row, { pointerType: 'mouse' });
		const peek = await screen.findByRole('button', { name: 'Open thread' });
		const card = peek.closest('.in-pop') as HTMLElement;
		// The glyph says the state; no chip repeats it.
		expect(within(card).getByRole('img', { name: 'Waiting on you' })).toBeTruthy();
		expect(within(card).getByText('demo')).toBeTruthy();
		expect(within(card).getByText('Billing or invoices?')).toBeTruthy();
		expect(within(card).getByRole('link', { name: /#9 open · checks running/ }).getAttribute('href')).toBe('https://github.com/acme/demo/pull/9');
		expect(within(card).getByRole('button', { name: 'Answer' })).toBeTruthy();
		// Opening the thread is the peek's primary button.
		expect(peek.className).toContain('sg-btn--primary');
	});

	it('shows what a thread made as chips: its newest file with a peek, and +N listing the rest, each opening beside the chat', async () => {
		api.outputs.mockImplementation(async (id: string) => ({
			source: 'saved',
			at: null,
			outputs:
				id === 'pr'
					? [
							{ path: 'uploads/brief.pdf', size: 10, mtimeMs: 5 },
							{ path: 'stream-architecture.svg', size: 1754, mtimeMs: 3 },
							{ path: 'screenshots/home-1.png', size: 34843, mtimeMs: 4 },
							{ path: 'reports/notes.md', size: 900, mtimeMs: 1 },
						]
					: [],
		}));
		const router = withRouter(() => (
			<>
				<ThreadRow thread={threads[2]} />
				<OutputViewerHost />
			</>
		));
		// The newest first; files you attached are not the thread's.
		const chip = await screen.findByRole('button', { name: 'Open home-1.png' });
		const more = screen.getByRole('button', { name: '2 more files' });
		expect(more.textContent).toBe('+2');
		expect(screen.getByText('#12')).toBeTruthy();
		await userEvent.click(more);
		expect(await screen.findByText('stream-architecture.svg')).toBeTruthy();
		expect(screen.getByText('notes.md')).toBeTruthy();
		// Just the files: no sizes, no counts, no directions.
		expect(screen.queryByText(/KB|from this thread/)).toBeNull();
		await userEvent.click(chip);
		const viewer = await screen.findByRole('complementary', { name: 'Viewing home-1.png' });
		expect(within(viewer).getByText('1 of 3')).toBeTruthy();
		// The row stays where it is: the file opens beside the chat.
		expect(router.state.location.pathname).toBe('/projects/space_1');
	});

	it('lists every remaining file from the more-files button', async () => {
		api.outputs.mockResolvedValueOnce({ source: 'saved', at: null, outputs: Array.from({ length: 12 }, (_, index) => ({ path: `file-${index}.md`, size: 10, mtimeMs: 20 - index })) });
		withRouter(() => <ThreadRow thread={threads[2]} />);
		await userEvent.click(await screen.findByRole('button', { name: '11 more files' }));
		expect(await screen.findByRole('button', { name: 'file-11.md' })).toBeTruthy();
	});

	it('lists what a thread made in its peek, beside the button that opens it', async () => {
		api.outputs.mockImplementation(async (id: string) => ({
			source: 'saved',
			at: null,
			outputs: id === 'pr' ? ['a.png', 'b.md', 'c.svg', 'd.csv', 'e.txt', 'f.json'].map((path, index) => ({ path, size: 10, mtimeMs: 10 - index })) : [],
		}));
		withRouter(() => (
			<>
				<ThreadRow thread={threads[2]} />
				<OutputViewerHost />
			</>
		));
		const row = await screen.findByRole('article', { name: 'Add the endpoint' });
		fireEvent.pointerEnter(row, { pointerType: 'mouse' });
		const files = await screen.findByRole('list', { name: 'Files' });
		const card = files.closest('.in-pop') as HTMLElement;
		// Next steps take some of the room: a tile for the newest, then the rest as +N.
		await waitFor(() => expect(within(files).getAllByRole('button').map((tile) => tile.getAttribute('aria-label'))).toEqual(['Open a.png', '5 more files']));
		expect(within(card).getByRole('button', { name: 'Open thread' }).className).toContain('sg-btn--primary');
		await userEvent.click(within(files).getByRole('button', { name: '5 more files' }));
		await userEvent.click(await screen.findByRole('button', { name: 'b.md' }));
		expect(await screen.findByRole('complementary', { name: 'Viewing b.md' })).toBeTruthy();
	});

	it('opens a file the coordinator passes on from a thread, by the thread or by the path the thread gave', async () => {
		api.outputs.mockImplementation(async (id: string) => ({ source: 'saved', at: null, outputs: id === 'pr' ? [{ path: 'diagram.png', size: 10, mtimeMs: 1 }] : [] }));
		const text = 'Ready: [the diagram](../outputs/diagram.png) and [its notes](#thread-runs/outputs/notes.md).';
		const agent = { messages: [{ id: 'm1', role: 'assistant', display: 'visible', parts: [{ type: 'text', text }] }], status: 'idle', historyReady: true, settlements: [], sendMessage: vi.fn(), refresh: () => {} };
		withRouter(() => (
			<>
				<ProjectFeed space={space} agent={agent as never} threads={threads} onStartingChange={() => {}} />
				<OutputViewerHost />
			</>
		));
		await waitFor(() => expect(screen.getByRole('link', { name: 'the diagram' }).getAttribute('href')).toBe('/api/sessions/pr/output?path=diagram.png'));
		expect(screen.getByRole('link', { name: 'its notes' }).getAttribute('href')).toBe('/api/sessions/runs/output?path=notes.md');
		const cards = within(screen.getByRole('list', { name: 'Files from this reply' })).getAllByRole('listitem');
		expect(cards).toHaveLength(2);
		await userEvent.click(screen.getByRole('link', { name: 'the diagram' }));
		expect(await screen.findByRole('complementary', { name: 'Viewing diagram.png' })).toBeTruthy();
	});

	it('shows thread reports as chips in the reply that answers them, and a line only for one no reply answers yet', async () => {
		const report = (id: string, title: string, state: string) => ({ id: `r-${id}`, role: 'user', display: 'visible', submissionId: `s-${id}`, parts: [{ type: 'text', text: `<thread-reports>\n<thread id="${id}" title="${title}" state="${state}"/>\n</thread-reports>` }] });
		const reply = (id: string, text: string) => ({ id: `a-${id}`, role: 'assistant', display: 'visible', submissionId: `s-${id}`, parts: [{ type: 'text', text }] });
		const messages = [
			report('pr', 'Add the endpoint', 'review'),
			reply('pr', 'The endpoint now returns invoices.'),
			report('runs', 'Add the table', 'working'),
			reply('runs', 'Work on add the table resumed after the fix.'),
			report('done', 'Old cleanup', 'resolved'),
			reply('done', '[Old cleanup](#thread-done) is merged.'),
			report('asks', 'Pick a name', 'waiting'),
		];
		const agent = { messages, status: 'idle', historyReady: true, settlements: [], sendMessage: vi.fn(), refresh: () => {} };
		withRouter(() => <ProjectFeed space={space} agent={agent as never} threads={threads} onStartingChange={() => {}} />);
		const lead = (await screen.findByText(/now returns invoices/)).closest('p') as HTMLElement;
		expect(within(lead).getByRole('button', { name: 'Add the endpoint' })).toBeTruthy();
		expect(screen.queryByText(/is ready for review/)).toBeNull();
		const named = screen.getByText(/resumed after the fix/).closest('p') as HTMLElement;
		expect(within(named).getByRole('button', { name: 'add the table' })).toBeTruthy();
		expect(screen.getAllByRole('button', { name: 'Old cleanup' })).toHaveLength(1);
		expect(screen.queryByText(/threads reported/)).toBeNull();
		const waiting = screen.getByText(/is waiting on you/).closest('p') as HTMLElement;
		expect(waiting.textContent).toBe('Pick a name is waiting on you');
		expect(within(waiting).getByRole('button', { name: 'Pick a name' })).toBeTruthy();
	});

	it.each([null, { id: 'ch_web', name: 'Web', archived: false }])('replaces the open PR summary after review without waiting for a merge (channel: %j)', async (channel) => {
		const messages = ['The picker is ready.', 'Fixed scrolling in the picker.', 'PR #12 adds the [picker](#thread-pr) with scrolling and focus fixes.'].flatMap((text, index) => {
			const submissionId = `s-${index}`;
			return [
				{ id: `r-${index}`, role: 'user', display: 'visible', submissionId, parts: [{ type: 'text', text: `<thread-reports><thread id="pr" title="Picker" state="review" pr="#12 open"${index ? ' refresh="true"' : ''}/></thread-reports>` }] },
				{ id: `a-${index}`, role: 'assistant', display: 'visible', submissionId, parts: [{ type: 'text', text }] },
			];
		});
		const settlements = messages.filter((m) => m.role === 'user').map(({ submissionId }) => ({ submissionId, outcome: 'completed' }));
		const agent = { messages, status: 'idle', historyReady: true, settlements, sendMessage: vi.fn(), refresh: () => {} };
		withRouter(() => <ProjectFeed space={space} channel={channel} agent={agent as never} threads={threads} onStartingChange={() => {}} />);
		const chip = await screen.findByRole('button', { name: 'picker' });
		expect(chip.closest('p')?.textContent).toBe('PR #12 adds the picker with scrolling and focus fixes.');
		expect(screen.queryByText(/The picker is ready|Fixed scrolling/)).toBeNull();
	});

	it('a settled batch replaces each standalone PR summary without hiding an earlier mixed reply', async () => {
		const picker = '<thread id="pr" title="Picker" state="review" pr="#12 open"';
		const dialog = '<thread id="runs" title="Dialog" state="review" pr="#13 open"';
		const turn = (submissionId: string, lines: string[], text: string) => [
			{ id: `r-${submissionId}`, role: 'user', display: 'visible', submissionId, parts: [{ type: 'text', text: `<thread-reports>\n${lines.join('\n')}\n</thread-reports>` }] },
			{ id: `a-${submissionId}`, role: 'assistant', display: 'visible', submissionId, parts: [{ type: 'text', text }] },
		];
		const messages = [
			...turn('both', [`${picker}/>`, `${dialog}/>`], 'Both designs are available.'),
			...turn('picker', [`${picker}/>`], 'The picker is ready.'),
			...turn('dialog', [`${dialog}/>`], 'The dialog is ready.'),
			...turn('refresh', [`${picker} refresh="true"/>`, `${dialog} refresh="true"/>`], 'The [picker](#thread-pr) and [dialog](#thread-runs) now support keyboard navigation.'),
		];
		const settlements = messages.filter((m) => m.role === 'user').map(({ submissionId }) => ({ submissionId, outcome: 'completed' }));
		const agent = { messages, status: 'idle', historyReady: true, settlements, sendMessage: vi.fn(), refresh: () => {} };
		withRouter(() => <ProjectFeed space={space} agent={agent as never} threads={threads} onStartingChange={() => {}} />);
		expect(await screen.findByText(/now support keyboard navigation/)).toBeTruthy();
		expect(screen.getByText(/Both designs/)).toBeTruthy();
		expect(screen.queryAllByText(/picker is ready|dialog is ready/)).toHaveLength(0);
	});

	it.each([null, { id: 'ch_web', name: 'Web', archived: false }])('shows the final PR summary with a mid-sentence chip instead of review chatter (channel: %j)', async (channel) => {
		const update = (id: string, state: string, text: string, pr = 12) => [
			{ id, role: 'user', display: 'visible', submissionId: id, parts: [{ type: 'text', text: `<thread-reports><thread id="pr" title="Add the endpoint" state="${state}" pr="#${pr} ${state === 'resolved' ? 'merged' : 'open'}"/></thread-reports>` }] },
			{ id: `a-${id}`, role: 'assistant', display: 'visible', submissionId: id, parts: [{ type: 'text', text }] },
		];
		const messages = [
			...update('other', 'review', 'Earlier PR #11 is ready.', 11),
			...update('ask', 'waiting', 'Which route should we use?'),
			...update('verify', 'review', 'PR #12 is ready; can you verify the migration?'),
			...update('file', 'review', 'See [the documentation](https://example.com).'),
			...update('bare', 'review', 'The full report is at https://example.com/report.'),
			...update('reference', 'review', 'Read the [guide][g].\n\n[g]: https://example.com/guide'),
			...update('open', 'review', '[Add the endpoint](#thread-pr) opened PR #12.'),
			...update('fix', 'review', 'Addressed two review comments.'),
			...update('final', 'resolved', 'PR #12 merged the [invoice endpoint](#thread-pr) with a fix for empty invoices.'),
		];
		const settlements = messages.filter((m) => m.role === 'user').map(({ submissionId }) => ({ submissionId, outcome: 'completed' }));
		const agent = { messages, status: 'idle', historyReady: true, settlements, sendMessage: vi.fn(), refresh: () => {} };
		withRouter(() => <ProjectFeed space={space} channel={channel} agent={agent as never} threads={threads} onStartingChange={() => {}} />);
		const chip = await screen.findByRole('button', { name: 'invoice endpoint' });
		expect(chip.closest('p')?.textContent).toBe('PR #12 merged the invoice endpoint with a fix for empty invoices.');
		expect(screen.queryByText(/opened PR|Addressed two/)).toBeNull();
		expect(screen.getByText(/Earlier PR/)).toBeTruthy();
		expect(screen.getByText(/Which route/)).toBeTruthy();
		expect(screen.getByText(/verify the migration/)).toBeTruthy();
		expect(screen.getByRole('link', { name: 'the documentation' })).toBeTruthy();
		expect(screen.getByRole('link', { name: 'https://example.com/report' })).toBeTruthy();
		expect(screen.getByRole('link', { name: 'guide' })).toBeTruthy();
	});

	it('keeps a settled handoff in Starting until a new list read confirms its threads, even if an older list read was in flight', async () => {
		const newThreads = [
			thread({ id: 'fresh-working', title: 'Start the API thread', threadState: 'working', working: true }),
			thread({ id: 'fresh-queued', title: 'Start the web thread', threadState: 'queued' }),
		];
		const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
		const key = ['sessions'];
		client.setQueryData(key, { sessions: threads });
		let finishOld!: (list: { sessions: Session[] }) => void;
		let finishNew!: (list: { sessions: Session[] }) => void;
		api.sessions
			.mockImplementationOnce(() => new Promise((resolve) => { finishOld = resolve; }))
			.mockImplementationOnce(() => new Promise((resolve) => { finishNew = resolve; }));
		void client.fetchQuery({ queryKey: key, queryFn: api.sessions, staleTime: 0 }).catch(() => undefined);
		const messages = [
			{ id: 'u-0', role: 'user', display: 'visible', submissionId: 's-0', parts: [{ type: 'text', text: 'Start the project to-do [todo:abcdef12]: Ship the update' }] },
			{ id: 'a-0', role: 'assistant', display: 'visible', submissionId: 's-0', parts: [
				...newThreads.map(({ id, title }) => ({ type: 'dynamic-tool', toolName: 'start_thread', toolCallId: id, state: 'output-available', input: { title, todo_id: 'abcdef12' }, output: { output: `Started thread "${title}" [id:${id}]`, todoId: 'todo_abcdef12' } })),
				{ type: 'text', text: 'Started with the [API thread](#thread-fresh-working) and queued the web thread.' },
			] },
		];
		const agent = { messages, status: 'idle', historyReady: true, settlements: [{ submissionId: 's-0', outcome: 'completed' }], sendMessage: vi.fn(), refresh: () => {} };
		withRouter(() => {
			const { threads } = useThreads(space.id);
			return <ProjectFeed space={space} agent={agent as never} threads={threads} onStartingChange={() => {}} />;
		}, '/projects/space_1', client);
		const dispatch = await screen.findByRole('region', { name: 'Started 2 threads' });
		expect(within(dispatch).getAllByText('Starting')).toHaveLength(2);
		await waitFor(() => expect(api.sessions).toHaveBeenCalledTimes(2));
		await act(async () => {
			// Neither the superseded request nor an optimistic cache write confirms that a thread is gone.
			finishOld({ sessions: threads });
			client.setQueryData(key, { sessions: [...threads] });
		});
		expect(screen.queryByTitle('This thread was deleted')).toBeNull();
		expect(screen.queryByTitle('About a thread since deleted')).toBeNull();
		await act(async () => finishNew({ sessions: [...threads, ...newThreads] }));
		const working = await within(dispatch).findByRole('article', { name: newThreads[0].title });
		expect(working.getAttribute('data-state')).toBe('working');
		const queued = within(dispatch).getByRole('article', { name: newThreads[1].title });
		expect(queued.getAttribute('data-state')).toBe('queued');
		expect(screen.getByRole('button', { name: 'API thread' })).toBeTruthy();
		expect(api.sessions).toHaveBeenCalledTimes(2);

		// Once seen, an actual delete still marks the row and chip immediately.
		act(() => client.setQueryData(key, { sessions: [...threads, newThreads[1]] }));
		await within(dispatch).findByText('Deleted');
		expect(screen.queryByRole('button', { name: 'API thread' })).toBeNull();
		expect(api.sessions).toHaveBeenCalledTimes(2);
	});

	it('shows an in-flight deletion as Deleted when returning to the coordinator, then restores the thread if deletion fails', async () => {
		const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
		const removed = thread({ id: 'removing123', title: 'Remove the old exporter' });
		const data = { sessions: [...threads, removed] };
		client.setQueryData(['sessions'], data);
		api.sessions.mockResolvedValue(data);
		let fail!: (error: Error) => void;
		deleteInBackground(client, removed, () => new Promise((_resolve, reject) => { fail = reject; }));
		const started = { type: 'dynamic-tool', toolName: 'start_thread', toolCallId: 'call-1', state: 'output-available', input: { title: removed.title }, output: `Started "${removed.title}" [id:${removed.id}]` };
		const agent = { messages: [{ id: 'a-1', role: 'assistant', display: 'visible', parts: [started] }], status: 'idle', historyReady: true, settlements: [], sendMessage: vi.fn(), refresh: () => {} };
		withRouter(() => {
			const { threads } = useThreads(space.id);
			return <ProjectFeed space={space} agent={agent as never} threads={threads} onStartingChange={() => {}} />;
		}, '/projects/space_1', client);
		const dispatch = await screen.findByRole('region', { name: 'Started a thread' });
		expect(within(dispatch).getByText('Deleted')).toBeTruthy();
		expect(within(dispatch).queryByText('Starting')).toBeNull();
		expect(api.sessions).not.toHaveBeenCalled();

		await act(async () => fail(new Error('Could not delete the thread')));
		expect(await within(dispatch).findByRole('article', { name: removed.title })).toBeTruthy();
		expect(within(dispatch).queryByText('Deleted')).toBeNull();
		dismissFailure(removed.id);
	});

	it.each([true, false])('keeps a confirmed deletion visible after opening the dock (previously opened: %s)', async (opened) => {
		const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
		const removed = thread({ id: 'deleted123', title: 'Remove the old webhook' });
		client.setQueryData(['sessions'], { sessions: [...threads, removed] });
		api.sessions.mockImplementation(sessionsApi.sessions);
		const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(JSON.stringify({ sessions: threads })))
			.mockImplementation(() => new Promise(() => {}));
		let finish!: () => void;
		const deletion = new Promise<void>((resolve) => { finish = resolve; });
		const start = { type: 'dynamic-tool', toolName: 'start_thread', toolCallId: 'call-1', state: 'output-available', input: { title: removed.title, todo_id: 'abcdef12' }, output: { output: `Started thread "${removed.title}" [id:${removed.id}]`, todoId: 'todo_abcdef12' } };
		const agent = { messages: [{ id: 'a-1', role: 'assistant', display: 'visible', submissionId: 's-1', parts: [start, { type: 'text', text: `Started [the webhook thread](#thread-${removed.id}).` }] }], status: 'idle', historyReady: true, settlements: [{ submissionId: 's-1', outcome: 'completed' }], sendMessage: vi.fn(), refresh: () => {} };
		const dispatchName = { name: 'Started a thread' };
		try {
			withRouter(() => {
				const { threads } = useThreads(space.id);
				const [open, setOpen] = useState(opened);
				return <><button onClick={() => setOpen(!open)}>Toggle coordinator</button>{open ? <ProjectFeed space={space} agent={agent as never} threads={threads} onStartingChange={() => {}} /> : null}</>;
			}, '/projects/space_1', client);
			const toggle = await screen.findByRole('button', { name: 'Toggle coordinator' });
			if (opened) await within(await screen.findByRole('region', dispatchName)).findByRole('article', { name: removed.title });
			act(() => deleteInBackground(client, removed, () => deletion));
			if (opened) {
				await within(screen.getByRole('region', dispatchName)).findByText('Deleted');
				await userEvent.click(toggle);
			}
			expect(screen.queryByRole('region', dispatchName)).toBeNull();
			await act(async () => finish());
			await waitFor(() => expect(client.getQueryState(['sessions'])?.fetchStatus).toBe('idle'));
			expect(api.sessions).toHaveBeenCalledTimes(1);
			expect(isDeleting(removed.id)).toBe(false);
			await userEvent.click(toggle);
			const dispatch = await screen.findByRole('region', dispatchName);
			expect(within(dispatch).getByText('Deleted')).toBeTruthy();
			expect(within(dispatch).queryByText('Starting')).toBeNull();
			expect(screen.getByText('the webhook thread').closest('[title="This thread was deleted"]')).toBeTruthy();
			expect(api.sessions).toHaveBeenCalledTimes(1);
		} finally {
			fetch.mockRestore();
		}
	});

	it('does not show Deleted when checking for a coordinator-started thread fails', async () => {
		const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
		client.setQueryData(['sessions'], { sessions: threads });
		api.sessions.mockRejectedValueOnce(new Error('Connection dropped'));
		const title = 'Build the report';
		const started = { type: 'dynamic-tool', toolName: 'start_thread', toolCallId: 'call-1', state: 'output-available', input: { title }, output: `Started "${title}" [id:report123]` };
		const agent = { messages: [{ id: 'a-1', role: 'assistant', display: 'visible', parts: [started] }], status: 'idle', historyReady: true, settlements: [], sendMessage: vi.fn(), refresh: () => {} };
		withRouter(() => {
			const { threads } = useThreads(space.id);
			return <ProjectFeed space={space} agent={agent as never} threads={threads} onStartingChange={() => {}} />;
		}, '/projects/space_1', client);
		const dispatch = await screen.findByRole('region', { name: 'Started a thread' });
		await waitFor(() => expect(client.getQueryState(['sessions'])?.status).toBe('error'));
		expect(within(dispatch).getByText('Starting')).toBeTruthy();
		expect(screen.queryByTitle('This thread was deleted')).toBeNull();
		api.sessions.mockResolvedValueOnce({ sessions: [...threads, thread({ id: 'report123', title })] });
		await act(() => client.invalidateQueries({ queryKey: ['sessions'] }));
		expect(await within(dispatch).findByRole('article', { name: title })).toBeTruthy();
	});

	it('shows a deleted thread the coordinator names as deleted, fades the messages only about it, and keeps a moved thread’s chip', async () => {
		api.sessions.mockResolvedValue({ sessions: [...threads, thread({ id: 'moved-away', title: 'Moved work', spaceId: 'space_2' })] });
		const report = (id: string, title: string) => ({ id: `r-${id}`, role: 'user', display: 'visible', submissionId: `s-${id}`, parts: [{ type: 'text', text: `<thread-reports>\n<thread id="${id}" title="${title}" state="idle"/>\n</thread-reports>` }] });
		const reply = (id: string, text: string) => ({ id: `a-${id}`, role: 'assistant', display: 'visible', submissionId: `s-${id}`, parts: [{ type: 'text', text }] });
		const started = { type: 'dynamic-tool', toolName: 'start_thread', toolCallId: 'call-1', state: 'output-available', input: { title: 'Gone thread' }, output: 'Started "Gone thread" [id:gone1234]' };
		const messages = [
			{ id: 'u-0', role: 'user', display: 'visible', submissionId: 's-0', parts: [{ type: 'text', text: 'Split it up' }] },
			{ id: 'a-0', role: 'assistant', display: 'visible', submissionId: 's-0', parts: [{ type: 'text', text: 'Starting one.' }, started] },
			report('gone1234', 'Gone thread'),
			reply('gone1234', 'Gone thread now returns invoices.'),
			report('moved-away', 'Moved work'),
			reply('moved-away', 'Moved work is done.'),
		];
		const agent = { messages, status: 'idle', historyReady: true, settlements: [], sendMessage: vi.fn(), refresh: () => {} };
		withRouter(() => <ProjectFeed space={space} agent={agent as never} threads={threads} onStartingChange={() => {}} />);
		const gone = (await screen.findByText(/now returns invoices/)).closest('p') as HTMLElement;
		expect(within(gone).queryByRole('button')).toBeNull();
		await waitFor(() => expect(gone.closest('[title="About a thread since deleted"]')).toBeTruthy());
		expect(within(gone).getByText('Gone thread').className).toContain('line-through');
		expect(gone.textContent).toContain('(deleted)');
		// The card the coordinator started it with stays, as a deleted row; that reply and your message it answered fade too, as they were only about it.
		const row = screen.getByText('Deleted').closest('[title="This thread was deleted"]') as HTMLElement;
		expect(row.textContent).toContain('Gone thread');
		expect(row.closest('[title="About a thread since deleted"]')).toBeTruthy();
		expect(screen.getByText('Split it up').closest('[title="About a thread since deleted"]')).toBeTruthy();
		const moved = screen.getByText(/is done/).closest('p') as HTMLElement;
		expect(await within(moved).findByRole('button', { name: 'Moved work' })).toBeTruthy();
		expect(moved.closest('[title="About a thread since deleted"]')).toBeNull();
	});

	it('keeps a report’s line when its turn failed, rather than folding it into the next reply, and folds one joined into a reply there', async () => {
		const reports = (id: string, threadId: string, title: string, state: string, asks = '') => ({ id, role: 'user', display: 'visible', submissionId: id, parts: [{ type: 'text', text: `<thread-reports>\n<thread id="${threadId}" title="${title}" state="${state}" asks="${asks}"/>\n</thread-reports>` }] });
		const messages = [
			reports('s-failed', 'asks', 'Pick a name', 'waiting', 'Billing or invoices?'),
			{ id: 'm-failed', role: 'assistant', display: 'visible', submissionId: 's-failed', settlement: { outcome: 'failed' }, parts: [{ type: 'text', text: 'The model is unavailable.' }] },
			{ id: 'u-next', role: 'user', display: 'visible', submissionId: 's-next', parts: [{ type: 'text', text: 'What is running?' }] },
			reports('s-joined', 'pr', 'Add the endpoint', 'review'),
			{ id: 'a-next', role: 'assistant', display: 'visible', submissionId: 's-next', parts: [{ type: 'text', text: 'Two threads are working.' }] },
		];
		const settlements = [
			{ submissionId: 's-failed', outcome: 'failed' },
			{ submissionId: 's-next', outcome: 'completed' },
			{ submissionId: 's-joined', outcome: 'completed', answeredBySubmissionId: 's-next' },
		];
		const agent = { messages, status: 'idle', historyReady: true, settlements, sendMessage: vi.fn(), refresh: () => {} };
		withRouter(() => <ProjectFeed space={space} agent={agent as never} threads={threads} onStartingChange={() => {}} />);
		const waiting = (await screen.findByText(/is waiting on you/)).closest('p') as HTMLElement;
		expect(waiting.textContent).toBe('Pick a name is waiting on you: Billing or invoices?');
		const answer = screen.getByText(/Two threads are working/).closest('p') as HTMLElement;
		expect(within(answer).queryByRole('button', { name: 'Pick a name' })).toBeNull();
		expect(within(answer).getByRole('button', { name: 'Add the endpoint' })).toBeTruthy();
		expect(screen.queryByText(/is ready for review/)).toBeNull();
	});

	it('keeps a report’s line when its turn failed or stopped after streaming some text, alone or joined to that turn', async () => {
		const reports = (id: string, threadId: string, title: string, state: string, asks = '') => ({ id, role: 'user', display: 'visible', submissionId: id, parts: [{ type: 'text', text: `<thread-reports>\n<thread id="${threadId}" title="${title}" state="${state}" asks="${asks}"/>\n</thread-reports>` }] });
		const messages = [
			reports('s-cut', 'asks', 'Pick a name', 'waiting', 'Billing or invoices?'),
			{ id: 'a-cut', role: 'assistant', display: 'visible', submissionId: 's-cut', parts: [{ type: 'text', text: 'Looking at what it asks' }] },
			{ id: 'f-cut', role: 'assistant', display: 'visible', submissionId: 's-cut', settlement: { outcome: 'failed' }, parts: [{ type: 'text', text: 'The model is unavailable.' }] },
			{ id: 'u-host', role: 'user', display: 'visible', submissionId: 's-host', parts: [{ type: 'text', text: 'What is running?' }] },
			reports('s-joined', 'pr', 'Add the endpoint', 'review'),
			{ id: 'a-host', role: 'assistant', display: 'visible', submissionId: 's-host', parts: [{ type: 'text', text: 'Two threads are' }] },
		];
		const settlements = [
			{ submissionId: 's-cut', outcome: 'failed' },
			{ submissionId: 's-host', outcome: 'aborted' },
			{ submissionId: 's-joined', outcome: 'aborted', answeredBySubmissionId: 's-host' },
		];
		const agent = { messages, status: 'idle', historyReady: true, settlements, sendMessage: vi.fn(), refresh: () => {} };
		withRouter(() => <ProjectFeed space={space} agent={agent as never} threads={threads} onStartingChange={() => {}} />);
		const waiting = (await screen.findByText(/is waiting on you/)).closest('p') as HTMLElement;
		expect(waiting.textContent).toBe('Pick a name is waiting on you: Billing or invoices?');
		expect(within(screen.getByText('Looking at what it asks').closest('p') as HTMLElement).queryByRole('button')).toBeNull();
		expect((screen.getByText(/is ready for review/).closest('p') as HTMLElement).textContent).toBe('Add the endpoint is ready for review');
		expect(within(screen.getByText('Two threads are').closest('p') as HTMLElement).queryByRole('button')).toBeNull();
	});

	it('shows the chip on its own when leading the reply would change its Markdown, so a tilde fence stays one code block', async () => {
		const messages = [
			{ id: 'r', role: 'user', display: 'visible', submissionId: 's', parts: [{ type: 'text', text: '<thread-reports>\n<thread id="pr" title="Add the endpoint" state="review"/>\n</thread-reports>' }] },
			{ id: 'a', role: 'assistant', display: 'visible', submissionId: 's', parts: [{ type: 'text', text: '~~~\nGET /invoices\n~~~\n\nThat route is live.' }] },
		];
		const agent = { messages, status: 'idle', historyReady: true, settlements: [{ submissionId: 's', outcome: 'completed' }], sendMessage: vi.fn(), refresh: () => {} };
		withRouter(() => <ProjectFeed space={space} agent={agent as never} threads={threads} onStartingChange={() => {}} />);
		const chip = await screen.findByRole('button', { name: 'Add the endpoint' });
		expect(document.body.textContent).not.toContain('~~~');
		expect(screen.getByText(/GET \/invoices/)).toBeTruthy();
		expect(screen.getByText(/GET \/invoices/).closest('p')).toBeNull();
		expect(chip.closest('p')?.textContent).toBe('Add the endpoint');
		expect(screen.getByText('That route is live.')).toBeTruthy();
	});

	it('names a reported thread where its title is, even after words whose lowercase changes length, and leaves the link beside it whole', async () => {
		const messages = [
			{ id: 'r', role: 'user', display: 'visible', submissionId: 's', parts: [{ type: 'text', text: '<thread-reports>\n<thread id="pr" title="Add the endpoint" state="review"/>\n</thread-reports>' }] },
			{ id: 'a', role: 'assistant', display: 'visible', submissionId: 's', parts: [{ type: 'text', text: 'İstanbul and İzmir: add the endpoint [status](https://example.com/status)' }] },
		];
		const agent = { messages, status: 'idle', historyReady: true, settlements: [{ submissionId: 's', outcome: 'completed' }], sendMessage: vi.fn(), refresh: () => {} };
		withRouter(() => <ProjectFeed space={space} agent={agent as never} threads={threads} onStartingChange={() => {}} />);
		const chip = await screen.findByRole('button', { name: 'add the endpoint' });
		const link = screen.getByRole('link', { name: 'status' });
		expect(link.getAttribute('href')).toBe('https://example.com/status');
		expect(chip.closest('p')?.textContent).toBe('İstanbul and İzmir: add the endpoint status');
	});

	it('leaves a link whose words hold a reported thread’s title as it was, and leads the reply with the chip instead', async () => {
		const messages = [
			{ id: 'r', role: 'user', display: 'visible', submissionId: 's', parts: [{ type: 'text', text: '<thread-reports>\n<thread id="pr" title="Add the endpoint" state="review"/>\n</thread-reports>' }] },
			{ id: 'a', role: 'assistant', display: 'visible', submissionId: 's', parts: [{ type: 'text', text: 'Read the [notes to add the endpoint safely](https://example.com/logs) and `add the endpoint` first.' }] },
		];
		const agent = { messages, status: 'idle', historyReady: true, settlements: [{ submissionId: 's', outcome: 'completed' }], sendMessage: vi.fn(), refresh: () => {} };
		withRouter(() => <ProjectFeed space={space} agent={agent as never} threads={threads} onStartingChange={() => {}} />);
		const link = await screen.findByRole('link', { name: 'notes to add the endpoint safely' });
		expect(link.getAttribute('href')).toBe('https://example.com/logs');
		const paragraph = link.closest('p') as HTMLElement;
		expect(paragraph.textContent?.startsWith('Add the endpoint Read the')).toBe(true);
		expect(paragraph.textContent).not.toContain('https://example.com');
		expect(within(paragraph).getByText('add the endpoint', { selector: 'code' })).toBeTruthy();
	});

	it('opens a new thread’s form inside the coordinator’s conversation, which stays in view', async () => {
		const agent = { messages: [{ id: 'm1', role: 'assistant', display: 'visible', parts: [{ type: 'text', text: 'The billing table is in.' }] }], status: 'idle', historyReady: true, settlements: [], sendMessage: vi.fn(), refresh: () => {} };
		const onStartingChange = vi.fn();
		withRouter(() => <ProjectFeed space={space} agent={agent as never} threads={threads} starting onStartingChange={onStartingChange} />);
		expect(await screen.findByText('New thread in Billing')).toBeTruthy();
		expect(screen.getByText('The billing table is in.')).toBeTruthy();
		expect(screen.getByRole('textbox', { name: /Tell the coordinator/ })).toBeTruthy();
		await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
		expect(onStartingChange).toHaveBeenCalledWith(false);
	});

	type Idea = { title: string; brief: string; repo?: string };
	const idea = (title: string, brief = `Do: ${title}`, repo?: string): Idea => ({ title, brief, ...(repo ? { repo } : {}) });
	const suggestCall = (id: string, input: unknown, state = 'output-available') => ({ id, role: 'assistant', display: 'visible', metadata: { startedAt: Date.parse('2026-10-05T00:00:00Z') }, parts: [{ type: 'dynamic-tool', toolName: 'suggest_threads', toolCallId: `call-${id}`, state, input, ...(state === 'output-error' ? { errorText: 'Invalid input' } : { output: 'Shown' }) }] });
	const suggest = (id: string, ideas: Array<string | Idea>) => suggestCall(id, { threads: ideas.map((item) => (typeof item === 'string' ? idea(item) : item)) });
	const startReport = (...started: Session[]) => ({
		id: `r-${started[0].id}`,
		role: 'user',
		display: 'visible',
		parts: [{ type: 'text', text: reportMessage(started.map((item) => reportLine(item as never, item.threadState ?? 'working', item.automationId ? { by: 'routine', routine: 'Nightly' } : { by: 'you', brief: item.brief! }))) }],
	});
	/** A thread made after every suggestion, as the task list gives it. */
	const made = (patch: Partial<Session>) => taskRows([thread({ id: 'deadbeef-1', createdAt: '2026-10-05T00:01:00Z', threadState: 'working', ...patch }) as never])[0] as unknown as Session;
	const suggesting = (messages: unknown[], listed: Session[] = threads, channel?: { id: string; name: string; archived: boolean }, project: Space = space) => {
		const agent = { messages, status: 'idle', historyReady: true, settlements: [], sendMessage: vi.fn(), refresh: () => {} };
		withRouter(() => <ProjectFeed space={project} channel={channel} agent={agent as never} threads={listed} onStartingChange={() => {}} />);
	};
	const shownIdeas = () => screen.queryAllByRole('region', { name: 'Suggested threads' }).map((card) => within(card).getAllByRole('listitem').map((row) => row.textContent!.replace(/^\d+|Start$/g, '')));

	it('drops suggestions the conversation says you started, but not ones suggested since', async () => {
		suggesting([
			suggest('a', ['Tax & totals']),
			suggest('b', ['Tax & totals', 'Nightly']),
			startReport(thread({ id: 'deadbeef-1', title: 'Tax & totals', brief: 'Do: Tax & totals' }), thread({ id: 'deadbee2-1', title: 'Nightly', brief: 'Do: Nightly', automationId: 'routine' })),
			suggest('c', ['Tax & totals']),
		]);
		await waitFor(() => expect(shownIdeas()).toEqual([['NightlyDo: Nightly'], ['Tax & totalsDo: Tax & totals']]));
	});

	it('keeps a suggestion that only shares its title with the one you started', async () => {
		suggesting([suggest('a', [idea('Update docs', 'The API docs'), idea('Update docs', 'The CLI docs')]), startReport(thread({ id: 'deadbeef-1', title: 'Update docs', brief: 'The API docs' }))]);
		await waitFor(() => expect(shownIdeas()).toEqual([['Update docsThe CLI docs']]));
	});

	it('matches a brief the report clipped, and marks neither of two that fit it', async () => {
		const long = `Rework\n\n${'the ledger '.repeat(80)}`;
		suggesting([
			suggest('a', [idea('Ledger', long), idea('Twins', `${long}one`), idea('Twins', `${long}two`)]),
			startReport(thread({ id: 'deadbeef-1', title: 'Ledger', brief: long }), thread({ id: 'deadbee2-1', title: 'Twins', brief: `${long}one` })),
		]);
		await waitFor(() => expect(shownIdeas().map((rows) => rows.map((row) => row.slice(0, 5)))).toEqual([['Twins', 'Twins']]));
	});

	it('tells the same work in two repositories apart by the started thread’s own', async () => {
		suggesting([suggest('a', [idea('Upgrade Node', 'Go to 24', 'demo'), idea('Upgrade Node', 'Go to 24', 'acme/web')]), startReport(thread({ id: 'deadbeef-1', title: 'Upgrade Node', brief: 'Go to 24' }))], [made({ title: 'Upgrade Node', repo: 'acme/web' })]);
		await waitFor(() => expect(shownIdeas()).toEqual([['Upgrade NodeGo to 24demo']]));
	});

	it('keeps a suggestion for the default repository when the same work starts in another repository or as a chat', async () => {
		const twoRepos: Space = {
			...space,
			repoIds: ['p1', 'p2'],
			repos: [
				{ id: 'p1', repoFullName: 'acme/default', defaultBranch: 'main' },
				{ id: 'p2', repoFullName: 'acme/other', defaultBranch: 'main' },
			],
		};
		suggesting(
			[
				suggest('a', [idea('Upgrade Node', 'Go to 24'), idea('Brainstorm', 'List ideas'), idea('Brainstorm', 'List ideas', 'chat'), idea('Default hit', 'Run lint')]),
				startReport(
					thread({ id: 'deadbeef-1', title: 'Upgrade Node', brief: 'Go to 24', repo: 'acme/other' }),
					thread({ id: 'deadbee2-1', title: 'Brainstorm', brief: 'List ideas', repo: '' }),
					thread({ id: 'deadbee3-1', title: 'Default hit', brief: 'Run lint', repo: 'acme/default' }),
				),
			],
			[
				made({ id: 'deadbeef-1', title: 'Upgrade Node', brief: 'Go to 24', repo: 'acme/other' }),
				made({ id: 'deadbee2-1', title: 'Brainstorm', brief: 'List ideas', repo: '' }),
				made({ id: 'deadbee3-1', title: 'Default hit', brief: 'Run lint', repo: 'acme/default' }),
			],
			undefined,
			twoRepos,
		);
		await waitFor(() => expect(shownIdeas()).toEqual([['Upgrade NodeGo to 24', 'BrainstormList ideas']]));
	});

	it('still matches a start report when a reply or failure arrived before the report was sent and the thread is gone', async () => {
		suggesting(
			[
				suggest('a', [idea('Update the CLI guide', 'Check every flag -> update docs.'), idea('Build binary', 'Compile release'), 'Keep me']),
				startReport(
					thread({ id: 'deadbeef-1', title: 'Update the CLI guide', brief: 'Check every flag -> update docs.', lastReply: 'The guide is up to date.', threadState: 'idle' }),
					thread({ id: 'deadbee2-1', title: 'Build binary', brief: 'Compile release', status: 'error', errorMessage: 'No sandbox', threadState: 'waiting' }),
				),
			],
			[],
		);
		await waitFor(() => expect(shownIdeas()).toEqual([['Keep meDo: Keep me']]));
	});

	it('drops a suggestion whose thread is listed before its start is reported', async () => {
		const long = 'Move every invoice. '.repeat(30);
		suggesting([suggest('a', ['Queued', 'Running', idea('Long', long), 'Other'])], [
			made({ id: 'one-111', title: 'Queued', brief: 'Do: Queued' }), made({ id: 'two-222', title: 'Running', lastInput: 'Do: Running' }), made({ id: 'three-3', title: 'Long', handingBrief: long }),
		]);
		await waitFor(() => expect(shownIdeas()).toEqual([['OtherDo: Other']]));
	});

	it('keeps a suggestion when the listed thread is older, a routine’s, about other work or in another channel', async () => {
		api.spaceChannels.mockResolvedValue({ groups: [], channels: [], threads: { 'here-11': 'ch_a', 'there-1': 'ch_b', 'old-111': 'ch_a', 'auto-11': 'ch_a', 'else-11': 'ch_a' }, todos: {} });
		suggesting([suggest('a', ['Here', 'There', 'Old', 'Auto', 'Else'])], [
			made({ id: 'here-11', title: 'Here', brief: 'Do: Here' }),
			made({ id: 'there-1', title: 'There', brief: 'Do: There' }),
			made({ id: 'old-111', title: 'Old', brief: 'Do: Old', createdAt: '2026-10-04T00:00:00Z' }),
			made({ id: 'auto-11', title: 'Auto', brief: 'Do: Auto', automationId: 'routine' }),
			made({ id: 'else-11', title: 'Else', brief: 'Something else' }),
		], { id: 'ch_a', name: 'api', archived: false });
		await waitFor(() => expect(shownIdeas()).toEqual([['ThereDo: There', 'OldDo: Old', 'AutoDo: Auto', 'ElseDo: Else']]));
	});

	it.each([{ threads: { title: 'Not an array' } }, { threads: [null, 'words', { title: 'No brief' }, { title: 7, brief: 'x' }] }, null])('still shows the conversation beside a malformed suggestion: %j', async (input) => {
		suggesting([suggestCall('bad', input, 'output-error'), suggest('a', ['Good']), { id: 'm', role: 'assistant', display: 'visible', parts: [{ type: 'text', text: 'Pick one.' }] }]);
		expect(await screen.findByText('Pick one.')).toBeTruthy();
		expect(shownIdeas()).toEqual([['GoodDo: Good']]);
	});

	it('removes each suggestion as it starts, and keeps one that could not start with the reason', async () => {
		suggesting([suggest('a', ['First', 'Second'])]);
		const card = within(await screen.findByRole('region', { name: 'Suggested threads' }));
		await userEvent.click(card.getAllByRole('button', { name: 'Start' })[0]);
		await waitFor(() => expect(card.queryByText('First')).toBeNull());
		expect(card.getByText('1 proposed')).toBeTruthy();
		api.startThread.mockRejectedValueOnce(new Error('The project is archived'));
		await userEvent.click(card.getByRole('button', { name: 'Start' }));
		expect((await card.findByRole('alert')).textContent).toBe('The project is archived');
		await userEvent.click(card.getByRole('button', { name: 'Start' }));
		await waitFor(() => expect(screen.queryByRole('region', { name: 'Suggested threads' })).toBeNull());
	});

	it('folds a message the coordinator sent a thread into one line that opens to the message', async () => {
		const message = 'New follow-up: check the latest pull from main.\n\nCompare it with the current visual reply pipeline.';
		const parts = [
			{ type: 'dynamic-tool', toolName: 'message_thread', toolCallId: 'c1', state: 'output-available', input: { thread: 'pr', message }, output: 'Sent' },
			{ type: 'text', text: 'Sent it on.' },
		];
		const agent = { messages: [{ id: 'm1', role: 'assistant', display: 'visible', parts }], status: 'idle', historyReady: true, settlements: [], sendMessage: vi.fn(), refresh: () => {} };
		withRouter(() => <ProjectFeed space={space} agent={agent as never} threads={threads} onStartingChange={() => {}} />);
		const line = await screen.findByRole('button', { name: `Sent to ${threads[2].title}` });
		expect(line.getAttribute('aria-expanded')).toBe('false');
		expect(screen.queryByText(/Compare it with the current/)).toBeNull();
		await userEvent.click(line);
		expect(screen.getByText(/Compare it with the current/)).toBeTruthy();
		expect(screen.getByRole('button', { name: 'Open the thread' })).toBeTruthy();
	});

	it('draws a thread named in a reply as a chip that opens it', async () => {
		const router = withRouter(() => (
			<InlineLinks.Provider value={(href, children) => (href === '#thread-asks' ? <ThreadChip thread={threads[0]}>{children}</ThreadChip> : null)}>
				<Markdown text="Waiting on [Pick a name](#thread-asks) before the rest; see [docs](https://example.com)." />
			</InlineLinks.Provider>
		));
		const chip = await screen.findByRole('button', { name: 'Pick a name' });
		expect(chip.querySelector('[data-glyph="waiting"]')).toBeTruthy();
		expect(screen.getByRole('link', { name: 'docs' }).getAttribute('href')).toBe('https://example.com');
		await userEvent.click(chip);
		await waitFor(() => expect(router.state.location.pathname).toBe('/projects/space_1/threads/asks'));
	});

	const gateway = { id: 'openrouter/test/cheap', name: 'Gateway', vendor: 'Test', description: '', createdAt: 0, contextLength: 128000, maxOutput: null, price: { input: 1, output: 2 }, vision: true, reasoning: ['low', 'high'], defaultReasoning: 'high' };
	it('saves coordinator routing immediately, preserving effort and thread defaults', async () => {
		api.models.mockResolvedValueOnce({ models: [gateway], default: gateway.id } as never);
		api.editSpace.mockResolvedValueOnce({ ...space, coordinatorModel: `${gateway.id}#sort=price`, coordinatorReasoning: 'low' });
		const agent = { messages: [], status: 'idle', historyReady: true, error: undefined, failedSends: [], settlements: [], sendMessage: vi.fn(), refresh: () => {} };
		withRouter(() => <ProjectFeed space={{ ...space, coordinatorModel: gateway.id, coordinatorReasoning: 'low' }} agent={agent as never} threads={[]} onStartingChange={() => {}} />);
		await userEvent.click(await screen.findByRole('button', { name: /^Model and reasoning/ }));
		await userEvent.click(await screen.findByRole('button', { name: 'Routing: Auto' }));
		await userEvent.click(screen.getByRole('button', { name: /Price/ }));
		await waitFor(() => expect(api.editSpace).toHaveBeenCalledWith('space_1', { coordinatorModel: `${gateway.id}#sort=price`, coordinatorReasoning: 'low' }));
	});

	it('keeps routing local to a new thread and submits it without changing project defaults', async () => {
		api.models.mockResolvedValueOnce({ models: [gateway], default: gateway.id } as never);
		withRouter(() => <NewThreadForm space={{ ...space, threadModel: `${gateway.id}#sort=price` }} onDone={() => {}} />);
		await userEvent.click(await screen.findByRole('button', { name: /^Model and reasoning/ }));
		await userEvent.click(await screen.findByRole('button', { name: 'Routing: Price' }));
		await userEvent.click(screen.getByRole('button', { name: /Latency/ }));
		await userEvent.keyboard('{Escape}');
		expect(api.editSpace).not.toHaveBeenCalled();
		await userEvent.type(screen.getByRole('textbox', { name: /What should this thread do/ }), 'Do work');
		await userEvent.click(screen.getByRole('button', { name: 'Start thread' }));
		await waitFor(() => expect(api.startThread).toHaveBeenCalledWith('space_1', expect.objectContaining({ model: `${gateway.id}#sort=latency` })));
	});

	it('saves a project routine route only when its form is submitted', async () => {
		api.models.mockResolvedValueOnce({ models: [gateway], default: gateway.id } as never);
		api.spaceAutomations.mockResolvedValueOnce({ automations: [] });
		withRouter(() => <ProjectRoutines space={space} threads={[]} />);
		await userEvent.click(await screen.findByRole('button', { name: 'New routine' }));
		await userEvent.click(screen.getByRole('button', { name: /^Model and reasoning/ }));
		await userEvent.click(await screen.findByRole('button', { name: 'Routing: Auto' }));
		await userEvent.click(screen.getByRole('button', { name: /Throughput/ }));
		await userEvent.keyboard('{Escape}');
		expect(api.addSpaceAutomation).not.toHaveBeenCalled();
		await userEvent.type(screen.getByRole('textbox', { name: 'Instructions' }), 'Review the project');
		await userEvent.click(screen.getByRole('button', { name: 'Add routine' }));
		await waitFor(() => expect(api.addSpaceAutomation).toHaveBeenCalledWith('space_1', expect.objectContaining({ model: `${gateway.id}#sort=throughput` })));
	});

	it('starts a project without repositories on threads with none, named as chats', async () => {
		const bare: Space = { ...space, repoIds: [], repos: [] };
		const router = withRouter(() => (
			<div>
				<ThreadRow thread={thread({ id: 'chat', title: 'Compare vendors', projectId: null, repo: '' })} />
				<NewThreadForm space={bare} onDone={() => {}} />
			</div>
		));
		expect(await screen.findByRole('article', { name: 'Compare vendors' })).toBeTruthy();
		expect(screen.getByRole('button', { name: /No repository/ })).toBeTruthy();
		expect(screen.queryByRole('button', { name: /Plan/ })).toBeNull();
		await userEvent.type(screen.getByRole('textbox', { name: /works without a repository/ }), 'Compare the pricing pages');
		await userEvent.click(screen.getByRole('button', { name: 'Start thread' }));
		// It opens at once, by the id the page chose, while the server makes it.
		await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/projects\/space_1\/threads\/[0-9a-f-]{36}$/));
		const id = router.state.location.pathname.split('/').pop();
		await waitFor(() => expect(api.startThread).toHaveBeenCalledWith('space_1', expect.objectContaining({ id, brief: 'Compare the pricing pages', projectId: null, planMode: false })));
	});

	it('attaches files to the coordinator: saved to the project Library and sent with what they say', async () => {
		const sendMessage = vi.fn(async () => undefined);
		const agent = { messages: [], status: 'idle', historyReady: true, error: undefined, failedSends: [], settlements: [], sendMessage, refresh: () => {} };
		withRouter(() => <ProjectFeed space={space} agent={agent as never} threads={[]} onStartingChange={() => {}} />);
		const box = await screen.findByRole('textbox', { name: /Tell the coordinator/ });
		fireEvent.paste(box, { clipboardData: { files: [new File(['%PDF'], 'brief.pdf', { type: 'application/pdf' })], getData: () => '' } });
		expect(await screen.findByText('brief.pdf')).toBeTruthy();
		api.attachToProject.mockResolvedValueOnce({ name: 'brief.pdf', path: 'brief.pdf', size: 4, kind: 'PDF', text: 'Ship in May.', cut: null });
		await userEvent.type(box, 'Plan this{Enter}');
		await waitFor(() => expect(sendMessage).toHaveBeenCalled());
		expect(api.attachToProject).toHaveBeenCalledWith('space_1', expect.any(File));
		expect(sendMessage).toHaveBeenCalledWith('Plan this\n\n<attachment name="brief.pdf" path="brief.pdf" kind="PDF" size="4" library="project">\nShip in May.\n</attachment>');
	});

	it('immediately echoes a command while its definition is loading, then hands the expanded text to Flue', async () => {
		let loaded!: (result: { commands: Array<{ name: string; prompt: string }> }) => void;
		api.commands.mockImplementationOnce(() => new Promise((resolve) => { loaded = resolve; }));
		const sendMessage = vi.fn(async () => undefined);
		const agent = { messages: [], status: 'idle', historyReady: true, settlements: [], sendMessage, refresh: () => {} };
		withRouter(() => <ProjectFeed space={space} agent={agent as never} threads={[]} onStartingChange={() => {}} />);
		const box = await screen.findByRole('textbox', { name: /Tell the coordinator/ });
		await userEvent.type(box, '/plan invoices{Enter}');
		const preparing = await screen.findByText('Preparing message');
		expect(preparing.closest('[aria-busy]')?.textContent).toContain('/plan invoices');
		expect(sendMessage).not.toHaveBeenCalled();
		await act(() => loaded({ commands: [{ name: 'plan', prompt: 'Plan $ARGUMENTS' }] }));
		expect(sendMessage).toHaveBeenCalledExactlyOnceWith('Plan invoices');
		expect(screen.queryByText('Preparing message')).toBeNull();
	});

	it('keeps a newer draft and attachments when an earlier coordinator send fails', async () => {
		let reject!: (error: Error) => void;
		api.attachToProject.mockImplementationOnce(() => new Promise((_resolve, fail) => { reject = fail; }));
		const agent = { messages: [], status: 'idle', historyReady: true, error: undefined, failedSends: [], settlements: [], sendMessage: vi.fn(), refresh: () => {} };
		withRouter(() => <ProjectFeed space={space} agent={agent as never} threads={[]} onStartingChange={() => {}} />);
		const box = await screen.findByRole('textbox', { name: /Tell the coordinator/ });
		fireEvent.paste(box, { clipboardData: { files: [new File(['old'], 'old.pdf', { type: 'application/pdf' })], getData: () => '' } });
		await userEvent.type(box, 'Earlier message{Enter}');
		await waitFor(() => expect(api.attachToProject).toHaveBeenCalled());
		await userEvent.type(box, 'New draft');
		fireEvent.paste(box, { clipboardData: { files: [new File(['new'], 'new.pdf', { type: 'application/pdf' })], getData: () => '' } });
		reject(new Error('Upload failed'));
		await screen.findByText('Not sent: Upload failed');
		expect(box.textContent).toBe('Earlier message\n\nNew draft');
		expect(screen.getByText('old.pdf')).toBeTruthy();
		expect(screen.getByText('new.pdf')).toBeTruthy();
	});

	it('retries recovered images and files with distinct normalized upload paths', async () => {
		let reject!: (error: Error) => void;
		api.attachToProject.mockImplementationOnce(() => new Promise((_resolve, fail) => { reject = fail; }));
		const sendMessage = vi.fn(async (_text: string, _options?: unknown) => undefined);
		const agent = { messages: [], status: 'idle', historyReady: true, error: undefined, failedSends: [], settlements: [], sendMessage, refresh: () => {} };
		withRouter(() => <ProjectFeed space={space} agent={agent as never} threads={[]} onStartingChange={() => {}} />);
		const box = await screen.findByRole('textbox', { name: /Tell the coordinator/ });
		fireEvent.paste(box, { clipboardData: { files: [new File(['old image'], 'photo.png', { type: 'image/png' })], getData: () => '' } });
		await screen.findByRole('button', { name: 'Remove photo.png' });
		await userEvent.type(box, 'First message{Enter}');
		await waitFor(() => expect(api.attachToProject).toHaveBeenCalledTimes(1));
		fireEvent.paste(box, { clipboardData: { files: [new File(['new image'], 'photo.png', { type: 'image/png' }), new File(['file'], 'photo.png', { type: 'application/pdf' }), new File(['unsafe'], 'a?.pdf', { type: 'application/pdf' }), new File(['safe'], 'a_.pdf', { type: 'application/pdf' })], getData: () => '' } });
		await screen.findByText('a_-2.pdf');
		reject(new Error('Upload failed'));
		await screen.findByText('Not sent: Upload failed');
		expect(screen.getAllByRole('button', { name: 'Remove photo.png' })).toHaveLength(3);
		api.attachToProject.mockImplementation(async (_id: string, file: File) => ({ name: file.name, path: file.name, size: file.size, kind: 'file', text: await file.text(), cut: null }));
		await userEvent.click(screen.getByRole('button', { name: 'Send message' }));
		await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
		const files = api.attachToProject.mock.calls.slice(1).map((call) => call[1] as File);
		expect(files.map((file) => file.name)).toEqual(['photo.png', 'photo-2.png', 'photo-3.png', 'a_.pdf', 'a_-2.pdf']);
		expect(await Promise.all(files.map((file) => file.text()))).toEqual(['old image', 'new image', 'file', 'unsafe', 'safe']);
		const [message, options] = sendMessage.mock.calls[0] as [string, { images: Array<{ filename: string }> }];
		expect(options.images.map((image) => image.filename)).toEqual(['photo.png', 'photo-2.png']);
		for (const file of files) expect(message).toContain(`path="${file.name}"`);
	});

	it('previews attached images in the new thread composer, uploads original File objects directly, and puts them in its brief', async () => {
		const atobSpy = vi.spyOn(globalThis, 'atob');
		try {
			withRouter(() => <NewThreadForm space={space} onDone={() => {}} />);
			const box = await screen.findByRole('textbox', { name: /What should this thread do/ });
			const image = new File(['png'], 'mock.png', { type: 'image/png' });
			const spec = new File(['spec'], 'spec.txt', { type: 'text/plain' });
			fireEvent.paste(box, {
				clipboardData: {
					files: [image, spec],
					getData: () => '',
				},
			});
			const preview = await screen.findByRole('img', { name: 'mock.png' });
			expect(preview.getAttribute('src')).toMatch(/^data:image\/png;base64,/);
			expect(screen.queryByText('mock.png')).toBeNull();
			expect(screen.getByText('spec.txt')).toBeTruthy();
			api.attachToProject
				.mockResolvedValueOnce({ name: 'mock.png', path: 'mock.png', size: 3, kind: 'PNG image', text: null, cut: null })
				.mockResolvedValueOnce({ name: 'spec.txt', path: 'spec.txt', size: 4, kind: 'text', text: 'spec', cut: null });
			await userEvent.type(box, 'Build this screen');
			await userEvent.click(screen.getByRole('button', { name: 'Start thread' }));
			await waitFor(() => expect(api.startThread).toHaveBeenCalled());
			expect(atobSpy).not.toHaveBeenCalled();
			expect(api.attachToProject.mock.calls[0]?.[1]).toBe(image);
			expect(api.attachToProject.mock.calls[1]?.[1]).toBe(spec);
			const brief = (api.startThread.mock.calls[0] as unknown as [string, { brief: string }])[1].brief;
			expect(brief).toMatch(/^Build this screen\n\n<attachment name="mock\.png" path="mock\.png" kind="PNG image" size="3" library="project">/);
			expect(brief).toContain('<attachment name="spec.txt" path="spec.txt" kind="text" size="4" library="project">');
		} finally {
			atobSpy.mockRestore();
		}
	});

	it('previews the first four PNGs and retains overflow PNGs as Library attachments so all five upload', async () => {
		withRouter(() => <NewThreadForm space={space} onDone={() => {}} />);
		const box = await screen.findByRole('textbox', { name: /What should this thread do/ });
		const pngs = Array.from({ length: 5 }, (_, index) => new File([`png-${index + 1}`], `shot-${index + 1}.png`, { type: 'image/png' }));
		fireEvent.paste(box, {
			clipboardData: {
				files: pngs,
				getData: () => '',
			},
		});
		await waitFor(() => expect(screen.getAllByRole('img')).toHaveLength(4));
		expect(screen.getByText('shot-5.png')).toBeTruthy();
		expect(screen.queryByText(/Up to 4 images/)).toBeNull();
		for (const file of pngs) {
			api.attachToProject.mockResolvedValueOnce({ name: file.name, path: file.name, size: file.size, kind: 'PNG image', text: null, cut: null });
		}
		await userEvent.type(box, 'Inspect all five');
		await userEvent.click(screen.getByRole('button', { name: 'Start thread' }));
		await waitFor(() => expect(api.startThread).toHaveBeenCalled());
		expect(api.attachToProject).toHaveBeenCalledTimes(5);
		const uploaded = api.attachToProject.mock.calls.map((call) => call[1] as File);
		expect(uploaded).toEqual(pngs);
		const brief = (api.startThread.mock.calls[0] as unknown as [string, { brief: string }])[1].brief;
		for (const file of pngs) expect(brief).toContain(`path="${file.name}"`);
	});

	it('allocates preview and file slots atomically across overlapping PNG reads without dropping files', async () => {
		const pending: Array<() => void> = [];
		const OriginalFileReader = globalThis.FileReader;
		class DeferredFileReader {
			result: string | ArrayBuffer | null = null;
			onload: (() => void) | null = null;
			onerror: (() => void) | null = null;
			readAsDataURL(file: File) {
				pending.push(() => {
					this.result = `data:${file.type || 'image/png'};base64,cG5n`;
					this.onload?.();
				});
			}
		}
		vi.stubGlobal('FileReader', DeferredFileReader);
		try {
			withRouter(() => <NewThreadForm space={space} onDone={() => {}} />);
			const box = await screen.findByRole('textbox', { name: /What should this thread do/ });
			const batch1 = Array.from({ length: 3 }, (_, i) => new File([`a-${i}`], `batch1-${i + 1}.png`, { type: 'image/png' }));
			const batch2 = Array.from({ length: 3 }, (_, i) => new File([`b-${i}`], `batch2-${i + 1}.png`, { type: 'image/png' }));
			fireEvent.paste(box, { clipboardData: { files: batch1, getData: () => '' } });
			fireEvent.paste(box, { clipboardData: { files: batch2, getData: () => '' } });
			expect(pending).toHaveLength(6);
			// Resolve both overlapping batches in the same tick before React commits either one.
			while (pending.length) pending.shift()!();
			await waitFor(() => expect(screen.getAllByRole('img')).toHaveLength(4));
			expect(screen.getByText('batch2-2.png')).toBeTruthy();
			expect(screen.getByText('batch2-3.png')).toBeTruthy();
			expect(screen.queryByText(/Up to 4 images/)).toBeNull();
			for (const file of [...batch1, ...batch2]) {
				api.attachToProject.mockResolvedValueOnce({ name: file.name, path: file.name, size: file.size, kind: 'PNG image', text: null, cut: null });
			}
			await userEvent.type(box, 'Check all six');
			await userEvent.click(screen.getByRole('button', { name: 'Start thread' }));
			await waitFor(() => expect(api.startThread).toHaveBeenCalled());
			expect(api.attachToProject).toHaveBeenCalledTimes(6);
		} finally {
			vi.stubGlobal('FileReader', OriginalFileReader);
		}
	});

	it('keeps ordinary files in selection order so overflow PNGs never displace earlier text files', async () => {
		withRouter(() => <NewThreadForm space={space} onDone={() => {}} />);
		const box = await screen.findByRole('textbox', { name: /What should this thread do/ });
		const texts = Array.from({ length: 10 }, (_, i) => new File([`t-${i}`], `doc-${i + 1}.txt`, { type: 'text/plain' }));
		const pngs = Array.from({ length: 5 }, (_, i) => new File([`p-${i}`], `img-${i + 1}.png`, { type: 'image/png' }));
		fireEvent.paste(box, { clipboardData: { files: [...texts, ...pngs], getData: () => '' } });
		await waitFor(() => expect(screen.getAllByRole('img')).toHaveLength(4));
		for (const file of texts) expect(screen.getByText(file.name)).toBeTruthy();
		expect(screen.queryByText('img-5.png')).toBeNull();
		expect(screen.getByText('Up to 10 files per message.')).toBeTruthy();
	});

	it('isolates an unreadable image preview failure while keeping the rest of the batch', async () => {
		const OriginalFileReader = globalThis.FileReader;
		class PartiallyFailingFileReader {
			result: string | ArrayBuffer | null = null;
			error: Error | null = null;
			onload: (() => void) | null = null;
			onerror: (() => void) | null = null;
			readAsDataURL(file: File) {
				queueMicrotask(() => {
					if (file.name === 'broken.png') {
						this.error = new Error('unreadable');
						this.onerror?.();
					} else {
						this.result = 'data:image/png;base64,cG5n';
						this.onload?.();
					}
				});
			}
		}
		vi.stubGlobal('FileReader', PartiallyFailingFileReader);
		try {
			withRouter(() => <NewThreadForm space={space} onDone={() => {}} />);
			const box = await screen.findByRole('textbox', { name: /What should this thread do/ });
			fireEvent.paste(box, {
				clipboardData: {
					files: [
						new File(['bad'], 'broken.png', { type: 'image/png' }),
						new File(['ok'], 'good.png', { type: 'image/png' }),
						new File(['hello'], 'valid.txt', { type: 'text/plain' }),
					],
					getData: () => '',
				},
			});
			expect(await screen.findByRole('img', { name: 'good.png' })).toBeTruthy();
			expect(screen.getByText('valid.txt')).toBeTruthy();
			expect(screen.getByText(/Could not read broken\.png\./)).toBeTruthy();
		} finally {
			vi.stubGlobal('FileReader', OriginalFileReader);
		}
	});

	it('preserves a failed preview warning when a concurrent valid read resolves afterwards, and clears it on a subsequent action', async () => {
		const pending = new Map<string, () => void>();
		const OriginalFileReader = globalThis.FileReader;
		class ControlledFileReader {
			result: string | ArrayBuffer | null = null;
			error: Error | null = null;
			onload: (() => void) | null = null;
			onerror: (() => void) | null = null;
			readAsDataURL(file: File) {
				pending.set(file.name, () => {
					if (file.name === 'broken.png') {
						this.error = new Error('unreadable');
						this.onerror?.();
					} else {
						this.result = 'data:image/png;base64,cG5n';
						this.onload?.();
					}
				});
			}
		}
		vi.stubGlobal('FileReader', ControlledFileReader);
		try {
			withRouter(() => <NewThreadForm space={space} onDone={() => {}} />);
			const box = await screen.findByRole('textbox', { name: /What should this thread do/ });
			fireEvent.paste(box, { clipboardData: { files: [new File(['bad'], 'broken.png', { type: 'image/png' })], getData: () => '' } });
			fireEvent.paste(box, { clipboardData: { files: [new File(['ok'], 'valid.png', { type: 'image/png' })], getData: () => '' } });
			expect(pending.has('broken.png')).toBe(true);
			expect(pending.has('valid.png')).toBe(true);

			// Resolve the failing batch first and the valid concurrent batch second before React commits.
			pending.get('broken.png')!();
			pending.get('valid.png')!();

			expect(await screen.findByRole('img', { name: 'valid.png' })).toBeTruthy();
			expect(screen.getByText(/Could not read broken\.png\./)).toBeTruthy();

			// A new attachment action after both overlapping reads settled clears the previous warning.
			fireEvent.paste(box, { clipboardData: { files: [new File(['clean'], 'notes.txt', { type: 'text/plain' })], getData: () => '' } });
			expect(await screen.findByText('notes.txt')).toBeTruthy();
			expect(screen.queryByText(/Could not read broken\.png\./)).toBeNull();
		} finally {
			vi.stubGlobal('FileReader', OriginalFileReader);
		}
	});

	it('applies remaining ordinary-file capacity at commit time when an existing chip is removed while an image preview loads', async () => {
		let finishPng: (() => void) | null = null;
		const OriginalFileReader = globalThis.FileReader;
		class DeferredPngReader {
			result: string | ArrayBuffer | null = null;
			onload: (() => void) | null = null;
			onerror: (() => void) | null = null;
			readAsDataURL() {
				finishPng = () => {
					this.result = 'data:image/png;base64,cG5n';
					this.onload?.();
				};
			}
		}
		vi.stubGlobal('FileReader', DeferredPngReader);
		try {
			withRouter(() => <NewThreadForm space={space} onDone={() => {}} />);
			const box = await screen.findByRole('textbox', { name: /What should this thread do/ });
			const existing = Array.from({ length: 10 }, (_, i) => new File([`f-${i}`], `file-${i + 1}.txt`, { type: 'text/plain' }));
			fireEvent.paste(box, { clipboardData: { files: existing, getData: () => '' } });
			expect(await screen.findByText('file-10.txt')).toBeTruthy();

			// With 10 file chips attached, pick a PNG + replacement text file together.
			fireEvent.paste(box, {
				clipboardData: {
					files: [
						new File(['png'], 'shot.png', { type: 'image/png' }),
						new File(['new'], 'replacement.txt', { type: 'text/plain' }),
					],
					getData: () => '',
				},
			});
			expect(finishPng).not.toBeNull();

			// Remove an existing file chip while the PNG preview is still loading.
			fireEvent.click(screen.getByRole('button', { name: 'Remove file-10.txt' }));
			expect(screen.queryByText('file-10.txt')).toBeNull();

			// Once the PNG read resolves, both shot.png and replacement.txt attach with no file-limit warning.
			finishPng!();
			expect(await screen.findByRole('img', { name: 'shot.png' })).toBeTruthy();
			expect(screen.getByText('replacement.txt')).toBeTruthy();
			expect(screen.queryByText(/Up to 10 files/)).toBeNull();
		} finally {
			vi.stubGlobal('FileReader', OriginalFileReader);
		}
	});

	it('lists threads in the project sidebar by state, needs-you first, done folded', async () => {
		withRouter(() => <ProjectSidebarBody spaceId="space_1" onNavigate={() => {}} />);
		await screen.findByText('Pick a name');
		expect(within(screen.getByRole('link', { name: /Add the endpoint/ })).getByLabelText('Pull request #12 open · checks pass').textContent).toBe('#12');
		const sections = screen.getAllByRole('region').map((region) => region.getAttribute('aria-label'));
		expect(sections).toEqual(['Waiting on you', 'Working', 'Ready for review', 'Done']);
		expect(screen.queryByText('Old cleanup')).toBeNull();
		await userEvent.click(within(screen.getByRole('region', { name: 'Done' })).getByRole('button'));
		expect(screen.getByText('Old cleanup')).toBeTruthy();
		expect(screen.getByRole('link', { name: /Coordinator/ }).getAttribute('aria-current')).toBe('page');
	});

	it('toggles compact view from the project sidebar filter menu and keeps attention cues', async () => {
		const failing = thread({
			id: 'red',
			title: 'Fix failing checks',
			threadState: 'waiting',
			prUrl: 'https://github.com/acme/demo/pull/7',
			pullRequest: { state: 'open', checks: 'failed', runs: [] },
		});
		const conflicted = thread({
			id: 'conflict',
			title: 'Resolve landing conflict',
			threadState: 'landing',
			prUrl: 'https://github.com/acme/demo/pull/9',
			pullRequest: { state: 'open', checks: 'passed', approved: true, conflicts: true, runs: [] },
		});
		api.sessions.mockResolvedValue({ sessions: [...threads, failing, conflicted] });
		withRouter(() => <ProjectSidebarBody spaceId="space_1" onNavigate={() => {}} />);
		await screen.findByText('Pick a name');

		const prRow = () => screen.getByRole('link', { name: /Add the endpoint/ });
		const waitingRow = () => screen.getByRole('link', { name: /Pick a name/ });
		const failingRow = () => screen.getByRole('link', { name: /Fix failing checks/ });
		const conflictRow = () => screen.getByRole('link', { name: /Resolve landing conflict/ });

		expect(within(prRow()).getByLabelText('Pull request #12 open · checks pass')).toBeTruthy();
		expect(within(waitingRow()).getByText('Billing or invoices?')).toBeTruthy();

		await userEvent.click(screen.getByRole('button', { name: 'Filter threads' }));
		const toggle = screen.getByRole('menuitemcheckbox', { name: 'Compact view' });
		expect(toggle.getAttribute('aria-checked')).toBe('false');
		await userEvent.click(toggle);
		// Clicking keeps the filter menu open, matching the homepage sidebar view menu.
		expect(screen.getByRole('menuitemcheckbox', { name: 'Compact view' }).getAttribute('aria-checked')).toBe('true');
		expect(JSON.parse(localStorage.getItem('anton.sidebarView') ?? '{}')).toMatchObject({ compact: true });
		await userEvent.keyboard('{Escape}');

		expect(within(prRow()).queryByLabelText('Pull request #12 open · checks pass')).toBeNull();
		expect(within(waitingRow()).queryByText('Billing or invoices?')).toBeNull();
		expect(within(waitingRow()).getByRole('img', { name: 'Waiting on you' })).toBeTruthy();
		const failingDot = within(failingRow()).getByRole('img', { name: 'Checks failing on #7' });
		expect(failingDot.style.background).toBe(prTone('failing'));
		const conflictDot = within(conflictRow()).getByRole('img', { name: 'Merge conflicts on #9' });
		expect(conflictDot.style.background).toBe(prTone('conflicts'));

		// Clearing active filters leaves compact view enabled.
		await userEvent.click(screen.getByRole('button', { name: 'Filter threads' }));
		await userEvent.click(screen.getByRole('menuitem', { name: /Pull request/ }));
		await userEvent.click(await screen.findByRole('menuitem', { name: /Open/ }));
		await userEvent.keyboard('{Escape}');
		await userEvent.click(screen.getByRole('button', { name: 'Filter threads' }));
		await userEvent.click(screen.getByRole('menuitem', { name: 'Clear filters' }));
		expect(within(prRow()).queryByLabelText('Pull request #12 open · checks pass')).toBeNull();
		expect(JSON.parse(localStorage.getItem('anton.sidebarView') ?? '{}')).toMatchObject({ compact: true });

		// Toggling compact view back off restores subtitles and persists the preference.
		await userEvent.click(screen.getByRole('button', { name: 'Filter threads' }));
		await userEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Compact view' }));
		await userEvent.keyboard('{Escape}');
		expect(within(prRow()).getByLabelText('Pull request #12 open · checks pass')).toBeTruthy();
		expect(within(waitingRow()).getByText('Billing or invoices?')).toBeTruthy();
		expect(JSON.parse(localStorage.getItem('anton.sidebarView') ?? '{}')).toMatchObject({ compact: false });
	});

	it('clears the thread search query when switching spaces without a reset effect', async () => {
		const space2: Space = { ...space, id: 'space_2', name: 'Docs' };
		const docsThread = thread({ id: 'docs_1', spaceId: 'space_2', projectId: 'space_2', title: 'Write migration guide', threadState: 'working' });
		api.spaces.mockResolvedValue({ spaces: [space, space2] });
		api.sessions.mockResolvedValue({ sessions: [...threads, docsThread] });

		function SidebarHarness() {
			const [spaceId, setSpaceId] = useState('space_1');
			return (
				<>
					<button type="button" onClick={() => setSpaceId('space_2')}>Switch space</button>
					<ProjectSidebarBody spaceId={spaceId} onNavigate={() => {}} />
				</>
			);
		}

		withRouter(() => <SidebarHarness />);
		await screen.findByText('Pick a name');

		await userEvent.click(screen.getByRole('button', { name: 'Search threads' }));
		const searchInput = screen.getByPlaceholderText('Search threads') as HTMLInputElement;
		await userEvent.type(searchInput, 'Pick');
		expect(searchInput.value).toBe('Pick');
		await waitFor(() => expect(screen.queryByText('Add the endpoint')).toBeNull());
		expect(screen.getByText('Pick a name')).toBeTruthy();

		await userEvent.click(screen.getByRole('button', { name: 'Switch space' }));
		expect(await screen.findByText('Write migration guide')).toBeTruthy();
		expect(screen.queryByText('No thread matches.')).toBeNull();
		expect((screen.getByPlaceholderText('Search threads') as HTMLInputElement).value).toBe('');
	});

	it('switches projects from one line whose menu also leads back out, closing the phone sheet', async () => {
		const onNavigate = vi.fn();
		withRouter(() => <ProjectSwitcher spaceId="space_1" collapsed onNavigate={onNavigate} />);
		const trigger = await screen.findByRole('button', { name: /Billing/ });
		expect(trigger.getAttribute('title')).toMatch(/^Billing · \d+ repos? · \d+ threads?$/);
		await userEvent.click(trigger);
		await userEvent.click(await screen.findByRole('menuitem', { name: 'All tasks' }));
		expect(onNavigate).toHaveBeenCalledOnce();
	});

	it('draws each state as its own glyph, and the project as a split by state', async () => {
		const failing = thread({ id: 'ci', threadState: 'waiting', prUrl: 'https://github.com/acme/demo/pull/3', pullRequest: { state: 'open', checks: 'failed', runs: [] } });
		expect(countKinds([...threads, failing])).toMatchObject({ waiting: 1, failed: 1, working: 1, review: 1, resolved: 1, queued: 0 });
		withRouter(() => (
			<div>
				<ThreadRow thread={threads[1]} />
				<ThreadRow thread={failing} />
				<StateSplit threads={[...threads, failing]} />
			</div>
		));
		const working = await screen.findByRole('article', { name: 'Add the table' });
		expect(working.querySelector('[data-glyph="working"]')).toBeTruthy();
		expect(screen.getByRole('article', { name: failing.title }).querySelector('[data-glyph="failed"]')).toBeTruthy();
		expect(screen.getByRole('img', { name: '1 failed, 1 needs you, 1 working, 1 review, 1 done' })).toBeTruthy();
	});

	it('leaves an idle thread’s state to its glyph; the Pulse says what the project comes to', async () => {
		const idle = thread({ id: 'idle', title: 'Explore the repo', lastReply: 'I have a thorough picture now.' });
		withRouter(() => (
			<div>
				<ThreadRow thread={idle} />
				<ProjectPulse space={space} threads={[idle, ...threads]} />
			</div>
		));
		const row = await screen.findByRole('article', { name: 'Explore the repo' });
		expect(within(row).queryByText(/idle/i)).toBeNull();
		expect(row.querySelector('[data-glyph="idle"]')).toBeTruthy();
		expect(screen.getByText('1 thread needs you')).toBeTruthy();
	});

	it('marks a project with a drawn icon picked from the list, never an emoji', async () => {
		expect(parseIcon('rocket:violet')).toMatchObject({ entry: { key: 'rocket' }, tint: 'violet' });
		expect(parseIcon('book-open')).toMatchObject({ tint: 'cyan' });
		expect(parseIcon('🚀')).toBeNull();
		expect(suggestIcon('Docs refresh')).toBe('book-open');
		expect(suggestIcon('Zzz')).toBe('folder');
		const { container } = render(<ProjectIcon value="🚀" name="Release" />);
		expect(container.textContent).toBe('R');
		const onChange = vi.fn();
		render(<IconPicker value="folder" name="Billing" onChange={onChange} />);
		await userEvent.click(screen.getByRole('button', { name: /Change icon/ }));
		await userEvent.type(screen.getByRole('textbox', { name: 'Search icons' }), 'billing');
		const options = within(screen.getByRole('listbox', { name: 'Icons' })).getAllByRole('option');
		expect(options.map((option) => option.getAttribute('aria-label'))).toContain('Card');
		await userEvent.click(screen.getByRole('option', { name: 'Card' }));
		expect(onChange).toHaveBeenLastCalledWith('credit-card');
	});

	it('counts a project\'s events on each of the last days, today last', () => {
		const now = Date.parse('2026-10-03T12:00:00Z');
		const bars = dailyActivity([thread({ createdAt: '2026-09-30T12:00:00Z', lastInputAt: '2026-10-03T11:00:00Z', checkpointAt: '2026-10-03T11:30:00Z' })], now, 7);
		expect(bars).toEqual([0, 0, 0, 1, 0, 0, 2]);
	});

	it('bins recent activity, the current stretch last', () => {
		const now = Date.parse('2026-10-03T12:00:00Z');
		const recent = [thread({ createdAt: '2026-10-03T10:00:00Z', lastInputAt: '2026-10-03T11:59:00Z' })];
		const { bars, total } = activity(recent, now, 12);
		expect(total).toBe(2);
		expect(bars[0]).toBe(1);
		expect(bars[11]).toBe(1);
	});

	it('reads thread reports back out of the coordinator message', () => {
		const reports = parseReports(
			'<thread-reports>\n  <thread id="asks1234" title="Pick &quot;a&quot; name" state="waiting" asks="Billing or invoices?"/>\n  <thread id="pr123456" title="Endpoint" state="review">Opened #12 &lt;ok&gt;</thread>\n  <thread id="nightly1" title="Nightly check" state="working" started="routine">Started by the routine that runs every 24 hours.</thread>\n  <thread id="mine1234" title="API keys" state="working" started="you">Add API key auth.</thread>\n</thread-reports>',
		);
		expect(reports).toEqual([
			{ id: 'asks1234', title: 'Pick "a" name', state: 'waiting', text: 'Billing or invoices?', started: null },
			{ id: 'pr123456', title: 'Endpoint', state: 'review', text: 'Opened #12 <ok>', started: null },
			{ id: 'nightly1', title: 'Nightly check', state: 'working', text: 'Started by the routine that runs every 24 hours.', started: 'routine' },
			{ id: 'mine1234', title: 'API keys', state: 'working', text: 'Add API key auth.', started: 'you' },
		]);
		expect(parseReports('Just a message')).toBeNull();
		expect(groupByState(threads).map((group) => group.state)).toEqual(['waiting', 'working', 'review', 'resolved']);
	});
});

describe('project overview numbers', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		localStorage.clear();
		api.sessions.mockResolvedValue({ sessions: threads });
		api.spaces.mockResolvedValue({ spaces: [space] });
	});

	it('labels a schedule of days by date and one of hours by time', () => {
		const start = new Date(2026, 9, 16, 9).getTime();
		const week = ticks(start, start + 7 * 24 * 3600_000);
		expect(week.steps.map((at) => tickLabel(at, week.step))).toEqual(['Oct 18', 'Oct 20', 'Oct 22']);
		const hours = ticks(start, start + 3 * 3600_000);
		expect(hours.steps.map((at) => tickLabel(at, hours.step))).toEqual(['09:00', '10:00', '11:00', '12:00']);
		// A tick on midnight names the day it starts.
		const night = ticks(new Date(2026, 9, 16, 21).getTime(), new Date(2026, 9, 17, 3).getTime());
		expect(night.steps.map((at) => tickLabel(at, night.step))).toContain('Oct 17');
	});

	it('measures a project that spends next to nothing in tokens, and keeps each routine run’s day in view', async () => {
		api.spaceUsage.mockResolvedValue({
			today: 0,
			month: 0.004,
			byThread: [
				{ id: 'a', title: 'Daily tech and AI news roundup · Oct 21', tokens: 820_000, cost: 0.0004 },
				{ id: 'b', title: 'Daily tech and AI news roundup · Oct 22', tokens: 860_000, cost: 0.0004 },
			],
			byModel: [],
			daily: [],
		});
		withRouter(() => <BurnCard space={space} />);
		expect(await screen.findByText('1.7M')).toBeTruthy();
		expect(screen.getByText('tokens · $0.004 spent')).toBeTruthy();
		expect(screen.getByText('860K')).toBeTruthy();
		// The newest roundup ranks first by tokens; each keeps its day beside the cut title.
		expect(screen.getAllByText(/^· Oct 2[12]$/).map((day) => day.textContent)).toEqual(['· Oct 22', '· Oct 21']);
	});

	it('leads with dollars once a project spends real money', async () => {
		api.spaceUsage.mockResolvedValue({ today: 0.5, month: 2.4, byThread: [{ id: 'a', title: 'Big refactor', tokens: 3_000_000, cost: 2.4 }], byModel: [], daily: [] });
		withRouter(() => <BurnCard space={space} />);
		expect(await screen.findByText('$2.40', { selector: '.in-figure' })).toBeTruthy();
		expect(screen.getAllByText('3M tok')).toHaveLength(2);
	});

	it('shows each routine’s recent runs as a strip in their states, and when it runs next', async () => {
		const day = 24 * 3600_000;
		const runs = [0, 1, 2].map((index) =>
			thread({ id: `run-${index}`, title: `Morning briefing · Oct ${20 + index}`, automationId: 'r1', createdAt: new Date(Date.now() - (3 - index) * day).toISOString(), threadState: index === 1 ? 'waiting' : 'resolved', status: index === 1 ? 'error' : 'stopped' }),
		);
		api.spaceAutomations.mockResolvedValue({
			automations: [
				{
					id: 'r1',
					projectId: '',
					kind: 'schedule',
					label: null,
					schedule: { frequency: 'daily', time: '09:00', everyHours: 6, days: [1], dayOfMonth: 1, cron: '', timeZone: 'UTC' },
					nextRunAt: new Date(Date.now() + 5 * 3600_000).toISOString(),
					prompt: 'Brief me',
					model: null,
					reasoning: null,
					planFirst: false,
					enabled: true,
					lastRunAt: new Date(Date.now() - 3600_000).toISOString(),
					lastError: null,
					seen: [],
					createdAt: '2026-10-01T00:00:00Z',
				},
			],
		});
		withRouter(() => <ProjectRoutines space={{ ...space, repos: [] }} threads={[...runs, ...threads]} />);
		const strip = await screen.findByRole('group', { name: 'Recent runs' });
		expect(within(strip).getAllByRole('button').map((cell) => cell.getAttribute('aria-label'))).toEqual(['Morning briefing · Oct 20: Done', 'Morning briefing · Oct 21: Failed', 'Morning briefing · Oct 22: Done']);
		expect(screen.getByText('1h ago')).toBeTruthy();
		expect(screen.getByText('in 5h')).toBeTruthy();
		expect(screen.getByText('no repository')).toBeTruthy();
		expect(screen.getByText('Daily')).toBeTruthy();
		// Named by its runs' title once it has one, else by what it does; the instructions fold open under it.
		expect(screen.getByRole('button', { name: 'Brief me' }).getAttribute('aria-expanded')).toBe('false');
		await userEvent.click(screen.getByRole('button', { name: 'Brief me' }));
		expect(screen.getAllByText('Brief me')).toHaveLength(2);
	});
});

describe('project header repo chip', () => {
	const repo = (id: string, repoFullName: string) => ({ id, repoFullName, defaultBranch: 'main' });

	it('renders nothing when the project has no repositories', () => {
		const { container } = render(<ProjectReposChip repos={[]} />);
		expect(container.innerHTML).toBe('');
	});

	it('renders a single plain chip without a count or popover when there is one repository', () => {
		render(<ProjectReposChip repos={[repo('r1', 'mrgb/mrgb-chat')]} />);
		expect(screen.getByText('mrgb-chat')).toBeTruthy();
		expect(screen.queryByRole('button')).toBeNull();
		expect(screen.queryByText(/^\+/)).toBeNull();
		expect(screen.getByTitle('mrgb/mrgb-chat')).toBeTruthy();
	});

	it('keeps one repo chip with the remaining count and shows the first repo full name and the rest in a hover popover without stealing focus', async () => {
		const repos = [
			repo('r1', 'mrgb/mrgb-chat'),
			repo('r2', 'mrgb/notes'),
			repo('r3', 'mrgb/my-astro-blog'),
			repo('r4', 'mrgb/anton-v2'),
		];
		render(<ProjectReposChip repos={repos} />);
		const trigger = screen.getByRole('button', { name: 'mrgb-chat +3' });
		expect(trigger.textContent).toBe('mrgb-chat +3');
		expect(screen.queryByText('notes')).toBeNull();
		expect(screen.queryByText('my-astro-blog')).toBeNull();
		expect(screen.queryByText('anton-v2')).toBeNull();

		fireEvent.pointerEnter(trigger, { pointerType: 'mouse' });
		const dialog = await screen.findByRole('dialog', { name: 'Project repositories' });
		expect(within(dialog).getByText('mrgb/mrgb-chat')).toBeTruthy();
		const list = within(dialog).getByRole('list', { name: 'More repositories' });
		expect(document.activeElement).not.toBe(list);
		const items = within(list).getAllByRole('listitem');
		expect(items.map((item) => item.textContent)).toEqual(['notes', 'my-astro-blog', 'anton-v2']);
		expect(items.map((item) => item.getAttribute('title'))).toEqual(['mrgb/notes', 'mrgb/my-astro-blog', 'mrgb/anton-v2']);
		expect(within(list).queryByText('mrgb-chat')).toBeNull();
	});

	it('moves focus to the scrollable overflow list on keyboard activation and restores focus or advances cleanly', async () => {
		const user = userEvent.setup();
		const repos = Array.from({ length: 20 }, (_, index) => repo(`r${index + 1}`, `org-${index + 1}/repo-${index + 1}`));
		render(
			<div>
				<ProjectReposChip repos={repos} />
				<button type="button">Project settings</button>
			</div>,
		);
		const trigger = screen.getByRole('button', { name: 'repo-1 +19' });
		const settings = screen.getByRole('button', { name: 'Project settings' });

		await user.tab();
		expect(document.activeElement).toBe(trigger);
		expect(screen.queryByRole('dialog', { name: 'Project repositories' })).toBeNull();

		await user.keyboard('{Enter}');
		const dialog = await screen.findByRole('dialog', { name: 'Project repositories' });
		expect(within(dialog).getByText('org-1/repo-1')).toBeTruthy();
		const list = within(dialog).getByRole('list', { name: 'More repositories' });
		expect(list.tabIndex).toBe(0);
		expect(within(list).getAllByRole('listitem')).toHaveLength(19);
		expect(document.activeElement).toBe(list);

		await user.keyboard('{Escape}');
		await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Project repositories' })).toBeNull());
		expect(document.activeElement).toBe(trigger);

		await user.keyboard('{ArrowDown}');
		const reopened = await screen.findByRole('list', { name: 'More repositories' });
		expect(document.activeElement).toBe(reopened);

		await user.tab();
		await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Project repositories' })).toBeNull());
		expect(document.activeElement).toBe(settings);
	});

	it('leaves unrelated focus alone when Escape dismisses a hover preview', async () => {
		const user = userEvent.setup();
		const repos = [repo('r1', 'mrgb/mrgb-chat'), repo('r2', 'mrgb/notes')];
		render(
			<header>
				<ProjectReposChip repos={repos} />
				<button type="button">Project settings</button>
			</header>,
		);
		const trigger = screen.getByRole('button', { name: 'mrgb-chat +1' });
		const settings = screen.getByRole('button', { name: 'Project settings' });

		settings.focus();
		expect(document.activeElement).toBe(settings);

		fireEvent.pointerEnter(trigger, { pointerType: 'mouse' });
		await screen.findByRole('dialog', { name: 'Project repositories' });
		expect(document.activeElement).toBe(settings);

		await user.keyboard('{Escape}');
		await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Project repositories' })).toBeNull());
		expect(document.activeElement).toBe(settings);
	});

	it('closes the popover and moves focus to a visible header control when its anchor becomes hidden', async () => {
		const user = userEvent.setup();
		const repos = Array.from({ length: 6 }, (_, index) => repo(`r${index + 1}`, `org/repo-${index + 1}`));
		render(
			<header>
				<div data-testid="chip-slot">
					<ProjectReposChip repos={repos} />
				</div>
				<button type="button">Project settings</button>
			</header>,
		);
		const trigger = screen.getByRole('button', { name: 'repo-1 +5' });
		const settings = screen.getByRole('button', { name: 'Project settings' });
		const slot = screen.getByTestId('chip-slot');

		trigger.focus();
		await user.keyboard('{Enter}');
		const list = await screen.findByRole('list', { name: 'More repositories' });
		expect(document.activeElement).toBe(list);

		// Simulate the header hiding the chip below the `xl` breakpoint on resize.
		slot.style.display = 'none';
		fireEvent(window, new Event('resize'));

		await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Project repositories' })).toBeNull());
		expect(document.activeElement).toBe(settings);
	});
});

describe('chipReports', () => {
	const block = (key: string, text: string) => ({ kind: 'text' as const, key, text });

	it('links prose titles in a single pass, skips already linked threads, and leaves code and links alone', () => {
		const reported = [
			{ id: 't111111', title: 'Auth flow' },
			{ id: 't222222', title: 'Billing plan' },
			{ id: 't333333', title: 'Already linked' },
			{ id: 't444444', title: 'Code symbol' },
			{ id: 't555555', title: 'External item' },
		];
		const input = [
			block(
				'b1',
				[
					'# Summary',
					'',
					'Reviewed Auth flow alongside [Done](#thread-t333333), `Code symbol`, and [External item](https://example.com).',
					'',
					'```ts',
					'const Code_symbol = "External item";',
					'```',
					'',
					'Next up is Billing plan rollout.',
				].join('\n'),
			),
		];
		const first = chipReports(input, reported);
		const second = chipReports(input, reported);
		expect(second).toEqual(first);
		expect(first.lead).toEqual([
			{ id: 't444444', title: 'Code symbol' },
			{ id: 't555555', title: 'External item' },
		]);
		expect(first.blocks[0]).toEqual({
			kind: 'text',
			key: 'b1',
			text: [
				'# Summary',
				'',
				'Reviewed [Auth flow](#thread-t111111) alongside [Done](#thread-t333333), `Code symbol`, and [External item](https://example.com).',
				'',
				'```ts',
				'const Code_symbol = "External item";',
				'```',
				'',
				'Next up is [Billing plan](#thread-t222222) rollout.',
			].join('\n'),
		});
	});

	it('preserves exact byte offsets across Turkish dotted uppercase I matches without re-linking matched spans', () => {
		const reported = [
			{ id: 't111111', title: 'i\u0307stanbul' },
			{ id: 't222222', title: 'Billing' },
			{ id: 't333333', title: 'istanbul' },
		];
		// Uppercase 'İ' has length 1 while toLowerCase() expands to 2 code units; offsets for later titles must stay exact.
		const out = chipReports([block('b1', 'Deployed İStanbul? Wait: deployed istanbul and Billing together.')], [
			{ id: 't111111', title: 'İ' },
			{ id: 't222222', title: 'Billing' },
			{ id: 't333333', title: 'Stanbul' },
		]);
		expect(out.lead).toEqual([]);
		expect((out.blocks[0] as { kind: 'text'; text: string }).text).toBe(
			'Deployed [İ](#thread-t111111)[Stanbul](#thread-t333333)? Wait: deployed istanbul and [Billing](#thread-t222222) together.',
		);
		expect(reported).toHaveLength(3);
	});

	it('puts a missing chip after a complete sentence, before a fragment and outside non-paragraph Markdown', () => {
		const unmentioned = [{ id: 't111111', title: 'Side task' }];

		const paragraph = chipReports([block('p', 'Everything else is ready.')], unmentioned);
		expect(paragraph.lead).toEqual([]);
		expect((paragraph.blocks[0] as { kind: 'text'; text: string }).text).toBe('Everything else is ready. [Side task](#thread-t111111)');
		expect(chipReports([block('p', 'is ready')], unmentioned).blocks).toEqual([block('p', '[Side task](#thread-t111111) is ready')]);

		for (const source of [
			'# Heading\n\nBody text.',
			'- First item\n- Second item',
			'```sh\necho hi\n```',
			'| A | B |\n| --- | --- |\n| 1 | 2 |',
		]) {
			const res = chipReports([block('x', source)], unmentioned);
			expect(res.lead).toEqual(unmentioned);
			expect((res.blocks[0] as { kind: 'text'; text: string }).text).toBe(source);
		}
	});
});
