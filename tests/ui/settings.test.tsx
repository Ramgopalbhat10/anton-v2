/// <reference types="node" />
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { createMemoryHistory, createRootRoute, createRoute, createRouter, Outlet, RouterProvider } from '@tanstack/react-router';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { lastDays, shortDay } from '@/components/kit/charts';
import type { UsageView } from '@/lib/api/settings';

const { api, iPhone } = vi.hoisted(() => {
	const iPhone = { id: 'd1', name: 'iPhone', addedAt: '2026-10-14T08:00:00Z', lastSentAt: null, lastError: 'No answer timed out' };
	return { iPhone, api: {
	budget: vi.fn(async () => ({ limits: { dailyUsd: 10, taskUsd: null }, today: 1.25, task: null, blocked: null })),
	sessions: vi.fn(async () => ({ sessions: [] })),
	// A server that can run tasks: Home shows the composer, and the Settings nav no count by Connections.
	setup: vi.fn(async () => ({ slots: [], plans: ['ChatGPT plan'], canRunTasks: true })),
	usage: vi.fn(async (): Promise<UsageView> => ({ since: '2026-10-01T00:00:00Z', today: 1.25, month: 3, byRepo: [], byModel: [], daily: [] })),
	storage: vi.fn(async () => ({ objects: 0, bytes: 0, lastCleanup: null })),
	projects: vi.fn(async () => ({ projects: [] })),
	connectors: vi.fn(async () => ({ accounts: [], mailboxes: [], mcpServers: [], composio: { configured: false, keyFromEnv: false, accounts: [] } })),
	subscriptions: vi.fn(async () => ({ subscriptions: [] })),
	advancedSettings: vi.fn(async () => ({ bgrep: false })),
	saveAdvancedSettings: vi.fn(async (settings: { bgrep: boolean }) => settings),
	secrets: vi.fn(async () => ({ shared: ['NPM_TOKEN'], repos: [{ projectId: 'p1', repo: 'acme/web', names: ['API_KEY', 'DB_URL'] }] })),
	sealedSecrets: vi.fn(async () => ({ secrets: [{ name: 'BROKER_API_KEY', hosts: ['api.example.com'], proxy: null, readsDirect: false, source: { by: 'you' }, updatedAt: '2026-10-14T08:00:00Z' }] })),
	push: vi.fn(async () => ({ publicKey: 'BKey', finished: false, devices: [iPhone] })),
	savePushOptions: vi.fn(async (options: { finished: boolean }) => ({ publicKey: 'BKey', finished: options.finished, devices: [iPhone] })),
	removePushDevice: vi.fn(async () => ({ publicKey: 'BKey', finished: false, devices: [] })),
	} };
});
vi.mock('@/lib/api', async (original) => ({ ...(await original<typeof import('@/lib/api')>()), api }));

const { SectionPage, SettingsLayout } = await import('@/components/settings/layout');
const { SettingsModal } = await import('@/components/settings/modal');
const { Studio } = await import('@/components/pages/onboarding/studio');
const { SettingsOverview } = await import('@/components/settings/overview');
const { closeSettings, openSettings } = await import('@/lib/settings-modal');

/** The settings routes as main.tsx mounts them, without the app shell around them. */
function open(path: string) {
	const root = createRootRoute({ component: Outlet });
	const settings = createRoute({ getParentRoute: () => root, path: '/settings', component: SettingsLayout });
	const tree = root.addChildren([
		settings.addChildren([
			createRoute({ getParentRoute: () => settings, path: '/', component: SettingsOverview }),
			createRoute({ getParentRoute: () => settings, path: '$section', component: SectionPage }),
		]),
	]);
	const router = createRouter({ routeTree: tree, history: createMemoryHistory({ initialEntries: [path] }) });
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	render(
		<QueryClientProvider client={client}>
			<RouterProvider router={router} />
		</QueryClientProvider>,
	);
}

