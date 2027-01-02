import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, createRootRoute, createRoute, createRouter, Outlet, RouterProvider } from '@tanstack/react-router';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RecapEvent } from '@/lib/api/notify';
import type { Session } from '@/lib/api/sessions';
import { session } from './render';

const now = new Date();
const hoursAgo = (hours: number) => new Date(now.getTime() - hours * 3_600_000).toISOString();

const api = vi.hoisted(() => ({
	sessions: vi.fn(),
	notifications: vi.fn(),
	recap: vi.fn(),
	spaces: vi.fn(async () => ({ spaces: [] })),
	editSession: vi.fn(),
	skillInsights: vi.fn(),
}));
vi.mock('@/lib/api', async (original) => ({ ...(await original<typeof import('@/lib/api')>()), api }));
const { HomeDashboard } = await import('@/components/pages/home-dashboard');
const { activityView, level, outcomeCounts } = await import('@/components/home/activity-outcomes');
const { periodStart, recapGroups, recapSentence } = await import('@/components/home/recap');
const { planSteps, turnOf } = await import('@/components/home/your-turn-deck');
const { PLAN_APPROVED } = await import('../../src/core/plan-approval');

const asking = session({ id: 'ask', title: 'Name the invoices table', asking: 'Which name should the new table use?', createdAt: hoursAgo(3) });
const planned = session({ id: 'plan', title: 'Split the docs by version', planMode: true, plan: '1. Move the v1 pages\n2. Add a version switcher\n3. Build both in CI\n4. Fix links', createdAt: hoursAgo(2) });
const broken = session({ id: 'err', title: 'Fix the failing checks', status: 'error', errorMessage: 'Sandbox stopped: the install ran past 300 s', createdAt: hoursAgo(1) });

