import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, createRootRoute, createRoute, createRouter, Outlet, RouterProvider } from '@tanstack/react-router';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppSummary } from '@/lib/api/apps';

const mocks = vi.hoisted(() => ({
	agent: {
		messages: [] as Array<{ id: string; role: string; parts: Array<{ type: string; text: string }> }>,
		status: 'idle' as 'idle' | 'submitted' | 'streaming',
		sendMessage: vi.fn(async (_text: string, _opts?: unknown) => undefined),
	},
	api: {
		apps: vi.fn(),
		app: vi.fn(),
		resolveApp: vi.fn(),
		editApp: vi.fn(),
		deleteOutput: vi.fn(async () => undefined),
		chooseIncognito: vi.fn(async (_id: string, _choice: unknown) => undefined),
		closeIncognito: vi.fn(async (_id: string) => undefined),
		stopIncognito: vi.fn(async () => undefined),
		registerAppBridge: vi.fn(async () => ({ ok: true as const })),
		unregisterAppBridge: vi.fn(async () => undefined),
		submitAppBridgeResult: vi.fn(async () => ({ ok: true as const })),
		decideAppBridgeApproval: vi.fn(async () => ({ ok: true as const })),
	},
}));

vi.mock('@flue/react', () => ({ useFlueAgent: () => mocks.agent }));
vi.mock('@/lib/api', async (original) => ({ ...(await original<typeof import('@/lib/api')>()), api: mocks.api }));
vi.mock('@/lib/api/apps', async (original) => ({ ...(await original<typeof import('@/lib/api/apps')>()), appsApi: mocks.api }));
vi.mock('@/lib/api/app-bridge', () => ({ appBridgeApi: mocks.api }));
vi.mock('@/components/composer/model-picker', () => ({ ModelPicker: () => null }));
vi.mock('@/lib/models', () => ({ useModels: () => ({ data: { default: 'test/model', models: [] } }) }));
vi.mock('@/components/marks/mascot', () => ({ Mascot: () => null, useMascotMood: () => 'idle' }));
vi.mock('@/components/composer/composer-plus', () => ({ ComposerPlus: () => null }));
vi.mock('@/components/composer/composer-input', () => ({
	ComposerInput: ({ value, onChange, placeholder }: { value: string; onChange: (text: string) => void; placeholder?: string }) => (
		<textarea aria-label="Message" placeholder={placeholder} value={value} onChange={(event) => onChange(event.target.value)} />
	),
}));
vi.mock('@/components/composer/attachments', () => ({
	AttachmentTray: () => null,
	useAttachments: () => ({ images: [], count: 0, dropZone: {}, take: () => ({ files: [], images: [] }), restore: vi.fn(), setNotice: vi.fn() }),
}));
vi.mock('@/components/thread/thread', () => ({
	Thread: ({ sessionId }: { sessionId: string }) => <div data-testid="app-thread" data-session-id={sessionId}>Active thread</div>,
}));

const { AppsPage } = await import('@/components/apps/apps-page');
const { AppViewPage } = await import('@/components/apps/app-view-page');

const sampleApps: AppSummary[] = [
	{
		slug: 'nse-chart-board',
		sessionId: 's1',
		path: 'renders/nse-chart-board.html',
		title: 'NSE Chart Board',
		revision: 3,
		pinned: true,
		size: 12_400,
		mtimeMs: Date.now() - 60_000,
		tools: [{ name: 'get_quote', description: 'Read current quote', readOnly: true }],
		task: { title: 'Market monitor', spaceId: null, chat: true },
	},
	{
		slug: 'loan-calc',
		sessionId: 's2',
		path: 'renders/loan-calc.html',
		title: 'Loan Calculator',
		revision: 1,
		pinned: false,
		size: 4_200,
		mtimeMs: Date.now() - 120_000,
		tools: [],
		task: { title: 'Finance chat', spaceId: null, chat: true },
	},
];

function renderRoute(initialPath: string) {
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	const root = createRootRoute({ component: Outlet });
	const tree = root.addChildren([
		createRoute({ getParentRoute: () => root, path: '/', component: () => <div>Home launcher</div> }),
		createRoute({ getParentRoute: () => root, path: '/apps', component: AppsPage }),
		createRoute({
			getParentRoute: () => root,
			path: '/apps/$slug',
			validateSearch: (search: Record<string, unknown>) => ({
				chat: search.chat === 'open' ? 'open' : search.chat === 'closed' ? 'closed' : undefined,
				mode: search.mode === 'code' ? 'code' : search.mode === 'preview' ? 'preview' : undefined,
			}),
			component: AppViewPage,
		}),
		createRoute({ getParentRoute: () => root, path: '/agents/$sessionId', component: () => <div>Task page</div> }),
	]);
	const router = createRouter({ routeTree: tree, history: createMemoryHistory({ initialEntries: [initialPath] }) });
	const view = render(
		<QueryClientProvider client={client}>
			<RouterProvider router={router} />
		</QueryClientProvider>,
	);
	return { view, router };
}

