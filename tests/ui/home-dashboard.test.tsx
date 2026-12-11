import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, createRootRoute, createRoute, createRouter, Outlet, RouterProvider } from '@tanstack/react-router';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppNotification } from '@/lib/api/notify';
import type { Session } from '@/lib/api/sessions';
import { session } from './render';

const now = new Date();
const hoursAgo = (hours: number) => new Date(now.getTime() - hours * 3_600_000).toISOString();

const api = vi.hoisted(() => ({
	sessions: vi.fn(),
	notifications: vi.fn(),
	spaces: vi.fn(async () => ({ spaces: [] })),
	editSession: vi.fn(),
}));
vi.mock('@/lib/api', async (original) => ({ ...(await original<typeof import('@/lib/api')>()), api }));
const { HomeDashboard } = await import('@/components/pages/home-dashboard');
const { activityView, level, outcomeCounts } = await import('@/components/home/activity-outcomes');
const { recapGroups, recapSentence } = await import('@/components/home/away-recap');
const { planSteps, turnOf } = await import('@/components/home/your-turn-deck');
const away = await import('@/lib/away');
const { PLAN_APPROVED } = await import('@/lib/plan-approval');

const asking = session({ id: 'ask', title: 'Name the invoices table', asking: 'Which name should the new table use?', createdAt: hoursAgo(3) });
const planned = session({ id: 'plan', title: 'Split the docs by version', planMode: true, plan: '1. Move the v1 pages\n2. Add a version switcher\n3. Build both in CI\n4. Fix links', createdAt: hoursAgo(2) });
const broken = session({ id: 'err', title: 'Fix the failing checks', status: 'error', errorMessage: 'Sandbox stopped: the install ran past 300 s', createdAt: hoursAgo(1) });

function mount(sessions: Session[]) {
	api.sessions.mockResolvedValue({ sessions });
	const root = createRootRoute({ component: () => <Outlet /> });
	const tree = root.addChildren([
		createRoute({ getParentRoute: () => root, path: '/', component: HomeDashboard }),
		createRoute({ getParentRoute: () => root, path: '/tasks', component: () => <div>Tasks</div> }),
		createRoute({ getParentRoute: () => root, path: '/agents/$sessionId', component: () => <div>Task page</div> }),
		createRoute({ getParentRoute: () => root, path: '/projects/$spaceId/threads/$threadId', component: () => <div>Thread page</div> }),
	]);
	const router = createRouter({ routeTree: tree, history: createMemoryHistory({ initialEntries: ['/'] }) });
	render(
		<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
			<RouterProvider router={router} />
		</QueryClientProvider>,
	);
	return router;
}

/** The front card: the one card a screen reader is not told to skip. */
const front = () => screen.getByRole('article');
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 450)));

