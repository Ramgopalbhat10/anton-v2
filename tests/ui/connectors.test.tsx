import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, createRootRoute, createRoute, createRouter, Outlet, RouterProvider } from '@tanstack/react-router';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConnectorsView } from '@/lib/api/connectors';
import type { MailApproval, ToolApproval } from '@/lib/api/notify';
import { sectionSearch } from '@/components/settings/routes';
import { renderWithQueries } from './render';

const { api } = vi.hoisted(() => ({
	api: {
		connectors: vi.fn(),
		setConnectorClient: vi.fn(),
		connectMailbox: vi.fn(),
		setMailboxOptions: vi.fn(),
		disconnectAccount: vi.fn(),
		addMcpServer: vi.fn(),
		updateMcpServer: vi.fn(),
		setMcpServerEnabled: vi.fn(),
		removeMcpServer: vi.fn(),
		mcpServerTools: vi.fn(),
		signInMcpServer: vi.fn(),
		signOutMcpServer: vi.fn(),
		mailApprovals: vi.fn(),
		decideMail: vi.fn(),
		toolApprovals: vi.fn(),
		decideToolApproval: vi.fn(),
		setComposioKey: vi.fn(),
		addComposioAccount: vi.fn(),
		composioToolkits: vi.fn(),
		composioToolkit: vi.fn(),
		composioTools: vi.fn(),
		setComposioEnabled: vi.fn(),
		connectComposio: vi.fn(),
		composioAuth: vi.fn(),
		saveComposioCredentials: vi.fn(),
		refreshComposio: vi.fn(),
		disconnectComposio: vi.fn(),
		removeComposio: vi.fn(),
	},
}));
vi.mock('@/lib/api', async (original) => ({ ...(await original<typeof import('@/lib/api')>()), api }));

const { ConnectorDetailPage, ConnectorsPage } = await import('@/components/settings/connectors');
const { MailSendCard } = await import('@/components/thread/mail-card');
const { ToolApprovalCard } = await import('@/components/thread/tool-approval-card');
const { ReplyActions } = await import('@/components/thread/reply-cards');
const { GOOGLE, MCP, serverMark } = await import('@/components/marks/brand-marks');
const brands = await import('@/lib/brand-icons');

const google = (patch: Partial<ConnectorsView['accounts'][number]> = {}): ConnectorsView['accounts'][number] => ({
	id: 'google',
	name: 'Google',
	client: null,
	email: null,
	connectedAt: null,
	scopes: [],
	problem: null,
	callbackPath: '/api/connectors/google/callback',
	...patch,
});
const gmail = (patch: Partial<ConnectorsView['mailboxes'][number]> = {}): ConnectorsView['mailboxes'][number] => ({
	id: 'gmail',
	name: 'Gmail',
	account: 'google',
	options: { enabled: true, draft: true, send: true },
	canDraft: false,
	access: null,
	...patch,
});
const NO_SIGN_IN = { state: 'none', since: null, problem: null, clientId: null, pastedClient: false } as const;
const tracker = { name: 'tracker', url: 'https://tracker.example.test/mcp', tools: [], hasAuth: true, headerNames: [], signIn: NO_SIGN_IN, enabled: true, addedAt: '2026-10-17T00:00:00Z' };
const linear = { ...tracker, name: 'linear', url: 'https://mcp.linear.app/mcp', hasAuth: false };
const composioView = (accounts: ConnectorsView['composio']['accounts'] = [], configured = false): ConnectorsView['composio'] => ({ configured, keyFromEnv: false, accounts });
const slackAccount = (patch: Partial<ConnectorsView['composio']['accounts'][number]> = {}): ConnectorsView['composio']['accounts'][number] => ({
	toolkit: 'slack',
	name: 'Slack',
	description: 'Channels, messages and files',
	category: 'Communication',
	appUrl: 'https://slack.com',
	logo: 'https://logos.composio.dev/slack.png',
	enabled: true,
	status: 'active',
	statusReason: null,
	connectedAt: '2026-10-17T08:00:00Z',
	addedAt: '2026-10-16T08:00:00Z',
	account: 'ca_1',
	...patch,
});

/** Settings › Connectors at `at`: the catalog, or a connector's own page (`/settings/connectors/view?c=…`). */
function open(view: Omit<ConnectorsView, 'composio'> & { composio?: ConnectorsView['composio'] }, at = '/settings/connectors') {
	api.connectors.mockResolvedValue({ composio: composioView(), ...view });
	const root = createRootRoute({ component: Outlet });
	const page = createRoute({ getParentRoute: () => root, path: '/settings/$section', component: ConnectorsPage, validateSearch: sectionSearch });
	const detail = createRoute({
		getParentRoute: () => root,
		path: '/settings/connectors/view',
		validateSearch: (search: Record<string, unknown>) => search as { c?: string; add?: string },
		component: ConnectorDetailPage,
	});
	const router = createRouter({ routeTree: root.addChildren([page, detail]), history: createMemoryHistory({ initialEntries: [at] }) });
	render(
		<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
			<RouterProvider router={router} />
		</QueryClientProvider>,
	);
}

beforeEach(() => {
	for (const mock of Object.values(api)) mock.mockReset();
	api.mcpServerTools.mockResolvedValue({ tools: [] });
	document.body.innerHTML = '';
});

