import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, createRootRoute, createRoute, createRouter, Outlet, RouterProvider } from '@tanstack/react-router';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppNotification, NotificationsView } from '@/lib/api/notify';
import { session } from './render';

const now = new Date();
const minutesAgo = (minutes: number) => new Date(now.getTime() - minutes * 60_000).toISOString();

const row = (patch: Partial<AppNotification>): AppNotification => ({
	id: 'n',
	kind: 'replied',
	category: 'replies',
	sessionId: 's1',
	spaceId: null,
	title: 'Task',
	body: 'Said something.',
	url: '/agents/s1',
	createdAt: minutesAgo(5),
	read: false,
	...patch,
});

const rows: AppNotification[] = [
	row({ id: 'ask', kind: 'question', category: 'needs-you', sessionId: 'ask', title: 'Pick a database', body: 'Postgres or SQLite?', url: '/agents/ask', createdAt: minutesAgo(1) }),
	row({ id: 'red', kind: 'checks-failed', category: 'failures', sessionId: 'red', title: 'Fix login', body: 'Checks failed on pull request #7: test', url: '/agents/red', createdAt: minutesAgo(2) }),
	row({ id: 'box', kind: 'sandbox-stopped', category: 'sandboxes', sessionId: 'box', title: 'Refactor', body: 'Sandbox stopped after 5 idle minutes.', url: '/agents/box', createdAt: minutesAgo(3) }),
	row({ id: 'done', kind: 'done', category: 'done', sessionId: 'thread', spaceId: 'sp1', title: 'Ship billing', body: 'Done: shipped.', url: '/projects/sp1/threads/thread', createdAt: minutesAgo(4), read: true }),
];

function viewOf(list: AppNotification[]): NotificationsView {
	const unread = { 'needs-you': 0, replies: 0, done: 0, failures: 0, sandboxes: 0 };
	for (const item of list) if (!item.read) unread[item.category] += 1;
	return { notifications: list, unread };
}

const api = vi.hoisted(() => ({
	notifications: vi.fn(),
	readNotifications: vi.fn(),
	sessions: vi.fn(),
	session: vi.fn(),
	answerNotification: vi.fn(),
	toolApprovals: vi.fn(async () => ({ approvals: [] })),
	mailApprovals: vi.fn(async () => ({ approvals: [] })),
	spaces: vi.fn(async () => ({ spaces: [{ id: 'sp1', name: 'Billing v2', state: 'active', counts: {} }] })),
}));
vi.mock('@/lib/api', async (original) => ({ ...(await original<typeof import('@/lib/api')>()), api }));
const { NotificationsBell, optimisticReadNotifications } = await import('@/components/shell/notifications');
const { InboxPage } = await import('@/components/pages/inbox-page');

function mount(path = '/') {
	const root = createRootRoute({
		component: () => (
			<>
				<NotificationsBell onOpen={() => {}} />
				<Outlet />
			</>
		),
	});
	const tree = root.addChildren([
		createRoute({ getParentRoute: () => root, path: '/', component: () => null }),
		createRoute({ getParentRoute: () => root, path: '/inbox', component: InboxPage }),
		createRoute({ getParentRoute: () => root, path: '/agents/$sessionId', component: () => <div>Task page</div> }),
		createRoute({ getParentRoute: () => root, path: '/projects/$spaceId/threads/$threadId', component: () => <div>Thread page</div> }),
	]);
	const router = createRouter({ routeTree: tree, history: createMemoryHistory({ initialEntries: [path] }) });
	render(
		<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
			<RouterProvider router={router} />
		</QueryClientProvider>,
	);
	return router;
}