function mount(sessions: Session[]) {
	api.sessions.mockResolvedValue({ sessions });
	const root = createRootRoute({ component: () => <Outlet /> });
	const tree = root.addChildren([
		createRoute({ getParentRoute: () => root, path: '/', component: HomeDashboard }),
		createRoute({ getParentRoute: () => root, path: '/tasks', component: () => <div>Tasks</div> }),
		createRoute({ getParentRoute: () => root, path: '/settings/$section', component: () => <div>Settings</div> }),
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

beforeEach(() => {
	api.recap.mockReset();
	api.recap.mockResolvedValue({ events: [] });
	api.skillInsights.mockResolvedValue({ days: 30, totals: { tasks: 0, tasksWithSkills: 0, mergedPrs: 0, mergedWithSkills: 0, credit: 0, spend: 0, idleListingTokens: 0 }, skills: [], dormant: [] });
});

describe('home: your turn deck', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		localStorage.clear();
		sessionStorage.clear();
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

const note = (patch: Partial<RecapEvent>): RecapEvent => ({
	id: 'n',
	kind: 'done',
	sessionId: patch.id ?? 's1',
	spaceId: null,
	title: 'Task',
	url: '/agents/s1',
	createdAt: hoursAgo(1),
	...patch,
});

describe('home: recap', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		localStorage.clear();
	});

	it('sums up today by default, lists a tile’s tasks, and widens to this week and this month', async () => {
		const day = 86_400_000;
		const startOfToday = Date.parse(periodStart('today'));
		const startOfWeek = Date.parse(periodStart('week'));
		const startOfMonth = Date.parse(periodStart('month'));
		const at = (ms: number) => new Date(ms).toISOString();
		// Earlier this week but not today, and earlier this month but not this week, when the calendar allows it.
		const thisWeek = startOfWeek < startOfToday ? at(startOfToday - 1) : null;
		const thisMonth = startOfMonth < startOfWeek ? at(startOfWeek - 1) : null;
		const events = [
			note({ id: 'm1', kind: 'merged', title: 'Rename usage columns', url: '/agents/m1', createdAt: at(startOfToday + 1000) }),
			note({ id: 'q', kind: 'question', title: 'Name the table', url: '/agents/q', createdAt: at(startOfToday + 2000) }),
			note({ id: 'f', kind: 'failed', title: 'Fix checks', url: '/agents/f', createdAt: at(startOfToday + 3000) }),
			...(thisWeek ? [note({ id: 'w', kind: 'done', title: 'Earlier this week', createdAt: thisWeek })] : []),
			...(thisMonth ? [note({ id: 'mo', kind: 'done', title: 'Earlier this month', createdAt: thisMonth })] : []),
			// Before this week too: a week that began last month (Mon 28 Dec for Sat 2 Jan) would otherwise count it.
			note({ id: 'old', kind: 'done', title: 'Last month', createdAt: at(Math.min(startOfMonth, startOfWeek) - day) }),
		];
		api.recap.mockImplementation(async (since: string) => ({ events: events.filter((event) => event.createdAt >= since) }));
		const router = mount([asking]);
		const recap = within(await screen.findByRole('region', { name: 'Recap' }));
		expect(recap.getByRole('radio', { name: 'Today' }).getAttribute('aria-checked')).toBe('true');
		await recap.findByText(/1 pull request merged and 1 task asked for you\./);
		expect(recap.getByText('One task failed.')).toBeTruthy();
		expect(recap.getByRole('button', { name: /Finished\s*0/ }).hasAttribute('disabled')).toBe(true);

		await userEvent.click(recap.getByRole('radio', { name: 'This week' }));
		await recap.findByRole('button', { name: new RegExp(`Finished\\s*${thisWeek ? 1 : 0}`) });
		await userEvent.click(recap.getByRole('radio', { name: 'This month' }));
		await recap.findByRole('button', { name: new RegExp(`Finished\\s*${(thisWeek ? 1 : 0) + (thisMonth ? 1 : 0)}`) });
		expect(recap.queryByText('Last month')).toBeNull();

		await userEvent.click(recap.getByRole('button', { name: /Failed\s*1/ }));
		await userEvent.click(recap.getByRole('link', { name: /Fix checks/ }));
		await waitFor(() => expect(router.state.location.pathname).toBe('/agents/f'));
	});

	it('moves the period with the arrow keys, as one Tab stop', async () => {
		mount([asking]);
		const recap = within(await screen.findByRole('region', { name: 'Recap' }));
		const today = recap.getByRole('radio', { name: 'Today' });
		expect(recap.getAllByRole('radio').map((radio) => radio.tabIndex)).toEqual([0, -1, -1]);
		today.focus();
		await userEvent.keyboard('{ArrowRight}');
		const week = recap.getByRole('radio', { name: 'This week' });
		expect(document.activeElement).toBe(week);
		expect(week.getAttribute('aria-checked')).toBe('true');
		await userEvent.keyboard('{End}');
		expect(recap.getByRole('radio', { name: 'This month' }).getAttribute('aria-checked')).toBe('true');
		await userEvent.keyboard('{ArrowRight}');
		expect(document.activeElement).toBe(today);
		expect(today.getAttribute('aria-checked')).toBe('true');
		await userEvent.tab();
		expect(document.activeElement?.getAttribute('role')).not.toBe('radio');
	});

	it('says so when nothing happened in the period', async () => {
		mount([asking]);
		expect(await screen.findByText('Nothing finished, merged or failed today.')).toBeTruthy();
	});

	it('starts a week on Monday and a month on the first, in local time', () => {
		const thursday = new Date(2026, 11, 10, 15, 30);
		expect(periodStart('today', thursday)).toBe(new Date(2026, 11, 10).toISOString());
		expect(periodStart('week', thursday)).toBe(new Date(2026, 11, 7).toISOString());
		expect(periodStart('month', thursday)).toBe(new Date(2026, 11, 1).toISOString());
		expect(periodStart('week', new Date(2026, 11, 6, 9))).toBe(new Date(2026, 10, 30).toISOString());
	});

	it('words the sentence by what happened', () => {
		const stretch = { since: hoursAgo(12), until: hoursAgo(0.5) };
		const groups = (kinds: RecapEvent['kind'][]) => recapGroups(kinds.map((kind, index) => note({ id: String(index), kind })), stretch);
		expect(recapSentence(groups(['done']))).toEqual({ lead: '1 task finished.', aside: null });
		expect(recapSentence(groups(['merged', 'done', 'done', 'plan']))).toEqual({ lead: '1 pull request merged, 2 tasks finished and 1 task asked for you.', aside: null });
		expect(recapSentence(groups(['checks-failed', 'failed']))).toEqual({ lead: '2 tasks failed.', aside: null });
		expect(recapGroups([note({ id: 'late', kind: 'merged', createdAt: hoursAgo(0.1) })], stretch).merged).toEqual([]);
		expect(
			recapGroups(
				[
					note({ id: 'cf', kind: 'checks-failed', sessionId: 'same', createdAt: hoursAgo(2) }),
					note({ id: 'f', kind: 'failed', sessionId: 'same', createdAt: hoursAgo(1) }),
				],
				stretch,
			).failed,
		).toHaveLength(1);
	});

	it('counts two finished moments of one task once and lists its latest', async () => {
		const start = Date.parse(periodStart('today'));
		const at = (ms: number) => new Date(ms).toISOString();
		const events = [
			note({ id: 'first-finish', kind: 'done', sessionId: 'same', title: 'First finish', url: '/agents/same', createdAt: at(start + 1000) }),
			note({ id: 'second-finish', kind: 'done', sessionId: 'same', title: 'Second finish', url: '/agents/same', createdAt: at(start + 2000) }),
		];
		api.recap.mockImplementation(async (since: string) => ({ events: events.filter((event) => event.createdAt >= since) }));
		mount([asking]);
		const recap = within(await screen.findByRole('region', { name: 'Recap' }));
		await userEvent.click(await recap.findByRole('button', { name: /Finished\s*1/ }));
		expect(recap.getByRole('link', { name: /Second finish/ })).toBeTruthy();
		expect(recap.queryByRole('link', { name: /First finish/ })).toBeNull();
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
		expect(screen.queryByRole('region', { name: 'Skills that shipped' })).toBeNull();
	});

	it('ranks the skills by merged pull requests, linking to their usage', async () => {
		const row = (skill: string, mergedPrs: number) => ({ skill, mergedPrs, tasksUsing: mergedPrs + 1 });
		api.skillInsights.mockResolvedValue({ days: 30, totals: {}, skills: [row('tdd', 3), row('pdf', 1), row('unused', 0)], dormant: [] });
		const router = mount([asking]);
		const card = within(await screen.findByRole('region', { name: 'Skills that shipped' }));
		expect(card.getAllByRole('listitem').map((item) => item.textContent)).toEqual(['tdd3 merged PRs', 'pdf1 merged PR']);
		await userEvent.click(card.getByRole('link', { name: /All skills/ }));
		await waitFor(() => expect(router.state.location.pathname).toBe('/settings/skills'));
		expect(router.state.location.search).toMatchObject({ tab: 'usage' });
	});
});