describe('Settings › Connectors', () => {
	it('lists your connectors with their switch, and the rest of the catalog to add', async () => {
		const connected = google({ client: { clientId: 'id-1', fromEnv: false }, email: 'me@example.com', connectedAt: '2026-10-17T08:00:00Z' });
		api.setMcpServerEnabled.mockResolvedValue({ mcpServers: [{ ...tracker, enabled: false }] });
		open({ accounts: [connected], mailboxes: [gmail({ canDraft: true, access: { read: true, draft: true, send: true } })], mcpServers: [tracker, linear] });
		const yours = await screen.findByRole('region', { name: 'Your connectors' });
		expect(within(yours).getByText('me@example.com')).toBeTruthy();
		expect(within(yours).getByRole('link', { name: 'Linear' })).toBeTruthy();
		expect(within(yours).getByRole('link', { name: 'tracker' })).toBeTruthy();
		expect(screen.getByRole('button', { name: 'Add custom' })).toBeTruthy();
		const offered = screen.getByRole('region', { name: 'Add a connector' });
		expect(within(offered).queryByRole('link', { name: 'Linear' })).toBeNull();
		expect(within(offered).queryByRole('link', { name: 'Gmail' })).toBeNull();
		expect(within(offered).getByRole('link', { name: 'Notion' })).toBeTruthy();
		expect(within(offered).getByRole('link', { name: 'Custom MCP server' })).toBeTruthy();
		fireEvent.click(within(yours).getByRole('switch', { name: 'Use tracker in tasks' }));
		await waitFor(() => expect(api.setMcpServerEnabled).toHaveBeenCalledWith('tracker', false));
		fireEvent.change(screen.getByLabelText('Search connectors'), { target: { value: 'sentry' } });
		expect(within(screen.getByRole('region', { name: 'Add a connector' })).getByRole('link', { name: 'Sentry' })).toBeTruthy();
		expect(screen.queryByRole('link', { name: 'Notion' })).toBeNull();
	});

	it('keeps discovery out of Yours and only searches external toolkits in Discover', async () => {
		open({ accounts: [], mailboxes: [], mcpServers: [tracker], composio: composioView([slackAccount()], true) });
		const featured = await screen.findByRole('region', { name: 'Featured' });
		expect(within(featured).getByRole('link', { name: 'Connect Figma' }).getAttribute('href')).toContain('composio%3Afigma');
		fireEvent.click(screen.getByRole('button', { name: 'Pause suggestions' }));
		expect(screen.getByRole('button', { name: 'Resume suggestions' })).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Design' }));
		expect(screen.queryByRole('region', { name: 'Featured' })).toBeNull();
		expect(screen.getByRole('link', { name: 'Figma' })).toBeTruthy();
		expect(screen.queryByRole('link', { name: 'Notion' })).toBeNull();
		fireEvent.click(screen.getByRole('radio', { name: /Yours/ }));
		await waitFor(() => expect(screen.queryByRole('group', { name: 'Filter by category' })).toBeNull());
		expect(screen.queryByRole('region', { name: 'Collections' })).toBeNull();
		expect(screen.queryByRole('region', { name: 'Add a connector' })).toBeNull();
		fireEvent.change(screen.getByLabelText('Search connectors'), { target: { value: 'tracker' } });
		expect(screen.getByRole('link', { name: 'tracker' })).toBeTruthy();
		expect(screen.queryByRole('link', { name: 'Slack' })).toBeNull();
		expect(api.composioToolkits).not.toHaveBeenCalled();
	});

	it('uses the actual accounts in a collection, and returns to it after inspecting a connector', async () => {
		const named = { ...linear, name: 'team_linear' };
		open({ accounts: [google()], mailboxes: [gmail()], mcpServers: [named] });
		const collections = await screen.findByRole('region', { name: 'Collections' });
		for (const name of ['Ship a release', 'Plan the week', 'Review a design', 'Triage bugs']) {
			expect(within(collections).getByRole('button', { name })).toBeTruthy();
		}
		fireEvent.click(within(collections).getByRole('button', { name: 'Ship a release' }));
		const detail = within(await screen.findByRole('dialog', { name: 'Ship a release' }));
		expect(detail.getByRole('link', { name: 'GitHub' }).getAttribute('href')).toContain('composio%3Agithub');
		expect(detail.getByRole('link', { name: 'Vercel' }).getAttribute('href')).toContain('add=vercel');
		expect(detail.getByRole('switch', { name: 'Use team_linear in tasks' })).toBeTruthy();
		fireEvent.click(detail.getByRole('link', { name: 'team_linear' }));
		fireEvent.click(await screen.findByRole('button', { name: 'Connectors' }));
		expect(await screen.findByRole('dialog', { name: 'Ship a release' })).toBeTruthy();
	});

	it.each([false, true])('uses saved Composio apps instead of offering MCP setup, preferring an existing native connection (MCP: %s)', async (hasMcp) => {
		const accounts = [
			slackAccount({ toolkit: 'linear', name: 'Linear', appUrl: 'https://linear.app' }),
			slackAccount({ toolkit: 'sentry', name: 'Sentry', appUrl: 'https://sentry.io' }),
		];
		open({ accounts: [], mailboxes: [], mcpServers: hasMcp ? [linear] : [], composio: composioView(accounts, true) });
		const featured = await screen.findByRole('region', { name: 'Featured' });
		expect(within(featured).getByRole('link', { name: 'Manage Sentry' }).getAttribute('href')).toContain('c=composio%3Asentry');
		expect(within(screen.getByRole('region', { name: 'Add a connector' })).queryByRole('link', { name: 'Linear' })).toBeNull();
		fireEvent.click(screen.getByRole('button', { name: 'Ship a release' }));
		const detail = within(await screen.findByRole('dialog', { name: 'Ship a release' }));
		expect(detail.getByRole('link', { name: 'Linear' }).getAttribute('href')).toContain(hasMcp ? 'c=mcp%3Alinear' : 'c=composio%3Alinear');
		if (!hasMcp) {
			api.setComposioEnabled.mockResolvedValue(composioView(accounts, true));
			fireEvent.click(detail.getByRole('switch', { name: 'Use Linear in tasks' }));
			await waitFor(() => expect(api.setComposioEnabled).toHaveBeenCalledWith('linear', false));
		}
	});

	it.each([
		{ mcp: false, composio: false, expected: ['add=linear'] },
		{ mcp: true, composio: false, expected: ['c=mcp%3Alinear', 'add=composio%3Alinear'] },
		{ mcp: false, composio: true, expected: ['c=composio%3Alinear'] },
		{ mcp: true, composio: true, expected: ['c=mcp%3Alinear', 'c=composio%3Alinear'] },
	])('deduplicates Linear search by available setup and saved accounts (MCP: $mcp, Composio: $composio)', async ({ mcp, composio, expected }) => {
		const accounts = composio ? [slackAccount({ toolkit: 'linear', name: 'Linear', appUrl: 'https://linear.app' })] : [];
		const hit = { slug: 'linear', name: 'Linear', description: 'Track issues', logo: '', appUrl: 'https://linear.app', categories: ['Project management'], toolsCount: 32, noAuth: false };
		api.composioToolkits.mockResolvedValue({ toolkits: [hit, { ...hit, slug: 'linear_lite', name: 'Linear Lite' }] });
		open({ accounts: [], mailboxes: [], mcpServers: mcp ? [linear] : [], composio: composioView(accounts, true) });
		fireEvent.change(await screen.findByLabelText('Search connectors'), { target: { value: 'linear' } });
		await screen.findByRole('link', { name: 'Linear Lite' }, { timeout: 3000 });
		const links = screen.getAllByRole('link', { name: 'Linear' }).map((link) => link.getAttribute('href')?.split('?')[1]);
		expect(links.sort()).toEqual(expected.sort());
	});

	it('copies the suggested task without signing in or enabling the suggested apps', async () => {
		const writeText = vi.fn().mockResolvedValue(undefined);
		vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
		try {
			open({ accounts: [google()], mailboxes: [gmail()], mcpServers: [] });
			fireEvent.click(await screen.findByRole('button', { name: 'Plan the week' }));
			const detail = within(await screen.findByRole('dialog', { name: 'Plan the week' }));
			expect(detail.getByRole('link', { name: 'Gmail' }).getAttribute('href')).toContain('add=gmail');
			fireEvent.click(detail.getByRole('button', { name: 'Copy prompt' }));
			expect(await detail.findByText('Copied')).toBeTruthy();
			expect(writeText).toHaveBeenCalledWith(detail.getByText(/upcoming meetings/).textContent);
			expect(api.connectMailbox).not.toHaveBeenCalled();
			expect(api.addMcpServer).not.toHaveBeenCalled();
			expect(api.addComposioAccount).not.toHaveBeenCalled();
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it('calls out accounts that need sign-in and never routes them back through the add flow', async () => {
		open({ accounts: [], mailboxes: [], mcpServers: [], composio: composioView([slackAccount({ status: 'failed' })], true) });
		const attention = within(await screen.findByRole('region', { name: 'Needs attention' }));
		expect(attention.getByText('Needs sign-in')).toBeTruthy();
		expect(attention.getByRole('link', { name: 'Slack' }).getAttribute('href')).toContain('c=composio%3Aslack');
		expect(attention.queryByRole('switch')).toBeNull();
	});

	it('walks through the one-time Google client, with the redirect address to paste', async () => {
		api.setConnectorClient.mockResolvedValue({ accounts: [google({ client: { clientId: 'id-1', fromEnv: false } })], mailboxes: [gmail()] });
		open({ accounts: [google()], mailboxes: [gmail()], mcpServers: [] }, '/settings/connectors/view?add=gmail');
		expect(await screen.findByText('Set up the consent screen, then publish it')).toBeTruthy();
		expect(screen.getByDisplayValue(`${window.location.origin}/api/connectors/google/callback`)).toBeTruthy();
		fireEvent.change(screen.getByLabelText('Client id'), { target: { value: 'id-1' } });
		fireEvent.change(screen.getByLabelText('Client secret'), { target: { value: 'secret-1' } });
		fireEvent.click(screen.getByRole('button', { name: 'Save client' }));
		await waitFor(() => expect(api.setConnectorClient).toHaveBeenCalledWith('google', { clientId: 'id-1', clientSecret: 'secret-1' }));
		expect(await screen.findByRole('button', { name: 'Connect Gmail' })).toBeTruthy();
	});

	it('connects with the access picked, by going to Google', async () => {
		api.connectMailbox.mockResolvedValue({ url: 'https://accounts.google.com/o/oauth2/v2/auth?x=1' });
		const assign = vi.fn();
		vi.stubGlobal('location', { ...window.location, assign, origin: window.location.origin });
		open({ accounts: [google({ client: { clientId: 'id-1.apps.googleusercontent.com', fromEnv: true } })], mailboxes: [gmail()], mcpServers: [] }, '/settings/connectors/view?add=gmail');
		fireEvent.click(await screen.findByRole('radio', { name: /Read only/ }));
		fireEvent.click(screen.getByRole('button', { name: 'Connect Gmail' }));
		await waitFor(() => expect(api.connectMailbox).toHaveBeenCalledWith('gmail', 'read'));
		await waitFor(() => expect(assign).toHaveBeenCalledWith('https://accounts.google.com/o/oauth2/v2/auth?x=1'));
		vi.unstubAllGlobals();
	});

	it("shows Gmail's page: the account, its tools, its switch for tasks, and sending turned off", async () => {
		const connected = google({ client: { clientId: 'id-1', fromEnv: false }, email: 'me@example.com', connectedAt: '2026-10-17T08:00:00Z' });
		const on = gmail({ canDraft: true, access: { read: true, draft: true, send: true } });
		api.setMailboxOptions.mockResolvedValue({ accounts: [connected], mailboxes: [{ ...on, options: { ...on.options, send: false } }] });
		open({ accounts: [connected], mailboxes: [on], mcpServers: [] }, '/settings/connectors/view?c=mail:gmail');
		expect(await screen.findByText('me@example.com')).toBeTruthy();
		for (const tool of ['gmail_search', 'gmail_read_thread', 'gmail_draft', 'gmail_send']) expect(screen.getByText(tool)).toBeTruthy();
		expect(screen.getByRole('switch', { name: 'On for tasks' }).getAttribute('aria-checked')).toBe('true');
		fireEvent.click(screen.getByRole('switch', { name: 'Send after you press Send' }));
		await waitFor(() => expect(api.setMailboxOptions).toHaveBeenCalledWith('gmail', { enabled: true, draft: true, send: false }));
		expect(screen.getByRole('button', { name: 'Disconnect' })).toBeTruthy();
	});

	it('says when Google no longer accepts the sign-in, with a way back', async () => {
		const failing = google({ client: { clientId: 'id-1', fromEnv: false }, email: 'me@example.com', connectedAt: '2026-10-17T08:00:00Z', problem: 'Google no longer accepts Anton’s sign-in.' });
		open({ accounts: [failing], mailboxes: [gmail({ canDraft: true, access: { read: true, draft: true, send: true } })], mcpServers: [] }, '/settings/connectors/view?c=mail:gmail');
		expect(await screen.findByText('Needs sign-in')).toBeTruthy();
		expect(screen.getByText('Google no longer accepts Anton’s sign-in.')).toBeTruthy();
		expect(screen.getByRole('button', { name: 'Connect again' })).toBeTruthy();
	});

	it("shows a server's page with its tools, and lets it out of scripts", async () => {
		api.mcpServerTools.mockResolvedValue({ tools: [{ name: 'find_issues', description: 'Find issues' }] });
		api.updateMcpServer.mockResolvedValue({ mcpServers: [{ ...tracker, codeMode: false }] });
		open({ accounts: [], mailboxes: [], mcpServers: [tracker] }, '/settings/connectors/view?c=mcp:tracker');
		expect(await screen.findByText('find_issues')).toBeTruthy();
		expect(screen.getByText('https://tracker.example.test/mcp')).toBeTruthy();
		fireEvent.click(screen.getByRole('switch', { name: 'Scripts can call it' }));
		await waitFor(() => expect(api.updateMcpServer).toHaveBeenCalledWith({ name: 'tracker', url: 'https://tracker.example.test/mcp', auth: null, tools: [], codeMode: false }));
	});

	it('adds a custom server by its address', async () => {
		api.addMcpServer.mockResolvedValue({ mcpServers: [{ ...tracker, name: 'docs', hasAuth: false }] });
		open({ accounts: [], mailboxes: [], mcpServers: [] }, '/settings/connectors/view?add=custom');
		fireEvent.change(await screen.findByLabelText('Server name'), { target: { value: 'docs' } });
		fireEvent.change(screen.getByLabelText('Server URL'), { target: { value: 'https://docs.example.test/mcp' } });
		fireEvent.change(screen.getByLabelText('Allowed tools'), { target: { value: 'search, fetch' } });
		fireEvent.click(screen.getByRole('switch', { name: 'Scripts can call it' }));
		fireEvent.click(screen.getByRole('button', { name: 'Add server' }));
		await waitFor(() =>
			expect(api.addMcpServer).toHaveBeenCalledWith({ name: 'docs', url: 'https://docs.example.test/mcp', auth: '', tools: ['search', 'fetch'], codeMode: false }),
		);
	});

	it('adds a custom server with capital letters, a >4000 char token, and custom headers using labelled fields', async () => {
		const longToken = 'T'.repeat(5500);
		api.addMcpServer.mockResolvedValue({
			mcpServers: [{ ...tracker, name: 'AWS', url: 'https://aws-mcp.us-east-1.api.aws/mcp', hasAuth: true, headerNames: ['X-API-Key', 'X-Region'] }],
		});
		open({ accounts: [], mailboxes: [], mcpServers: [] }, '/settings/connectors/view?add=custom');
		const nameInput = await screen.findByLabelText('Server name');
		const urlInput = screen.getByLabelText('Server URL');
		const tokenInput = screen.getByLabelText('Bearer token');
		expect(screen.getByLabelText('Allowed tools')).toBeTruthy();
		expect(screen.getByText('Custom headers')).toBeTruthy();

		fireEvent.change(nameInput, { target: { value: 'AWS' } });
		fireEvent.change(urlInput, { target: { value: 'https://aws-mcp.us-east-1.api.aws/mcp' } });
		fireEvent.change(tokenInput, { target: { value: longToken } });

		fireEvent.click(screen.getByRole('button', { name: 'Add header' }));
		fireEvent.change(screen.getByLabelText('Header name'), { target: { value: 'X-API-Key' } });
		fireEvent.change(screen.getByLabelText('Value for X-API-Key'), { target: { value: 'secret-1' } });

		fireEvent.click(screen.getByRole('button', { name: 'Add header' }));
		const nameInputs = screen.getAllByLabelText('Header name');
		fireEvent.change(nameInputs[1], { target: { value: 'X-Region' } });
		fireEvent.change(screen.getByLabelText('Value for X-Region'), { target: { value: 'us-east-1' } });

		fireEvent.click(screen.getByRole('button', { name: 'Add server' }));
		await waitFor(() =>
			expect(api.addMcpServer).toHaveBeenCalledWith({
				name: 'AWS',
				url: 'https://aws-mcp.us-east-1.api.aws/mcp',
				auth: longToken,
				headers: { 'X-API-Key': 'secret-1', 'X-Region': 'us-east-1' },
				tools: [],
			}),
		);
	});

	it('edits stored custom headers and lets you keep, replace, remove, or add headers and clear the saved token', async () => {
		const aws = {
			...tracker,
			name: 'AWS',
			url: 'https://aws-mcp.us-east-1.api.aws/mcp',
			hasAuth: true,
			headerNames: ['X-API-Key', 'X-Old'],
		};
		api.mcpServerTools.mockResolvedValue({ tools: [] });
		api.updateMcpServer.mockResolvedValue({ mcpServers: [{ ...aws, hasAuth: false, headerNames: ['X-API-Key', 'X-Region'] }] });
		open({ accounts: [], mailboxes: [], mcpServers: [aws] }, '/settings/connectors/view?c=mcp:AWS');
		expect(await screen.findByText('X-API-Key, X-Old')).toBeTruthy();

		fireEvent.click(screen.getByRole('button', { name: 'Edit address and token' }));
		fireEvent.click(screen.getByRole('button', { name: 'Remove saved token' }));
		fireEvent.click(screen.getByRole('button', { name: 'Remove header X-Old' }));
		fireEvent.click(screen.getByRole('button', { name: 'Add header' }));
		const headerNames = screen.getAllByLabelText('Header name');
		fireEvent.change(headerNames[1], { target: { value: 'X-Region' } });
		fireEvent.change(screen.getByLabelText('Value for X-Region'), { target: { value: 'us-east-1' } });

		fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
		await waitFor(() =>
			expect(api.updateMcpServer).toHaveBeenCalledWith({
				name: 'AWS',
				url: 'https://aws-mcp.us-east-1.api.aws/mcp',
				auth: '',
				headers: { 'X-API-Key': null, 'X-Region': 'us-east-1' },
				tools: [],
			}),
		);
	});

	it('rejects duplicate header names or incomplete custom headers in the form', async () => {
		open({ accounts: [], mailboxes: [], mcpServers: [] }, '/settings/connectors/view?add=custom');
		fireEvent.change(await screen.findByLabelText('Server name'), { target: { value: 'AWS' } });
		fireEvent.change(screen.getByLabelText('Server URL'), { target: { value: 'https://aws-mcp.us-east-1.api.aws/mcp' } });
		fireEvent.click(screen.getByRole('button', { name: 'Add header' }));
		fireEvent.change(screen.getByLabelText('Header name'), { target: { value: 'X-Key' } });
		fireEvent.click(screen.getByRole('button', { name: 'Add server' }));
		expect(await screen.findByText('Enter a value for header X-Key.')).toBeTruthy();
		expect(api.addMcpServer).not.toHaveBeenCalled();

		fireEvent.change(screen.getByLabelText('Value for X-Key'), { target: { value: 'one' } });
		fireEvent.click(screen.getByRole('button', { name: 'Add header' }));
		const headerNames = screen.getAllByLabelText('Header name');
		fireEvent.change(headerNames[1], { target: { value: 'x-key' } });
		fireEvent.change(screen.getByLabelText('Value for x-key'), { target: { value: 'two' } });
		fireEvent.click(screen.getByRole('button', { name: 'Add server' }));
		expect(await screen.findByText('Each header needs its own name.')).toBeTruthy();
		expect(api.addMcpServer).not.toHaveBeenCalled();
	});

	it('refetches Tools after editing a server so a fixed header clears a previous auth error', async () => {
		const aws = { ...tracker, name: 'AWS', url: 'https://aws-mcp.us-east-1.api.aws/mcp', hasAuth: false, headerNames: [] };
		api.mcpServerTools.mockRejectedValueOnce(new Error('401 Unauthorized')).mockResolvedValueOnce({ tools: [{ name: 'describe', description: 'Describe resources' }] });
		api.updateMcpServer.mockResolvedValue({ mcpServers: [{ ...aws, headerNames: ['X-API-Key'] }] });
		open({ accounts: [], mailboxes: [], mcpServers: [aws] }, '/settings/connectors/view?c=mcp:AWS');
		expect(await screen.findByText('401 Unauthorized')).toBeTruthy();

		fireEvent.click(screen.getByRole('button', { name: 'Edit address and token' }));
		fireEvent.click(screen.getByRole('button', { name: 'Add header' }));
		fireEvent.change(screen.getByLabelText('Header name'), { target: { value: 'X-API-Key' } });
		fireEvent.change(screen.getByLabelText('Value for X-API-Key'), { target: { value: 'fixed-key' } });
		fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));

		expect(await screen.findByText('describe')).toBeTruthy();
		expect(screen.queryByText('401 Unauthorized')).toBeNull();
	});

	it('shows custom Authorization header as active even when an earlier OAuth sign-in expired', async () => {
		const overridden = {
			...linear,
			headerNames: ['Authorization'],
			signIn: { ...NO_SIGN_IN, state: 'needed' as const, problem: 'The server no longer accepts the sign-in. Sign in again.' },
		};
		api.mcpServerTools.mockResolvedValue({ tools: [] });
		open({ accounts: [], mailboxes: [], mcpServers: [overridden] });
		const yours = await screen.findByRole('region', { name: 'Your connectors' });
		expect(within(yours).getByRole('switch', { name: 'Use linear in tasks' })).toBeTruthy();
		expect(within(yours).queryByText('Needs sign-in')).toBeNull();

		document.body.innerHTML = '';
		open({ accounts: [], mailboxes: [], mcpServers: [overridden] }, '/settings/connectors/view?c=mcp:linear');
		expect(await screen.findByText('Custom Authorization header')).toBeTruthy();
		expect(screen.queryByText('The server no longer accepts the sign-in. Sign in again.')).toBeNull();
		expect(screen.queryByRole('button', { name: 'Sign in again' })).toBeNull();
		expect(screen.getByRole('button', { name: 'Sign out' })).toBeTruthy();
	});

	it('still offers sign-out for a server whose OAuth sign-in needs renewing', async () => {
		const expired = { ...linear, signIn: { ...NO_SIGN_IN, state: 'needed' as const, problem: 'The server no longer accepts the sign-in. Sign in again.' } };
		api.mcpServerTools.mockResolvedValue({ tools: [] });
		open({ accounts: [], mailboxes: [], mcpServers: [expired] }, '/settings/connectors/view?c=mcp:linear');
		expect(await screen.findByRole('button', { name: 'Sign in again' })).toBeTruthy();
		expect(screen.getByRole('button', { name: 'Sign out' })).toBeTruthy();
	});

	it('draws each server as the product its address belongs to, else as an MCP server', async () => {
		api.mcpServerTools.mockResolvedValue({ tools: [] });
		open({ accounts: [], mailboxes: [], mcpServers: [linear, tracker] });
		expect(await screen.findByRole('link', { name: 'Linear' })).toBeTruthy();
		expect(screen.getByRole('link', { name: 'tracker' })).toBeTruthy();
		open({ accounts: [], mailboxes: [], mcpServers: [linear] }, '/settings/connectors/view?c=mcp:linear');
		expect(await screen.findByRole('img', { name: 'Linear' })).toBeTruthy();
		document.body.innerHTML = '';
		open({ accounts: [], mailboxes: [], mcpServers: [tracker] }, '/settings/connectors/view?c=mcp:tracker');
		expect(await screen.findByRole('img', { name: 'MCP server' })).toBeTruthy();
	});
});

describe('Signing in to an MCP server', () => {
	it("sends you to the server's sign-in from its page", async () => {
		api.signInMcpServer.mockResolvedValue({ url: 'https://linear.app/oauth/authorize?x=1', mcpServers: [linear] });
		api.mcpServerTools.mockResolvedValue({ tools: [] });
		const assign = vi.fn();
		vi.stubGlobal('location', { ...window.location, assign, origin: window.location.origin });
		open({ accounts: [], mailboxes: [], mcpServers: [linear] }, '/settings/connectors/view?c=mcp:linear');
		fireEvent.click(await screen.findByRole('button', { name: 'Sign in' }));
		await waitFor(() => expect(api.signInMcpServer).toHaveBeenCalledWith('linear', undefined));
		await waitFor(() => expect(assign).toHaveBeenCalledWith('https://linear.app/oauth/authorize?x=1'));
		vi.unstubAllGlobals();
	});

	it('says when a sign-in needs you again', async () => {
		const refused = { ...linear, signIn: { ...NO_SIGN_IN, state: 'needed' as const, problem: 'The server no longer accepts the sign-in. Sign in again.' } };
		api.mcpServerTools.mockResolvedValue({ tools: [] });
		open({ accounts: [], mailboxes: [], mcpServers: [refused] }, '/settings/connectors/view?c=mcp:linear');
		expect(await screen.findByText('The server no longer accepts the sign-in. Sign in again.')).toBeTruthy();
		expect(screen.getByRole('button', { name: 'Sign in again' })).toBeTruthy();
	});

	it('takes an OAuth app of your own for a server that lets no app register itself', async () => {
		api.signInMcpServer.mockRejectedValueOnce(new Error("This server doesn't let apps register themselves. Create an OAuth app in the service's settings with the redirect URI shown here, then paste its client id."));
		api.signInMcpServer.mockResolvedValueOnce({ url: null, mcpServers: [linear] });
		api.mcpServerTools.mockResolvedValue({ tools: [] });
		open({ accounts: [], mailboxes: [], mcpServers: [linear] }, '/settings/connectors/view?c=mcp:linear');
		fireEvent.click(await screen.findByRole('button', { name: 'Sign in' }));
		expect(await screen.findByDisplayValue(`${window.location.origin}/api/mcp-servers/callback`)).toBeTruthy();
		fireEvent.change(screen.getByLabelText('OAuth client id'), { target: { value: 'my-app' } });
		fireEvent.click(screen.getByRole('button', { name: 'Sign in with this app' }));
		await waitFor(() => expect(api.signInMcpServer).toHaveBeenLastCalledWith('linear', { clientId: 'my-app', clientSecret: null }));
	});

	it('adds a server from the catalog and opens its sign-in with one press', async () => {
		const notion = { ...linear, name: 'notion', url: 'https://mcp.notion.com/mcp' };
		api.addMcpServer.mockResolvedValue({ mcpServers: [notion] });
		api.signInMcpServer.mockResolvedValue({ url: 'https://notion.so/oauth?x=1', mcpServers: [notion] });
		const assign = vi.fn();
		vi.stubGlobal('location', { ...window.location, assign, origin: window.location.origin });
		open({ accounts: [], mailboxes: [], mcpServers: [] }, '/settings/connectors/view?add=notion');
		fireEvent.click(await screen.findByRole('button', { name: 'Add and sign in' }));
		await waitFor(() => expect(api.addMcpServer).toHaveBeenCalledWith({ name: 'notion', url: 'https://mcp.notion.com/mcp', tools: [] }));
		await waitFor(() => expect(assign).toHaveBeenCalledWith('https://notion.so/oauth?x=1'));
		vi.unstubAllGlobals();
	});
});

describe('Product marks', () => {
	it('match a server by its domain or any subdomain of it, and nothing else', () => {
		expect(serverMark('https://mcp.notion.com/mcp', brands).title).toBe('Notion');
		expect(serverMark('https://api.githubcopilot.com/mcp/', brands).title).toBe('GitHub');
		expect(serverMark('https://bindings.mcp.cloudflare.com/sse', brands).title).toBe('Cloudflare');
		expect(serverMark('https://gmail.googleapis.com/mcp', brands)).toBe(GOOGLE);
		expect(serverMark('https://notlinear.app/mcp', brands)).toBe(MCP);
		expect(serverMark('https://linear.app.evil.test/mcp', brands)).toBe(MCP);
		expect(serverMark('not a url', brands)).toBe(MCP);
		expect(serverMark('https://mcp.linear.app/mcp', undefined)).toBe(MCP);
	});

	it('keep every mark a product of its own, with a colour and a path', () => {
		for (const [domain, id] of Object.entries(brands.BRAND_DOMAINS)) {
			if (id === 'google') continue;
			const brand = brands.BRANDS[id];
			expect(brand, domain).toBeTruthy();
			expect(brand.hex).toMatch(/^#[0-9A-F]{6}$/i);
			expect(brand.path.length).toBeGreaterThan(10);
		}
	});
});

describe('An email the agent asks to send', () => {
	const approval: MailApproval = {
		id: 'mail_1',
		connector: 'gmail',
		draftId: 'd1',
		to: ['Ada <ada@example.com>'],
		cc: [],
		bcc: [],
		subject: 'Re: Invoice',
		body: 'Attached.\nThanks',
		state: 'pending',
		decidedAt: null,
	};

	it('shows the email as it will go, and sends it only on Send, leaving the agent to the server', async () => {
		api.mailApprovals.mockResolvedValue({ approvals: [approval] });
		const sent: MailApproval = { ...approval, state: 'sent', decidedAt: '2026-10-17T10:42:00Z' };
		api.decideMail.mockImplementation(async () => {
			api.mailApprovals.mockResolvedValue({ approvals: [sent] });
			return sent;
		});
		const reply = vi.fn();
		renderWithQueries(
			<ReplyActions.Provider value={{ send: reply, busy: false }}>
				<MailSendCard sessionId="s1" approvalId="mail_1" />
			</ReplyActions.Provider>,
		);
		const card = await screen.findByRole('region', { name: 'Email to send' });
		expect(within(card).getByText('Re: Invoice')).toBeTruthy();
		expect(within(card).getByText('Ada <ada@example.com>')).toBeTruthy();
		expect(api.decideMail).not.toHaveBeenCalled();
		fireEvent.click(within(card).getByRole('button', { name: 'Send' }));
		await waitFor(() => expect(api.decideMail).toHaveBeenCalledWith('s1', 'mail_1', true));
		expect(await within(card).findByText(/Sent/)).toBeTruthy();
		expect(reply).not.toHaveBeenCalled();
	});

	it("says it was not sent after Don't send", async () => {
		api.mailApprovals.mockResolvedValue({ approvals: [{ ...approval, state: 'declined' }] });
		renderWithQueries(<MailSendCard sessionId="s1" approvalId="mail_1" />);
		expect(await screen.findByText('Not sent')).toBeTruthy();
		expect(screen.queryByRole('button', { name: 'Send' })).toBeNull();
	});
});

describe('Apps connected through Composio', () => {
	it('lists an added app with its switch, marked by its own address', async () => {
		open({ accounts: [], mailboxes: [], mcpServers: [], composio: composioView([slackAccount()], true) });
		const yours = await screen.findByRole('region', { name: 'Your connectors' });
		expect(within(yours).getByRole('link', { name: 'Slack' })).toBeTruthy();
		expect(screen.getByRole('switch', { name: 'Use Slack in tasks' })).toBeTruthy();
		const offered = screen.getByRole('region', { name: 'Add a connector' });
		expect(within(offered).queryByRole('link', { name: 'Slack' })).toBeNull();
		expect(within(offered).getByRole('link', { name: 'GitHub' })).toBeTruthy();
	});

	it('asks for the Composio key before an app can be added', async () => {
		api.setComposioKey.mockResolvedValue(composioView());
		open({ accounts: [], mailboxes: [], mcpServers: [] }, '/settings/connectors/view?add=composio:slack');
		expect(await screen.findByText('Set up once')).toBeTruthy();
		expect(screen.queryByRole('button', { name: 'Add and connect' })).toBeNull();
		fireEvent.change(screen.getByLabelText('Composio API key'), { target: { value: 'ck_test' } });
		fireEvent.click(screen.getByRole('button', { name: 'Save key' }));
		await waitFor(() => expect(api.setComposioKey).toHaveBeenCalledWith('ck_test'));
	});

	it('adds an app and opens its Composio sign-in with one press', async () => {
		api.addComposioAccount.mockResolvedValue(composioView([slackAccount({ status: 'pending', account: null })], true));
		api.connectComposio.mockResolvedValue({ url: 'https://connect.composio.dev/link/abc' });
		api.composioAuth.mockResolvedValue({ state: 'managed', methods: [], guideUrl: null });
		const assign = vi.fn();
		vi.stubGlobal('location', { ...window.location, assign, origin: window.location.origin });
		open({ accounts: [], mailboxes: [], mcpServers: [], composio: composioView([], true) }, '/settings/connectors/view?add=composio:slack');
		fireEvent.click(await screen.findByRole('button', { name: 'Add and connect' }));
		await waitFor(() => expect(api.addComposioAccount).toHaveBeenCalledWith('slack'));
		await waitFor(() => expect(api.connectComposio).toHaveBeenCalledWith('slack'));
		await waitFor(() => expect(assign).toHaveBeenCalledWith('https://connect.composio.dev/link/abc'));
		vi.unstubAllGlobals();
	});

	it('the one search box also searches Composio’s whole catalog, and opens an app outside the offered list', async () => {
		const hit = { slug: 'salesforce', name: 'Salesforce', description: 'CRM records and pipelines', logo: 'https://logos.composio.dev/salesforce.png', appUrl: 'https://salesforce.com', categories: ['CRM'], toolsCount: 80, noAuth: false };
		api.composioToolkits.mockResolvedValue({ toolkits: [hit] });
		api.composioToolkit.mockResolvedValue(hit);
		open({ accounts: [], mailboxes: [], mcpServers: [], composio: composioView([], true) });
		fireEvent.change(await screen.findByLabelText('Search connectors'), { target: { value: 'sales' } });
		await waitFor(() => expect(api.composioToolkits).toHaveBeenCalledWith('sales'), { timeout: 3000 });
		fireEvent.click(await screen.findByRole('link', { name: 'Salesforce' }));
		expect(await screen.findByText('CRM records and pipelines')).toBeTruthy();
		await waitFor(() => expect(api.composioToolkit).toHaveBeenCalledWith('salesforce'));
		expect(await screen.findByRole('button', { name: 'Add and connect' })).toBeTruthy();
	});

	it('an app Composio has no shared sign-in for asks for your credentials, and sends them on to connect', async () => {
		const mongo = slackAccount({ toolkit: 'mongodb', name: 'MongoDB', status: 'none', account: null, connectedAt: null });
		api.composioAuth.mockResolvedValue({
			state: 'credentials',
			guideUrl: null,
			methods: [
				{
					scheme: 'S2S_OAUTH2',
					name: 'Atlas service account',
					hintUrl: 'https://www.mongodb.com/docs/atlas/api/service-accounts-overview/',
					connectFields: [],
					configFields: [
						{ name: 'client_id', label: 'Client ID', description: '', required: true, secret: false, default: null },
						{ name: 'client_secret', label: 'Client secret', description: '', required: true, secret: true, default: null },
					],
				},
			],
		});
		api.saveComposioCredentials.mockResolvedValue({ url: 'https://connect.composio.dev/link/m' });
		const assign = vi.fn();
		vi.stubGlobal('location', { ...window.location, assign, origin: window.location.origin });
		open({ accounts: [], mailboxes: [], mcpServers: [], composio: composioView([mongo], true) }, '/settings/connectors/view?c=composio:mongodb');
		const save = await screen.findByRole('button', { name: 'Save and connect MongoDB' });
		expect(screen.queryByRole('button', { name: 'Connect MongoDB' })).toBeNull();
		expect((save as HTMLButtonElement).disabled).toBe(true);
		expect((screen.getByLabelText('Client secret') as HTMLInputElement).type).toBe('password');
		fireEvent.change(screen.getByLabelText('Client ID'), { target: { value: 'mdb_sa_id' } });
		fireEvent.change(screen.getByLabelText('Client secret'), { target: { value: 'mdb_sa_secret' } });
		fireEvent.click(save);
		await waitFor(() => expect(api.saveComposioCredentials).toHaveBeenCalledWith('mongodb', 'S2S_OAUTH2', { client_id: 'mdb_sa_id', client_secret: 'mdb_sa_secret' }));
		await waitFor(() => expect(assign).toHaveBeenCalledWith('https://connect.composio.dev/link/m'));
		vi.unstubAllGlobals();
	});

	it("shows an app's page: its tools, its switch, and Run-before-change copy", async () => {
		api.composioTools.mockResolvedValue({ tools: [{ slug: 'SLACK_SEND_MESSAGE', name: 'Send Message', description: 'Post a message', inputSchema: { type: 'object' }, tags: [], toolkit: 'slack' }] });
		open({ accounts: [], mailboxes: [], mcpServers: [], composio: composioView([slackAccount()], true) }, '/settings/connectors/view?c=composio:slack');
		expect(await screen.findByText('Send Message')).toBeTruthy();
		expect(screen.getByRole('switch', { name: 'On for tasks' })).toBeTruthy();
		expect(screen.getByText(/waits for your/)).toBeTruthy();
		expect(screen.getByRole('button', { name: 'Disconnect' })).toBeTruthy();
	});
});

describe('A connector call the agent asks to run', () => {
	const approval: ToolApproval = {
		id: 'tool_1',
		connector: 'composio:slack',
		tool: 'composio__slack__send_message',
		args: { channel: '#general', text: 'Ship it' },
		state: 'pending',
		result: null,
		error: null,
		createdAt: '2026-10-17T10:00:00Z',
		decidedAt: null,
	};

	it('shows the call with its arguments, runs it only on Run, then folds to one line with the result inside', async () => {
		api.toolApprovals.mockResolvedValue({ approvals: [approval] });
		const done: ToolApproval = { ...approval, state: 'done', result: '{"ok":true}', decidedAt: '2026-10-17T10:42:00Z' };
		api.decideToolApproval.mockImplementation(async () => {
			api.toolApprovals.mockResolvedValue({ approvals: [done] });
			return done;
		});
		const reply = vi.fn();
		renderWithQueries(
			<ReplyActions.Provider value={{ send: reply, busy: false }}>
				<ToolApprovalCard sessionId="s1" approvalId="tool_1" />
			</ReplyActions.Provider>,
		);
		const card = await screen.findByRole('region', { name: 'Tool call to run' });
		expect(within(card).getByText('Run this on Slack?')).toBeTruthy();
		expect(within(card).getByText('send_message')).toBeTruthy();
		expect(within(card).getByText(/channel: #general/)).toBeTruthy();
		expect(api.decideToolApproval).not.toHaveBeenCalled();
		fireEvent.click(within(card).getByRole('button', { name: 'Run' }));
		await waitFor(() => expect(api.decideToolApproval).toHaveBeenCalledWith('s1', 'tool_1', true));
		const row = await screen.findByRole('region', { name: 'Tool call' });
		const toggle = within(row).getByRole('button', { name: /Ran send_message on Slack/ });
		expect(toggle.getAttribute('aria-expanded')).toBe('false');
		expect(within(row).queryByText('{"ok":true}')).toBeNull();
		fireEvent.click(toggle);
		expect(toggle.getAttribute('aria-expanded')).toBe('true');
		expect(within(row).getByText('{"ok":true}')).toBeTruthy();
		expect(within(row).getByText(/channel: #general/)).toBeTruthy();
		// The server tells the agent, wherever the card is and whether or not the agent is working.
		expect(reply).not.toHaveBeenCalled();
	});

	it("says it was not run after Don't run", async () => {
		api.toolApprovals.mockResolvedValue({ approvals: [{ ...approval, state: 'declined' }] });
		renderWithQueries(<ToolApprovalCard sessionId="s1" approvalId="tool_1" />);
		expect(await screen.findByText('Not run')).toBeTruthy();
		expect(screen.queryByRole('button', { name: 'Run' })).toBeNull();
	});

	it('shows why a run failed when opened', async () => {
		api.toolApprovals.mockResolvedValue({ approvals: [{ ...approval, state: 'failed', error: 'channel_not_found' }] });
		renderWithQueries(<ToolApprovalCard sessionId="s1" approvalId="tool_1" />);
		fireEvent.click(await screen.findByRole('button', { name: /Failed to run send_message/ }));
		expect(screen.getByText('channel_not_found')).toBeTruthy();
	});
});
