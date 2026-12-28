import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppSummary } from '@/lib/api/apps';
import type { AppBridgeEvent } from '@/lib/live-updates';

const mocks = vi.hoisted(() => ({
	bridgeListeners: new Set<(event: AppBridgeEvent) => void>(),
	agent: { messages: [] as unknown[], status: 'idle', sendMessage: vi.fn(async (_text: string) => undefined) },
	api: {
		chooseIncognito: vi.fn(async () => undefined),
		closeIncognito: vi.fn(async () => undefined),
		stopIncognito: vi.fn(async () => undefined),
		attachIncognito: vi.fn(),
		registerAppBridge: vi.fn(async () => ({ ok: true as const })),
		unregisterAppBridge: vi.fn(async () => undefined),
		submitAppBridgeResult: vi.fn(async () => ({ ok: true as const })),
		decideAppBridgeApproval: vi.fn(async () => ({ ok: true as const })),
	},
}));

vi.mock('@flue/react', () => ({ useFlueAgent: () => mocks.agent }));
vi.mock('@/lib/api', async (original) => ({ ...(await original<typeof import('@/lib/api')>()), api: mocks.api }));
vi.mock('@/lib/api/app-bridge', () => ({ appBridgeApi: mocks.api }));
vi.mock('@/lib/live-updates', () => ({
	onAppBridgeEvent: (listener: (event: AppBridgeEvent) => void) => {
		mocks.bridgeListeners.add(listener);
		return () => void mocks.bridgeListeners.delete(listener);
	},
}));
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

const { AppChatSidebar } = await import('@/components/apps/app-chat-sidebar');

const sampleApp: AppSummary = {
	slug: 'chart-app',
	sessionId: 's1',
	path: 'renders/chart-app.html',
	title: 'Chart App',
	revision: 1,
	pinned: false,
	size: 2048,
	mtimeMs: Date.now(),
	tools: [],
	task: { title: 'Charts', spaceId: null, chat: true },
};

beforeEach(() => {
	vi.clearAllMocks();
	mocks.bridgeListeners.clear();
});

describe('AppChatSidebar WebMCP bridge E2E', () => {
	it('registers bridge, executes SSE calls, gates consequential approvals, respects sharing toggle, and unregisters on unmount', async () => {
		const callTool = vi.fn(async (name: string, args: Record<string, unknown>) => ({ ran: name, args }));
		const readSnapshot = vi.fn(async () => ({
			title: 'Chart App',
			state: { symbol: 'NIFTY' },
			fields: {},
			storageKeys: [],
			headings: ['Live'],
			visibleText: 'NIFTY 24500',
			tools: [],
		}));

		const view = render(
			<AppChatSidebar
				app={sampleApp}
				open
				width={420}
				onClose={vi.fn()}
				tools={[{ name: 'set_symbol', description: 'Change symbol', inputSchema: { type: 'object', properties: {} } }]}
				toolCount={1}
				callTool={callTool}
				readSnapshot={readSnapshot}
				buildContextNote={async (app, cid) => `App "${app.title}" clientId=${cid}`}
			/>,
		);

		await waitFor(() => expect(mocks.api.registerAppBridge).toHaveBeenCalledOnce());
		const registered = (mocks.api.registerAppBridge.mock.calls[0] as unknown as [{ clientId: string; chatSessionId: string }])[0];
		expect(registered.chatSessionId).toMatch(/^inco_/);

		// Incoming SSE app-call runs callTool and posts result back.
		act(() => {
			for (const listener of mocks.bridgeListeners) {
				listener({
					kind: 'app-call',
					clientId: registered.clientId,
					chatSessionId: registered.chatSessionId,
					callId: 'c1',
					op: 'tool',
					tool: 'set_symbol',
					args: { symbol: 'TCS' },
				});
			}
		});
		await waitFor(() => expect(mocks.api.submitAppBridgeResult).toHaveBeenCalledOnce());
		expect(callTool).toHaveBeenCalledWith('set_symbol', { symbol: 'TCS' }, expect.any(AbortSignal));
		expect(mocks.api.submitAppBridgeResult).toHaveBeenCalledWith({
			clientId: registered.clientId,
			callId: 'c1',
			result: { ran: 'set_symbol', args: { symbol: 'TCS' } },
			isError: false,
		});

		// Incoming SSE consequential approval displays confirmation card; Run executes & approves.
		act(() => {
			for (const listener of mocks.bridgeListeners) {
				listener({
					kind: 'app-approval',
					clientId: registered.clientId,
					chatSessionId: registered.chatSessionId,
					approval: { id: 'aa1', appTitle: 'Chart App', tool: 'delete_tile', args: { tileId: 't1' } },
				});
			}
		});
		expect(screen.getByRole('region', { name: 'Confirm app action' })).toBeTruthy();
		await userEvent.click(screen.getByRole('button', { name: 'Run' }));
		await waitFor(() => expect(mocks.api.decideAppBridgeApproval).toHaveBeenCalledOnce());
		expect(mocks.api.decideAppBridgeApproval).toHaveBeenCalledWith({
			clientId: registered.clientId,
			approvalId: 'aa1',
			approved: true,
			result: { ran: 'delete_tile', args: { tileId: 't1' } },
			isError: false,
		});

		// Turning Sharing OFF omits <for-agent> context note on send.
		await userEvent.click(screen.getByRole('button', { name: 'Stop sharing app context' }));
		fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), { target: { value: 'General question' } });
		fireEvent.click(screen.getByRole('button', { name: 'Send' }));
		await waitFor(() => expect(mocks.agent.sendMessage).toHaveBeenCalledOnce());
		expect(mocks.agent.sendMessage.mock.calls[0]![0]).toBe('General question');

		// Unmount unregisters bridge and closes used incognito chat.
		view.unmount();
		expect(mocks.api.unregisterAppBridge).toHaveBeenCalledWith(registered.clientId);
		expect(mocks.api.closeIncognito).toHaveBeenCalledWith(registered.chatSessionId);
	});
});
