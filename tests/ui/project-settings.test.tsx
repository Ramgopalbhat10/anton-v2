import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { Space, SpaceUsage } from '@/lib/api/spaces';

const model = (id: string, name: string) => ({
	id,
	name,
	vendor: 'Acme',
	description: '',
	createdAt: 0,
	contextLength: 128_000,
	maxOutput: null,
	price: { input: 0, output: 0 },
	vision: false,
	reasoning: ['low', 'high'],
	defaultReasoning: 'high',
});

const api = vi.hoisted(() => ({
	modelEndpoints: vi.fn(async () => ({ endpoints: [] })),
	space: vi.fn(),
	subscriptions: vi.fn(async () => ({ subscriptions: [] })),
	editSpace: vi.fn(async (_id: string, change: object) => change),
	generalSettings: vi.fn(),
	models: vi.fn(async () => ({
		models: [model('openrouter/acme/model', 'Model'), model('openrouter/acme/fast', 'Fast')],
		default: 'openrouter/acme/model',
		enabled: ['openrouter/acme/model', 'openrouter/acme/fast'],
	})),
	projects: vi.fn(async () => ({ projects: [] })),
	spaceUsage: vi.fn(async (): Promise<SpaceUsage> => ({ today: 0, month: 0, byThread: [], byModel: [], daily: [] })),
	deleteSpace: vi.fn(async () => undefined),
}));

vi.mock('@/lib/api', async (original) => ({ ...(await original<typeof import('@/lib/api')>()), api }));
const projectSkillsApi = vi.hoisted(() => ({
	skills: vi.fn(async () => ({
		skills: [
			{ name: 'house-style', description: 'How we write code here.', from: 'acme/demo', tokens: 1_200 },
			{ name: 'caveman', description: 'Talk briefly.', from: 'Installed', tokens: 300 },
		],
	})),
}));
vi.mock('@/lib/api/project-skills', () => ({ projectSkillsApi }));

const { ProjectSettingsModal } = await import('@/components/projects/project-settings-modal');
// The card loads its sections on first open; loaded here, so a test waits for a render, not a module.
await import('@/components/projects/project-settings');
const { closeProjectSettings, openProjectSettings } = await import('@/lib/project-settings-modal');

const general = {
	model: null,
	reasoning: null,
	planMode: false,
	reviewPullRequests: true,
	codeMode: false,
	visualReplies: 'some',
	pageNetwork: true,
	skillsFooter: false,
	imageModel: null,
	titleModel: null,
	compactAt: 200_000,
	claudeCodeCompactAt: 200_000,
	agentModels: { explorer: null, tester: { model: 'openrouter/acme/fast', reasoning: 'low' }, browser: null, computer: null, reviewer: null, prePushReviewer: null },
};

const space = (patch: Partial<Space> = {}): Space => ({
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
	counts: { waiting: 0, working: 0, queued: 0, review: 0, landing: 0, idle: 0, resolved: 0 },
	threads: 0,
	activeAt: '2026-10-03T00:00:00Z',
	createdAt: '2026-10-01T00:00:00Z',
	updatedAt: '2026-10-03T00:00:00Z',
	...patch,
});

function page(current: Space) {
	api.space.mockResolvedValue(current);
	api.generalSettings.mockResolvedValue(general);
	api.editSpace.mockImplementation(async (_id: string, change: object) => ({ ...current, ...change }));
	closeProjectSettings();
	openProjectSettings('space_1');
	const root = createRootRoute({ component: () => <ProjectSettingsModal /> });
	const tree = root.addChildren([
		createRoute({ getParentRoute: () => root, path: '/projects/$spaceId', component: () => null }),
		createRoute({ getParentRoute: () => root, path: '/projects/$spaceId/settings', component: () => null }),
	]);
	const router = createRouter({ routeTree: tree, history: createMemoryHistory({ initialEntries: ['/projects/space_1'] }) });
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	render(
		<QueryClientProvider client={client}>
			<RouterProvider router={router} />
		</QueryClientProvider>,
	);
	return client;
}