beforeEach(() => {
	vi.clearAllMocks();
	mocks.agent.messages = [];
	mocks.agent.status = 'idle';
	mocks.api.apps.mockResolvedValue({ apps: sampleApps });
	mocks.api.app.mockImplementation(async (slug: string) => sampleApps.find((item) => item.slug === slug) ?? null);
	mocks.api.editApp.mockImplementation(async (slug: string, patch: Partial<AppSummary>) => ({
		...sampleApps.find((item) => item.slug === slug)!,
		...patch,
	}));
});

describe('Apps showcase and distraction-free runner E2E', () => {
	it('renders the product-style /apps showcase with featured hero, tool count badges, and search filtering', async () => {
		renderRoute('/apps');
		expect(await screen.findByRole('region', { name: 'Featured app' })).toBeTruthy();
		expect(screen.getByText('NSE Chart Board')).toBeTruthy();
		expect(screen.getByText('Loan Calculator')).toBeTruthy();
		expect(screen.getByText('1 tool')).toBeTruthy();
		// Never mounts live iframes inside the showcase gallery.
		expect(document.querySelectorAll('iframe')).toHaveLength(0);

		const search = screen.getByRole('searchbox');
		await userEvent.type(search, 'Loan');
		expect(screen.queryByRole('region', { name: 'Featured app' })).toBeNull();
		expect(screen.getByText('Loan Calculator')).toBeTruthy();
		expect(screen.queryByText('NSE Chart Board')).toBeNull();
	});

	it('preserves ephemeral incognito chat across sidebar toggles and cleans it up on unmount/pagehide', async () => {
		const { view } = renderRoute('/apps/nse-chart-board');
		expect(await screen.findByRole('heading', { name: 'NSE Chart Board' })).toBeTruthy();

		const sidebar = screen.getByRole('complementary', { name: 'App chat assistant' });
		expect(sidebar.getAttribute('data-open')).toBe('false');

		// Open chat sidebar, type a message, and send it.
		await userEvent.click(screen.getByRole('button', { name: 'Ask Anton' }));
		expect(sidebar.getAttribute('data-open')).toBe('true');
		expect(screen.getByText(/Sharing “NSE Chart Board”/)).toBeTruthy();

		const input = screen.getByRole('textbox', { name: 'Message' });
		fireEvent.change(input, { target: { value: 'Explain this chart' } });
		fireEvent.click(screen.getByRole('button', { name: 'Send' }));
		await waitFor(() => expect(mocks.agent.sendMessage).toHaveBeenCalledOnce());

		const [chatId] = mocks.api.chooseIncognito.mock.calls[0];
		expect(chatId).toMatch(/^inco_/);
		expect(mocks.agent.sendMessage.mock.calls[0]![0]).toContain('<for-agent>');
		expect(mocks.agent.sendMessage.mock.calls[0]![0]).toContain('NSE Chart Board');

		// Simulate assistant reply in thread and type a follow-up draft.
		mocks.agent.messages = [{ id: 'm1', role: 'user', parts: [{ type: 'text', text: 'Explain this chart' }] }];
		fireEvent.change(input, { target: { value: 'Draft follow-up' } });

		// Toggle sidebar closed and back open: same incognito session, draft and thread preserved!
		await userEvent.click(screen.getByRole('button', { name: 'Close chat sidebar' }));
		expect(sidebar.getAttribute('data-open')).toBe('false');
		expect(mocks.api.closeIncognito).not.toHaveBeenCalled();

		await userEvent.click(screen.getByRole('button', { name: 'Ask Anton' }));
		expect(sidebar.getAttribute('data-open')).toBe('true');
		expect(screen.getByTestId('app-thread').getAttribute('data-session-id')).toBe(chatId);
		expect((screen.getByRole('textbox', { name: 'Message' }) as HTMLTextAreaElement).value).toBe('Draft follow-up');

		// Leaving / refreshing triggers single cleanup of the used incognito chat.
		act(() => window.dispatchEvent(new Event('pagehide')));
		view.unmount();
		expect(mocks.api.closeIncognito).toHaveBeenCalledExactlyOnceWith(chatId);
	});
});
