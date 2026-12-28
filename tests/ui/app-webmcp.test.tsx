import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, createRootRoute, createRoute, createRouter, Outlet, RouterProvider } from '@tanstack/react-router';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppSummary } from '@/lib/api/apps';
import { takeFromInbox } from '@/lib/composer-inbox';

const mocks = vi.hoisted(() => ({
	agent: { messages: [] as unknown[], status: 'idle', sendMessage: vi.fn(async () => undefined) },
	api: {
		app: vi.fn(),
		deleteOutput: vi.fn(async () => undefined),
		chooseIncognito: vi.fn(async () => undefined),
		closeIncognito: vi.fn(async () => undefined),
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
	ComposerInput: ({ value, onChange }: { value: string; onChange: (text: string) => void }) => (
		<textarea aria-label="Message" value={value} onChange={(event) => onChange(event.target.value)} />
	),
}));
vi.mock('@/components/composer/attachments', () => ({
	AttachmentTray: () => null,
	useAttachments: () => ({ images: [], count: 0, dropZone: {}, take: () => ({ files: [], images: [] }), restore: vi.fn(), setNotice: vi.fn() }),
}));
vi.mock('@/components/thread/thread', () => ({ Thread: () => <div data-testid="thread" /> }));

const { AppViewPage } = await import('@/components/apps/app-view-page');

const testApp: AppSummary = {
	slug: 'nse-board',
	sessionId: 's1',
	path: 'renders/nse-board.html',
	title: 'NSE Board',
	revision: 1,
	pinned: false,
	size: 1000,
	mtimeMs: Date.now(),
	tools: [],
	task: { title: 'Trading', spaceId: null, chat: true },
};

describe('AppViewPage WebMCP mirror & Tools Inspector E2E', () => {
	const registered = new Map<string, { def: { name: string; execute: (args: Record<string, unknown>, ctx: { signal?: AbortSignal }) => Promise<unknown> }; signal?: AbortSignal; aborted: boolean }>();

	beforeEach(() => {
		vi.clearAllMocks();
		registered.clear();
		mocks.api.app.mockResolvedValue(testApp);
		Object.defineProperty(document, 'modelContext', {
			configurable: true,
			value: {
				registerTool: vi.fn(
					(
						def: { name: string; execute: (args: Record<string, unknown>, ctx: { signal?: AbortSignal }) => Promise<unknown> },
						options?: { signal?: AbortSignal },
					) => {
						const record = { def, signal: options?.signal, aborted: false };
						registered.set(def.name, record);
						options?.signal?.addEventListener('abort', () => {
							record.aborted = true;
							if (registered.get(def.name) === record) registered.delete(def.name);
						});
					},
				),
			},
		});
	});

	afterEach(() => {
		delete (document as unknown as { modelContext?: unknown }).modelContext;
	});

	it('mirrors iframe tools onto native document.modelContext, displays them in the inspector, executes calls, and aborts on removal/unmount', async () => {
		const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
		const root = createRootRoute({ component: Outlet });
		const tree = root.addChildren([
			createRoute({ getParentRoute: () => root, path: '/apps', component: () => <div>Apps</div> }),
			createRoute({ getParentRoute: () => root, path: '/apps/$slug', component: AppViewPage }),
			createRoute({ getParentRoute: () => root, path: '/agents/$sessionId', component: () => <div>Task</div> }),
		]);
		const router = createRouter({ routeTree: tree, history: createMemoryHistory({ initialEntries: ['/apps/nse-board'] }) });
		const view = render(
			<QueryClientProvider client={client}>
				<RouterProvider router={router} />
			</QueryClientProvider>,
		);

		const iframe = await waitFor(() => {
			const el = document.querySelector('iframe[title="NSE Board"]') as HTMLIFrameElement | null;
			expect(el).toBeTruthy();
			return el!;
		});
		const postMessage = vi.fn();
		Object.defineProperty(iframe, 'contentWindow', { value: { postMessage }, configurable: true });

		// Simulate inner iframe registering two tools.
		act(() => {
			window.dispatchEvent(
				new MessageEvent('message', {
					source: iframe.contentWindow as Window,
					origin: window.location.origin,
					data: {
						jsonrpc: '2.0',
						method: 'anton/webmcp/tools-changed',
						params: {
							tools: [
								{
									name: 'get_price',
									description: 'Get live ticker price',
									inputSchema: { type: 'object', properties: { ticker: { type: 'string' } } },
									annotations: { readOnlyHint: true },
								},
								{
									name: 'place_alert',
									description: 'Create price alert',
									inputSchema: { type: 'object', properties: { price: { type: 'number' } } },
									annotations: { consequentialHint: true },
								},
							],
						},
					},
				}),
			);
		});

		// Tools Inspector button updates count and shows badges when opened.
		const inspectorBtn = await screen.findByRole('button', { name: 'WebMCP tools (2)' });
		await userEvent.click(inspectorBtn);
		expect(screen.getByText('get_price')).toBeTruthy();
		expect(screen.getByText('Read-only')).toBeTruthy();
		expect(screen.getByText('place_alert')).toBeTruthy();
		expect(screen.getByText('Needs approval')).toBeTruthy();

		// Both tools are mirrored onto top-level native document.modelContext.
		await waitFor(() => expect(registered.size).toBe(2));

		// External agent invokes mirrored tool -> relayed to iframe -> result resolves!
		const callPromise = registered.get('get_price')!.def.execute({ ticker: 'TCS' }, {});
		const callMsg = postMessage.mock.calls.find(([payload]) => payload?.method === 'anton/webmcp/call')?.[0] as {
			params: { callId: string; name: string; arguments: Record<string, unknown> };
		};
		expect(callMsg.params.name).toBe('get_price');
		expect(callMsg.params.arguments).toEqual({ ticker: 'TCS' });

		act(() => {
			window.dispatchEvent(
				new MessageEvent('message', {
					source: iframe.contentWindow as Window,
					origin: window.location.origin,
					data: { jsonrpc: '2.0', method: 'anton/webmcp/result', params: { callId: callMsg.params.callId, result: { price: 3910 }, isError: false } },
				}),
			);
		});
		expect(await callPromise).toEqual({ price: 3910 });

		// Removing a tool aborts only the removed mirror.
		act(() => {
			window.dispatchEvent(
				new MessageEvent('message', {
					source: iframe.contentWindow as Window,
					origin: window.location.origin,
					data: {
						jsonrpc: '2.0',
						method: 'anton/webmcp/tools-changed',
						params: {
							tools: [
								{
									name: 'get_price',
									description: 'Get live ticker price',
									inputSchema: { type: 'object', properties: { ticker: { type: 'string' } } },
									annotations: { readOnlyHint: true },
								},
							],
						},
					},
				}),
			);
		});
		await waitFor(() => expect(registered.size).toBe(1));
		expect(registered.has('place_alert')).toBe(false);

		// Unmounting aborts all remaining mirrors cleanly.
		view.unmount();
		expect(registered.size).toBe(0);
	});

	it('queues an upgrade prompt into the source task and navigates to it when clicking Add WebMCP tools in task', async () => {
		const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
		const root = createRootRoute({ component: Outlet });
		const tree = root.addChildren([
			createRoute({ getParentRoute: () => root, path: '/apps', component: () => <div>Apps</div> }),
			createRoute({ getParentRoute: () => root, path: '/apps/$slug', component: AppViewPage }),
			createRoute({ getParentRoute: () => root, path: '/agents/$sessionId', component: () => <div data-testid="task-view">Task View</div> }),
		]);
		const history = createMemoryHistory({ initialEntries: ['/apps/nse-board'] });
		const router = createRouter({ routeTree: tree, history });
		render(
			<QueryClientProvider client={client}>
				<RouterProvider router={router} />
			</QueryClientProvider>,
		);

		const inspectorBtn = await screen.findByRole('button', { name: 'WebMCP tools (0)' });
		await userEvent.click(inspectorBtn);

		const upgradeBtn = screen.getByRole('button', { name: 'Add WebMCP tools in task' });
		await userEvent.click(upgradeBtn);

		await screen.findByTestId('task-view');
		expect(router.state.location.pathname).toBe('/agents/s1');
		const queued = takeFromInbox(testApp.sessionId);
		expect(queued).toHaveLength(1);
		expect(queued[0]).toMatchObject({ kind: 'text' });
		expect((queued[0] as { kind: 'text'; text: string }).text).toContain('document.modelContext.registerTool');
		expect((queued[0] as { kind: 'text'; text: string }).text).toContain(testApp.path);
	});
});