describe('home: your turn deck', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		localStorage.clear();
		sessionStorage.clear();
		away.dismissAway();
		api.notifications.mockResolvedValue({ notifications: [], unread: {} });
	});

	it('stacks what waits on you and turns with the arrow keys, announcing each card', async () => {
		mount([asking, planned, broken]);
		const deck = await screen.findByRole('region', { name: 'Tasks waiting on you' });
		expect(screen.getByText('3 waiting on you')).toBeTruthy();
		expect(front().getAttribute('aria-label')).toBe('Failed: Fix the failing checks');
		// Behind the front, cards are hidden from assistive tech and out of the tab order.
		expect(deck.querySelectorAll('[inert]')).toHaveLength(2);

		fireEvent.keyDown(deck, { key: 'ArrowRight' });
		await waitFor(() => expect(front().getAttribute('aria-label')).toBe('Plan to approve: Split the docs by version'));
		expect(deck.querySelector('.is-sinking')?.getAttribute('data-id')).toBe('err');
		expect(screen.getByText('Plan to approve: Split the docs by version. 2 of 3.')).toBeTruthy();
		await settle();
		expect(deck.querySelector('.is-sinking')).toBeNull();
		expect(deck.querySelector('[data-id="err"]')?.getAttribute('data-pos')).toBe('2');

		fireEvent.keyDown(deck, { key: 'ArrowLeft' });
		await waitFor(() => expect(front().getAttribute('aria-label')).toBe('Failed: Fix the failing checks'));
		await settle();
		await userEvent.click(screen.getByRole('button', { name: 'Previous card' }));
		await waitFor(() => expect(front().getAttribute('aria-label')).toBe('Question: Name the invoices table'));
	});

	it('keeps focus in the deck when a card it was on turns away', async () => {
		mount([asking, planned]);
		const deck = await screen.findByRole('region', { name: 'Tasks waiting on you' });
		const was = front().getAttribute('aria-label');
		const action = within(front()).getAllByRole('button')[0];
		action.focus();
		fireEvent.keyDown(action, { key: 'ArrowRight' });
		await waitFor(() => expect(front().getAttribute('aria-label')).not.toBe(was));
		expect(document.activeElement).toBe(deck);
	});

	it('answers a question in place, then opens the task with the answer on its way', async () => {
		const router = mount([asking]);
		await userEvent.click(await screen.findByRole('button', { name: 'Answer' }));
		const field = screen.getByLabelText('Your answer');
		await userEvent.type(field, 'invoices');
		fireEvent.keyDown(field, { key: 'Enter', metaKey: true });
		await waitFor(() => expect(router.state.location.pathname).toBe('/agents/ask'));
		expect(sessionStorage.getItem('anton.pending.ask')).toBe('invoices');
	});

	it('approves a plan as the plan card does: plan mode off, then the approval sent', async () => {
		api.editSession.mockResolvedValue({ ...planned, planMode: false });
		const router = mount([planned]);
		expect(within(await screen.findByRole('article')).getByText('Move the v1 pages')).toBeTruthy();
		expect(screen.getByText('The rest of the plan is in the task.')).toBeTruthy();
		await userEvent.click(screen.getByRole('button', { name: 'Approve and build' }));
		await waitFor(() => expect(router.state.location.pathname).toBe('/agents/plan'));
		expect(api.editSession).toHaveBeenCalledWith('plan', { planMode: false });
		expect(sessionStorage.getItem('anton.pending.plan')).toBe(PLAN_APPROVED);
	});

	it('reads what a task wants from you', () => {
		expect(turnOf(asking)).toBe('question');
		expect(turnOf(planned)).toBe('plan');
		expect(turnOf(broken)).toBe('failed');
		expect(turnOf(session({ pullRequest: { state: 'open', checks: 'failed', runs: [] } }))).toBe('checks');
		expect(planSteps('Intro\n- **Move** pages\n2) Add `switcher`')).toEqual(['Move pages', 'Add switcher']);
	});
});

const note = (patch: Partial<AppNotification>): AppNotification => ({
	id: 'n',
	kind: 'done',
	category: 'done',
	sessionId: 's1',
	spaceId: null,
	title: 'Task',
	body: '',
	url: '/agents/s1',
	createdAt: hoursAgo(1),
	read: false,
	...patch,
});