describe('Project settings', () => {
	it('pins a skill for every thread in the project, and unpins it', async () => {
		const user = userEvent.setup();
		page(space({ alwaysOnSkills: ['gone'] }));
		await user.click(await screen.findByRole('button', { name: 'Skills' }));
		const block = within(await screen.findByRole('region', { name: 'Always-on skills' }));
		expect(await block.findByText(/Not in these repositories/)).toBeTruthy();
		await user.click(block.getByRole('button', { name: 'Add' }));
		await user.type(await screen.findByRole('textbox', { name: 'Find a skill' }), 'house');
		expect(screen.queryByRole('option', { name: /caveman/ })).toBeNull();
		await user.click(screen.getByRole('option', { name: /house-style/ }));
		expect(api.editSpace).toHaveBeenLastCalledWith('space_1', { alwaysOnSkills: ['gone', 'house-style'] });
		expect(await block.findByText('How we write code here.')).toBeTruthy();
		expect(block.getByText(/1.2K tokens in every thread/)).toBeTruthy();
		await user.click(block.getByRole('button', { name: 'Stop always loading /gone' }));
		expect(api.editSpace).toHaveBeenLastCalledWith('space_1', { alwaysOnSkills: ['house-style'] });
	});

	it('plots the first UTC day and counts it in the 14-day total', async () => {
		vi.useFakeTimers({ toFake: ['Date'] });
		try {
			vi.setSystemTime(new Date('2026-12-14T12:00:00Z'));
			api.spaceUsage.mockResolvedValueOnce({
				today: 0.5, month: 0.5, byThread: [{ id: 'work', title: 'Boundary', tokens: 34, cost: 0.5 }], byModel: [],
				daily: [{ day: '2026-12-01', tokens: 12, cost: 0.25 }, { day: '2026-12-14', tokens: 34, cost: 0.5 }],
			});
			page(space());
			fireEvent.click(await screen.findByRole('button', { name: 'Usage' }));
			const activity = within(await screen.findByRole('region', { name: 'Project activity' }));
			expect(activity.getByText('tokens in 14 days').textContent).toContain('46 tokens');
			fireEvent.keyDown(activity.getByRole('figure'), { key: 'Home' });
			expect(activity.getByLabelText('12')).toBeTruthy();
		} finally {
			vi.useRealTimers();
		}
	});

	it('separates project history from monthly thread and model comparisons, including no-cost tokens', async () => {
		const day = (back: number) => new Date(Date.now() - back * 86_400_000).toISOString().slice(0, 10);
		api.spaceUsage.mockResolvedValueOnce({
			today: 0.01, month: 0.01,
			byThread: [{ id: 'space_1', title: 'Coordinator', tokens: 12, cost: 0.01 }, { id: 'work', title: 'Fix invoices', tokens: 72, cost: 0 }],
			byModel: [{ key: 'openrouter/acme/fast', tokens: 72, cost: 0 }, { key: null, tokens: 12, cost: 0.01 }],
			daily: [{ day: day(14), tokens: 900, cost: 0.4 }, { day: day(13), tokens: 10, cost: 0 }, { day: day(0), tokens: 84, cost: 0.01 }],
		});
		page(space());
		fireEvent.click(await screen.findByRole('button', { name: 'Usage' }));
		const activity = within(await screen.findByRole('region', { name: 'Project activity' }));
		expect(activity.getByText('tokens in 14 days').textContent).toContain('94 tokens');
		expect(activity.getByText('Threads this month').parentElement?.textContent).toBe('1Threads this month');
		const chart = activity.getByRole('figure', { name: /Tokens per day/ });
		fireEvent.keyDown(chart, { key: 'Home' });
		expect(activity.getByLabelText('10')).toBeTruthy();
		fireEvent.click(activity.getByRole('radio', { name: 'Spend' }));
		expect(activity.getByText('in 14 days').textContent).toContain('$0.01');
		const threads = within(screen.getByRole('region', { name: 'By thread' }));
		expect(threads.getAllByRole('button')[0].textContent).toContain('Fix invoices');
		fireEvent.click(threads.getAllByRole('button')[0]);
		expect(threads.getAllByRole('button', { pressed: true })).toHaveLength(2);
		const models = within(screen.getByRole('region', { name: 'By model' }));
		expect(await models.findByText('Fast')).toBeTruthy();
		expect(models.getByText('Default')).toBeTruthy();
	});

	it('keeps a low-volume model visible when it accounts for the bill', async () => {
		api.spaceUsage.mockResolvedValueOnce({
			today: 0.02, month: 0.02, byThread: [{ id: 'work', title: 'Fix invoices', tokens: 5003, cost: 0.02 }], daily: [],
			byModel: [
				...Array.from({ length: 5 }, (_, i) => ({ key: `plan-${i}`, tokens: 1000, cost: 0 })),
				{ key: 'paid', tokens: 1, cost: 0.02 },
				{ key: 'tail-a', tokens: 1, cost: 0 },
				{ key: 'tail-b', tokens: 1, cost: 0 },
			],
		});
		page(space());
		fireEvent.click(await screen.findByRole('button', { name: 'Usage' }));
		const models = within(await screen.findByRole('region', { name: 'By model' }));
		expect(models.getByText('paid')).toBeTruthy();
		expect(models.queryByText('tail-a')).toBeNull();
		fireEvent.click(models.getByRole('button', { name: /2 more/ }));
		expect(models.getByText('tail-a')).toBeTruthy();
	});

	it('distinguishes an unused project from a failed usage query', async () => {
		api.spaceUsage.mockRejectedValueOnce(new Error('offline'));
		const client = page(space());
		fireEvent.click(await screen.findByRole('button', { name: 'Usage' }));
		expect(await screen.findByText(/Could not load project usage: offline/)).toBeTruthy();
		await client.invalidateQueries({ queryKey: ['space-usage'] });
		expect(await screen.findByText(/No usage yet/)).toBeTruthy();
	});

	it('opens as a card with its sections beside it, and moves between them', async () => {
		page(space({ instructions: 'Keep pull requests small.' }));
		expect(await screen.findByRole('dialog', { name: 'Project settings' })).toBeTruthy();
		// The card's sections load the first time it opens.
		const nav = await screen.findByRole('navigation', { name: 'Project settings' });
		expect(nav.querySelector('[aria-current="page"]')?.textContent).toBe('General');
		fireEvent.click(screen.getByRole('button', { name: 'Instructions' }));
		expect(await screen.findByDisplayValue('Keep pull requests small.')).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Close project settings' }));
		await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Project settings' })).toBeNull());
	});

	it.each(['coordinator', 'thread', 'explorer', 'tester', 'browser', 'computer', 'reviewer'])('saves %s routing in its own project field only', async (caller) => {
		const id = 'openrouter/acme/model';
		const agentModels = Object.fromEntries(['explorer', 'tester', 'browser', 'computer', 'reviewer'].map((agent) => [agent, { model: id, reasoning: 'low' }])) as Space['agentModels'];
		page(space({ coordinatorModel: id, coordinatorReasoning: 'low', threadModel: id, threadReasoning: 'high', agentModels }));
		const callers = ['coordinator', 'thread', 'explorer', 'tester', 'browser', 'computer', 'reviewer'];
		await userEvent.click((await screen.findAllByRole('button', { name: /^Model and reasoning/ }))[callers.indexOf(caller)]);
		await userEvent.click((await screen.findAllByRole('button', { name: 'Routing: Auto' }))[0]);
		await userEvent.click(screen.getByRole('button', { name: /Price/ }));
		await userEvent.keyboard('{Escape}');
		expect(api.editSpace).not.toHaveBeenCalled();
		await userEvent.click(screen.getAllByRole('button', { name: 'Save' })[0]);
		await waitFor(() => expect(api.editSpace).toHaveBeenCalledWith('space_1', expect.objectContaining({
			coordinatorModel: caller === 'coordinator' ? `${id}#sort=price` : id,
			coordinatorReasoning: 'low', threadModel: caller === 'thread' ? `${id}#sort=price` : id, threadReasoning: 'high',
			agentModels: callers.indexOf(caller) > 1 ? { ...agentModels, [caller]: { model: `${id}#sort=price`, reasoning: 'low' } } : agentModels,
		})));
	});
	it('keeps the model picker inside the dialog, where the scroll lock lets its list wheel', async () => {
		page(space());
		const dialog = await screen.findByRole('dialog', { name: 'Project settings' });
		await userEvent.click((await screen.findAllByRole('button', { name: /^Model and reasoning/ }))[0]);
		const models = await screen.findByRole('listbox', { name: 'Models' });
		expect(dialog.contains(models)).toBe(true);
	});

	it('shows what each helper follows, and saves one of its own', async () => {
		page(space());
		// Tester has a model in Settings › General; the rest follow the thread's.
		expect(await screen.findByText('Default · Fast')).toBeTruthy();
		expect(screen.getAllByText("Default · thread's model").length).toBe(5);

		fireEvent.click(screen.getByRole('switch', { name: 'Explorer uses its own model' }));
		// The first Save is the Project card's; each later card saves its own text.
		fireEvent.click(screen.getAllByRole('button', { name: 'Save' })[0]);
		await waitFor(() =>
			expect(api.editSpace).toHaveBeenCalledWith(
				'space_1',
				expect.objectContaining({
					agentModels: { explorer: { model: 'openrouter/acme/model', reasoning: null }, tester: null, browser: null, computer: null, reviewer: null, prePushReviewer: null },
				}),
			),
		);
	});

	it("shows the pre-push reviewer following the project's Reviewer until it has a model of its own", async () => {
		page(space({ agentModels: { explorer: null, tester: null, browser: null, computer: null, reviewer: { model: 'openrouter/acme/model', reasoning: null }, prePushReviewer: null } }));
		expect(await screen.findByText("Default · Reviewer's model")).toBeTruthy();
	});

	it('switches a helper back to the default', async () => {
		page(space({ agentModels: { explorer: { model: 'openrouter/acme/model', reasoning: 'low' }, tester: null, browser: null, computer: null, reviewer: null, prePushReviewer: null } }));
		fireEvent.click(await screen.findByRole('switch', { name: 'Explorer uses its own model' }));
		fireEvent.click(screen.getAllByRole('button', { name: 'Save' })[0]);
		await waitFor(() => expect(api.editSpace).toHaveBeenCalledWith('space_1', expect.objectContaining({ agentModels: { explorer: null, tester: null, browser: null, computer: null, reviewer: null, prePushReviewer: null } })));
	});

	it('reflects live notes updates when unedited and preserves unsaved edits', async () => {
		const initial = space({ instructions: 'Initial guide' });
		const client = page(initial);
		fireEvent.click(await screen.findByRole('button', { name: 'Instructions' }));
		const box = (await screen.findByDisplayValue('Initial guide')) as HTMLTextAreaElement;

		api.space.mockResolvedValue({ ...initial, instructions: 'Updated guide from coordinator' });
		await client.invalidateQueries({ queryKey: ['space', 'space_1'] });
		await waitFor(() => expect(box.value).toBe('Updated guide from coordinator'));

		fireEvent.change(box, { target: { value: 'Unsaved draft instructions' } });
		api.space.mockResolvedValue({ ...initial, instructions: 'Another remote edit' });
		await client.invalidateQueries({ queryKey: ['space', 'space_1'] });
		await waitFor(() => expect(api.space).toHaveBeenCalledTimes(3));
		expect(box.value).toBe('Unsaved draft instructions');
	});
});
