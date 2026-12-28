import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, createRootRoute, createRoute, createRouter, Outlet, RouterProvider } from '@tanstack/react-router';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { prTone } from '@/components/marks/pr-status';
import { session } from './render';

const api = vi.hoisted(() => ({
	sessions: vi.fn(),
	profile: vi.fn(async () => ({ name: 'Ada' })),
	budget: vi.fn(async () => ({ today: 0, limits: { dailyUsd: null }, blocked: false })),
	editSession: vi.fn(async (id: string, change: { pinned?: boolean }) => ({ id, pinnedAt: change.pinned ? 'now' : null })),
	forkSession: vi.fn(async () => ({ id: 'fork' })),
	stopAllSandboxes: vi.fn(async () => ({ stopped: 2 })),
	spaces: vi.fn(async () => ({ spaces: [] as Array<Record<string, unknown>> })),
	notifications: vi.fn(async () => ({ notifications: [], unread: { 'needs-you': 0, replies: 0, done: 0, failures: 0, sandboxes: 0 } })),
}));
vi.mock('@/lib/api', async (original) => ({ ...(await original<typeof import('@/lib/api')>()), api }));
const { ChatSidebar } = await import('@/components/shell/chat-sidebar');
const { optimisticStopSandboxes } = await import('@/components/shell/task-actions');
const { showWorking } = await import('@/lib/working');

const tasks = [
	session({ id: 'busy', title: 'Busy task', status: 'running', working: true }),
	session({ id: 'idle', title: 'Idle task', status: 'running', repo: 'acme/web' }),
	session({ id: 'old', title: 'Old pricey', createdAt: '2026-10-01T00:00:00Z', usage: { inputTokens: 1, outputTokens: 1, cost: 2 } }),
	session({
		id: 'new',
		title: 'New merged',
		createdAt: '2026-10-02T00:00:00Z',
		prUrl: 'https://github.com/acme/demo/pull/12',
		pullRequest: { state: 'merged', checks: null, runs: [] },
		usage: { inputTokens: 1, outputTokens: 1, cost: 0.1 },
	}),
	session({ id: 'pinned', title: 'Pinned oldest', createdAt: '2026-09-01T00:00:00Z', pinnedAt: '2026-10-03T00:00:00Z' }),
	session({
		id: 'red',
		title: 'Red checks',
		createdAt: '2026-09-02T00:00:00Z',
		prUrl: 'https://github.com/acme/demo/pull/7',
		pullRequest: {
			state: 'open',
			checks: 'failed',
			runs: [
				{ name: 'test', status: 'failed', url: 'https://ci.test/test' },
				{ name: 'lint', status: 'passed', url: 'https://ci.test/lint' },
			],
		},
	}),
];

function open(queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } }), { collapsed = false, onExpand = () => {}, path = '/' } = {}) {
	const root = createRootRoute({ component: () => <ChatSidebar open collapsed={collapsed} onNavigate={() => {}} onCollapse={() => {}} onExpand={onExpand} onOpenPalette={() => {}} /> });
	const tree = root.addChildren([
		createRoute({ getParentRoute: () => root, path: '/', component: Outlet }),
		createRoute({ getParentRoute: () => root, path: '/agents/$sessionId', component: () => <div>Task page</div> }),
		createRoute({ getParentRoute: () => root, path: '/tasks', component: () => <div>Task list</div> }),
		createRoute({ getParentRoute: () => root, path: '/projects/$spaceId', component: () => <div>Project page</div> }),
		createRoute({ getParentRoute: () => root, path: '/projects/$spaceId/threads/$threadId', component: () => <div>Thread page</div> }),
	]);
	const router = createRouter({ routeTree: tree, history: createMemoryHistory({ initialEntries: [path] }) });
	render(
		<QueryClientProvider client={queryClient}>
			<RouterProvider router={router} />
		</QueryClientProvider>,
	);
	return router;
}

/** Task titles in a section, in order. */
const titles = (section: string) =>
	within(screen.getByRole('region', { name: section }))
		.queryAllByRole('link')
		.map((link) => link.getAttribute('aria-label'))
		.filter((name) => tasks.some((task) => task.title === name));
