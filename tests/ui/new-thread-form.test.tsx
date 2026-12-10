import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, createRootRoute, createRoute, createRouter, Outlet, RouterProvider } from '@tanstack/react-router';
import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Space } from '@/lib/api/spaces';
import { TooltipProvider } from '@/components/ui/tooltip';
import { session } from './render';

const api = vi.hoisted(() => ({
	sessions: vi.fn(),
	session: vi.fn(),
	spaces: vi.fn(),
	models: vi.fn(async () => ({ models: [], default: 'openrouter/test/cheap' })),
	startThread: vi.fn(async () => ({ id: 'new' })),
	attachToProject: vi.fn(),
	budget: vi.fn(async () => ({ limits: { dailyUsd: null, taskUsd: null }, today: 0, task: 0, blocked: null })),
	commands: vi.fn(async () => ({ commands: [] as Array<{ name: string; prompt: string }> })),
	plugins: vi.fn(async () => ({ plugins: [] })),
	subscriptions: vi.fn(async () => ({ subscriptions: [] })),
}));
vi.mock('@/lib/api', async (original) => ({ ...(await original<typeof import('@/lib/api')>()), api }));
const { NewThreadForm } = await import('@/components/projects/project-feed');
const { StartingTask } = await import('@/components/thread/starting-task');
const { openingPrompt, useStarting } = await import('@/lib/starting');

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

describe('NewThreadForm', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		localStorage.clear();
		api.sessions.mockResolvedValue({ sessions: [] });
		api.spaces.mockResolvedValue({ spaces: [space] });
	});

	it('shows selected attachment previews in StartingTask while uploads wait and retains the assembled brief across madeAlready', async () => {
		const uploadPromises: Array<(value: { name: string; path: string; size: number; kind: string; text: string | null; cut: null }) => void> = [];
		api.attachToProject.mockImplementation(
			() =>
				new Promise((resolve) => {
					uploadPromises.push(resolve);
				}),
		);
		const root = createRootRoute({ component: () => <Outlet /> });
		const spaceRoute = createRoute({
			getParentRoute: () => root,
			path: '/projects/$spaceId',
			component: () => <NewThreadForm space={space} onDone={() => {}} />,
		});
		const threadRoute = createRoute({
			getParentRoute: () => root,
			path: '/projects/$spaceId/threads/$threadId',
			component: function StartingRoute() {
				const { threadId } = threadRoute.useParams();
				const starting = useStarting(threadId);
				return starting ? <StartingTask starting={starting} workspace={false} onDiscard={() => {}} /> : <p data-testid="opened-brief">{openingPrompt(threadId)}</p>;
			},
		});
		const router = createRouter({
			routeTree: root.addChildren([spaceRoute, threadRoute]),
			history: createMemoryHistory({ initialEntries: ['/projects/space_1'] }),
		});
		const view = render(
			<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
				<TooltipProvider>
					<RouterProvider router={router} />
				</TooltipProvider>
			</QueryClientProvider>,
		);

		const box = await screen.findByRole('textbox', { name: /What should this thread do/ });
		const image = new File(['png'], 'mock.png', { type: 'image/png' });
		const spec = new File(['spec'], 'spec.txt', { type: 'text/plain' });
		fireEvent.paste(box, {
			clipboardData: {
				files: [image, spec],
				getData: () => '',
			},
		});
		await screen.findByRole('img', { name: 'mock.png' });

		await userEvent.click(screen.getByRole('button', { name: 'Start thread' }));
		await screen.findByText('Starting the thread');
		const threadId = router.state.location.pathname.split('/').pop()!;
		expect(uploadPromises).toHaveLength(2);
		expect(screen.getByRole('button', { name: 'Uploading mock.png' })).toBeTruthy();
		expect(screen.getByRole('img', { name: 'mock.png' }).getAttribute('src')).toMatch(/^data:image\/png;base64,/);
		expect(screen.getByText('spec.txt')).toBeTruthy();
		expect(screen.getByText('Uploading · 4 B')).toBeTruthy();
		expect(view.container.querySelector('[data-sent-body]')).toBeNull();

		api.startThread.mockRejectedValueOnce(new Error('Connection lost'));
		api.session.mockResolvedValueOnce(
			session({ id: threadId, spaceId: 'space_1', title: 'mock.png', working: true, threadState: 'working', brief: null, handingBrief: null }),
		);
		await act(async () => {
			uploadPromises[0]!({ name: 'mock.png', path: 'mock.png', size: 3, kind: 'PNG image', text: null, cut: null });
			uploadPromises[1]!({ name: 'spec.txt', path: 'spec.txt', size: 4, kind: 'text', text: 'spec', cut: null });
		});

		const openedBrief = await screen.findByTestId('opened-brief');
		expect(openedBrief.textContent).toContain('<attachment name="mock.png" path="mock.png" kind="PNG image" size="3" library="project">');
		expect(openedBrief.textContent).toContain('<attachment name="spec.txt" path="spec.txt" kind="text" size="4" library="project">');
		expect(openingPrompt(threadId)).toContain('<attachment name="mock.png" path="mock.png" kind="PNG image" size="3" library="project">');
	});
});