function StudioConnectors() {
	const setup = useQuery({ queryKey: ['setup'], queryFn: api.setup });
	return setup.data && <Studio setup={setup.data} progress={{ step: 'connectors', goal: 'design' }} onChange={vi.fn()} onFinish={vi.fn()} />;
}

function openModal(fromStudio = false) {
	closeSettings();
	if (!fromStudio) openSettings();
	const root = createRootRoute({ component: () => <>{fromStudio && <StudioConnectors />}<SettingsModal /></> });
	const tree = root.addChildren([createRoute({ getParentRoute: () => root, path: '/', component: () => null })]);
	const router = createRouter({ routeTree: tree, history: createMemoryHistory({ initialEntries: ['/'] }) });
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	render(
		<QueryClientProvider client={client}>
			<RouterProvider router={router} />
		</QueryClientProvider>,
	);
	return client;
}

async function openFigma() {
	const client = openModal(true);
	const figma = await screen.findByRole('button', { name: 'Figma (suggested)' });
	figma.focus();
	await userEvent.keyboard('{Enter}');
	const dialog = await screen.findByRole('dialog', { name: 'Settings' });
	await within(dialog).findByRole('heading', { name: 'Figma' });
	return { figma, client };
}

describe('Settings', () => {
	it('finds Advanced by feature name, saves each switch and restores the last value on failure', async () => {
		open('/settings');
		const nav = await screen.findByRole('navigation', { name: 'Settings' });
		fireEvent.change(within(nav).getByLabelText('Search settings'), { target: { value: 'bgrep' } });
		await userEvent.click(within(nav).getByText('Advanced'));
		const toggle = await screen.findByRole('switch', { name: 'Search with bgrep' });
		expect(toggle.getAttribute('aria-checked')).toBe('false');
		await userEvent.click(toggle);
		expect(await screen.findByText('Saved.')).toBeTruthy();
		expect(api.saveAdvancedSettings).toHaveBeenLastCalledWith({ bgrep: true }, expect.anything());
		expect(toggle.getAttribute('aria-checked')).toBe('true');
		api.saveAdvancedSettings.mockRejectedValueOnce(new Error('Could not save'));
		await userEvent.click(toggle);
		expect(await screen.findByText('Could not save')).toBeTruthy();
		expect(toggle.getAttribute('aria-checked')).toBe('true');
		await userEvent.click(toggle);
		expect(await screen.findByText('Saved.')).toBeTruthy();
		expect(toggle.getAttribute('aria-checked')).toBe('false');
	});

	it('returns keyboard focus to the Studio connector after closing its settings detail', async () => {
		const { figma } = await openFigma();
		await userEvent.keyboard('{Escape}');
		await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
		await waitFor(() => expect(document.activeElement === figma).toBe(true));
	});

	it('returns to the current Studio heading if a provider disconnect removes the opener', async () => {
		const { figma, client } = await openFigma();
		act(() => { client.setQueryData(['setup'], { slots: [], plans: [], canRunTasks: false }); });
		await waitFor(() => expect(figma.isConnected).toBe(false));
		await userEvent.click(screen.getByRole('button', { name: 'Close settings' }));
		const heading = await screen.findByRole('heading', { name: 'Choose a model provider' });
		await waitFor(() => expect(document.activeElement === heading).toBe(true));
	});

	it('gives Subscriptions the wide settings column', async () => {
		open('/settings/subscriptions');
		await waitFor(() => expect(document.querySelector('[data-settings-scroll] > div')?.className).toContain('max-w-[1080px]'));
	});

	it('expands the settings card width from its header, then shrinks it back', async () => {
		openModal();
		const dialog = await screen.findByRole('dialog', { name: 'Settings' });
		expect(dialog.className).toContain('md:w-[min(1180px,calc(100vw-64px))]');
		const expand = await screen.findByRole('button', { name: 'Expand settings' });
		expect(expand.compareDocumentPosition(screen.getByText('Esc')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		fireEvent.click(expand);
		expect(await screen.findByRole('button', { name: 'Shrink settings' })).toBeTruthy();
		expect(dialog.className).toContain('md:w-[calc(100vw-32px)]');
		expect(dialog.className).not.toContain('md:w-[min(1180px,calc(100vw-64px))]');
		fireEvent.click(screen.getByRole('button', { name: 'Shrink settings' }));
		expect(await screen.findByRole('button', { name: 'Expand settings' })).toBeTruthy();
		expect(dialog.className).toContain('md:w-[min(1180px,calc(100vw-64px))]');
		closeSettings();
	});

	it('lists every section by group on the overview, with what was spent today', async () => {
		open('/settings');
		expect(await screen.findByRole('heading', { name: 'Settings' })).toBeTruthy();
		expect(await screen.findByLabelText('$1.25')).toBeTruthy();
		const nav = screen.getByRole('navigation', { name: 'Settings' });
		for (const label of ['All settings', 'Usage and limits', 'Storage', 'Repositories', 'Commands']) expect(within(nav).getByText(label)).toBeTruthy();
	});

	it('filters the nav to the sections a search matches', async () => {
		open('/settings');
		const nav = await screen.findByRole('navigation', { name: 'Settings' });
		fireEvent.change(within(nav).getByLabelText('Search settings'), { target: { value: 'secret' } });
		expect(within(nav).getByText('Secrets')).toBeTruthy();
		expect(within(nav).queryByText('Guardrails')).toBeNull();
		fireEvent.change(within(nav).getByLabelText('Search settings'), { target: { value: 'zzzz' } });
		expect(await within(nav).findByText(/No settings match/)).toBeTruthy();
	});

	it('opens a section with its breadcrumb, and says when one does not exist', async () => {
		open('/settings/usage');
		expect(await screen.findByRole('heading', { name: 'Usage and limits' })).toBeTruthy();
		expect(await screen.findByDisplayValue('10')).toBeTruthy();

		document.body.innerHTML = '';
		open('/settings/nope');
		expect(await screen.findByText('No such settings page')).toBeTruthy();
	});

	it('shows secret names, never values, for every repository and each one', async () => {
		open('/settings/secrets');
		expect(await screen.findByDisplayValue('NPM_TOKEN')).toBeTruthy();
		expect(screen.getByPlaceholderText('Saved. Type to replace')).toBeTruthy();
		expect(screen.getByText('acme/web').closest('a')?.getAttribute('href')).toBe('/settings/repos/p1');
		expect(screen.getByText('API_KEY · DB_URL')).toBeTruthy();
	});

	it('lists the devices that get notifications, removes one, and saves what they hear about', async () => {
		open('/settings/notifications');
		expect(await screen.findByRole('heading', { name: 'Notifications' })).toBeTruthy();
		expect(await screen.findByText('iPhone')).toBeTruthy();
		expect(screen.getByText('Last send failed: No answer timed out')).toBeTruthy();
		// A browser with no push support says so rather than offering a button that cannot work.
		expect(screen.getByText('This browser cannot get notifications from Anton.')).toBeTruthy();
		fireEvent.click(screen.getByRole('switch', { name: 'Notify when a task finishes' }));
		await waitFor(() => expect(api.savePushOptions.mock.calls[0]?.[0]).toEqual({ finished: true }));
		fireEvent.click(screen.getByRole('button', { name: 'Remove iPhone' }));
		await waitFor(() => expect((api.removePushDevice.mock.calls[0] as unknown[] | undefined)?.[0]).toBe('d1'));
		expect(await screen.findByText(/None yet/)).toBeTruthy();
	});

	it('compares plans on the same day and keeps the provider limit separate from API prices', async () => {
		const [yesterday, today] = lastDays(2);
		const plan = {
			id: 'chatgpt', gateway: 'openai', name: 'ChatGPT', connected: true, tokens: { today: 0, week: 600, month: 600 },
			calls: 3, apiValue: null, limitHitAt: null, usagePage: 'https://chatgpt.com/settings/usage',
			daily: [{ day: yesterday, model: 'Alpha', tokens: 250 }, { day: yesterday, model: 'Beta', tokens: 350 }],
		};
		api.usage.mockResolvedValueOnce({
			since: today, today: 0, month: 0, daily: [], byRepo: [], byModel: [],
			plans: [plan, { ...plan, name: 'Claude', gateway: 'claude-code', id: 'claude', connected: false, usagePage: null, apiValue: 2, daily: [{ day: yesterday, model: 'Gamma', tokens: 422 }] }],
		});
		open('/settings/usage');
		const timeline = await screen.findByRole('figure', { name: /Tokens on the ChatGPT plan/ });
		expect(screen.getByRole('link', { name: 'Limits in ChatGPT' }).getAttribute('href')).toBe(plan.usagePage);
		expect(screen.getByText('Not connected')).toBeTruthy();
		expect(screen.getByText('Unknown')).toBeTruthy();
		expect(screen.getByText('≈ $2.00')).toBeTruthy();
		fireEvent.focus(timeline);
		fireEvent.keyDown(timeline, { key: 'ArrowLeft' });
		expect(within(timeline).getByText('600 tokens')).toBeTruthy();
		expect(within(timeline).getByText('Beta')).toBeTruthy();
		expect(screen.getByText('422')).toBeTruthy();
		fireEvent.keyDown(timeline, { key: 'End' });
		expect(within(timeline).getByText('0 tokens')).toBeTruthy();
		fireEvent.blur(timeline);
		expect(screen.queryByText('422')).toBeNull();
		fireEvent.click(screen.getByRole('radio', { name: 'Spend' }));
		expect(screen.getByText('Nothing spent in 30 days')).toBeTruthy();
	});

	it('keeps the server’s last day visible when the browser is still on the previous date', async () => {
		vi.useFakeTimers({ toFake: ['Date'] });
		try {
			// 2026-12-12T02:00Z in Los Angeles. Cached responses have no explicit window end.
			vi.setSystemTime(new Date(2026, 11, 11, 18));
			api.usage.mockResolvedValueOnce({
				since: '2026-12-01T00:00:00Z', today: 1, month: 1, byRepo: [], byModel: [],
				daily: [{ day: '2026-12-12', model: 'Paid', tokens: 600, cost: 1 }],
			});
			open('/settings/usage');
			await screen.findByRole('radio', { name: 'Spend' });
			expect(screen.queryByText('No model calls in 30 days')).toBeNull();
			expect(screen.getByText('tokens in 30 days').textContent).toContain('600 tokens in 30 days');
			const chart = screen.getByRole('figure', { name: /Tokens per day/ });
			fireEvent.keyDown(chart, { key: 'End' });
			expect(screen.getByLabelText('600')).toBeTruthy();
			fireEvent.click(screen.getByRole('radio', { name: 'Spend' }));
			expect(screen.getByText('in 30 days').textContent).toContain('$1.00 in 30 days');
		} finally {
			vi.useRealTimers();
		}
	});

	it.each([true, false])('keeps both timelines aligned when the browser is a day ahead (server end supplied: %s)', async (hasEnd) => {
		vi.useFakeTimers({ toFake: ['Date'] });
		try {
			vi.setSystemTime(new Date(2026, 11, 13, 1));
			const daily = [{ day: '2026-12-11', model: 'Alpha', tokens: 200 }];
			// Older cached responses can only indicate the boundary with an active first or last day.
			if (!hasEnd) daily.unshift({ day: '2026-11-13', model: 'Alpha', tokens: 400 });
			api.usage.mockResolvedValueOnce({
				since: '2026-12-01T00:00:00Z', through: hasEnd ? '2026-12-12' : undefined, today: 0, month: 0, byRepo: [], byModel: [],
				daily: daily.map((row) => ({ ...row, cost: 0 })),
				plans: [{ id: 'chatgpt', gateway: 'openai', name: 'ChatGPT', connected: true, tokens: { today: 0, week: 200, month: 200 },
					calls: 1, apiValue: null, limitHitAt: null, usagePage: null, daily }],
			});
			open('/settings/usage');
			const chart = await screen.findByRole('figure', { name: /Tokens per day/ });
			expect(screen.getByText('tokens in 30 days').textContent).toContain(hasEnd ? '200 tokens in 30 days' : '600 tokens in 30 days');
			fireEvent.keyDown(chart, { key: 'End' });
			fireEvent.keyDown(chart, { key: 'ArrowLeft' });
			expect(screen.getByText(shortDay('2026-12-11'))).toBeTruthy();
			const plan = screen.getByRole('figure', { name: /Tokens on the ChatGPT plan/ });
			fireEvent.focus(plan);
			expect(within(plan).getByText('0 tokens')).toBeTruthy();
			fireEvent.keyDown(plan, { key: 'ArrowLeft' });
			expect(within(plan).getByText('200 tokens')).toBeTruthy();
		} finally {
			vi.useRealTimers();
		}
	});

	it('inspects the peak and quiet days and ranks the spending series independently of tokens', async () => {
		const [yesterday, today] = lastDays(2);
		api.usage.mockResolvedValueOnce({
			since: today, today: 6, month: 6, byRepo: [], byModel: [],
			daily: [
				{ day: yesterday, model: 'Included', tokens: 800, cost: 0 },
				{ day: today, model: 'Paid', tokens: 40, cost: 6 },
			],
		});
		open('/settings/usage');
		const chart = await screen.findByRole('figure', { name: /Tokens per day/ });
		expect(screen.getByText(`Peak · ${shortDay(yesterday)}`)).toBeTruthy();
		expect(screen.getByLabelText('800')).toBeTruthy();
		expect(screen.getByText('7-day avg').textContent).toContain('114');
		fireEvent.keyDown(chart, { key: 'Home' });
		expect(screen.getByLabelText('0')).toBeTruthy();
		expect(screen.getByText('7-day avg').textContent).toContain('—');
		fireEvent.keyDown(chart, { key: 'End' });
		expect(screen.getByLabelText('40')).toBeTruthy();
		expect(screen.getByText('7-day avg').textContent).toContain('120');
		fireEvent.blur(chart);
		fireEvent.click(screen.getByRole('radio', { name: 'Spend' }));
		expect(screen.getByText(`Peak · ${shortDay(today)}`)).toBeTruthy();
		expect(screen.queryByText('Included')).toBeNull();
		expect(screen.getByText('Cap $10.00')).toBeTruthy();
		expect(screen.getByText('7-day avg').textContent).toContain('$0.86');
	});

	it('shows model shares against all tokens and compares repository volume with spend', async () => {
		api.usage.mockResolvedValueOnce({
			since: new Date().toISOString(), today: 0, month: 5, daily: [],
			byModel: [{ key: 'Alpha', tokens: 775, cost: 0 }, { key: 'Beta', tokens: 225, cost: 5 }],
			byRepo: [{ key: 'acme/web', tokens: 800, cost: 1 }, { key: '', tokens: 150, cost: 4 }, { key: null, tokens: 50, cost: 0 }],
		});
		open('/settings/usage');
		const model = await screen.findByRole('button', { name: /Alpha/ });
		fireEvent.click(model);
		expect(model.getAttribute('aria-pressed')).toBe('true');
		expect(screen.queryByText('Total tokens')).toBeNull();
		fireEvent.click(model);
		expect(screen.getByText('Total tokens')).toBeTruthy();
		const repo = within(screen.getByRole('region', { name: 'By repository' }));
		const volume = within(repo.getByRole('region', { name: 'Tokens' })).getAllByRole('button');
		const spend = within(repo.getByRole('region', { name: 'Spend' })).getAllByRole('button');
		expect(volume[0].textContent).toContain('acme/web');
		expect(spend[0].textContent).toContain('Chats');
		expect(spend[2].textContent).toContain('Removed repository');
		fireEvent.click(volume[0]);
		expect(spend[1].getAttribute('aria-pressed')).toBe('true');
		fireEvent.click(spend[1]);
		expect(volume[0].getAttribute('aria-pressed')).toBe('false');
		expect(repo.getAllByText('80%')).toHaveLength(2);
		expect(repo.getByText('20%')).toBeTruthy();
	});

	it('keeps the highest spend visible even when its token rank is below the first five', async () => {
		api.usage.mockResolvedValueOnce({
			since: new Date().toISOString(), today: 0, month: 5, daily: [], byModel: [],
			byRepo: [...Array.from({ length: 6 }, (_, i) => ({ key: `app-${i}`, tokens: 100 - i, cost: 0 })), { key: 'paid', tokens: 1, cost: 5 }],
		});
		open('/settings/usage');
		const repo = within(await screen.findByRole('region', { name: 'By repository' }));
		expect(repo.getAllByText('paid')).toHaveLength(2);
		expect(repo.queryByText('app-5')).toBeNull();
		fireEvent.click(repo.getByRole('button', { name: 'Show 1 more' }));
		expect(repo.getAllByText('app-5')).toHaveLength(2);
	});

	it('folds a breakdown’s long tail under 1% into one row that opens it', async () => {
		const row = (key: string, tokens: number, cost = 0) => ({ key, tokens, cost });
		api.usage.mockResolvedValueOnce({
			since: '2026-10-01T00:00:00Z',
			today: 0,
			month: 0.4,
			byRepo: [],
			byModel: [row('a', 40_000_000), row('b', 20_000_000), row('c', 15_000_000), row('d', 10_000_000), row('e', 5_000_000), row('f', 300_000, 0.006), row('g', 200_000), row('h', 100_000, 0.001)],
			daily: [],
		});
		open('/settings/usage');
		const more = await screen.findByRole('button', { name: /3 more under 1% each/ });
		expect(more.textContent).toContain('600K tokens · $0.007');
		expect(screen.queryByText(/^300K tokens/)).toBeNull();
		fireEvent.click(more);
		expect(screen.getByText(/^300K tokens/)).toBeTruthy();
		expect(screen.getByRole('button', { name: 'Show fewer' }).getAttribute('aria-expanded')).toBe('true');
	});

	it('holds the spending caps in place, disabled, until the limits load, then fills them in', async () => {
		let resolve: (value: unknown) => void = () => {};
		api.budget.mockImplementationOnce(() => new Promise((done) => (resolve = done)) as never);
		open('/settings/usage');
		const daily = await screen.findByRole('textbox', { name: /Per day, all tasks/ });
		expect((daily as HTMLInputElement).disabled).toBe(true);
		expect((screen.getByRole('button', { name: 'Save caps' }) as HTMLButtonElement).disabled).toBe(true);
		resolve({ limits: { dailyUsd: 15, taskUsd: 2 }, today: 1, task: null, blocked: null });
		await waitFor(() => expect((screen.getByRole('textbox', { name: /Per day, all tasks/ }) as HTMLInputElement).value).toBe('15'));
		expect((screen.getByRole('textbox', { name: /Per day, all tasks/ }) as HTMLInputElement).disabled).toBe(false);
		expect((screen.getByRole('textbox', { name: /Per task/ }) as HTMLInputElement).value).toBe('2');
	});

	it('says when the spend could not load, instead of loading forever, and tries again when asked', async () => {
		api.budget.mockRejectedValueOnce(new Error('Server down'));
		open('/settings/usage');
		expect(await screen.findByText('Could not load the caps: Server down')).toBeTruthy();
		expect(screen.getByText('Could not load usage: Server down')).toBeTruthy();
		// The caps sit above the cards that load later, so those never move them.
		const caps = screen.getByText('Spending caps');
		expect(caps.compareDocumentPosition(screen.getByText('Could not load usage: Server down')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		fireEvent.click(screen.getAllByRole('button', { name: 'Try again' })[0]!);
		await waitFor(() => expect((screen.getByRole('textbox', { name: /Per day, all tasks/ }) as HTMLInputElement).value).toBe('10'));
		expect(screen.queryByText(/Could not load/)).toBeNull();
	});

	it('says on the overview when today\u2019s spend could not load', async () => {
		api.budget.mockRejectedValueOnce(new Error('Server down'));
		open('/settings');
		expect(await screen.findByText('Could not load today\'s spend.')).toBeTruthy();
	});

	it('lists repositories with their branch, task count and whether an image is prepared', async () => {
		const repo = (id: string, repoFullName: string, warmedAt: string | null) => ({ id, repoFullName, defaultBranch: 'main', memory: '', warmedAt, baseImage: null, env: {}, envKeys: [], setup: '', ports: [], fullVm: false });
		api.projects.mockResolvedValueOnce({ projects: [repo('p1', 'acme/web', new Date(Date.now() - 3 * 3600_000).toISOString()), repo('p2', 'acme/api', null)] } as never);
		api.sessions.mockResolvedValueOnce({ sessions: [{ id: 's1', projectId: 'p1' }, { id: 's2', projectId: 'p1' }] } as never);
		open('/settings/repos');
		const web = (await screen.findByText('web')).closest('a') as HTMLElement;
		expect(web.getAttribute('href')).toBe('/settings/repos/p1');
		expect(within(web).getByText('acme/')).toBeTruthy();
		expect(within(web).getByText('2').nextSibling?.textContent).toBe('tasks');
		expect(within(web).getByText('prepared 3h ago')).toBeTruthy();
		const api_ = screen.getByText('api').closest('a') as HTMLElement;
		expect(within(api_).getByText('not prepared')).toBeTruthy();
	});

	it('gives device rows on Notifications the shared list row shape, with a hover fill', async () => {
		open('/settings/notifications');
		const row = (await screen.findByText('iPhone')).closest('div[class*="min-h-12"]') as HTMLElement;
		expect(row.className).toContain('hover:bg-(--bg-hover)');
		expect(row.className).toContain('rounded-control');
	});

	it('gives sealed and repository rows on Secrets the shared list row shape, with a hover fill', async () => {
		open('/settings/secrets');
		const sealed = (await screen.findByText('BROKER_API_KEY')).closest('div[class*="min-h-12"]') as HTMLElement;
		expect(sealed.className).toContain('hover:bg-(--bg-hover)');
		expect(sealed.className).toContain('rounded-control');
		const repo = screen.getByText('acme/web').closest('a') as HTMLElement;
		expect(repo.className).toContain('hover:bg-(--bg-hover)');
		expect(repo.className).toContain('rounded-control');
	});

	it('nests a first SubBlock without its own top border, wrapping rows so the first is a first child', async () => {
		const { Block, SubBlock, SettingRow } = await import('@/components/settings/parts');
		render(
			<Block title="Card">
				<SubBlock label="Part" help="About it">
					<SettingRow title="One">
						<span />
					</SettingRow>
				</SubBlock>
			</Block>,
		);
		const subblock = document.querySelector('.settings-subblock') as HTMLElement;
		expect(subblock.className).toContain('first:border-t-0');
		const row = screen.getByText('One').closest('.settings-row') as HTMLElement;
		expect(row).toBeTruthy();
		expect(row.parentElement?.firstElementChild === row).toBe(true);
		expect(row.parentElement === subblock).toBe(false);
	});

	it('draws no top border on the footer of a Block that has no rows', async () => {
		const { Block } = await import('@/components/settings/parts');
		const { unmount } = render(<Block title="Only footer" footer={<span>foot</span>} />);
		const footer = screen.getByText('foot').closest('footer') as HTMLElement;
		expect(footer).toBeTruthy();
		expect(footer.className).not.toContain('border-t');
		unmount();
		render(
			<Block title="Rows and footer" footer={<span>foot2</span>}>
				<span>row</span>
			</Block>,
		);
		const withRows = screen.getByText('foot2').closest('footer') as HTMLElement;
		expect(withRows.className).toContain('border-t');
	});

	it('keeps list row dividers visible on hover, so the hover fill stays framed', () => {
		const css = readFileSync('src/web/styles/instrument.css', 'utf8');
		expect(css).toContain('.in-list > * + *::before');
		expect(css).not.toMatch(/\.in-list\s*>\s*:hover(\s*\+\s*\*)?::before/);
	});

});