describe('home: while you were away', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		localStorage.clear();
		away.dismissAway();
	});

	it('opens a recap only after a gap of six hours, stretching a recap still showing', () => {
		const at = Date.now();
		const iso = (ms: number) => new Date(ms).toISOString();
		away.markSeen(at);
		away.markSeen(at + away.AWAY_MS - 1);
		expect(away.awayStretch()).toBeNull();
		expect(localStorage.getItem('anton.seenAt')).toBe(String(at + away.AWAY_MS - 1));
		away.markSeen(at + 2 * away.AWAY_MS);
		expect(away.awayStretch()).toEqual({ since: iso(at + away.AWAY_MS - 1), until: iso(at + 2 * away.AWAY_MS) });
		away.markSeen(at + 4 * away.AWAY_MS);
		expect(away.awayStretch()).toEqual({ since: iso(at + away.AWAY_MS - 1), until: iso(at + 4 * away.AWAY_MS) });
		away.dismissAway();
		expect(away.awayStretch()).toBeNull();
	});

	it('keeps the gap when a tab hidden for hours is closed', () => {
		vi.useFakeTimers({ toFake: ['Date'] });
		try {
			Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
			away.trackPresence();
			localStorage.setItem('anton.seenAt', '1000');
			vi.setSystemTime(1000 + 2 * away.AWAY_MS);
			window.dispatchEvent(new Event('pagehide'));
			expect(localStorage.getItem('anton.seenAt')).toBe('1000');
		} finally {
			Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
			vi.useRealTimers();
		}
	});

	it('opens the recap when you come back to a window left open and untouched overnight', () => {
		vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
		try {
			const night = 1_000_000_000;
			vi.setSystemTime(night);
			away.trackPresence();
			localStorage.setItem('anton.seenAt', String(night));
			// Eight hours with the window still visible and no one at it.
			vi.advanceTimersByTime(8 * 3_600_000);
			expect(away.awayStretch()).toBeNull();
			expect(localStorage.getItem('anton.seenAt')).toBe(String(night));
			window.dispatchEvent(new Event('pointermove'));
			expect(away.awayStretch()).toEqual({ since: new Date(night).toISOString(), until: new Date(night + 8 * 3_600_000).toISOString() });
		} finally {
			vi.useRealTimers();
		}
	});

	it('sums up the Inbox since you left, and lists a tile’s tasks', async () => {
		localStorage.setItem('anton.seenAt', String(now.getTime() - 10 * 3_600_000));
		away.markSeen(now.getTime());
		api.notifications.mockResolvedValue({
			notifications: [
				note({ id: 'm1', kind: 'merged', title: 'Rename usage columns', url: '/agents/m1' }),
				note({ id: 'm2', kind: 'merged', title: 'Cap downloads', url: '/agents/m2' }),
				note({ id: 'q', kind: 'question', title: 'Name the table', url: '/agents/q' }),
				note({ id: 'f', kind: 'failed', title: 'Fix checks', url: '/agents/f' }),
				note({ id: 'old', kind: 'done', title: 'Before you left', createdAt: hoursAgo(30) }),
			],
			unread: {},
		});
		const router = mount([asking]);
		const recap = await screen.findByRole('region', { name: /2 pull requests merged and 1 task asked for you\. One task failed\./ });
		expect(within(recap).getByRole('button', { name: /Merged\s*2/ }).getAttribute('aria-pressed')).toBe('true');
		expect(within(recap).getByRole('button', { name: /Finished\s*0/ }).hasAttribute('disabled')).toBe(true);
		expect(within(recap).queryByText('Before you left')).toBeNull();
		await userEvent.click(within(recap).getByRole('button', { name: /Failed\s*1/ }));
		await userEvent.click(within(recap).getByRole('link', { name: /Fix checks/ }));
		await waitFor(() => expect(router.state.location.pathname).toBe('/agents/f'));
	});

	it('goes away when dismissed', async () => {
		localStorage.setItem('anton.seenAt', String(now.getTime() - 10 * 3_600_000));
		away.markSeen(now.getTime());
		api.notifications.mockResolvedValue({ notifications: [note({ id: 'd', title: 'Prune retries' })], unread: {} });
		mount([asking]);
		await userEvent.click(await screen.findByRole('button', { name: 'Dismiss the recap' }));
		expect(screen.queryByRole('region', { name: /finished/ })).toBeNull();
	});

	it('words the sentence by what happened', () => {
		const stretch = { since: hoursAgo(12), until: hoursAgo(0.5) };
		const groups = (kinds: AppNotification['kind'][]) => recapGroups(kinds.map((kind, index) => note({ id: String(index), kind })), stretch);
		expect(recapSentence(groups(['done']))).toEqual({ lead: '1 task finished.', aside: null });
		expect(recapSentence(groups(['merged', 'done', 'done', 'plan']))).toEqual({ lead: '1 pull request merged, 2 tasks finished and 1 task asked for you.', aside: null });
		expect(recapSentence(groups(['checks-failed', 'failed']))).toEqual({ lead: '2 tasks failed.', aside: null });
		// What arrived after you came back is not part of the recap.
		expect(recapGroups([note({ id: 'late', kind: 'merged', createdAt: hoursAgo(0.1) })], stretch).merged).toEqual([]);
	});
});

