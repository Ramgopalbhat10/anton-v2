import { useQueryClient } from '@tanstack/react-query';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ModelChoice, ModelInfo, Subscription } from '@/lib/api/plans';
import { renderWithQueries } from './render';
import { NO_MODELS_LISTED } from '../../src/core/custom-provider';

const planModel = (id: string, name: string, tokens = 0, enabled = false) => ({
	id,
	name,
	contextLength: 272_000,
	vision: true,
	reasoning: ['low', 'medium', 'high', 'xhigh', 'max'] as ModelInfo['reasoning'],
	defaultReasoning: 'medium' as const,
	tokens,
	enabled,
});

const plan = (patch: Partial<Subscription> = {}): Subscription => ({
	id: 'chatgpt',
	name: 'ChatGPT',
	kind: 'oauth',
	gateway: 'openai',
	state: 'signed-out',
	email: null,
	connectedAt: null,
	problem: null,
	expiresAt: null,
	options: { enabled: true, countAtApiPrices: false },
	models: [],
	monthTokens: 0,
	modelsAt: null,
	login: null,
	plan: null,
	version: null,
	signIn: null,
	limitHitAt: null,
	extraUsageAt: null,
	...patch,
});

const pending = { url: 'https://auth.openai.com/api/accounts/authorize?x=1', redirectUri: 'http://127.0.0.1:1455/auth/callback', listening: false, startedAt: new Date().toISOString() };
const connected = plan({
	state: 'connected',
	email: 'ada@example.com',
	connectedAt: '2026-10-08T22:37:44Z',
	expiresAt: new Date(Date.now() + 52 * 60_000).toISOString(),
	models: [planModel('openai/gpt-6.1-sol', 'GPT-6.1-Sol', 1_200_000), planModel('openai/gpt-6-luna', 'GPT-6-Luna', 300_000)],
	monthTokens: 1_500_000,
	modelsAt: new Date().toISOString(),
});

const general = { model: null, reasoning: null, planMode: false, reviewPullRequests: true, codeMode: false, visualReplies: 'some', agentModels: { explorer: null, tester: null, browser: null, computer: null, reviewer: null, prePushReviewer: null } };

const api = vi.hoisted(() => ({
	subscriptions: vi.fn(),
	providerDirectory: vi.fn(),
	saveCustomProvider: vi.fn(),
	removeCustomProvider: vi.fn(),
	beginSubscriptionLogin: vi.fn(),
	finishSubscriptionLogin: vi.fn(),
	cancelSubscriptionLogin: vi.fn(),
	importSubscriptionLogin: vi.fn(),
	setSubscriptionOptions: vi.fn(),
	setSubscriptionModelEnabled: vi.fn(),
	setSubscriptionClient: vi.fn(),
	refreshSubscriptionModels: vi.fn(),
	disconnectSubscription: vi.fn(),
	connectSubscriptionKey: vi.fn(),
	generalSettings: vi.fn(),
	saveGeneralSettings: vi.fn(),
	models: vi.fn(),
	setPinnedModels: vi.fn(),
	modelEndpoints: vi.fn(),
}));
vi.mock('@/lib/api', async (original) => ({ ...(await original<typeof import('@/lib/api')>()), api }));

const { SubscriptionsPage } = await import('@/components/settings/subscriptions');
const { ModelPicker, preloadModelPicker } = await import('@/components/composer/model-picker');
await preloadModelPicker();
const { sourcesOf, visibleModels } = await import('@/lib/model-catalog');
const { hostLogo, logoFor } = await import('@/lib/provider-logos');
const { scopeSvgIds, vendorSlug } = await import('@/lib/logo-registry');

function page() {
	api.generalSettings.mockResolvedValue(general);
	api.models.mockResolvedValue({ models: [], default: 'openrouter/acme/model' });
	return renderWithQueries(<SubscriptionsPage />);
}