const row = (title: string) => screen.getByText(title).closest('.group') as HTMLElement;

describe('sidebar', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		localStorage.clear();
		api.sessions.mockResolvedValue({ sessions: tasks });
	});

	it('links to the inbox with what is unread, leaving out sandboxes, and counts the pull requests still open', async () => {
		api.notifications.mockResolvedValueOnce({ notifications: [], unread: { 'needs-you': 2, replies: 1, done: 0, failures: 0, sandboxes: 4 } });
		open();
		const inbox = await screen.findByRole('link', { name: 'Inbox, 3 unread' });
		expect(inbox.getAttribute('href')).toBe('/inbox');
		expect(within(inbox).getByText('3')).toBeTruthy();
		// One task's pull request is open; the merged one is not counted.
		await screen.findByText('Red checks');
		expect(within(screen.getByRole('link', { name: /^Reviews/ })).getByText('1')).toBeTruthy();
	});

	it('keeps the Projects section and the spend of the day in place while they load', async () => {
		let spaces: (value: { spaces: Array<Record<string, unknown>> }) => void = () => {};
		api.spaces.mockImplementationOnce(() => new Promise((done) => (spaces = done)));
		api.budget.mockImplementationOnce(() => new Promise(() => {}));
		open();
		const section = await screen.findByRole('region', { name: 'Projects' });
		expect(section.getAttribute('aria-busy')).toBe('true');
		expect(screen.getByText('Today')).toBeTruthy();
		spaces({ spaces: [] });
		await waitFor(() => expect(section.getAttribute('aria-busy')).toBeNull());
		expect(within(section).getByText('Group work and run threads in parallel.')).toBeTruthy();
	});

	it('has no Home row, since the logo and New task already go home', async () => {
		open();
		const pages = await screen.findByRole('navigation', { name: 'Pages' });
		expect(within(pages).queryByRole('link', { name: 'Home' })).toBeNull();
		expect(within(pages).getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual(['/inbox', '/tasks', '/reviews', '/projects', '/apps', '/artifacts']);
	});

	it('collapses in place: the same rows stay, named by tooltips, and the logo opens it again', async () => {
		const onExpand = vi.fn();
		open(undefined, { collapsed: true, onExpand });
		const artifacts = await screen.findByRole('link', { name: 'Artifacts' });
		expect(artifacts.getAttribute('title')).toBe('Artifacts');
		expect(screen.getByRole('link', { name: /New task/ }).getAttribute('title')).toBe('New task');
		await userEvent.click(screen.getByRole('button', { name: 'Show sidebar' }));
		expect(onExpand).toHaveBeenCalledOnce();
	});

	it('moves a task waiting on you to Running the moment you answer it', async () => {
		const waiting = session({ id: 'asking', title: 'Asks a color', asking: 'Red or blue?' });
		api.sessions.mockResolvedValue({ sessions: [...tasks, waiting] });
		const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
		open(queryClient);
		const listed = (section: string) => within(screen.getByRole('region', { name: section })).queryByRole('link', { name: 'Asks a color' });
		await screen.findByText('Asks a color');
		expect(listed('Recent')).toBeTruthy();
		expect(within(row('Asks a color')).getByText('Your turn')).toBeTruthy();

		await showWorking(queryClient, 'asking');
		await waitFor(() => expect(listed('Running')).toBeTruthy());
		expect(listed('Recent')).toBeNull();
		expect(within(row('Asks a color')).queryByText('Your turn')).toBeNull();
	});

	it('keeps pinned tasks in a section of their own, with Unpin on hover and no pin mark', async () => {
		open();
		await screen.findByText('Busy task');
		expect(titles('Pinned')).toEqual(['Pinned oldest']);
		expect(titles('Recent')).not.toContain('Pinned oldest');
		expect(titles('Running')).toEqual(['Busy task', 'Idle task']);

		// A row's actions are made when the pointer first reaches it.
		expect(within(row('Pinned oldest')).queryByRole('button', { name: 'Unpin' })).toBeNull();
		await userEvent.hover(row('Pinned oldest'));
		await userEvent.click(within(row('Pinned oldest')).getByRole('button', { name: 'Unpin' }));
		expect(api.editSession).toHaveBeenCalledWith('pinned', { pinned: false });
		expect(within(row('Pinned oldest')).queryByRole('button', { name: 'Pin to top' })).toBeNull();
		await userEvent.hover(row('Old pricey'));
		await userEvent.click(within(row('Old pricey')).getByRole('button', { name: 'Pin to top' }));
		expect(api.editSession).toHaveBeenCalledWith('old', { pinned: true });
	});

	it('links each task to its pull request and CI, and lists the checks when resting on CI', async () => {
		open();
		await screen.findByText('Busy task');
		const merged = within(row('New merged')).getByRole('link', { name: 'Pull request #12 merged' });
		expect(merged.getAttribute('href')).toBe('https://github.com/acme/demo/pull/12');
		expect(within(row('Busy task')).queryByText('Working')).toBeNull();
		expect(within(row('Idle task')).getByText(/web/)).toBeTruthy();

		// Cues are words, not icon rows: the number and a dot, no "CI" label.
		expect(within(row('Red checks')).queryByText('CI')).toBeNull();
		const ci = within(row('Red checks')).getByRole('link', { name: 'Checks failing on #7' });
		expect(ci.getAttribute('href')).toBe('https://github.com/acme/demo/pull/7/checks');
		await userEvent.hover(ci);
		const card = await screen.findByText('Checks on #7', {}, { timeout: 2000 });
		expect(card.parentElement?.textContent).toMatch(/1 failing, 1 passing/);
		expect(screen.getByRole('link', { name: 'test' }).getAttribute('href')).toBe('https://ci.test/test');
	});

	it('sorts, filters and saves the view from one menu', async () => {
		open();
		await screen.findByText('Busy task');
		await userEvent.click(screen.getByRole('button', { name: 'View options' }));
		await userEvent.click(screen.getByRole('menuitem', { name: /Sort/ }));
		await userEvent.click(await screen.findByRole('menuitem', { name: 'Highest spend' }));
		expect(titles('Recent').slice(0, 2)).toEqual(['Old pricey', 'New merged']);

		await userEvent.click(screen.getByRole('button', { name: 'View options' }));
		await userEvent.click(screen.getByRole('menuitem', { name: /Filter/ }));
		await userEvent.click(await screen.findByRole('menuitem', { name: /Status/ }));
		await userEvent.click(await screen.findByRole('menuitem', { name: /Needs you/ }));
		await userEvent.keyboard('{Escape}{Escape}{Escape}');
		expect(titles('Recent')).toEqual(['Red checks']);
		expect(screen.queryByRole('region', { name: 'Pinned' })).toBeNull();
		expect(screen.getByText('Nothing running matches.')).toBeTruthy();
		expect(JSON.parse(localStorage.getItem('anton.sidebarView') ?? '{}')).toMatchObject({ sort: 'spend', filters: { status: ['attention'] } });

		await userEvent.click(screen.getByRole('button', { name: 'Remove the Needs you filter' }));
		expect(titles('Recent')).toHaveLength(3);
	});

	it('draws Recent a page at a time, and the rest on Show more', async () => {
		const many = Array.from({ length: 120 }, (_, index) =>
			session({ id: `t${index}`, title: `Stopped ${index}`, createdAt: new Date(Date.UTC(2026, 9, 1) - index * 60_000).toISOString() }),
		);
		api.sessions.mockResolvedValue({ sessions: many });
		open();
		await screen.findByText('Stopped 0');
		const recent = () => within(screen.getByRole('region', { name: 'Recent' }));
		expect(recent().getByText('120')).toBeTruthy();
		expect(recent().queryByText('Stopped 49')).toBeTruthy();
		expect(recent().queryByText('Stopped 50')).toBeNull();
		await userEvent.click(recent().getByRole('button', { name: 'Show 50 more' }));
		expect(recent().queryByText('Stopped 99')).toBeTruthy();
		await userEvent.click(recent().getByRole('button', { name: 'Show 20 more' }));
		expect(recent().queryByText('Stopped 119')).toBeTruthy();
		expect(recent().queryByRole('button', { name: /Show \d+ more/ })).toBeNull();
	});

	it('stops every sandbox from the view menu, asking twice, with no menu of its own on Running', async () => {
		open();
		await screen.findByText('Busy task');
		expect(within(screen.getByRole('region', { name: 'Running' })).queryByRole('button', { name: /options/i })).toBeNull();
		await userEvent.click(screen.getByRole('button', { name: 'View options' }));
		const item = screen.getByRole('menuitem', { name: /Stop every sandbox/ });
		expect(item.textContent).toContain('2');
		await userEvent.click(item);
		expect(api.stopAllSandboxes).not.toHaveBeenCalled();
		await userEvent.click(screen.getByRole('menuitem', { name: /Click again to stop all 2/ }));
		await waitFor(() => expect(api.stopAllSandboxes).toHaveBeenCalledTimes(1));
	});

	it('folds a section from its header and keeps it folded', async () => {
		open();
		await screen.findByText('Busy task');
		const header = within(screen.getByRole('region', { name: 'Running' })).getByRole('button', { expanded: true });
		expect(header.getAttribute('aria-expanded')).toBe('true');
		await userEvent.click(header);
		expect(header.getAttribute('aria-expanded')).toBe('false');
		expect(titles('Running')).toEqual([]);
		expect(JSON.parse(localStorage.getItem('anton.sidebarView') ?? '{}')).toMatchObject({ collapsed: ['running'] });
		await userEvent.click(header);
		expect(titles('Running')).toEqual(['Busy task', 'Idle task']);
	});

	it('shows only titles in compact view', async () => {
		const conflicted = session({
			id: 'conflicted',
			title: 'Conflicted PR',
			prUrl: 'https://github.com/acme/demo/pull/9',
			pullRequest: { state: 'open', checks: 'passed', approved: true, conflicts: true, runs: [] },
		});
		api.sessions.mockResolvedValue({ sessions: [...tasks, conflicted] });
		open();
		await screen.findByText('Busy task');
		expect(within(row('New merged')).getByRole('link', { name: /#12/ })).toBeTruthy();
		await userEvent.click(screen.getByRole('button', { name: 'View options' }));
		const toggle = screen.getByRole('menuitemcheckbox', { name: 'Compact view' });
		expect(toggle.getAttribute('aria-checked')).toBe('false');
		await userEvent.click(toggle);
		await userEvent.keyboard('{Escape}');
		expect(within(row('New merged')).queryByRole('link', { name: /#12/ })).toBeNull();
		const failingDot = within(row('Red checks')).getByRole('img', { name: 'Checks failing on #7' });
		expect(failingDot.style.background).toBe(prTone('failing'));
		const conflictDot = within(row('Conflicted PR')).getByRole('img', { name: 'Merge conflicts on #9' });
		expect(conflictDot.style.background).toBe(prTone('conflicts'));
	});

	it('syncs compact view between the homepage sidebar and the project sidebar', async () => {
		const thread = session({
			id: 'th-1',
			spaceId: 'space_1',
			threadState: 'review',
			title: 'Ship compact toggle',
			prUrl: 'https://github.com/acme/demo/pull/42',
			pullRequest: { state: 'open', checks: 'passed', runs: [] },
		});
		api.sessions.mockResolvedValue({ sessions: [...tasks, thread] });
		api.spaces.mockResolvedValue({
			spaces: [
				{
					id: 'space_1',
					name: 'Billing',
					icon: null,
					state: 'active',
					repos: [{ id: 'p1', repoFullName: 'acme/demo', defaultBranch: 'main' }],
					counts: { waiting: 0, working: 0, queued: 0, review: 1, landing: 0, idle: 0, resolved: 0 },
					threads: 1,
				},
			],
		});
		const router = open(undefined, { path: '/projects/space_1' });
		const projectRow = () => within(screen.getByRole('region', { name: 'Ready for review' })).getByRole('link', { name: /Ship compact toggle/ });
		await waitFor(() => expect(projectRow()).toBeTruthy());
		expect(within(projectRow()).getByLabelText('Pull request #42 open · checks pass')).toBeTruthy();

		// Turn on compact view in the project sidebar filter menu.
		await userEvent.click(screen.getByRole('button', { name: 'Filter threads' }));
		await userEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Compact view' }));
		await userEvent.keyboard('{Escape}');
		expect(within(projectRow()).queryByLabelText('Pull request #42 open · checks pass')).toBeNull();

		// Navigating home keeps compact view active in the homepage sidebar.
		await router.navigate({ to: '/' });
		await screen.findByText('New merged');
		expect(within(row('New merged')).queryByRole('link', { name: /#12/ })).toBeNull();

		// Turning it off from the homepage sidebar updates the project sidebar too.
		await userEvent.click(screen.getByRole('button', { name: 'View options' }));
		await userEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Compact view' }));
		await userEvent.keyboard('{Escape}');
		await router.navigate({ to: '/projects/$spaceId', params: { spaceId: 'space_1' } });
		await waitFor(() => expect(projectRow()).toBeTruthy());
		expect(within(projectRow()).getByLabelText('Pull request #42 open · checks pass')).toBeTruthy();
	});

	it('searches every section', async () => {
		open();
		await screen.findByText('Busy task');
		await userEvent.click(screen.getByRole('button', { name: 'Search tasks' }));
		await userEvent.type(screen.getByRole('searchbox', { name: 'Search tasks' }), 'pinned');
		expect(titles('Pinned')).toEqual(['Pinned oldest']);
		expect(titles('Running')).toEqual([]);
	});

	it('shows a card of details when resting on a task', async () => {
		open();
		await screen.findByText('Red checks');
		await userEvent.hover(screen.getByRole('link', { name: /Red checks/ }));
		const card = await screen.findByText('Pull request', {}, { timeout: 2000 });
		const pull = within(card.parentElement as HTMLElement).getByRole('link', { name: /#7/ });
		expect(pull.getAttribute('title')).toBe('#7 open · checks failing');
		expect(within(pull).getByText('#7 open · checks failing')).toBeTruthy();
		expect(screen.getByText('acme/demo')).toBeTruthy();
	});

	it('forks a running task into a new task', async () => {
		const router = open();
		await screen.findByText('Idle task');
		await userEvent.hover(row('Idle task'));
		await userEvent.click(within(row('Idle task')).getByRole('button', { name: 'Task actions' }));
		expect(screen.getByRole('menuitem', { name: 'Copy task link' })).toBeTruthy();
		await userEvent.click(screen.getByRole('menuitem', { name: 'Fork into a new task' }));
		expect(api.forkSession).toHaveBeenCalledWith('idle');
		await waitFor(() => expect(router.state.location.pathname).toBe('/agents/fork'));
	});

	it('stops running sandboxes optimistically across caches and rolls back cleanly', () => {
		const client = new QueryClient();
		const busy = session({ id: 'busy', title: 'Busy task', status: 'running', working: true });
		const idle = session({ id: 'idle', title: 'Idle task', status: 'stopped', working: false });
		client.setQueryData(['sessions'], { sessions: [busy, idle] });
		client.setQueryData(['session', 'busy'], busy);
		client.setQueryData(['compute'], { running: [{ id: 'busy' }] });

		const rollback = optimisticStopSandboxes(client, ['busy']);
		expect(client.getQueryData<{ sessions: typeof tasks }>(['sessions'])?.sessions[0]).toMatchObject({ status: 'stopped', working: false });
		expect(client.getQueryData<typeof busy>(['session', 'busy'])).toMatchObject({ status: 'stopped', working: false });
		expect(client.getQueryData<{ running: Array<{ id: string }> }>(['compute'])?.running).toEqual([]);

		rollback();
		expect(client.getQueryData<{ sessions: typeof tasks }>(['sessions'])?.sessions[0]).toMatchObject({ status: 'running', working: true });
		expect(client.getQueryData<typeof busy>(['session', 'busy'])).toMatchObject({ status: 'running', working: true });
		expect(client.getQueryData<{ running: Array<{ id: string }> }>(['compute'])?.running).toEqual([{ id: 'busy' }]);
	});
});