describe('home: activity and outcomes', () => {
	it('counts tasks a day over sixteen weeks, with this week, the busiest weekday and the longest run', () => {
		const wednesday = new Date(2026, 11, 9, 15);
		const day = (back: number) => new Date(2026, 11, 9 - back, 10).toISOString();
		const view = activityView([day(0), day(0), day(1), day(2), day(7), day(9), day(200)], wednesday);
		expect(view.days).toHaveLength(16 * 7);
		expect(view.days[0].key).toBe('2026-08-24');
		expect(view.days.filter((entry) => entry.future)).toHaveLength(4);
		expect(view.total).toBe(6);
		expect(view.thisWeek).toBe(4);
		expect(view.lastWeek).toBe(2);
		expect(view.longest).toBe(3);
		expect(view.busiest).toBe('Wednesday');
		expect(level(0, 4)).toBe(0);
		expect(level(1, 4)).toBe(1);
		expect(level(4, 4)).toBe(4);
	});

	it('sorts the last thirty days into outcomes', () => {
		const at = Date.parse('2026-12-11T12:00:00Z');
		const recent = '2026-12-01T00:00:00Z';
		const counts = outcomeCounts(
			[
				session({ createdAt: recent, pullRequest: { state: 'merged', checks: 'passed', runs: [] } }),
				session({ createdAt: recent, pullRequest: { state: 'open', checks: 'pending', runs: [] } }),
				session({ createdAt: recent, working: true }),
				session({ createdAt: recent, asking: 'Which one?' }),
				session({ createdAt: recent, status: 'error', errorMessage: 'boom' }),
				session({ createdAt: recent }),
				session({ createdAt: '2026-10-01T00:00:00Z' }),
			],
			at,
		);
		expect(counts).toEqual({ merged: 1, open: 1, finished: 0, running: 1, waiting: 1, failed: 1, idle: 1 });
	});

	it('counts only resolved tasks as finished; queued and idle ones are not', () => {
		const at = Date.parse('2026-12-11T12:00:00Z');
		const recent = '2026-12-01T00:00:00Z';
		const counts = outcomeCounts(
			[
				session({ createdAt: recent, asking: 'Which one?' }),
				session({ createdAt: recent, asking: 'And this?' }),
				session({ createdAt: recent, spaceId: 'space_1', threadState: 'queued', brief: 'Add the table' }),
				session({ createdAt: recent, spaceId: 'space_1', threadState: 'idle' }),
				session({ createdAt: recent, spaceId: 'space_1', threadState: 'resolved', resolvedAt: recent }),
				session({ createdAt: recent, resolvedAt: recent, pullRequest: { state: 'closed', checks: null, runs: [] } }),
			],
			at,
		);
		expect(counts).toEqual({ merged: 0, open: 0, finished: 2, running: 0, waiting: 2, failed: 0, idle: 2 });
	});

	it('shows the day picked with the arrow keys on screen, not only to screen readers', async () => {
		mount([asking]);
		const chart = await screen.findByRole('figure', { name: /Tasks started each day/ });
		chart.focus();
		fireEvent.keyDown(chart, { key: 'ArrowLeft' });
		const region = within(screen.getByRole('region', { name: 'Activity' }));
		const read = await region.findAllByText(/^\w{3} \d{1,2}: (No tasks|\d+ tasks?)$/);
		expect(read.some((element) => !element.closest('.sr-only'))).toBe(true);
	});

	it('draws both cards on Home', async () => {
		mount([asking]);
		expect(await screen.findByRole('region', { name: 'Activity' })).toBeTruthy();
		expect(screen.getByRole('img', { name: /1 task in 30 days: 1 waiting/ })).toBeTruthy();
	});
});