describe('Notifications', () => {
	beforeEach(() => {
		localStorage.clear();
		let current = rows.map((item) => ({ ...item }));
		api.notifications.mockImplementation(async () => viewOf(current));
		api.readNotifications.mockImplementation(async (which: { ids?: string[]; all?: boolean; read?: boolean }) => {
			const read = which.read ?? true;
			current = current.map((item) => (which.all || which.ids?.includes(item.id) ? { ...item, read } : item));
			return viewOf(current);
		});
		api.sessions.mockResolvedValue({ sessions: [session({ id: 'ask', repo: 'acme/api' }), session({ id: 'red', repo: 'acme/web' })] });
	});

	it('counts unread rows on the bell, leaving out sandboxes starting and stopping', async () => {
		mount();
		expect(await screen.findByRole('button', { name: 'Notifications, 2 unread' })).toBeTruthy();
	});

	it('lists every row under its day, filtered by kind and by unread', async () => {
		const user = userEvent.setup();
		mount('/inbox');
		const list = await screen.findByRole('region', { name: 'Today' });
		expect(within(list).getByText('Pick a database')).toBeTruthy();
		expect(within(list).getByText('Ship billing')).toBeTruthy();
		expect(within(list).getByText('Billing v2')).toBeTruthy();
		expect(within(list).getByText('api')).toBeTruthy();

		await user.click(screen.getByRole('button', { name: /Failures/ }));
		expect(within(list).getByText('Fix login')).toBeTruthy();
		expect(within(list).queryByText('Pick a database')).toBeNull();

		await user.click(screen.getByRole('button', { name: 'Clear' }));
		await user.click(screen.getByRole('button', { name: 'Unread, 3' }));
		expect(within(list).queryByText('Ship billing')).toBeNull();
		expect(within(list).getByText('Refactor')).toBeTruthy();
	});

	it('shows each day once even when rows arrive out of order', async () => {
		const days = 24 * 60;
		const mixed = [
			row({ id: 'week', title: 'Last week', createdAt: minutesAgo(4 * days) }),
			row({ id: 'today', title: 'This morning', createdAt: minutesAgo(1) }),
			row({ id: 'older', title: 'Long ago', createdAt: minutesAgo(30 * days) }),
			row({ id: 'week2', title: 'Earlier this week', createdAt: minutesAgo(3 * days) }),
		];
		api.notifications.mockImplementation(async () => viewOf(mixed));
		mount('/inbox');
		await screen.findByRole('region', { name: 'Today' });
		const labels = screen.getAllByRole('region').map((region) => region.getAttribute('aria-label'));
		expect(labels).toEqual(['Today', 'This week', 'Older']);
		const week = within(screen.getByRole('region', { name: 'This week' }));
		expect(week.getByText('Earlier this week').compareDocumentPosition(week.getByText('Last week')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
	});

	it('opens the task a row is about and marks it read', async () => {
		const user = userEvent.setup();
		const router = mount('/inbox');
		await user.click(await screen.findByRole('button', { name: /Pick a database/ }));
		// The picked row shows beside the list; its way there opens the task.
		const open = await screen.findByRole('button', { name: 'Open task' });
		await user.click(open);
		await waitFor(() => expect(router.state.location.pathname).toBe('/agents/ask'));
		expect(api.readNotifications).toHaveBeenCalledWith({ ids: ['ask'] });
	});

	it('marks everything read at once', async () => {
		const user = userEvent.setup();
		mount('/inbox');
		await screen.findByRole('button', { name: /Pick a database/ });
		await user.click(screen.getByRole('button', { name: /Mark all read/ }));
		await waitFor(() => expect(screen.getByRole('button', { name: 'Notifications', hidden: true })).toBeTruthy());
		expect(api.readNotifications).toHaveBeenCalledWith({ all: true });
	});

	it('updates notifications optimistically and rolls back cleanly on failure', async () => {
		let fail!: (error: Error) => void;
		api.readNotifications.mockImplementationOnce(
			() =>
				new Promise((_, reject) => {
					fail = reject;
				}),
		);
		const user = userEvent.setup();
		const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
		client.setQueryData(['notifications'], viewOf(rows));
		const prev = optimisticReadNotifications(client, { ids: ['ask'] });
		expect(prev?.unread['needs-you']).toBe(1);
		expect(client.getQueryData<NotificationsView>(['notifications'])?.unread['needs-you']).toBe(0);
		if (prev) client.setQueryData(['notifications'], prev);
		expect(client.getQueryData<NotificationsView>(['notifications'])?.unread['needs-you']).toBe(1);

		// Also verify UI rollback when API fails after optimistic mark-all-read.
		mount('/inbox');
		await screen.findByRole('button', { name: /Pick a database/ });
		await user.click(screen.getByRole('button', { name: /Mark all read/ }));
		await waitFor(() => expect(api.readNotifications).toHaveBeenCalledWith({ all: true }));
		fail(new Error('network down'));
		await waitFor(() => expect(screen.getByRole('button', { name: 'Notifications, 2 unread' })).toBeTruthy());
	});
});

describe('Answering from the Inbox', () => {
	const plan = row({ id: 'plan', kind: 'plan', category: 'needs-you', sessionId: 'planned', spaceId: 'sp1', title: 'Billing table', body: 'Plan ready. Approve it or ask for changes.', url: '/projects/sp1/threads/planned', createdAt: minutesAgo(1) });
	const ask = row({ id: 'ask', kind: 'question', category: 'needs-you', sessionId: 'ask', title: 'Pick a database', body: 'Postgres or SQLite?', url: '/agents/ask', createdAt: minutesAgo(2) });
	/** The task's latest turn, as Flue's history read returns it: the reply that asked with the ask tool. */
	const history = {
		messages: [
			{ id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Set up the database' }] },
			{
				id: 'a1',
				role: 'assistant',
				parts: [
					{ type: 'text', text: 'Which one?' },
					{ type: 'dynamic-tool', toolName: 'ask', toolCallId: 'c1', state: 'output-available', input: { question: 'Postgres or SQLite?', options: [{ label: 'Postgres', detail: 'A server' }, { label: 'SQLite', detail: 'One file' }], recommended: 1 } },
				],
			},
		],
	};
	let fetches: string[];

	beforeEach(() => {
		localStorage.clear();
		fetches = [];
		let current = [plan, ask].map((item) => ({ ...item }));
		api.notifications.mockImplementation(async () => viewOf(current));
		api.readNotifications.mockImplementation(async () => viewOf(current));
		api.sessions.mockResolvedValue({ sessions: [] });
		api.session.mockImplementation(async (id: string) =>
			id === 'planned' ? session({ id, planMode: true, plan: '1. Add the invoices table\n2. Show it on the page' }) : session({ id, asking: 'Postgres or SQLite?' }),
		);
		api.answerNotification.mockImplementation(async (id: string) => {
			current = current.map((item) => (item.id === id ? { ...item, read: true } : item));
			return viewOf(current);
		});
		vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
			fetches.push(String(input));
			return new Response(JSON.stringify(history), { status: 200, headers: { 'content-type': 'application/json' } });
		});
	});
	afterEach(() => vi.restoreAllMocks());

	const pick = async (name: RegExp) => {
		const user = userEvent.setup();
		const router = mount('/inbox');
		await user.click(await screen.findByRole('button', { name }));
		return { user, router };
	};

	it('answers a question with an option Anton offered, without leaving the Inbox', async () => {
		const { user, router } = await pick(/Pick a database/);
		const offered = await screen.findByRole('group', { name: 'Answers Anton offered' });
		expect(within(offered).getByText('Recommended')).toBeTruthy();
		expect(fetches).toEqual(['/api/agents/coder/ask?view=history&turns=1']);
		await user.click(within(offered).getByRole('button', { name: /SQLite/ }));
		expect(api.answerNotification).toHaveBeenCalledWith('ask', { text: 'SQLite' });
		expect(await screen.findByText('Sent. Anton is working on it.')).toBeTruthy();
		expect(router.state.location.pathname).toBe('/inbox');
	});

	it('sends an answer of your own with Ctrl+Enter', async () => {
		const { user } = await pick(/Pick a database/);
		await user.type(await screen.findByRole('textbox', { name: 'Or write your own answer' }), 'Neither, use DuckDB');
		await user.keyboard('{Control>}{Enter}{/Control}');
		expect(api.answerNotification).toHaveBeenCalledWith('ask', { text: 'Neither, use DuckDB' });
	});

	it('presses the focused answer on Enter rather than opening the thread', async () => {
		const { user, router } = await pick(/Pick a database/);
		within(await screen.findByRole('group', { name: 'Answers Anton offered' }))
			.getByRole('button', { name: /Postgres/ })
			.focus();
		await user.keyboard('{Enter}');
		expect(api.answerNotification).toHaveBeenCalledWith('ask', { text: 'Postgres' });
		expect(router.state.location.pathname).toBe('/inbox');
	});

	it('approves a plan, or asks for changes to it', async () => {
		const { user } = await pick(/Billing table/);
		expect(await screen.findByText('Add the invoices table')).toBeTruthy();
		await user.type(screen.getByRole('textbox', { name: 'Ask for changes' }), 'Use a view');
		await user.click(screen.getByRole('button', { name: 'Send changes' }));
		expect(api.answerNotification).toHaveBeenCalledWith('plan', { text: 'Use a view' });
	});

	it('approves a plan in one press', async () => {
		const { user } = await pick(/Billing table/);
		await user.click(await screen.findByRole('button', { name: 'Approve and build' }));
		expect(api.answerNotification).toHaveBeenCalledWith('plan', { approve: true, plan: '1. Add the invoices table\n2. Show it on the page' });
		expect(await screen.findByText('Approved. Anton is building it.')).toBeTruthy();
	});

	it('shows why an answer was turned away, and what the task waits on now', async () => {
		api.answerNotification.mockRejectedValueOnce(new Error('This question was already answered.'));
		const { user } = await pick(/Pick a database/);
		api.session.mockImplementation(async (id: string) => session({ id, asking: null }));
		await user.click(within(await screen.findByRole('group', { name: 'Answers Anton offered' })).getByRole('button', { name: /SQLite/ }));
		expect(await screen.findByText('This question was already answered.')).toBeTruthy();
		expect(screen.queryByRole('textbox', { name: 'Or write your own answer' })).toBeNull();
		expect(screen.getByRole('button', { name: 'Open thread' })).toBeTruthy();
	});

	it('answers on a phone too: the row opens over the list, and Back returns to it', async () => {
		vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(max-width: 699px)', addEventListener() {}, removeEventListener() {} }));
		try {
			const { user, router } = await pick(/Pick a database/);
			const offered = await screen.findByRole('group', { name: 'Answers Anton offered' });
			expect(router.state.location.pathname).toBe('/inbox');
			expect(screen.queryByRole('region', { name: 'Today' })).toBeNull();
			await user.click(within(offered).getByRole('button', { name: /SQLite/ }));
			expect(api.answerNotification).toHaveBeenCalledWith('ask', { text: 'SQLite' });
			await user.click(screen.getByRole('button', { name: 'Back to the Inbox' }));
			expect(await screen.findByRole('region', { name: 'Today' })).toBeTruthy();
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it("opens on one project's rows from its link, then leaves the filters to you", async () => {
		const router = mount('/inbox?from=sp1');
		const list = await screen.findByRole('region', { name: 'Today' });
		expect(within(list).getByText('Billing table')).toBeTruthy();
		expect(within(list).queryByText('Pick a database')).toBeNull();
		await waitFor(() => expect(router.state.location.search).toEqual({}));
		expect(screen.getAllByRole('button').filter((button) => /From/.test(button.textContent ?? '') && /Billing v2/.test(button.textContent ?? ''))).toHaveLength(1);
	});
});