describe('Subscriptions', () => {
	beforeEach(() => {
		api.setSubscriptionModelEnabled.mockReset();
	});
	it('switches between both banks of the provider map by keyboard and pointer', async () => {
		const plans = [
			plan({ id: 'chatgpt', name: 'ChatGPT', gateway: 'openai' }),
			plan({ id: 'claude', name: 'Claude', gateway: 'claude-code' }),
			plan({ id: 'devin', name: 'Devin', gateway: 'devin' }),
			plan({ id: 'antigravity', name: 'Antigravity', gateway: 'antigravity' }),
			plan({ id: 'opencode', name: 'OpenCode Go', gateway: 'opencode-go' }),
			plan({ id: 'cursor', name: 'Cursor', gateway: 'cursor' }),
			plan({ id: 'openrouter', name: 'OpenRouter', kind: 'key', gateway: 'openrouter' }),
			plan({ id: 'vercel', name: 'Vercel AI Gateway', kind: 'gateway', gateway: 'vercel' }),
		];
		api.subscriptions.mockResolvedValue({ subscriptions: plans });
		page();
		const tablist = await screen.findByRole('tablist', { name: 'Plans' });
		const chat = within(tablist).getByRole('tab', { name: 'ChatGPT' });
		const claudeTab = within(tablist).getByRole('tab', { name: 'Claude' });
		const go = within(tablist).getByRole('tab', { name: 'OpenCode' });
		expect(tablist.querySelectorAll('.provider-wire')).toHaveLength(8);
		expect(chat.getAttribute('aria-selected')).toBe('true');
		fireEvent.keyDown(chat, { key: 'ArrowRight' });
		expect(document.activeElement).toBe(go);
		expect(go.getAttribute('aria-selected')).toBe('true');
		fireEvent.click(claudeTab);
		expect(claudeTab.getAttribute('aria-selected')).toBe('true');
		fireEvent.keyDown(claudeTab, { key: 'Home' });
		expect(document.activeElement).toBe(chat);
	});

	it('browses models.dev on demand, connects a preset and selects it even with ten other providers', async () => {
		api.subscriptions.mockResolvedValue({ subscriptions: [plan(), ...Array.from({ length: 9 }, (_, i) => plan({ id: `p${i}`, name: `Plan ${i}` }))] });
		api.providerDirectory.mockResolvedValue({ providers: [
			{ id: 'deepseek', name: 'DeepSeek', compatible: true, baseUrl: 'https://api.deepseek.com', models: [{ id: 'v4', name: 'V4' }] },
			{ id: 'native', name: 'Native', compatible: false, models: [] },
		] });
		const custom = plan({ id: 'custom-1', gateway: 'custom', kind: 'gateway', name: 'DeepSeek', state: 'connected',
			custom: { preset: 'deepseek', modelIds: ['v4'], auth: 'bearer', protocol: 'chat', baseUrl: 'https://api.deepseek.com' },
			models: [planModel('custom/1/v4', 'V4')],
		});
		api.saveCustomProvider.mockResolvedValue(custom);
		page();
		await screen.findByRole('tablist');
		expect(api.providerDirectory).not.toHaveBeenCalled();
		fireEvent.click(screen.getByRole('button', { name: 'Browse providers' }));
		const modal = within(await screen.findByRole('dialog'));
		await modal.findByText('DeepSeek', { selector: 'span' });
		expect(modal.queryByText('Native')).toBeNull();
		fireEvent.click(modal.getByRole('button', { name: 'All' }));
		fireEvent.click(modal.getByText('Native'));
		expect(modal.getByText(/different adapter/)).toBeTruthy();
		fireEvent.click(modal.getByRole('button', { name: 'Back to providers' }));
		fireEvent.change(modal.getByPlaceholderText('Search providers'), { target: { value: 'deep' } });
		fireEvent.click(modal.getByText('DeepSeek', { selector: 'span' }));
		expect((modal.getByLabelText('Base URL') as HTMLInputElement).value).toBe(custom.custom!.baseUrl);
		fireEvent.change(modal.getByLabelText('API key'), { target: { value: 'test-only' } });
		fireEvent.click(modal.getByRole('button', { name: 'Connect' }));
		const port = await screen.findByRole('tab', { name: 'DeepSeek' });
		expect(api.saveCustomProvider).toHaveBeenCalledWith({ ...custom.custom, modelIds: [], name: 'DeepSeek', key: 'test-only' });
		expect(port.getAttribute('aria-selected')).toBe('true');
		expect(port.parentElement?.dataset.connected).toBe('true');
		expect(screen.getByText('+1 more')).toBeTruthy();
		// Models are switched on in the provider's list, like every other subscription.
		expect(screen.getByRole('list', { name: 'DeepSeek models' })).toBeTruthy();
		expect(screen.getByRole('switch', { name: 'Show V4 in model pickers' })).toBeTruthy();
		const edit = screen.getByRole('button', { name: 'Edit' });
		expect(edit.className).toBe(screen.getByRole('button', { name: 'Disconnect' }).className);
		fireEvent.click(edit);
		expect((screen.getByLabelText('API key') as HTMLInputElement).value).toBe('');
	});

	it('still offers manual setup when the directory fails, without losing the draft on a failed check', async () => {
		api.subscriptions.mockResolvedValue({ subscriptions: [plan()] });
		api.providerDirectory.mockRejectedValue(new Error('Directory unavailable'));
		api.saveCustomProvider.mockRejectedValueOnce(new Error('Check the credentials')).mockRejectedValue(new Error(NO_MODELS_LISTED));
		page();
		await screen.findByRole('tablist');
		fireEvent.click(screen.getByRole('button', { name: 'Browse providers' }));
		const modal = within(await screen.findByRole('dialog'));
		await modal.findByText('Directory unavailable');
		fireEvent.click(modal.getByRole('button', { name: 'Custom provider' }));
		expect(modal.queryByLabelText('Model ID')).toBeNull();
		for (const [label, value] of [['Name', 'Acme'], ['Base URL', 'https://acme.test'], ['API key', 'test']]) {
			fireEvent.change(modal.getByLabelText(label), { target: { value } });
		}
		// The settings dropdown, not a native or shadcn select.
		const format = modal.getByRole('button', { name: 'API format' });
		expect(format.getAttribute('aria-haspopup')).toBe('menu');
		fireEvent.pointerDown(format, { button: 0, ctrlKey: false, pointerType: 'mouse' });
		fireEvent.click(await screen.findByRole('menuitem', { name: /Responses API/ }));
		expect(modal.getByRole('button', { name: 'API format' }).textContent).toContain('Responses API');
		fireEvent.click(modal.getByRole('button', { name: 'Connect' }));
		await modal.findByText('Check the credentials');
		expect((modal.getByLabelText('Name') as HTMLInputElement).value).toBe('Acme');
		expect(api.saveCustomProvider).toHaveBeenLastCalledWith(expect.objectContaining({ modelIds: [], protocol: 'responses' }));
		expect(modal.queryByLabelText('Model ID')).toBeNull();
		// Only an endpoint without a model list asks for one ID to test.
		fireEvent.click(modal.getByRole('button', { name: 'Connect' }));
		const id = await modal.findByLabelText('Model ID');
		fireEvent.change(id, { target: { value: 'org/model' } });
		fireEvent.click(modal.getByRole('button', { name: 'Connect' }));
		await waitFor(() => expect(api.saveCustomProvider).toHaveBeenLastCalledWith(expect.objectContaining({ modelIds: ['org/model'] })));
	});

	it('offers both ways to connect a plan', async () => {
		api.subscriptions.mockResolvedValue({ subscriptions: [plan()] });
		page();
		expect(await screen.findByText('Not connected')).toBeTruthy();
		expect(screen.getByRole('tab', { name: 'ChatGPT' }).parentElement?.dataset.connected).toBe('false');
		expect(screen.getByRole('button', { name: 'Sign in with ChatGPT' })).toBeTruthy();
		expect(screen.getByLabelText('Sign-in to import')).toBeTruthy();
	});

	const claude = plan({ id: 'claude', name: 'Claude', kind: 'runtime', gateway: 'claude-code', signIn: 'CLAUDE_CONFIG_DIR=/data/claude-code /opt/claude auth login' });

	it('signs Claude Code in from the browser: opens Claude in a new tab, then passes back the code it shows', async () => {
		const claudePending = { url: 'https://claude.com/cai/oauth/authorize?code=true&x=1', redirectUri: 'https://platform.claude.com/oauth/code/callback', listening: false, startedAt: new Date().toISOString() };
		const signedIn = { ...claude, state: 'connected' as const, email: 'ada@example.com', models: [planModel('claude-code/claude-opus-5', 'Claude Opus 5')] };
		api.subscriptions.mockResolvedValue({ subscriptions: [plan(), claude] });
		api.beginSubscriptionLogin.mockResolvedValue({ ...claude, login: claudePending });
		api.finishSubscriptionLogin.mockResolvedValue(signedIn);
		const tab = { opener: {}, location: { href: '' }, close: vi.fn() };
		const open = vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window);
		page();
		const tabs = within(await screen.findByRole('tablist', { name: 'Plans' })).getAllByRole('tab');
		expect(tabs.map((tab) => [tab.getAttribute('aria-selected'), tab.querySelector('svg title')?.textContent])).toEqual([
			['true', 'OpenAI'],
			['false', 'Claude'],
		]);
		expect(screen.getByRole('tab', { name: 'Claude' })).toBe(tabs[1]);
		fireEvent.click(tabs[1]);
		expect(screen.queryByLabelText('Command that signs Claude Code in')).toBeNull();
		expect(screen.getByText(/For your own use only/)).toBeTruthy();

		fireEvent.click(await screen.findByRole('button', { name: 'Sign in with Claude' }));
		expect(open).toHaveBeenCalledWith('', '_blank');
		await waitFor(() => expect(tab.location.href).toBe(claudePending.url));
		expect(api.beginSubscriptionLogin).toHaveBeenCalledWith('claude');

		const code = await screen.findByLabelText('Code from Claude');
		expect(screen.getByText('Signing in')).toBeTruthy();
		fireEvent.change(code, { target: { value: 'abc#state' } });
		fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
		await waitFor(() => expect(api.finishSubscriptionLogin).toHaveBeenCalledWith('claude', 'abc#state'));
		expect(await screen.findByText('1 model on your plan')).toBeTruthy();
		open.mockRestore();
	});

	it('signs another runtime in under its own name, not Claude’s', async () => {
		const devin = plan({ id: 'devin', name: 'Devin', kind: 'runtime', gateway: 'devin', signIn: 'devin auth login' });
		const devinPending = { url: 'https://app.devin.ai/auth/cli/continue?x=1', redirectUri: '', listening: false, startedAt: new Date().toISOString() };
		api.subscriptions.mockResolvedValue({ subscriptions: [devin] });
		api.beginSubscriptionLogin.mockResolvedValue({ ...devin, login: devinPending });
		const open = vi.spyOn(window, 'open').mockReturnValue(null);
		page();
		expect((await screen.findByRole('tab', { name: 'Devin' })).parentElement?.dataset.connected).toBe('false');
		fireEvent.click(await screen.findByRole('button', { name: 'Sign in with Devin' }));
		expect(await screen.findByLabelText('Code from Devin')).toBeTruthy();
		expect(screen.queryByText(/Claude/)).toBeNull();
		open.mockRestore();
	});

	it('asks for Antigravity’s OAuth client once, then shows it filled in and lets it be removed', async () => {
		const empty = { clientId: '', clientSecret: '' };
		const antigravity = plan({ id: 'antigravity', name: 'Antigravity', kind: 'runtime', gateway: 'antigravity', signIn: 'Sign in with Google', oauthClient: empty });
		const saved = { clientId: 'public.apps.googleusercontent.com', clientSecret: 'public-secret' };
		api.subscriptions.mockResolvedValue({ subscriptions: [antigravity] });
		api.setSubscriptionClient.mockResolvedValueOnce({ ...antigravity, oauthClient: saved }).mockResolvedValueOnce(antigravity);
		page();
		const id = (await screen.findByLabelText('Antigravity client id')) as HTMLInputElement;
		const secret = screen.getByLabelText('Antigravity client secret') as HTMLInputElement;
		expect([id.value, secret.value]).toEqual(['', '']);
		expect(screen.getByText('Required')).toBeTruthy();
		const save = screen.getByRole('button', { name: 'Save client' }) as HTMLButtonElement;
		fireEvent.change(id, { target: { value: saved.clientId } });
		expect(save.disabled).toBe(true);
		fireEvent.change(secret, { target: { value: saved.clientSecret } });
		fireEvent.click(save);
		await waitFor(() => expect(api.setSubscriptionClient).toHaveBeenCalledWith('antigravity', saved));
		expect(await screen.findByText('Saved', { selector: 'span' })).toBeTruthy();
		expect([id.value, secret.value]).toEqual([saved.clientId, saved.clientSecret]);
		fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
		await waitFor(() => expect(api.setSubscriptionClient).toHaveBeenLastCalledWith('antigravity', empty));
		await waitFor(() => expect(id.value).toBe(''));
	});

	it('shows Gemini and Antigravity as independent connections', async () => {
		const antigravity = plan({ id: 'antigravity', name: 'Antigravity', kind: 'runtime', gateway: 'antigravity', signIn: 'Sign in with Google' });
		const gemini = plan({
			id: 'gemini',
			name: 'Gemini API',
			kind: 'gateway',
			gateway: 'google',
			keyPage: 'https://aistudio.google.com/app/apikey',
			keySource: null,
			envVar: 'GEMINI_API_KEY',
			windows: null,
		});
		api.subscriptions.mockResolvedValue({ subscriptions: [antigravity, gemini] });
		page();
		expect(await screen.findByRole('button', { name: 'Sign in with Antigravity' })).toBeTruthy();
		fireEvent.click(screen.getByRole('tab', { name: 'Gemini API' }));
		expect(await screen.findByText('Connect Gemini API')).toBeTruthy();
		expect(screen.getByText(/alongside your Antigravity subscription/)).toBeTruthy();
		expect(screen.getByLabelText('Gemini API key')).toBeTruthy();
	});

	it('shows Fireworks Nexus as a standalone key gateway', async () => {
		const fireworks = plan({
			id: 'fireworks',
			name: 'Fireworks Nexus',
			kind: 'gateway',
			gateway: 'fireworks',
			keyPage: 'https://nexus.fireworks.ai/settings/api-keys',
			keySource: null,
			envVar: 'FIREWORKS_API_KEY',
			windows: null,
		});
		api.subscriptions.mockResolvedValue({ subscriptions: [fireworks] });
		page();
		expect(await screen.findByRole('tab', { name: 'Fireworks' })).toBeTruthy();
		expect(await screen.findByText('Connect Fireworks Nexus')).toBeTruthy();
		expect(screen.getByText(/no ACP agent or Nexus CLI/)).toBeTruthy();
		expect(screen.getByLabelText('Fireworks Nexus key')).toBeTruthy();
	});

	it('keeps a refused code’s message after the sign-in ends', async () => {
		const claudePending = { url: 'https://claude.com/cai/oauth/authorize?code=true', redirectUri: '', listening: false, startedAt: new Date().toISOString() };
		api.subscriptions.mockResolvedValue({ subscriptions: [{ ...claude, login: claudePending }] });
		api.finishSubscriptionLogin.mockRejectedValue(new Error('Login failed: Request failed with status code 400. Sign in again for a new code.'));
		const { client: queries } = page();
		fireEvent.change(await screen.findByLabelText('Code from Claude'), { target: { value: 'wrong' } });
		fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
		await waitFor(() => expect(api.finishSubscriptionLogin).toHaveBeenCalledWith('claude', 'wrong'));
		expect(await screen.findByText(/Sign in again for a new code/)).toBeTruthy();
		// The server ended that sign-in: the card goes back to its button and still says why.
		api.subscriptions.mockResolvedValue({ subscriptions: [claude] });
		await queries.invalidateQueries({ queryKey: ['subscriptions'] });
		expect(await screen.findByRole('button', { name: 'Sign in with Claude' })).toBeTruthy();
		expect(screen.getByText(/Sign in again for a new code/)).toBeTruthy();
	});

	it('shows a signed-in Claude plan’s account and models, and warns when it bills extra usage', async () => {
		const signedIn = {
			...claude,
			state: 'connected' as const,
			email: 'ada@example.com',
			plan: 'max',
			version: '2.5.0',
			extraUsageAt: new Date(Date.now() - 10 * 60_000).toISOString(),
			models: [{ ...planModel('claude-code/claude-opus-5', 'Claude Opus 5'), contextLength: 200_000 }],
		};
		api.subscriptions.mockResolvedValue({ subscriptions: [signedIn] });
		page();
		expect(await screen.findByText('1 model on your plan')).toBeTruthy();
		expect(screen.getByText('max', { selector: 'dd' })).toBeTruthy();
		expect(screen.getByText('2.5.0', { selector: 'dd' })).toBeTruthy();
		expect(screen.getByText(/calls now bill extra usage/)).toBeTruthy();
		expect(screen.getByRole('tab', { name: 'Claude' }).parentElement?.dataset.connected).toBe('true');
		expect(screen.queryByLabelText('Command that signs Claude Code out')).toBeNull();
		api.disconnectSubscription.mockResolvedValue(claude);
		fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
		expect(api.disconnectSubscription).not.toHaveBeenCalled();
		fireEvent.click(screen.getByRole('button', { name: 'Click again to sign out' }));
		await waitFor(() => expect(api.disconnectSubscription).toHaveBeenCalledWith('claude'));
	});

	it('opens ChatGPT in a new tab during the click, then finishes with the pasted address', async () => {
		api.subscriptions.mockResolvedValue({ subscriptions: [plan()] });
		const tab = { opener: {}, location: { href: '' }, close: vi.fn() };
		const open = vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window);
		api.beginSubscriptionLogin.mockResolvedValue(plan({ login: pending }));
		api.finishSubscriptionLogin.mockResolvedValue(connected);
		page();

		fireEvent.click(await screen.findByRole('button', { name: 'Sign in with ChatGPT' }));
		expect(open).toHaveBeenCalledWith('', '_blank');
		await waitFor(() => expect(tab.location.href).toBe(pending.url));
		expect(tab.opener).toBeNull();

		const address = await screen.findByLabelText('Address ChatGPT sent you back to');
		expect(screen.getByText('Signing in')).toBeTruthy();
		fireEvent.change(address, { target: { value: 'http://127.0.0.1:1455/auth/callback?code=c&state=s' } });
		fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
		await waitFor(() => expect(api.finishSubscriptionLogin).toHaveBeenCalledWith('chatgpt', 'http://127.0.0.1:1455/auth/callback?code=c&state=s'));
		expect(await screen.findByText('2 models on your plan')).toBeTruthy();
		expect(screen.getByText('GPT-6.1-Sol')).toBeTruthy();
		open.mockRestore();
	});

	it('imports a sign-in from another computer', async () => {
		api.subscriptions.mockResolvedValue({ subscriptions: [plan()] });
		api.importSubscriptionLogin.mockResolvedValue(connected);
		page();
		fireEvent.change(await screen.findByLabelText('Sign-in to import'), { target: { value: '{"openai":{}}' } });
		fireEvent.click(screen.getByRole('button', { name: 'Import sign-in' }));
		await waitFor(() => expect(api.importSubscriptionLogin).toHaveBeenCalledWith('chatgpt', '{"openai":{}}'));
		expect(await screen.findByText('2 models on your plan')).toBeTruthy();
	});

	it('shows a connected plan as a spec sheet and a ranked list of its models', async () => {
		api.subscriptions.mockResolvedValue({ subscriptions: [connected] });
		page();
		await waitFor(() => expect(screen.getByRole('tab', { name: 'ChatGPT' }).parentElement?.dataset.connected).toBe('true'));
		expect(screen.getByText('2 models on your plan')).toBeTruthy();
		expect(screen.getByText('ada@example.com', { selector: 'dd' })).toBeTruthy();
		expect(screen.getByText('in 52m')).toBeTruthy();
		expect(screen.getByText('1.5M tokens')).toBeTruthy();
		const rows = within(screen.getByRole('list', { name: 'ChatGPT models' })).getAllByRole('listitem');
		expect(rows.map((row) => row.textContent)).toEqual([expect.stringContaining('gpt-6.1-sol'), expect.stringContaining('gpt-6-luna')]);
		expect(rows[0].textContent).toContain('low – max');
		expect(rows[0].textContent).toContain('1.2M');
	});

	it('shows all models toggled off by default without Use for new tasks, toggles them concurrently, and rolls back errors', async () => {
		let serverState = connected;
		api.subscriptions.mockImplementation(async () => ({ subscriptions: [serverState] }));
		api.generalSettings.mockResolvedValue({ ...general, model: 'openai/gpt-6.1-sol' });
		api.models.mockResolvedValue({ models: [], default: 'openai/gpt-6.1-sol', enabled: [] });
		let resolveFirst!: (value: Subscription) => void;
		let resolveSecond!: (value: Subscription) => void;
		let rejectThird!: (error: Error) => void;
		api.setSubscriptionModelEnabled
			.mockImplementationOnce(() => new Promise<Subscription>((resolve) => { resolveFirst = resolve; }))
			.mockImplementationOnce(() => new Promise<Subscription>((resolve) => { resolveSecond = resolve; }))
			.mockImplementationOnce(() => new Promise<Subscription>((_resolve, reject) => { rejectThird = reject; }));
		renderWithQueries(<SubscriptionsPage />);

		expect(await screen.findByText('None in the picker', { selector: 'dd' })).toBeTruthy();
		const list = screen.getByRole('list', { name: 'ChatGPT models' });
		expect(within(list).queryByRole('button', { name: 'Use for new tasks' })).toBeNull();
		const rows = within(list).getAllByRole('listitem');
		expect(await within(rows[0]).findByText('Default')).toBeTruthy();
		const switch0 = within(rows[0]).getByRole('switch', { name: 'Show GPT-6.1-Sol in model pickers' });
		const switch1 = within(rows[1]).getByRole('switch', { name: 'Show GPT-6-Luna in model pickers' });
		expect(switch0.getAttribute('aria-checked')).toBe('false');
		expect(switch1.getAttribute('aria-checked')).toBe('false');

		// Concurrent clicks keep both optimistic updates without the first response overwriting the second.
		api.models.mockClear();
		fireEvent.click(switch0);
		fireEvent.click(switch1);
		await waitFor(() => {
			expect(switch0.getAttribute('aria-checked')).toBe('true');
			expect(switch1.getAttribute('aria-checked')).toBe('true');
			expect(screen.getByText('2 of 2 in the picker', { selector: 'dd' })).toBeTruthy();
		});
		expect(api.setSubscriptionModelEnabled).toHaveBeenNthCalledWith(1, 'chatgpt', 'openai/gpt-6.1-sol', true);
		expect(api.setSubscriptionModelEnabled).toHaveBeenNthCalledWith(2, 'chatgpt', 'openai/gpt-6-luna', true);

		serverState = {
			...connected,
			models: [planModel('openai/gpt-6.1-sol', 'GPT-6.1-Sol', 1_200_000, true), planModel('openai/gpt-6-luna', 'GPT-6-Luna', 300_000, true)],
		};
		resolveFirst({
			...connected,
			models: [planModel('openai/gpt-6.1-sol', 'GPT-6.1-Sol', 1_200_000, true), planModel('openai/gpt-6-luna', 'GPT-6-Luna', 300_000, false)],
		});
		await waitFor(() => expect(api.models).toHaveBeenCalled());
		expect(switch1.getAttribute('aria-checked')).toBe('true');

		resolveSecond(serverState);
		await waitFor(() => expect(switch1.getAttribute('aria-checked')).toBe('true'));

		// Error rolls back only the failed toggle.
		fireEvent.click(switch1);
		await waitFor(() => expect(switch1.getAttribute('aria-checked')).toBe('false'));
		rejectThird(new Error('Save failed'));
		expect(await screen.findByText('Save failed')).toBeTruthy();
		await waitFor(() => expect(switch1.getAttribute('aria-checked')).toBe('true'));
		expect(switch0.getAttribute('aria-checked')).toBe('true');
	});

	it('reconciles reverse-order toggle responses via fresh subscription refetch', async () => {
		let serverState = connected;
		api.subscriptions.mockImplementation(async () => ({ subscriptions: [serverState] }));
		api.generalSettings.mockResolvedValue({ ...general, model: 'openai/gpt-6.1-sol' });
		api.models.mockResolvedValue({ models: [], default: 'openai/gpt-6.1-sol', enabled: [] });
		let resolveA!: (value: Subscription) => void;
		let resolveB!: (value: Subscription) => void;
		api.setSubscriptionModelEnabled
			.mockImplementationOnce(() => new Promise<Subscription>((resolve) => { resolveA = resolve; }))
			.mockImplementationOnce(() => new Promise<Subscription>((resolve) => { resolveB = resolve; }));
		renderWithQueries(<SubscriptionsPage />);

		const list = await screen.findByRole('list', { name: 'ChatGPT models' });
		const switch0 = within(list).getByRole('switch', { name: 'Show GPT-6.1-Sol in model pickers' });
		const switch1 = within(list).getByRole('switch', { name: 'Show GPT-6-Luna in model pickers' });

		fireEvent.click(switch0);
		fireEvent.click(switch1);
		await waitFor(() => {
			expect(switch0.getAttribute('aria-checked')).toBe('true');
			expect(switch1.getAttribute('aria-checked')).toBe('true');
		});

		const bothOn = {
			...connected,
			models: [planModel('openai/gpt-6.1-sol', 'GPT-6.1-Sol', 1_200_000, true), planModel('openai/gpt-6-luna', 'GPT-6-Luna', 300_000, true)],
		};
		serverState = bothOn;
		// B completes first with both enabled, then A's older snapshot arrives last with B still false.
		resolveB(bothOn);
		await waitFor(() => expect(api.models).toHaveBeenCalled());
		const callsBeforeA = api.subscriptions.mock.calls.length;
		resolveA({
			...connected,
			models: [planModel('openai/gpt-6.1-sol', 'GPT-6.1-Sol', 1_200_000, true), planModel('openai/gpt-6-luna', 'GPT-6-Luna', 300_000, false)],
		});

		await waitFor(() => expect(api.subscriptions.mock.calls.length).toBeGreaterThan(callsBeforeA));
		expect(switch0.getAttribute('aria-checked')).toBe('true');
		expect(switch1.getAttribute('aria-checked')).toBe('true');
		expect(screen.getByText('2 of 2 in the picker', { selector: 'dd' })).toBeTruthy();
	});

	it('retains an earlier row toggle error when a later row toggle succeeds', async () => {
		let serverState = connected;
		api.subscriptions.mockImplementation(async () => ({ subscriptions: [serverState] }));
		api.generalSettings.mockResolvedValue({ ...general, model: 'openai/gpt-6.1-sol' });
		api.models.mockResolvedValue({ models: [], default: 'openai/gpt-6.1-sol', enabled: [] });
		let rejectA!: (error: Error) => void;
		let resolveB!: (value: Subscription) => void;
		api.setSubscriptionModelEnabled
			.mockImplementationOnce(() => new Promise<Subscription>((_resolve, reject) => { rejectA = reject; }))
			.mockImplementationOnce(() => new Promise<Subscription>((resolve) => { resolveB = resolve; }))
			.mockImplementationOnce(async (_id, _model, enabled) => ({
				...serverState,
				models: [planModel('openai/gpt-6.1-sol', 'GPT-6.1-Sol', 1_200_000, enabled), planModel('openai/gpt-6-luna', 'GPT-6-Luna', 300_000, true)],
			}));
		renderWithQueries(<SubscriptionsPage />);

		const list = await screen.findByRole('list', { name: 'ChatGPT models' });
		const switch0 = within(list).getByRole('switch', { name: 'Show GPT-6.1-Sol in model pickers' });
		const switch1 = within(list).getByRole('switch', { name: 'Show GPT-6-Luna in model pickers' });

		fireEvent.click(switch0);
		fireEvent.click(switch1);
		await waitFor(() => {
			expect(switch0.getAttribute('aria-checked')).toBe('true');
			expect(switch1.getAttribute('aria-checked')).toBe('true');
		});

		rejectA(new Error('Model A failed'));
		serverState = {
			...connected,
			models: [planModel('openai/gpt-6.1-sol', 'GPT-6.1-Sol', 1_200_000, false), planModel('openai/gpt-6-luna', 'GPT-6-Luna', 300_000, true)],
		};
		resolveB(serverState);

		expect(await screen.findByText('Model A failed')).toBeTruthy();
		await waitFor(() => {
			expect(switch0.getAttribute('aria-checked')).toBe('false');
			expect(switch1.getAttribute('aria-checked')).toBe('true');
		});

		// Retrying row A clears the retained error.
		serverState = {
			...connected,
			models: [planModel('openai/gpt-6.1-sol', 'GPT-6.1-Sol', 1_200_000, true), planModel('openai/gpt-6-luna', 'GPT-6-Luna', 300_000, true)],
		};
		fireEvent.click(switch0);
		await waitFor(() => expect(screen.queryByText('Model A failed')).toBeNull());
		expect(switch0.getAttribute('aria-checked')).toBe('true');
	});

	it('reconciles rapid overlapping clicks on the same switch to confirmed server state on failure', async () => {
		let serverState = connected;
		api.subscriptions.mockImplementation(async () => ({ subscriptions: [serverState] }));
		api.generalSettings.mockResolvedValue({ ...general, model: 'openai/gpt-6.1-sol' });
		api.models.mockResolvedValue({ models: [], default: 'openai/gpt-6.1-sol', enabled: [] });
		let reject1!: (error: Error) => void;
		let reject2!: (error: Error) => void;
		let resolve3!: (value: Subscription) => void;
		let reject4!: (error: Error) => void;
		api.setSubscriptionModelEnabled
			.mockImplementationOnce(() => new Promise<Subscription>((_resolve, reject) => { reject1 = reject; }))
			.mockImplementationOnce(() => new Promise<Subscription>((_resolve, reject) => { reject2 = reject; }))
			.mockImplementationOnce(() => new Promise<Subscription>((resolve) => { resolve3 = resolve; }))
			.mockImplementationOnce(() => new Promise<Subscription>((_resolve, reject) => { reject4 = reject; }));
		renderWithQueries(<SubscriptionsPage />);

		const switch0 = await screen.findByRole('switch', { name: 'Show GPT-6.1-Sol in model pickers' });
		expect(switch0.getAttribute('aria-checked')).toBe('false');

		// Case 1: off -> on -> off before either finishes, and both fail in order -> settles at false.
		fireEvent.click(switch0);
		await waitFor(() => expect(switch0.getAttribute('aria-checked')).toBe('true'));
		fireEvent.click(switch0);
		await waitFor(() => expect(switch0.getAttribute('aria-checked')).toBe('false'));
		expect(api.setSubscriptionModelEnabled).toHaveBeenCalledTimes(2);
		expect(api.setSubscriptionModelEnabled).toHaveBeenNthCalledWith(1, 'chatgpt', 'openai/gpt-6.1-sol', true);
		expect(api.setSubscriptionModelEnabled).toHaveBeenNthCalledWith(2, 'chatgpt', 'openai/gpt-6.1-sol', false);

		reject1(new Error('First failed'));
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(switch0.getAttribute('aria-checked')).toBe('false');
		reject2(new Error('Second failed'));
		await waitFor(() => expect(screen.getByText('Second failed')).toBeTruthy());
		expect(switch0.getAttribute('aria-checked')).toBe('false');

		// Case 2: off -> on -> off, first succeeds (true) and second fails -> settles at confirmed true.
		fireEvent.click(switch0);
		await waitFor(() => expect(switch0.getAttribute('aria-checked')).toBe('true'));
		fireEvent.click(switch0);
		await waitFor(() => expect(switch0.getAttribute('aria-checked')).toBe('false'));
		expect(api.setSubscriptionModelEnabled).toHaveBeenCalledTimes(4);
		expect(api.setSubscriptionModelEnabled).toHaveBeenNthCalledWith(3, 'chatgpt', 'openai/gpt-6.1-sol', true);
		expect(api.setSubscriptionModelEnabled).toHaveBeenNthCalledWith(4, 'chatgpt', 'openai/gpt-6.1-sol', false);

		serverState = {
			...connected,
			models: [planModel('openai/gpt-6.1-sol', 'GPT-6.1-Sol', 1_200_000, true), planModel('openai/gpt-6-luna', 'GPT-6-Luna', 300_000, false)],
		};
		resolve3(serverState);
		await waitFor(() => expect(api.models).toHaveBeenCalled());
		expect(switch0.getAttribute('aria-checked')).toBe('false');
		reject4(new Error('Toggle off failed'));
		await waitFor(() => expect(screen.getByText('Toggle off failed')).toBeTruthy());
		await waitFor(() => expect(switch0.getAttribute('aria-checked')).toBe('true'));
	});

	it('rolls back and refetches when three overlapping clicks on one row reject together', async () => {
		let delayRefetch = true;
		let releaseRefetch!: () => void;
		api.subscriptions
			.mockResolvedValueOnce({ subscriptions: [connected] })
			.mockImplementation(
				() =>
					new Promise((resolve) => {
						if (!delayRefetch) return resolve({ subscriptions: [connected] });
						releaseRefetch = () => resolve({ subscriptions: [connected] });
					}),
			);
		api.generalSettings.mockResolvedValue({ ...general, model: 'openai/gpt-6.1-sol' });
		api.models.mockResolvedValue({ models: [], default: 'openai/gpt-6.1-sol', enabled: [] });
		let reject1!: (error: Error) => void;
		let reject2!: (error: Error) => void;
		let reject3!: (error: Error) => void;
		api.setSubscriptionModelEnabled
			.mockImplementationOnce(() => new Promise<Subscription>((_resolve, reject) => { reject1 = reject; }))
			.mockImplementationOnce(() => new Promise<Subscription>((_resolve, reject) => { reject2 = reject; }))
			.mockImplementationOnce(() => new Promise<Subscription>((_resolve, reject) => { reject3 = reject; }));
		renderWithQueries(<SubscriptionsPage />);

		const switch0 = await screen.findByRole('switch', { name: 'Show GPT-6.1-Sol in model pickers' });
		expect(switch0.getAttribute('aria-checked')).toBe('false');

		// off -> on -> off -> on with all three requests still in flight.
		fireEvent.click(switch0);
		await waitFor(() => expect(switch0.getAttribute('aria-checked')).toBe('true'));
		fireEvent.click(switch0);
		await waitFor(() => expect(switch0.getAttribute('aria-checked')).toBe('false'));
		fireEvent.click(switch0);
		await waitFor(() => expect(switch0.getAttribute('aria-checked')).toBe('true'));

		const callsBefore = api.subscriptions.mock.calls.length;
		// Reject all three together in the same turn.
		reject1(new Error('Fail 1'));
		reject2(new Error('Fail 2'));
		reject3(new Error('Fail 3'));

		// Immediate rollback applies even before the reconciliation refetch resolves.
		await waitFor(() => {
			expect(screen.getByText('Fail 3')).toBeTruthy();
			expect(switch0.getAttribute('aria-checked')).toBe('false');
			expect(api.subscriptions.mock.calls.length).toBeGreaterThan(callsBefore);
		});
		delayRefetch = false;
		releaseRefetch();
		await waitFor(() => expect(switch0.getAttribute('aria-checked')).toBe('false'));
	});

	it('notes when the subscription is switched off globally', async () => {
		api.subscriptions.mockResolvedValue({ subscriptions: [{ ...connected, options: { enabled: false, countAtApiPrices: false } }] });
		page();
		expect(await screen.findByText('Switched off', { selector: 'dd' })).toBeTruthy();
		expect(screen.getByText('Turn on “Use ChatGPT models” below to show enabled models in the picker.')).toBeTruthy();
	});

	it('switches a connected plan’s options, and disconnects only on a second click', async () => {
		api.subscriptions.mockResolvedValue({ subscriptions: [connected] });
		api.setSubscriptionOptions.mockResolvedValue({ ...connected, options: { enabled: true, countAtApiPrices: true } });
		api.disconnectSubscription.mockResolvedValue(plan());
		page();
		fireEvent.click(await screen.findByRole('switch', { name: 'Count toward the spending caps' }));
		await waitFor(() => expect(api.setSubscriptionOptions).toHaveBeenCalledWith('chatgpt', { enabled: true, countAtApiPrices: true }));
		expect(await screen.findByText('API prices')).toBeTruthy();

		fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }));
		expect(api.disconnectSubscription).not.toHaveBeenCalled();
		fireEvent.click(screen.getByRole('button', { name: 'Click again to disconnect' }));
		expect(await screen.findByText('Not connected')).toBeTruthy();
	});

	it('shows a revoked sign-in with how to fix it', async () => {
		api.subscriptions.mockResolvedValue({ subscriptions: [plan({ state: 'expired', email: 'ada@example.com', problem: 'The ChatGPT sign-in expired or was revoked.' })] });
		page();
		expect(await screen.findByText('The ChatGPT sign-in expired or was revoked.')).toBeTruthy();
		expect(screen.getAllByText('Sign in again').length).toBeGreaterThan(0);
	});
});

const model = (patch: Partial<ModelInfo>): ModelInfo => ({
	id: 'openrouter/acme/x',
	name: 'X',
	vendor: 'Acme',
	description: '',
	createdAt: 0,
	contextLength: 1000,
	maxOutput: null,
	price: { input: 0, output: 0 },
	vision: false,
	reasoning: [],
	defaultReasoning: 'off',
	...patch,
});

const gpt = model({ id: 'openai/gpt-6.1-sol', name: 'GPT-6.1-Sol', vendor: 'OpenAI', subscription: 'ChatGPT', vision: true, reasoning: ['low', 'medium', 'high', 'xhigh', 'max'], defaultReasoning: 'medium' });
const routed = model({ id: 'openrouter/acme/fast', name: 'Fast', reasoning: ['off', 'low', 'high'], defaultReasoning: 'low' });

describe('Model picker', () => {
	beforeEach(() => { localStorage.clear(); api.modelEndpoints.mockResolvedValue({ endpoints: [] }); });
	it('lists plans first, connected or not, then gateways, and never calls a plan free', () => {
		expect(sourcesOf([routed, gpt], [{ name: 'ChatGPT', connected: true }])).toEqual([
			{ name: 'ChatGPT', plan: true, connected: true, count: 1 },
			{ name: 'OpenRouter', plan: false, connected: true, count: 1 },
		]);
		expect(sourcesOf([routed], [{ name: 'ChatGPT', connected: false }])[0]).toEqual({ name: 'ChatGPT', plan: true, connected: false, count: 0 });
		expect(visibleModels([routed, gpt], '', new Set(['free']), 'newest').map((item) => item.id)).toEqual([routed.id]);
	});

	function Picker({ start }: { start: ModelChoice }) {
		const [value, setValue] = useState(start);
		return <ModelPicker value={value} onChange={(change) => setValue((current) => ({ ...current, ...change }))} side="bottom" />;
	}

	function openPicker(start: ModelChoice, subscriptions: Subscription[] = [connected], models = [routed, gpt], pinned: string[] = [], enabled?: string[]) {
		api.subscriptions.mockResolvedValue({ subscriptions });
		renderWithQueries(<Picker start={start} />, [[['models'], { models, default: routed.id, pinned, ...(enabled !== undefined ? { enabled } : {}) }]]);
		fireEvent.click(screen.getByRole('button', { name: /^Model and reasoning/ }));
	}

	async function openFilters() {
		fireEvent.pointerDown(screen.getByRole('button', { name: /^Filters/ }), { button: 0, ctrlKey: false, pointerType: 'mouse' });
		return screen.findByRole('menu');
	}

	const rail = () => screen.getByRole('toolbar', { name: 'Model sources' });

	it('persists a provider and clears it without losing effort', async () => {
		api.modelEndpoints.mockResolvedValueOnce({ endpoints: [{ slug: 'groq', name: 'Groq', price: { input: 1, output: 2 }, contextLength: 128000, latency: null, throughput: null, uptime: 100 }] });
		openPicker({ model: routed.id, reasoning: 'high' }, [], [routed]);
		await userEvent.click(screen.getByRole('button', { name: 'Routing: Auto' }));
		await userEvent.click(await screen.findByRole('button', { name: /Groq/ }));
		expect(screen.getByRole('button', { name: 'Routing: Groq' })).toBeTruthy();
		expect(screen.queryByRole('group', { name: /^Routing for/ })).toBeNull();
		expect(screen.getByRole('slider', { name: 'Thinking' }).getAttribute('aria-valuetext')).toBe('High');
		await userEvent.click(screen.getByRole('button', { name: 'Routing: Groq' }));
		await userEvent.click(screen.getByRole('button', { name: 'Auto' }));
		expect(screen.getByRole('button', { name: 'Routing: Auto' })).toBeTruthy();
	});

	it('reports provider errors while sort remains available', async () => {
		api.modelEndpoints.mockRejectedValueOnce(new Error('Gateway unavailable'));
		openPicker({ model: routed.id, reasoning: null }, [], [routed]);
		await userEvent.click(screen.getByRole('button', { name: 'Routing: Auto' }));
		expect(await screen.findByText('Could not load providers: Gateway unavailable')).toBeTruthy();
		await userEvent.click(screen.getByRole('button', { name: /Throughput/ }));
		expect(screen.getByRole('button', { name: 'Routing: Throughput' })).toBeTruthy();
	});

	it('keeps default routing available when the gateway lists no providers', async () => {
		openPicker({ model: routed.id, reasoning: null }, [], [routed]);
		await userEvent.click(screen.getByRole('button', { name: 'Routing: Auto' }));
		expect(await screen.findByText('OpenRouter lists no providers for this model.')).toBeTruthy();
		expect(screen.getByRole('button', { name: 'Auto' })).toBeTruthy();
	});

	it('decodes stored routing, carries sorts to gateways, drops providers on model changes and never routes a plan', async () => {
		const other = { ...routed, id: 'vercel/acme/other', name: 'Other' };
		openPicker({ model: `${routed.id}#via=removed`, reasoning: 'high' }, [], [routed, other, gpt]);
		expect(screen.getByRole('option', { name: /Fast/ }).getAttribute('aria-selected')).toBe('true');
		await userEvent.click(screen.getByRole('option', { name: /Other/ }));
		await userEvent.click(screen.getByRole('button', { name: 'Routing: Auto' }));
		await userEvent.click(screen.getByRole('button', { name: /Price/ }));
		await userEvent.click(screen.getByRole('option', { name: /Fast/ }));
		expect(screen.getByRole('button', { name: 'Routing: Price' })).toBeTruthy();
		await userEvent.click(screen.getByRole('option', { name: /GPT-6.1-Sol/ }));
		expect(within(screen.getByRole('button', { name: /^Model and reasoning/ })).queryByTitle('Sorted by price')).toBeNull();
		expect(screen.queryByRole('button', { name: /^Routing:/ })).toBeNull();
	});
	it('shows each source as a section, the plan first, and marks the chosen plan model', async () => {
		openPicker({ model: gpt.id, reasoning: null });
		const list = await screen.findByRole('listbox', { name: 'Models' });
		expect(within(list).getAllByRole('group').map((group) => group.getAttribute('aria-label'))).toEqual(['ChatGPT plan', 'OpenRouter']);
		// The dot on a plan model's mark says it is on a plan, so neither its row nor the trigger spells it out.
		expect(within(within(list).getByRole('group', { name: 'ChatGPT plan' })).getByRole('option').textContent).not.toContain('PLAN');
		expect(screen.getByRole('button', { name: /^Model and reasoning/ }).textContent).not.toContain('PLAN');
	});

	it('combines the rail’s source with capability filters from one menu, and cycles the sort', async () => {
		openPicker({ model: routed.id, reasoning: null });
		const list = await screen.findByRole('listbox', { name: 'Models' });
		let menu = await openFilters();
		fireEvent.click(within(menu).getByRole('menuitemcheckbox', { name: /^Reasoning/ }));
		fireEvent.click(within(menu).getByRole('menuitemcheckbox', { name: /^Vision/ }));
		// Each filter says whether it is on.
		expect(within(menu).getByRole('menuitemcheckbox', { name: /^Vision/ }).getAttribute('aria-checked')).toBe('true');
		expect(within(menu).getByRole('menuitemcheckbox', { name: /^Free/ }).getAttribute('aria-checked')).toBe('false');
		await userEvent.keyboard('{Escape}');
		await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
		expect(within(list).getAllByRole('option').map((option) => option.textContent)).toEqual([expect.stringContaining('GPT-6.1-Sol')]);
		expect(screen.getByRole('button', { name: 'Filters: Reasoning, Vision' })).toBeTruthy();
		menu = await openFilters();
		fireEvent.click(within(menu).getByRole('menuitemcheckbox', { name: /^Vision/ }));
		expect(within(menu).getByRole('menuitemcheckbox', { name: /^Vision/ }).getAttribute('aria-checked')).toBe('false');
		await userEvent.keyboard('{Escape}');
		await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
		fireEvent.click(within(rail()).getByRole('button', { name: 'OpenRouter' }));
		expect(within(rail()).getByRole('button', { name: 'OpenRouter' }).getAttribute('aria-pressed')).toBe('true');
		expect(within(list).getAllByRole('option').map((option) => option.textContent)).toEqual([expect.stringContaining('Fast')]);
		menu = await openFilters();
		fireEvent.click(within(menu).getByRole('menuitem', { name: /^Clear filters/ }));
		await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
		expect(screen.getByRole('button', { name: 'Filters' })).toBeTruthy();
		const filter = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
		filter('Sort: Newest');
		filter('Sort: Cheapest');
		filter('Sort: Context');
		expect(screen.getByRole('button', { name: 'Sort: Newest' })).toBeTruthy();
	});

	it('moves through the rail with the arrows that match its layout, a column or a row', async () => {
		openPicker({ model: routed.id, reasoning: null });
		await screen.findByRole('listbox', { name: 'Models' });
		expect(rail().getAttribute('aria-orientation')).toBe('vertical');
		within(rail()).getByRole('button', { name: 'All models' }).focus();
		await userEvent.keyboard('{ArrowDown}');
		expect(document.activeElement).toBe(within(rail()).getByRole('button', { name: 'Pinned' }));
		cleanup();

		// A narrow picker's container query draws the rail as a row.
		const computed = window.getComputedStyle.bind(window);
		const style = vi.spyOn(window, 'getComputedStyle').mockImplementation((element, pseudo) => {
			const real = computed(element, pseudo);
			if (!element.classList.contains('model-rail')) return real;
			return new Proxy(real, { get: (target, key) => (key === 'flexDirection' ? 'row' : Reflect.get(target, key, target)) });
		});
		try {
			openPicker({ model: routed.id, reasoning: null });
			await screen.findByRole('listbox', { name: 'Models' });
			expect(rail().getAttribute('aria-orientation')).toBe('horizontal');
			within(rail()).getByRole('button', { name: 'All models' }).focus();
			await userEvent.keyboard('{ArrowRight}');
			expect(document.activeElement).toBe(within(rail()).getByRole('button', { name: 'Pinned' }));
		} finally {
			style.mockRestore();
		}
	});

	it('lists each source in the rail by logo, plans first, with a plan not signed in last and dimmed', async () => {
		const claudePlan = plan({ id: 'claude', name: 'Claude', gateway: 'claude-code' });
		openPicker({ model: routed.id, reasoning: null }, [connected, claudePlan]);
		await screen.findByRole('listbox', { name: 'Models' });
		await waitFor(() => expect(within(rail()).getAllByRole('button').map((button) => button.getAttribute('aria-label'))).toEqual(['All models', 'Pinned', 'ChatGPT plan', 'OpenRouter', 'Claude plan, not connected']));
		expect(within(rail()).getByRole('button', { name: 'ChatGPT plan' }).querySelector('svg title')?.textContent).toBe('OpenAI');
		expect(within(rail()).getByRole('button', { name: 'Claude plan, not connected' }).hasAttribute('data-muted')).toBe(true);
		expect(within(rail()).getByRole('button', { name: 'All models' }).getAttribute('aria-pressed')).toBe('true');
	});

	it('names the source of models that share a name wherever both can appear', async () => {
		const direct = model({ id: 'openrouter/google/gemini-helium', name: 'Gemini Helium', vendor: 'Google', price: { input: 1.5, output: 7.5 } });
		const onPlan = model({ id: 'antigravity/gemini-helium', name: 'Gemini Helium', vendor: 'Google', subscription: 'Antigravity' });
		localStorage.setItem('anton.recentModels', JSON.stringify([direct.id, onPlan.id]));
		openPicker({ model: gpt.id, reasoning: null }, [connected], [gpt, direct, onPlan]);
		const list = await screen.findByRole('listbox', { name: 'Models' });
		const recent = within(within(list).getByRole('group', { name: 'Recent' })).getAllByRole('option').map((option) => option.textContent);
		expect(recent).toEqual([expect.stringContaining('Gemini HeliumOpenRouter'), expect.stringContaining('Gemini HeliumAntigravity')]);
		expect(recent[1]).toContain('Included');
		// Inside its own source's section a row needs no caption.
		expect(within(within(list).getByRole('group', { name: 'ChatGPT plan' })).getByRole('option').textContent).not.toContain('ChatGPT');
	});

	it('marks each row with its vendor’s logo, and with initials when there is none', async () => {
		expect(vendorSlug({ id: 'openrouter/~anthropic/claude-latest' })).toBe('anthropic');
		expect(vendorSlug({ id: 'openai/gpt-6.1-sol' })).toBe('openai');
		expect(vendorSlug({ id: 'claude-code/claude-opus-5' })).toBe('claude-code');
		expect(logoFor({ id: 'openrouter/mistralai/large' })).toContain('<title>Mistral</title>');
		expect(logoFor({ id: 'openrouter/acme/fast' })).toBeUndefined();
		expect(logoFor({ id: 'antigravity/' })).toContain('#3186FF');
		expect(logoFor({ id: 'antigravity/' })).toContain('#FC413D');
		expect(logoFor({ id: 'devin/' })).toContain('#3969CA');
		expect(logoFor({ id: 'devin/' })).toContain('#21C19A');
		expect(logoFor({ id: 'devin/' })).toContain('#0294DE');
		expect(logoFor({ id: 'claude-code/' })).toContain('<title>Claude</title>');
		expect(logoFor({ id: 'claude-code/' })).toContain('#D97757');
		expect(logoFor({ id: 'openrouter/anthropic/claude-sonnet' })).toContain('<title>Anthropic</title>');
		expect(logoFor({ id: 'openrouter/anthropic/claude-sonnet' })).toContain('#D97757');
		expect(logoFor({ id: 'openrouter/' })).toContain('var(--logo-openrouter');
		expect(logoFor({ id: 'openrouter/ai21/jamba' })).toContain('#E91E63');
		expect(logoFor({ id: 'openrouter/ibm-granite/granite' })).toContain('var(--logo-ibm');
		expect(hostLogo('groq')).toContain('#F55036');
		expect(hostLogo('baseten')).toContain('var(--logo-baseten');
		expect(hostLogo('nebius')).toContain('var(--logo-nebius');
		expect(hostLogo('atlas-cloud')).toContain('var(--logo-atlascloud');

		const plainSvg = '<svg><path d="M0 0h1v1z" fill="#D97757"/></svg>';
		expect(scopeSvgIds(plainSvg, 'r1')).toBe(plainSvg);
		const antiFirst = scopeSvgIds(logoFor({ id: 'antigravity/' })!, 'r:1');
		const antiSecond = scopeSvgIds(logoFor({ id: 'antigravity/' })!, 'r:2');
		expect(antiFirst).toContain('id="lobe-icons-antigravity-0-_R_0_-r1"');
		expect(antiFirst).toContain('url(#lobe-icons-antigravity-1-_R_0_-r1)');
		expect(antiSecond).toContain('id="lobe-icons-antigravity-0-_R_0_-r2"');
		expect(antiFirst).not.toBe(antiSecond);

		openPicker({ model: gpt.id, reasoning: null });
		const list = await screen.findByRole('listbox', { name: 'Models' });
		const [plan, gateway] = within(list).getAllByRole('option');
		expect(plan.querySelector('svg title')?.textContent).toBe('OpenAI');
		expect(gateway.firstElementChild?.querySelector('svg')).toBeNull();
		expect(gateway.textContent).toContain('Ac');
	});

	it('shows what a million tokens cost in and out, Free for free models, and that plan models are included', async () => {
		const priced = model({ id: 'openrouter/anthropic/haiku', name: 'Haiku', vendor: 'Anthropic', price: { input: 0.1, output: 0.5 } });
		openPicker({ model: gpt.id, reasoning: null }, [connected], [gpt, priced, routed]);
		const list = await screen.findByRole('listbox', { name: 'Models' });
		const [plan, ...gateway] = within(list).getAllByRole('option');
		// The plan's section says it once, so its rows do not.
		expect(plan.textContent).toMatch(/1K$/);
		expect(within(list).getByText('Included in plan')).toBeTruthy();
		expect(gateway[0].textContent).toContain('$0.10 / $0.50');
		expect(gateway[0].title).toContain('$0.10 in · $0.50 out per 1M tokens');
		expect(within(list).getByText('Input / Output per 1M')).toBeTruthy();
		expect(gateway[1].textContent).toContain('Free');
		// Among other sources a plan row says it is included.
		fireEvent.change(screen.getByLabelText('Search models'), { target: { value: 'GPT' } });
		expect(within(list).getByRole('option').textContent).toContain('Included');
	});

	it('pins a model to the rail’s Pinned list without picking it, and unpins it', async () => {
		api.setPinnedModels.mockImplementation(async (pinned: string[]) => ({ pinned }));
		openPicker({ model: gpt.id, reasoning: null });
		const list = await screen.findByRole('listbox', { name: 'Models' });
		const groups = () => within(list).getAllByRole('group').map((group) => group.getAttribute('aria-label'));
		expect(groups()).toEqual(['ChatGPT plan', 'OpenRouter']);

		fireEvent.click(within(list).getByRole('button', { name: 'Pin Fast' }));
		await waitFor(() => expect(api.setPinnedModels).toHaveBeenCalledWith([routed.id]));
		expect(groups()).toEqual(['ChatGPT plan', 'OpenRouter']);
		expect(within(list).getByRole('button', { name: 'Unpin Fast' }).getAttribute('aria-pressed')).toBe('true');
		// Pinning is not picking: the task keeps its model, and the panel stays open.
		expect(screen.getByRole('button', { name: /^Model and reasoning/ }).textContent).toContain('GPT-6.1-Sol');

		fireEvent.click(within(rail()).getByRole('button', { name: 'Pinned' }));
		expect(groups()).toEqual(['Pinned']);
		await userEvent.click(within(list).getByRole('option', { name: /Fast/ }));
		expect(within(list).getByRole('option', { selected: true }).textContent).toContain('Fast');
		// Unpinning by keyboard removes the focused row; focus stays in the picker, on its search.
		within(list).getByRole('button', { name: 'Unpin Fast' }).focus();
		await userEvent.keyboard('{Enter}');
		await waitFor(() => expect(api.setPinnedModels).toHaveBeenLastCalledWith([]));
		expect(await within(list).findByText('Nothing pinned yet. Pin a model from any list to keep it here.')).toBeTruthy();
		expect(document.activeElement).toBe(screen.getByLabelText('Search models'));
	});

	it('keeps pins in the order they were pinned, and searches within them', async () => {
		const two = model({ id: 'openrouter/acme/fast-two', name: 'Fast Two', createdAt: 5 });
		openPicker({ model: gpt.id, reasoning: null }, [connected], [gpt, routed, two], [routed.id, gpt.id, two.id]);
		await screen.findByRole('listbox', { name: 'Models' });
		fireEvent.click(within(rail()).getByRole('button', { name: 'Pinned' }));
		const list = screen.getByRole('listbox', { name: 'Models' });
		expect(within(list).getAllByRole('option').map((option) => option.textContent)).toEqual([
			expect.stringContaining('Fast'),
			expect.stringContaining('GPT-6.1-Sol'),
			expect.stringContaining('Fast Two'),
		]);
		fireEvent.change(screen.getByLabelText('Search models'), { target: { value: 'fast' } });
		expect(within(list).getAllByRole('group').map((group) => group.getAttribute('aria-label'))).toEqual(['Matches']);
		expect(within(list).getAllByRole('option')).toHaveLength(2);
	});

	it('starts on the current model, then lets arrows take over from the pointer', async () => {
		openPicker({ model: routed.id, reasoning: 'high' });
		const search = await screen.findByRole('combobox', { name: 'Search models' });
		const list = screen.getByRole('listbox', { name: 'Models' });
		const selected = within(list).getByRole('option', { selected: true });
		expect(search.getAttribute('aria-activedescendant')).toBe(selected.id);
		fireEvent.change(search, { target: { value: 'GPT' } });
		fireEvent.change(search, { target: { value: '' } });
		expect(search.getAttribute('aria-activedescendant')).toBe(within(list).getByRole('option', { selected: true }).id);
		fireEvent.mouseMove(within(list).getByRole('option', { name: /GPT/ }));
		expect(list.hasAttribute('data-pointer')).toBe(true);
		fireEvent.keyDown(search, { key: 'ArrowDown' });
		expect(list.hasAttribute('data-pointer')).toBe(false);
		expect(search.getAttribute('aria-activedescendant')).toBe(selected.id);
		fireEvent.keyDown(search, { key: 'Enter' });
		expect(screen.getByRole('button', { name: /^Model and reasoning/ }).textContent).toContain('High');
	});

	it('reveals every match in a large catalog instead of stopping after one page', async () => {
		const catalog = Array.from({ length: 121 }, (_, index) => model({ id: `openrouter/acme/${index}`, name: `Choice ${index}` }));
		openPicker({ model: catalog[0].id, reasoning: null }, [], catalog);
		fireEvent.change(await screen.findByLabelText('Search models'), { target: { value: 'Choice' } });
		const list = screen.getByRole('listbox', { name: 'Models' });
		fireEvent.click(within(list).getByRole('button', { name: /Show more · 60 of 121/ }));
		fireEvent.scroll(list);
		expect(within(list).getByText('Choice 120')).toBeTruthy();
		expect(within(list).queryByText(/Show more/)).toBeNull();
	});

	it('sorts paid models after free matches and clears a conflicting search and filter', async () => {
		const paid = model({ id: 'openrouter/acme/paid', name: 'Paid', price: { input: 0.034, output: 0.46 } });
		openPicker({ model: paid.id, reasoning: null }, [], [paid, routed], [paid.id]);
		const search = await screen.findByLabelText('Search models');
		fireEvent.click(screen.getByRole('button', { name: 'Sort: Newest' }));
		const options = screen.getAllByRole('option');
		expect(options[0].textContent).toContain('Free');
		expect(options[1].textContent).toContain('$0.034 / $0.46');
		const menu = await openFilters();
		fireEvent.click(within(menu).getByRole('menuitemcheckbox', { name: /^Free/ }));
		await userEvent.keyboard('{Escape}');
		await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
		fireEvent.change(search, { target: { value: 'Paid' } });
		fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
		expect(document.activeElement).toBe(search);
		expect(screen.getAllByRole('option')).toHaveLength(2);
	});

	it('reports a failed pin and restores the previous strip', async () => {
		api.setPinnedModels.mockRejectedValueOnce(new Error('offline'));
		openPicker({ model: routed.id, reasoning: null });
		fireEvent.click(await screen.findByRole('button', { name: 'Pin Fast' }));
		expect((await screen.findByRole('alert')).textContent).toContain('Couldn’t save pinned models');
		expect(screen.getByRole('button', { name: 'Pin Fast' }).getAttribute('aria-pressed')).toBe('false');
	});

	it('keeps the active match tied to the search input and clears the query without picking', async () => {
		openPicker({ model: gpt.id, reasoning: null });
		const search = await screen.findByRole('combobox', { name: 'Search models' });
		await userEvent.type(search, 'fast');
		const match = await screen.findByRole('option', { name: /Fast/ });
		expect(search.getAttribute('aria-activedescendant')).toBe(match.id);
		expect(within(match).queryByRole('button')).toBeNull();
		await userEvent.click(screen.getByRole('button', { name: 'Clear search' }));
		expect(document.activeElement).toBe(search);
		expect(screen.getByRole('option', { selected: true }).textContent).toContain(gpt.name);
		await userEvent.keyboard('{ArrowDown}{Enter}');
		expect(screen.getByRole('button', { name: /^Model and reasoning/ }).textContent).toContain('Fast');
	});

	it('tells you how to connect a plan that is not signed in', async () => {
		openPicker({ model: routed.id, reasoning: null }, [plan()], [routed]);
		expect(await screen.findByText('ChatGPT is not connected. Sign in under Settings › Subscriptions.')).toBeTruthy();
	});

	it('filters by any number of makers next to the count, and clears them', async () => {
		const claude = model({ id: 'openrouter/anthropic/claude-x', name: 'Claude X', vendor: 'Anthropic' });
		openPicker({ model: routed.id, reasoning: null }, [connected], [routed, gpt, claude]);
		const list = await screen.findByRole('listbox', { name: 'Models' });
		let menu = await openFilters();
		const makers = ['Acme', 'Anthropic', 'OpenAI'];
		expect(within(menu).getAllByRole('menuitemcheckbox').map((item) => item.textContent).filter((text) => makers.some((maker) => text?.endsWith(`${maker}1`)))).toEqual([
			expect.stringMatching(/Acme1$/),
			expect.stringMatching(/Anthropic1$/),
			expect.stringMatching(/OpenAI1$/),
		]);
		fireEvent.click(within(menu).getByRole('menuitemcheckbox', { name: /Anthropic/ }));
		fireEvent.click(within(menu).getByRole('menuitemcheckbox', { name: /OpenAI/ }));
		expect(within(menu).getByRole('menuitemcheckbox', { name: /Anthropic/ }).getAttribute('aria-checked')).toBe('true');
		expect(within(menu).getByRole('menuitemcheckbox', { name: /Acme/ }).getAttribute('aria-checked')).toBe('false');
		expect(screen.getByRole('menu')).toBeTruthy();
		await userEvent.keyboard('{Escape}');
		await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
		expect(within(list).getAllByRole('option').map((option) => option.textContent)).toEqual([expect.stringContaining('GPT-6.1-Sol'), expect.stringContaining('Claude X')]);
		expect(screen.getByText('2/3')).toBeTruthy();
		expect(screen.getByRole('button', { name: 'Filters: Anthropic, OpenAI' })).toBeTruthy();

		// Clear is reachable by keyboard: it is the menu's last item, and choosing it closes the menu onto its trigger.
		menu = await openFilters();
		await userEvent.keyboard('{End}');
		expect(document.activeElement?.textContent).toMatch(/^Clear filters/);
		await userEvent.keyboard('{Enter}');
		await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
		expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Filters' }));
		expect(within(list).getAllByRole('option')).toHaveLength(3);
		expect(screen.getByText('3')).toBeTruthy();
	});

	it('scopes repeated Antigravity SVG ids across picker rows and prefers direct vendor marks among the makers', async () => {
		const antiOne = model({ id: 'antigravity/gemini-4-neon', name: 'Gemini 4 Neon', vendor: 'Google', subscription: 'Antigravity' });
		const antiTwo = model({ id: 'antigravity/gemini-4-argon', name: 'Gemini 4 Argon', vendor: 'Google', subscription: 'Antigravity' });
		const googleDirect = model({ id: 'openrouter/google/gemini-3-pro', name: 'Gemini 3 Pro', vendor: 'Google' });
		const antiPlan = plan({ id: 'antigravity', name: 'Antigravity', kind: 'runtime', gateway: 'antigravity', state: 'connected' });
		openPicker({ model: antiOne.id, reasoning: null }, [antiPlan], [antiOne, antiTwo, googleDirect, routed]);
		const list = await screen.findByRole('listbox', { name: 'Models' });
		const svgIds = [...document.querySelectorAll('.model-picker svg [id]')].map((el) => el.getAttribute('id'));
		expect(svgIds.length).toBeGreaterThan(2);
		expect(new Set(svgIds).size).toBe(svgIds.length);
		expect(list.querySelectorAll('svg [id]').length).toBeGreaterThan(2);

		const menu = await openFilters();
		const googleFilterItem = within(menu).getByRole('menuitemcheckbox', { name: /Google/ });
		expect(googleFilterItem.querySelector('svg title')?.textContent).toBe('Google');
	});

	it('collapses and restores the original effort slider without changing the level', async () => {
		openPicker({ model: routed.id, reasoning: 'high' });
		const options = await screen.findByRole('button', { name: 'Options' });
		expect(options.getAttribute('aria-expanded')).toBe('true');
		await userEvent.click(options);
		expect(screen.queryByRole('slider')).toBeNull();
		expect(options.textContent).toContain('High');
		await userEvent.click(options);
		expect(screen.getByRole('slider', { name: 'Thinking' }).getAttribute('aria-valuetext')).toBe('High');
	});

	it('maps slider steps to the selected model’s effort levels and starts at its default', async () => {
		openPicker({ model: gpt.id, reasoning: null });
		const effort = await screen.findByRole('slider', { name: 'Thinking' });
		const ticks = () => [...effort.parentElement!.querySelectorAll<HTMLElement>('.model-effort-tick')].map((tick) => tick.style.left);
		expect(effort.getAttribute('max')).toBe('4');
		expect(ticks()).toEqual(['0%', '25%', '50%', '75%', '100%']);
		expect(effort.getAttribute('aria-valuetext')).toBe('Medium');
		effort.focus();
		expect(fireEvent.keyDown(effort, { key: 'ArrowUp' })).toBe(true);
		expect(fireEvent.keyDown(effort, { key: 'ArrowDown' })).toBe(true);
		fireEvent.change(effort, { target: { value: '4' } });
		expect(effort.getAttribute('aria-valuetext')).toBe('Max');

		await userEvent.click(screen.getByRole('option', { name: /Fast/ }));
		expect(effort.getAttribute('max')).toBe('2');
		expect(ticks()).toEqual(['0%', '50%', '100%']);
		expect(effort.getAttribute('aria-valuetext')).toBe('Low');
		fireEvent.change(effort, { target: { value: '0' } });
		expect(effort.getAttribute('aria-valuetext')).toBe('Off');
		fireEvent.change(effort, { target: { value: '2' } });
		expect(effort.getAttribute('aria-valuetext')).toBe('High');
	});

	it('locks a single effort and hides thinking when the model has no levels', async () => {
		const fixed = model({ id: 'openai/fixed', name: 'Fixed model', reasoning: ['high'], defaultReasoning: 'high', subscription: 'ChatGPT' });
		const none = model({ id: 'openai/plain', name: 'Plain model', reasoning: [], subscription: 'ChatGPT' });
		openPicker({ model: fixed.id, reasoning: 'max' }, [connected], [gpt, fixed, none]);
		const effort = await screen.findByRole<HTMLInputElement>('slider', { name: 'Thinking' });
		expect(effort.disabled).toBe(true);
		expect(effort.max).toBe('0');
		expect(effort.parentElement!.querySelector('.model-effort-tick')).toBeNull();
		expect(effort.getAttribute('aria-valuetext')).toBe('High');

		await userEvent.click(screen.getByRole('option', { name: /Plain model/ }));
		expect(screen.queryByRole('slider', { name: 'Thinking' })).toBeNull();
		expect(screen.queryByText('Thinking')).toBeNull();

		await userEvent.click(screen.getByRole('option', { name: /GPT-6.1-Sol/ }));
		const adjustable = screen.getByRole<HTMLInputElement>('slider', { name: 'Thinking' });
		expect(adjustable.disabled).toBe(false);
		expect(adjustable.getAttribute('aria-valuetext')).toBe('Medium');
	});

	it('shows a plan model once, with its larger context and fast mode as controls beside its effort', async () => {
		const variant = (suffix: string, contextLength: number, context: string | null, fast: boolean, description: string) =>
			model({ ...gpt, id: `${gpt.id}${suffix}`, name: `GPT-6.1-Sol${suffix}`, contextLength, description, variant: { of: gpt.id, context, fast } });
		const family = [
			{ ...gpt, contextLength: 272_000 },
			variant('[1m]', 1_000_000, '1m', false, 'Up to 1M of context.'),
			variant('[fast]', 272_000, null, true, 'Fast mode answers sooner.'),
			variant('[1m][fast]', 1_000_000, '1m', true, 'Up to 1M of context. Fast mode answers sooner.'),
		];
		openPicker({ model: gpt.id, reasoning: 'high' }, [connected], [routed, ...family]);
		const list = await screen.findByRole('listbox', { name: 'Models' });
		expect(within(within(list).getByRole('group', { name: 'ChatGPT plan' })).getAllByRole('option')).toHaveLength(1);

		const context = screen.getByRole('radiogroup', { name: 'Context window' });
		expect(within(context).getAllByRole('radio').map((radio) => radio.textContent)).toEqual(['272K', '1M']);
		fireEvent.click(within(context).getByRole('radio', { name: /1M/ }));
		const trigger = screen.getByRole('button', { name: /^Model and reasoning/ });
		expect(trigger.textContent).toContain('1M');
		expect(within(list).getByRole('option', { selected: true }).textContent).toContain('1M');
		expect(within(list).getByRole('option', { selected: true }).title).toContain('1M context');
		// What the variant costs is not spelled out under the controls.
		expect(screen.queryByText('Up to 1M of context.')).toBeNull();

		fireEvent.click(screen.getByRole('switch', { name: 'Fast mode' }));
		expect(screen.getByRole('switch', { name: 'Fast mode' }).getAttribute('aria-checked')).toBe('true');
		// The variant is the same model: it stays the one row marked chosen, at the effort you set.
		expect(within(list).getByRole('option', { selected: true }).textContent).toContain('GPT-6.1-Sol');
		expect(screen.getByRole('slider', { name: 'Thinking' }).getAttribute('aria-valuetext')).toBe('High');

		within(context).getByRole('radio', { checked: true }).focus();
		await userEvent.keyboard('{ArrowLeft}');
		expect(within(context).getByRole('radio', { checked: true }).textContent).toBe('272K');
		expect(screen.getByRole('switch', { name: 'Fast mode' }).getAttribute('aria-checked')).toBe('true');

		// A model without them has neither control.
		fireEvent.click(within(list).getByRole('option', { name: /Fast/ }));
		expect(screen.queryByRole('radiogroup', { name: 'Context window' })).toBeNull();
		expect(screen.queryByRole('switch', { name: 'Fast mode' })).toBeNull();
	});

	it('shows only enabled models in the picker, hides disabled pinned and recent ones, and keeps selected trigger metadata', async () => {
		localStorage.setItem('anton.recentModels', JSON.stringify([routed.id]));
		openPicker({ model: gpt.id, reasoning: 'high' }, [connected], [routed, gpt], [routed.id], []);
		const trigger = screen.getByRole('button', { name: /^Model and reasoning: GPT-6.1-Sol/ });
		expect(trigger.textContent).toContain('GPT-6.1-Sol');
		expect(trigger.textContent).toContain('High');
		const list = await screen.findByRole('listbox', { name: 'Models' });
		expect(within(list).queryAllByRole('option')).toHaveLength(0);
		// The recent model is turned off, so the rail has no Recent view to offer.
		expect(within(rail()).queryByRole('button', { name: 'Recent' })).toBeNull();
		expect(within(list).getByText('No models enabled. Turn models on under Settings › Subscriptions.')).toBeTruthy();
	});

	it('includes variants of an enabled base model and filters out disabled sources', async () => {
		const variant = (suffix: string, contextLength: number, context: string | null, fast: boolean) =>
			model({ ...gpt, id: `${gpt.id}${suffix}`, name: `GPT-6.1-Sol${suffix}`, contextLength, variant: { of: gpt.id, context, fast } });
		const family = [{ ...gpt, contextLength: 272_000 }, variant('[1m]', 1_000_000, '1m', false)];
		openPicker({ model: gpt.id, reasoning: 'high' }, [connected], [routed, ...family], [], [gpt.id]);
		const list = await screen.findByRole('listbox', { name: 'Models' });
		expect(within(list).getAllByRole('option').map((option) => option.textContent)).toEqual([expect.stringContaining('GPT-6.1-Sol')]);
		expect(screen.getByRole('radiogroup', { name: 'Context window' })).toBeTruthy();
		expect(within(list).queryByText('Fast')).toBeNull();
	});

	it('drops stale vendor and gateway source filters when their last enabled model is turned off', async () => {
		const alpha = model({ id: 'openrouter/alpha/m1', name: 'Nebula', vendor: 'Alpha' });
		const beta = model({ id: 'openrouter/beta/m2', name: 'Quasar', vendor: 'Beta' });
		const catalog = [gpt, alpha, beta];
		let enabled = [alpha.id, beta.id];
		api.subscriptions.mockResolvedValue({ subscriptions: [connected] });
		api.models.mockImplementation(async () => ({ models: catalog, default: beta.id, pinned: [], enabled }));

		function Host() {
			const [value, setValue] = useState<ModelChoice>({ model: beta.id, reasoning: null });
			const queryClient = useQueryClient();
			return (
				<>
					<button
						type="button"
						onClick={() => queryClient.setQueryData(['models'], { models: catalog, default: beta.id, pinned: [], enabled })}
					>
						Sync models
					</button>
					<ModelPicker value={value} onChange={(change) => setValue((current) => ({ ...current, ...change }))} side="bottom" />
				</>
			);
		}

		renderWithQueries(<Host />, [[['models'], { models: catalog, default: beta.id, pinned: [], enabled }]]);
		const trigger = () => screen.getByRole('button', { name: /^Model and reasoning/ });

		// 1. Filter to vendor Alpha, then turn Alpha off leaving only Beta.
		fireEvent.click(trigger());
		await screen.findByRole('listbox', { name: 'Models' });
		fireEvent.click(within(await openFilters()).getByRole('menuitemcheckbox', { name: /Alpha/ }));
		await userEvent.keyboard('{Escape}');
		let list = screen.getByRole('listbox', { name: 'Models' });
		expect(within(list).getAllByRole('option').map((o) => o.textContent)).toEqual([expect.stringContaining('Nebula')]);
		fireEvent.click(trigger());

		enabled = [beta.id];
		fireEvent.click(screen.getByRole('button', { name: 'Sync models' }));
		fireEvent.click(trigger());
		list = await screen.findByRole('listbox', { name: 'Models' });
		expect(screen.getByRole('button', { name: 'Filters' })).toBeTruthy();
		expect(within(list).getAllByRole('option').map((o) => o.textContent)).toEqual([expect.stringContaining('Quasar')]);
		fireEvent.click(trigger());

		// Re-enabling Alpha later must not revive the dropped filter.
		enabled = [alpha.id, beta.id, gpt.id];
		fireEvent.click(screen.getByRole('button', { name: 'Sync models' }));
		fireEvent.click(trigger());
		list = await screen.findByRole('listbox', { name: 'Models' });
		expect(within(list).getAllByRole('option')).toHaveLength(3);

		// 2. Filter Source to OpenRouter, then turn all OpenRouter models off leaving only ChatGPT.
		fireEvent.click(within(rail()).getByRole('button', { name: 'OpenRouter' }));
		list = await screen.findByRole('listbox', { name: 'Models' });
		expect(within(list).getAllByRole('option')).toHaveLength(2);
		fireEvent.click(trigger());

		enabled = [gpt.id];
		fireEvent.click(screen.getByRole('button', { name: 'Sync models' }));
		fireEvent.click(trigger());
		list = await screen.findByRole('listbox', { name: 'Models' });
		await waitFor(() =>
			expect(within(list).getAllByRole('option').map((o) => o.textContent)).toEqual([expect.stringContaining('GPT-6.1-Sol')]),
		);
	});

	it('offers Auto at the foot of the rail, with each role’s model, and picks it from its page', async () => {
		api.subscriptions.mockResolvedValue({ subscriptions: [connected] });
		const auto = { ready: true, everyday: routed.id, strong: gpt.id, advisor: null };
		function AutoPicker() {
			const [value, setValue] = useState<ModelChoice>({ model: gpt.id, reasoning: null });
			return <ModelPicker value={value} onChange={(change) => setValue((current) => ({ ...current, ...change }))} side="bottom" offerAuto />;
		}
		renderWithQueries(<AutoPicker />, [[['models'], { models: [routed, gpt], default: routed.id, auto }]]);
		fireEvent.click(screen.getByRole('button', { name: /^Model and reasoning/ }));
		await screen.findByRole('listbox', { name: 'Models' });
		const items = within(rail()).getAllByRole('button');
		expect(items.at(-1)?.getAttribute('aria-label')).toBe('Auto');
		fireEvent.click(items.at(-1)!);
		const page = screen.getByRole('region', { name: 'Auto' });
		expect(screen.queryByRole('listbox')).toBeNull();
		const roles = [...page.querySelectorAll('dt')].map((term) => [term.textContent, term.nextElementSibling?.textContent]);
		// Each role's model shows its mark: a logo where the set has one, else the vendor's initials.
		expect(roles).toEqual([['Everyday', 'AcFast'], ['Strong', 'OpenAIGPT-6.1-Sol']]);

		await userEvent.click(within(page).getByRole('button', { name: 'Use Auto' }));
		const trigger = screen.getByRole('button', { name: 'Model and reasoning: Auto' });
		// Reopened, it starts on Auto's page, and the footer names its writers.
		fireEvent.click(trigger);
		expect(await screen.findByRole('button', { name: 'Using Auto' })).toBeTruthy();
		expect(within(rail()).getByRole('button', { name: 'Auto, chosen' }).getAttribute('aria-pressed')).toBe('true');
		expect(document.querySelector('.model-footer')?.textContent).toBe('AutoAcFastOpenAIGPT-6.1-Sol');
		// Searching from Auto's page searches every model.
		fireEvent.change(screen.getByLabelText('Search models'), { target: { value: 'fast' } });
		expect(within(screen.getByRole('listbox', { name: 'Models' })).getAllByRole('option')).toHaveLength(1);
	});

	it('defers loading subscriptions until the picker opens', async () => {
		api.subscriptions.mockClear();
		api.subscriptions.mockResolvedValue({ subscriptions: [connected] });
		renderWithQueries(<Picker start={{ model: routed.id, reasoning: null }} />, [[['models'], { models: [routed, gpt], default: routed.id }]]);
		expect(api.subscriptions).not.toHaveBeenCalled();
		fireEvent.click(screen.getByRole('button', { name: /^Model and reasoning/ }));
		await waitFor(() => expect(api.subscriptions).toHaveBeenCalledTimes(1));
	});
});

describe('Plans used with a key', () => {
	const go = plan({ id: 'opencode-go', name: 'OpenCode Go', kind: 'key', gateway: 'opencode-go', keyPage: 'https://opencode.ai/auth', keyHint: null, windows: null });
	const cursor = plan({ id: 'cursor', name: 'Cursor', kind: 'key', gateway: 'cursor', keyPage: 'https://cursor.com/dashboard/api', keyHint: null, windows: null });
	const goConnected = {
		...go,
		state: 'connected' as const,
		connectedAt: '2026-10-08T22:37:44Z',
		keyHint: 'a1b2',
		models: [planModel('opencode-go/glm-5.1', 'GLM-5.1', 800_000)],
		monthTokens: 800_000,
		windows: [
			{ label: '5 hours', usedPercent: 12.5, resetsAt: null, limited: false },
			{ label: 'Week', usedPercent: 100, resetsAt: null, limited: true },
		],
	};

	it('takes a key, checks it on the server, and shows the plan’s models', async () => {
		api.subscriptions.mockResolvedValue({ subscriptions: [go, cursor] });
		api.connectSubscriptionKey.mockResolvedValue(goConnected);
		page();
		const tabs = within(await screen.findByRole('tablist', { name: 'Plans' })).getAllByRole('tab');
		expect(tabs.map((tab) => [tab.getAttribute('aria-selected'), tab.textContent?.endsWith(tab.id === 'plan-tab-cursor' ? 'Cursor' : 'OpenCode'), Boolean(tab.querySelector('svg'))])).toEqual([
			['true', true, true],
			['false', true, true],
		]);
		expect(screen.getByRole('link', { name: /Open the key page/ }).getAttribute('href')).toBe('https://opencode.ai/auth');
		const key = screen.getByLabelText('OpenCode Go key') as HTMLInputElement;
		expect(key.type).toBe('password');
		fireEvent.change(key, { target: { value: 'sk-go-a1b2' } });
		fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
		await waitFor(() => expect(api.connectSubscriptionKey).toHaveBeenCalledWith('opencode-go', 'sk-go-a1b2'));
		expect(await screen.findByText('1 model on your plan')).toBeTruthy();
		expect(screen.getByText('…a1b2', { selector: 'dd' })).toBeTruthy();
		const limits = within(screen.getByRole('list', { name: 'Plan limits' })).getAllByRole('listitem');
		expect(limits.map((row) => row.textContent)).toEqual(['5 hours13% used', 'WeekLimit reached']);
		expect(within(limits[1]).getByRole('meter', { name: 'Week: 100% used' }).getAttribute('aria-valuenow')).toBe('100');
		expect(screen.getByRole('switch', { name: 'Count toward the spending caps' })).toBeTruthy();
	});

	it('leaves the spending-caps switch out for Cursor, which has no prices to count at', async () => {
		api.subscriptions.mockResolvedValue({
			subscriptions: [{ ...cursor, state: 'connected' as const, email: 'ada@example.com', keyHint: 'zz99', models: [planModel('cursor/gpt-5.5', 'GPT-5.5')] }],
		});
		page();
		expect(await screen.findByText('1 model on your plan')).toBeTruthy();
		expect(screen.getByText('ada@example.com', { selector: 'dd' })).toBeTruthy();
		expect(screen.getByRole('switch', { name: 'Use Cursor models' })).toBeTruthy();
		expect(screen.queryByRole('switch', { name: 'Count toward the spending caps' })).toBeNull();
		expect(screen.getByText(/under Cursor's terms/)).toBeTruthy();
		expect(logoFor({ id: 'cursor/gpt-5.5' })).toBeTruthy();
		expect(logoFor({ id: 'opencode-go/glm-5.1' })).toBeTruthy();
	});
});

describe('OpenRouter', () => {
	const routed = (index: number, tokens = 0, enabled = false) => ({
		...planModel(`openrouter/lab/model-${index}`, `Model ${index}`, tokens, enabled),
		vendor: 'Lab',
		price: { input: 1, output: 4 },
	});
	const openrouter = plan({
		id: 'openrouter',
		name: 'OpenRouter',
		kind: 'gateway',
		gateway: 'openrouter',
		keyPage: 'https://openrouter.ai/settings/keys',
		options: { enabled: true, countAtApiPrices: true },
		keyHint: null,
		keySource: null,
		envVar: 'OPENROUTER_API_KEY',
		windows: null,
	});
	const connected = {
		...openrouter,
		state: 'connected' as const,
		connectedAt: '2026-10-16T17:00:00Z',
		keyHint: 'ab12',
		keySource: 'settings' as const,
		// 45 models, the 30th used most this month.
		models: Array.from({ length: 45 }, (_, index) => routed(index + 1, index === 29 ? 5_000 : 0)),
		windows: [{ label: 'Credits', usedPercent: 25, resetsAt: null, limited: false }],
	};

	it('marks the routed default model in the gateway catalog with a chip while keeping its toggle switch', async () => {
		api.subscriptions.mockResolvedValue({ subscriptions: [{ ...connected, models: [routed(1)] }] });
		api.generalSettings.mockResolvedValue({ ...general, model: `${routed(1).id}#sort=price` });
		api.models.mockResolvedValue({ models: [], default: `${routed(1).id}#sort=price`, enabled: [] });
		renderWithQueries(<SubscriptionsPage />);
		const list = await screen.findByRole('list', { name: 'OpenRouter models' });
		expect(await within(list).findByText('Default')).toBeTruthy();
		expect(within(list).queryByRole('button', { name: 'Use for new tasks' })).toBeNull();
		expect(within(list).getByRole('switch', { name: 'Show Lab: Model 1 in model pickers' }).getAttribute('aria-checked')).toBe('false');
	});

	it('toggles a gateway model in Settings and updates the SpecGrid count', async () => {
		const updated = {
			...connected,
			models: connected.models.map((entry) => (entry.id === 'openrouter/lab/model-30' ? { ...entry, enabled: true } : entry)),
		};
		let serverState = connected;
		api.subscriptions.mockImplementation(async () => ({ subscriptions: [serverState] }));
		api.setSubscriptionModelEnabled.mockImplementation(async () => {
			serverState = updated;
			return updated;
		});
		page();
		expect(await screen.findByText('None in the picker', { selector: 'dd' })).toBeTruthy();
		const rows = within(screen.getByRole('list', { name: 'OpenRouter models' })).getAllByRole('listitem');
		const firstToggle = within(rows[0]).getByRole('switch', { name: 'Show Lab: Model 30 in model pickers' });
		fireEvent.click(firstToggle);
		await waitFor(() => expect(api.setSubscriptionModelEnabled).toHaveBeenCalledWith('openrouter', 'openrouter/lab/model-30', true));
		expect(await screen.findByText('1 of 45 in the picker', { selector: 'dd' })).toBeTruthy();
		expect(firstToggle.getAttribute('aria-checked')).toBe('true');
	});

	it('takes a key, then lists its models a page at a time with a search', async () => {
		api.subscriptions.mockResolvedValue({ subscriptions: [openrouter] });
		api.connectSubscriptionKey.mockResolvedValue(connected);
		page();
		expect(await screen.findByText('Connect OpenRouter')).toBeTruthy();
		expect(screen.getByRole('link', { name: /Open the key page/ }).getAttribute('href')).toBe('https://openrouter.ai/settings/keys');
		fireEvent.change(screen.getByLabelText('OpenRouter key'), { target: { value: 'sk-or-v1-ab12' } });
		fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
		await waitFor(() => expect(api.connectSubscriptionKey).toHaveBeenCalledWith('openrouter', 'sk-or-v1-ab12'));
		expect(await screen.findByText('45 models for your key')).toBeTruthy();
		expect(screen.getByText('…ab12', { selector: 'dd' })).toBeTruthy();
		expect(within(screen.getByRole('list', { name: 'Limits and credits' })).getAllByRole('listitem')[0].textContent).toBe('Credits25% used');
		expect(screen.queryByRole('switch', { name: 'Count toward the spending caps' })).toBeNull();

		const rows = () => within(screen.getByRole('list', { name: 'OpenRouter models' })).getAllByRole('listitem');
		expect(rows()).toHaveLength(20);
		expect(rows()[0].textContent).toContain('Model 30');
		expect(rows()[0].textContent).toContain('$1.00 / $4.00');
		expect(screen.getByText('Page 1 of 3')).toBeTruthy();
		expect(screen.getByText('1–20 of 45')).toBeTruthy();
		expect((screen.getByRole('button', { name: 'Previous' }) as HTMLButtonElement).disabled).toBe(true);
		fireEvent.click(screen.getByRole('button', { name: 'Next' }));
		fireEvent.click(screen.getByRole('button', { name: 'Next' }));
		expect(screen.getByText('41–45 of 45')).toBeTruthy();
		expect(rows()).toHaveLength(5);
		expect((screen.getByRole('button', { name: 'Next' }) as HTMLButtonElement).disabled).toBe(true);

		fireEvent.change(screen.getByLabelText('Search OpenRouter models'), { target: { value: 'model-4' } });
		expect(rows().map((row) => [...row.querySelectorAll('span')].find((span) => span.textContent?.startsWith('lab/'))?.textContent)).toEqual([
			'lab/model-4',
			'lab/model-40',
			'lab/model-41',
			'lab/model-42',
			'lab/model-43',
			'lab/model-44',
			'lab/model-45',
		]);
		expect(screen.queryByRole('navigation', { name: 'Model pages' })).toBeNull();
		expect(screen.getByRole('button', { name: 'Disconnect' })).toBeTruthy();
	});

	it('says when the key is the server’s own, and offers to paste one instead', async () => {
		api.subscriptions.mockResolvedValue({ subscriptions: [{ ...connected, keySource: 'environment', connectedAt: null, models: [routed(1)] }] });
		page();
		expect(await screen.findByText('1 model for your key')).toBeTruthy();
		expect(screen.getByText('…ab12 · OPENROUTER_API_KEY', { selector: 'dd' })).toBeTruthy();
		expect(screen.queryByRole('button', { name: 'Disconnect' })).toBeNull();
		expect(screen.queryByLabelText('OpenRouter key')).toBeNull();
		fireEvent.click(screen.getByRole('button', { name: 'Paste a key instead' }));
		expect(screen.getByLabelText('OpenRouter key')).toBeTruthy();
	});

	it('is not a plan in the model picker', () => {
		const model = { ...planModel('openrouter/lab/model', 'Model'), vendor: 'Lab', description: '', createdAt: 0, maxOutput: null, price: { input: 1, output: 4, cacheRead: 1, cacheWrite: 1 } };
		expect(sourcesOf([model]).map((source) => [source.name, source.plan])).toEqual([['OpenRouter', false]]);
	});
});

describe('Plan link drawing', () => {
	it('seats the plug with a spark only when a plan connects on screen, not when it is already connected', async () => {
		const { PlanLinkArt } = await import('@/components/marks/illustrations');
		const { render } = await import('@testing-library/react');
		const already = render(<PlanLinkArt linked plan="Claude" />);
		expect(already.container.querySelector('.fa-seat, .fa-spark')).toBeNull();
		already.unmount();

		const view = render(<PlanLinkArt linked={false} plan="Claude" />);
		expect(view.container.querySelector('.fa-seat')).toBeNull();
		view.rerender(<PlanLinkArt linked plan="Claude" />);
		expect(view.container.querySelector('.fa-seat')).toBeTruthy();
		expect(view.container.querySelector('.fa-spark')).toBeTruthy();
		expect(screen.getByRole('img', { name: 'Anton linked to your Claude plan' })).toBeTruthy();
		await waitFor(() => expect(view.container.querySelector('.fa-seat')).toBeNull(), { timeout: 2000 });
	});

	it('scopes SVG ids across Antigravity marks in the switchboard and directory', async () => {
		const anti = plan({ id: 'antigravity', name: 'Antigravity', kind: 'runtime', gateway: 'antigravity', state: 'connected', email: 'dev@example.com' });
		api.subscriptions.mockResolvedValue({ subscriptions: [anti] });
		page();
		await screen.findByRole('tab', { name: 'Antigravity' });
		api.providerDirectory.mockResolvedValue({ providers: [] });
		fireEvent.click(screen.getByRole('button', { name: 'Browse providers' }));
		await screen.findByRole('dialog');
		const svgIds = [...document.querySelectorAll('svg [id]')].map((el) => el.getAttribute('id'));
		expect(svgIds.length).toBeGreaterThan(10);
		expect(new Set(svgIds).size).toBe(svgIds.length);
	});
});
