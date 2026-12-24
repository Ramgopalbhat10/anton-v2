import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { renderWithQueries } from './render';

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
	agentModels: { explorer: null, tester: null, browser: null, computer: null, reviewer: null, prePushReviewer: null },
};

const api = vi.hoisted(() => ({
	generalSettings: vi.fn(),
	generalProfiles: vi.fn(),
	changeGeneralProfile: vi.fn(),
	models: vi.fn(),
	subscriptions: vi.fn(),
	setPinnedModels: vi.fn(),
	imageModels: vi.fn(),
	modelEndpoints: vi.fn(async () => ({ endpoints: [] })),
	backgroundModelDefaults: vi.fn(),
}));

vi.mock('@/lib/api', async (original) => ({ ...(await original<typeof import('@/lib/api')>()), api }));
vi.mock('@/lib/api/general', () => ({ api }));

const { GeneralPage, useGeneralSettings } = await import('@/components/settings/general');

function ActiveDefaults() {
	const general = useGeneralSettings();
	return <output data-testid="active-model">{general.data?.model}</output>;
}

function page(settings: object = general, models: object[] = []) {
	let view = { activeId: 'default', revision: 0, profiles: [{ id: 'default', name: 'Default', settings }], modelDefault: 'openrouter/acme/model', titleModelDefault: '' };
	api.generalProfiles.mockImplementation(async () => view);
	api.generalSettings.mockImplementation(async () => view.profiles.find((p) => p.id === view.activeId)!.settings);
	api.models.mockResolvedValue({ models, default: 'openrouter/acme/model' });
	api.subscriptions.mockResolvedValue({ subscriptions: [] });
	api.imageModels.mockResolvedValue({
		available: true,
		default: 'openrouter/openai/gpt-image-2.5-flare',
		models: [
			{ id: 'openrouter/openai/gpt-image-2.5-flare', name: 'GPT Image 2.5 Flare', vendor: 'OpenAI', description: '', references: 16, aspectRatios: [], transparent: true },
			{ id: 'openrouter/google/gemini-3.1-flash-image', name: 'Gemini 3.1 Flash Image', vendor: 'Google', description: '', references: 14, aspectRatios: [], transparent: false },
			{ id: 'google/gemini-3.1-flash-lite-image', name: 'Gemini Flash Lite Image', vendor: 'Google', description: '', references: 4, aspectRatios: [], transparent: false },
		],
	});
	api.backgroundModelDefaults.mockResolvedValue({ defaults: { webDigest: 'openrouter/acme/model', vision: null, compaction: null, replyCheck: 'openrouter/acme/model', reviewBrief: 'openrouter/acme/model', secondOpinion: 'openrouter/acme/model' } });
	api.changeGeneralProfile.mockImplementation(async (revision, change) => {
		view = { ...view, revision: revision + 1 };
		if (change.action === 'create') view.profiles = [...view.profiles, { id: 'new', name: change.name, settings: change.settings }];
		if (change.action === 'save') view.profiles = view.profiles.map((p) => p.id === change.id ? { ...p, settings: change.settings } : p);
		if (change.action === 'activate') view.activeId = change.id;
		return view;
	});
	return renderWithQueries(<><GeneralPage /><ActiveDefaults /></>);
}

describe('General settings', () => {
	it('does not roll back a newer live activation when an earlier activation response arrives late', async () => {
		const { client } = page();
		const key = ['general-settings', 'profiles'];
		const profiles = [
			{ id: 'default', name: 'Default', settings: general },
			{ id: 'a', name: 'First', settings: { ...general, model: 'openrouter/test/first' } },
			{ id: 'b', name: 'Second', settings: { ...general, model: 'openrouter/test/second', planMode: true } },
		];
		await screen.findByText('Active profile');
		const initial = { ...client.getQueryData<object>(key), profiles };
		client.setQueryData(key, initial);
		await userEvent.click(screen.getByRole('button', { name: 'Choose profile: Default' }));
		await userEvent.click(await screen.findByRole('menuitem', { name: 'First' }));
		let finish!: () => void;
		api.changeGeneralProfile.mockImplementationOnce(() => new Promise((resolve) => {
			finish = () => resolve({ ...initial, activeId: 'a', revision: 1 });
		}));
		await userEvent.click(screen.getByRole('button', { name: 'Make active' }));
		await screen.findByText('Applying…');
		const newer = { ...initial, activeId: 'b', revision: 2 };
		api.generalSettings.mockResolvedValue(profiles[2].settings);
		client.setQueryData(key, newer);
		client.setQueryData(['general-settings'], profiles[2].settings);
		await act(async () => finish());
		await screen.findByText(/Saved\./);
		expect(client.getQueryData(key)).toEqual(newer);
		expect(client.getQueryData(['general-settings'])).toEqual(profiles[2].settings);
		expect(screen.getByTestId('active-model').textContent).toBe('openrouter/test/second');
		expect(screen.getByRole('button', { name: 'Choose profile: Second' })).toBeTruthy();
		expect(screen.getByRole('switch', { name: 'Start in plan mode' }).getAttribute('aria-checked')).toBe('true');
	});

	it('saves the draft as a named profile and updates app defaults only on activation', async () => {
		const { client } = page();
		const plan = await screen.findByRole('switch', { name: 'Start in plan mode' });
		const controls = within(screen.getByRole('region', { name: 'Profiles' }));
		fireEvent.click(plan);
		expect(controls.getByRole('button', { name: 'Choose profile: Default' })).toHaveProperty('disabled', true);
		fireEvent.click(screen.getByRole('button', { name: 'Save as new profile' }));
		const input = controls.getByRole('textbox', { name: 'Profile name' });
		const create = controls.getByRole('button', { name: 'Save profile' });
		expect(create).toHaveProperty('disabled', true);
		fireEvent.change(input, { target: { value: ' default ' } });
		expect(controls.getByRole('alert').textContent).toMatch(/already exists/);
		expect(create).toHaveProperty('disabled', true);
		fireEvent.change(input, { target: { value: ' Planning ' } });
		fireEvent.click(create);
		const activate = await controls.findByRole('button', { name: 'Make active' });
		expect(api.changeGeneralProfile).toHaveBeenCalledWith(0, { action: 'create', name: 'Planning', settings: { ...general, planMode: true } });
		expect(client.getQueryData(['general-settings'])).toMatchObject({ planMode: false });
		expect(controls.getByText(/Default.*still active/)).toBeTruthy();
		fireEvent.click(activate);
		await controls.findByText('Active profile');
		expect(api.changeGeneralProfile).toHaveBeenCalledWith(1, { action: 'activate', id: 'new' });
		await waitFor(() => expect(client.getQueryData(['general-settings'])).toMatchObject({ planMode: true }));
		await userEvent.click(controls.getByRole('button', { name: 'Choose profile: Planning' }));
		await userEvent.click(await screen.findByRole('menuitem', { name: 'Default' }));
		expect(plan.getAttribute('aria-checked')).toBe('false');
		expect(controls.getByText(/Planning.*still active/)).toBeTruthy();
		expect(api.changeGeneralProfile).toHaveBeenCalledTimes(2);
	});

	it('cancels a new profile without changing the original and keeps a failed save editable', async () => {
		page();
		const controls = within(await screen.findByRole('region', { name: 'Profiles' }));
		const plan = screen.getByRole('switch', { name: 'Start in plan mode' });
		fireEvent.click(controls.getByRole('button', { name: 'New profile' }));
		fireEvent.click(plan);
		fireEvent.keyDown(controls.getByRole('textbox', { name: 'Profile name' }), { key: 'Escape' });
		expect(plan.getAttribute('aria-checked')).toBe('false');
		fireEvent.click(plan);
		fireEvent.click(controls.getByRole('button', { name: 'Save as new' }));
		const input = controls.getByRole('textbox', { name: 'Profile name' });
		fireEvent.change(input, { target: { value: 'Work' } });
		api.changeGeneralProfile.mockRejectedValueOnce(new Error('Unknown model'));
		fireEvent.click(controls.getByRole('button', { name: 'Save profile' }));
		expect(await controls.findByText('Unknown model')).toBeTruthy();
		expect(input).toHaveProperty('value', 'Work');
		fireEvent.click(controls.getByRole('button', { name: 'Cancel' }));
		expect(plan.getAttribute('aria-checked')).toBe('true');
		expect(screen.getByText('Unsaved changes')).toBeTruthy();
	});

	const gateway = { id: 'openrouter/acme/model', name: 'Gateway', vendor: 'Acme', description: '', createdAt: 0, contextLength: 128000, maxOutput: null, price: { input: 1, output: 2 }, vision: true, reasoning: ['low', 'high'], defaultReasoning: 'high' };
	const callers = ['default', 'title', 'explorer', 'tester', 'browser', 'computer', 'reviewer', 'prePushReviewer', 'webDigest', 'vision', 'compaction', 'replyCheck', 'reviewBrief', 'secondOpinion'];
	it.each(callers)('round-trips routing in the %s picker without changing adjacent settings', async (caller) => {
		const helpers = Object.fromEntries(callers.slice(2, 8).map((agent) => [agent, { model: gateway.id, reasoning: 'low' }]));
		const settings = { ...general, model: gateway.id, reasoning: 'low', titleModel: gateway.id, agentModels: helpers,
			backgroundModels: { webDigest: gateway.id, vision: gateway.id, compaction: gateway.id, replyCheck: gateway.id, reviewBrief: gateway.id, secondOpinion: gateway.id },
			backgroundReasoning: { webDigest: 'low', vision: 'low', compaction: 'low', replyCheck: 'low', reviewBrief: 'low', secondOpinion: 'low' } };
		page(settings, [gateway, { ...gateway, id: 'openai/plan', name: 'Plan', subscription: 'ChatGPT' }]);
		await userEvent.click((await screen.findAllByRole('button', { name: /^Model and reasoning/ }))[callers.indexOf(caller)]);
		await screen.findByRole('listbox', { name: 'Models' });
		if (caller === 'title') {
			expect(screen.queryByRole('option', { name: /Plan/ })).toBeNull();
			expect(screen.queryByRole('slider', { name: 'Thinking' })).toBeNull();
		}
		// Background calls reach a ChatGPT plan's models through the agents' providers, not only OpenRouter's.
		if (caller === 'webDigest' || caller === 'vision' || caller === 'replyCheck' || caller === 'reviewBrief' || caller === 'secondOpinion') expect(screen.getByRole('option', { name: /Plan/ })).toBeTruthy();
		await userEvent.click(screen.getByRole('button', { name: 'Routing: Auto' }));
		await userEvent.click(screen.getByRole('button', { name: /Latency/ }));
		await userEvent.keyboard('{Escape}');
		expect(api.changeGeneralProfile).not.toHaveBeenCalled();
		await userEvent.click(screen.getByRole('button', { name: 'Save' }));
		const routed = `${gateway.id}#sort=latency`;
		const patch = caller === 'default' ? { model: routed } : caller === 'title' ? { titleModel: routed }
			: callers.slice(2, 8).includes(caller) ? { agentModels: { ...helpers, [caller]: { model: routed, reasoning: 'low' } } }
			: { backgroundModels: { ...settings.backgroundModels, [caller]: routed } };
		await waitFor(() => expect(api.changeGeneralProfile).toHaveBeenCalledWith(0, { action: 'save', id: 'default', settings: { ...settings, ...patch } }));
	});
	it("runs the pre-push review on its own model, shown as the Reviewer's until one is picked", async () => {
		const cheap = { ...gateway, id: 'openrouter/acme/cheap', name: 'Cheap' };
		const reviewer = { model: gateway.id, reasoning: 'high' };
		page({ ...general, agentModels: { ...general.agentModels, reviewer } }, [gateway, cheap]);
		expect(await screen.findByText("Reviewer's model")).toBeTruthy();
		fireEvent.click(screen.getByRole('switch', { name: 'Pre-push reviewer uses its own model' }));
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));
		await waitFor(() => expect(api.changeGeneralProfile).toHaveBeenCalledTimes(1));
		const saved = api.changeGeneralProfile.mock.calls[0]![1].settings.agentModels;
		expect(saved.prePushReviewer).toEqual({ model: gateway.id, reasoning: null });
		expect(saved.reviewer).toEqual(reviewer);
	});
	it('says what a background task runs on, and goes back to its default', async () => {
		const gatewayModel = { id: 'openrouter/acme/model', name: 'Gateway', vendor: 'Acme', description: '', createdAt: 0, contextLength: 128000, maxOutput: null, price: { input: 1, output: 2 }, vision: true, reasoning: [], defaultReasoning: null };
		page(general, [gatewayModel]);
		const chip = await screen.findByRole('button', { name: 'Default · Gateway' });
		fireEvent.click(chip);
		fireEvent.click(await screen.findByRole('button', { name: 'Web results: use the default' }));
		expect(await screen.findByRole('button', { name: 'Default · Gateway' })).toBeTruthy();
		expect(api.changeGeneralProfile).not.toHaveBeenCalled();
	});
	it('keeps Reply check, Pull request briefs and Second opinion off until turned on', async () => {
		const gatewayModel = { id: 'openrouter/acme/model', name: 'Gateway', vendor: 'Acme', description: '', createdAt: 0, contextLength: 128000, maxOutput: null, price: { input: 1, output: 2 }, vision: true, reasoning: [], defaultReasoning: null };
		page(general, [gatewayModel]);
		for (const title of ['Reply check', 'Pull request briefs', 'Second opinion']) expect((await screen.findByRole('switch', { name: title })).getAttribute('aria-checked')).toBe('false');
		fireEvent.click(screen.getByRole('switch', { name: 'Reply check' }));
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));
		await waitFor(() => expect(api.changeGeneralProfile).toHaveBeenCalledTimes(1));
		expect(api.changeGeneralProfile.mock.calls[0]![1].settings.backgroundModels.replyCheck).toBe('openrouter/acme/model');
		expect(api.changeGeneralProfile.mock.calls[0]![1].settings.backgroundModels.secondOpinion).toBeNull();
	});
	it('retains helper effort when changing context and Fast variants', async () => {
		const base = { ...gateway, id: 'openai/plan', name: 'Plan', subscription: 'ChatGPT' };
		const settings = { ...general, agentModels: { ...general.agentModels, explorer: { model: base.id, reasoning: 'low' } } };
		page(settings, [base,
			{ ...base, id: `${base.id}[1m]`, contextLength: 1_000_000, variant: { of: base.id, context: '1m', fast: false } },
			{ ...base, id: `${base.id}[1m][fast]`, contextLength: 1_000_000, variant: { of: base.id, context: '1m', fast: true } },
		]);
		await userEvent.click((await screen.findAllByRole('button', { name: /^Model and reasoning/ }))[2]);
		await userEvent.click(await screen.findByRole('radio', { name: /1M/ }));
		await userEvent.click(screen.getByRole('switch', { name: 'Fast mode' }));
		await userEvent.keyboard('{Escape}');
		await userEvent.click(screen.getByRole('button', { name: 'Save' }));
		await waitFor(() => expect(api.changeGeneralProfile).toHaveBeenCalledWith(0, { action: 'save', id: 'default', settings: { ...settings, agentModels: { ...settings.agentModels, explorer: { model: `${base.id}[1m][fast]`, reasoning: 'low' } } } }));
	});

	it('keeps changes until Save sends them together', async () => {
		page();
		const planMode = await screen.findByRole('switch', { name: 'Start in plan mode' });
		const save = screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement;
		expect(save.disabled).toBe(true);
		expect(screen.getByText('Title model')).toBeTruthy();

		fireEvent.click(planMode);
		fireEvent.click(screen.getByRole('radio', { name: 'More' }));
		const compactAt = within(screen.getByRole('radiogroup', { name: 'Compact at' }));
		const claudeCode = within(screen.getByRole('radiogroup', { name: 'Compact Claude Code at' }));
		expect(compactAt.getByRole('radio', { name: '200K' }).getAttribute('aria-checked')).toBe('true');
		expect(claudeCode.getByRole('radio', { name: '200K' }).getAttribute('aria-checked')).toBe('true');
		fireEvent.click(compactAt.getByRole('radio', { name: 'Full' }));
		fireEvent.click(claudeCode.getByRole('radio', { name: '400K' }));
		expect(api.changeGeneralProfile).not.toHaveBeenCalled();
		expect(screen.getByText('Unsaved changes')).toBeTruthy();

		fireEvent.click(save);
		await waitFor(() =>
			expect(api.changeGeneralProfile).toHaveBeenCalledWith(0, { action: 'save', id: 'default', settings: { ...general, planMode: true, visualReplies: 'more', compactAt: null, claudeCodeCompactAt: 400_000 } }),
		);
		expect(await screen.findByText('Saved.')).toBeTruthy();
		expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
	});

	it('sets the review before pushing and which severities the agent fixes, and sends pull request reviews to their rules', async () => {
		const settings = { ...general, prePushReview: true, maxReviews: 3, fixSeverities: ['critical', 'high', 'medium'] };
		page(settings);
		fireEvent.click(await screen.findByRole('switch', { name: 'Review before pushing' }));
		expect(screen.getByRole('button', { name: 'Open review rules' })).toBeTruthy();
		expect(screen.queryByRole('spinbutton', { name: 'Pull request reviews' })).toBeNull();
		const severities = within(screen.getByRole('group', { name: 'Severities the agent fixes' }));
		expect(severities.getByRole('button', { name: 'Low' }).getAttribute('aria-pressed')).toBe('false');
		fireEvent.click(severities.getByRole('button', { name: 'Medium' }));
		fireEvent.click(severities.getByRole('button', { name: 'Low' }));
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));
		await waitFor(() => expect(api.changeGeneralProfile).toHaveBeenCalledWith(0, { action: 'save', id: 'default', settings: { ...settings, prePushReview: false, fixSeverities: ['critical', 'high', 'low'] } }));
	});

	it('puts the page back as saved on Cancel', async () => {
		page();
		const codeMode = await screen.findByRole('switch', { name: 'Code mode' });
		fireEvent.click(codeMode);
		expect(codeMode.getAttribute('aria-checked')).toBe('true');
		fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
		expect(codeMode.getAttribute('aria-checked')).toBe('false');
		expect(screen.queryByText('Unsaved changes')).toBeNull();
		expect(api.changeGeneralProfile).not.toHaveBeenCalled();
	});

	it('picks the image model the agent draws with, by provider and maker, or leaves the default', async () => {
		page();
		const picker = await screen.findByRole('button', { name: 'Default · GPT Image 2.5 Flare · OpenRouter' });
		fireEvent.pointerDown(picker, { button: 0, ctrlKey: false });
		fireEvent.keyDown(await screen.findByRole('menuitem', { name: /Google/ }), { key: 'ArrowRight' });
		fireEvent.click(await screen.findByRole('menuitem', { name: 'Gemini 3.1 Flash Image' }));
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));
		await waitFor(() => expect(api.changeGeneralProfile).toHaveBeenCalledWith(0, { action: 'save', id: 'default', settings: { ...general, imageModel: 'openrouter/google/gemini-3.1-flash-image' } }));
		expect(await screen.findByRole('button', { name: 'Gemini 3.1 Flash Image · OpenRouter' })).toBeTruthy();
	});

	it('lists single-vendor providers directly and supports Vercel AI Gateway', async () => {
		page();
		api.imageModels.mockResolvedValue({
			available: true,
			default: 'google/gemini-3.1-flash-lite-image',
			models: [
				{ id: 'google/gemini-3.1-flash-lite-image', name: 'Gemini Flash Lite Image', vendor: 'Google', source: 'Gemini API', description: '', references: 4, aspectRatios: [], transparent: false },
				{ id: 'vercel/openai/gpt-image-2', name: 'GPT Image 2', vendor: 'OpenAI', source: 'Vercel AI Gateway', description: '', references: 4, aspectRatios: [], transparent: true },
				{ id: 'vercel/bfl/flux-2-pro', name: 'FLUX.2 Pro', vendor: 'Black Forest Labs', source: 'Vercel AI Gateway', description: '', references: 4, aspectRatios: [], transparent: false },
			],
		});
		const picker = await screen.findByRole('button', { name: 'Default · Gemini Flash Lite Image · Gemini API' });
		fireEvent.pointerDown(picker, { button: 0, ctrlKey: false });
		fireEvent.click(await screen.findByRole('menuitem', { name: 'Gemini Flash Lite Image' }));
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));
		await waitFor(() => expect(api.changeGeneralProfile).toHaveBeenCalledWith(0, { action: 'save', id: 'default', settings: { ...general, imageModel: 'google/gemini-3.1-flash-lite-image' } }));
		expect(await screen.findByRole('button', { name: 'Gemini Flash Lite Image · Gemini API' })).toBeTruthy();

		fireEvent.pointerDown(screen.getByRole('button', { name: 'Gemini Flash Lite Image · Gemini API' }), { button: 0, ctrlKey: false });
		fireEvent.keyDown(await screen.findByRole('menuitem', { name: /Black Forest Labs/ }), { key: 'ArrowRight' });
		fireEvent.click(await screen.findByRole('menuitem', { name: 'FLUX.2 Pro' }));
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));
		await waitFor(() => expect(api.changeGeneralProfile).toHaveBeenCalledWith(1, { action: 'save', id: 'default', settings: { ...general, imageModel: 'vercel/bfl/flux-2-pro' } }));
	});

	it('omits provider suffix when only one source is listed and marks unavailable saved models', async () => {
		page({ ...general, imageModel: 'openrouter/openai/gpt-image-2.5-flare' });
		api.imageModels.mockResolvedValue({
			available: true,
			default: 'google/gemini-3.1-flash-lite-image',
			models: [
				{ id: 'google/gemini-3.1-flash-lite-image', name: 'Gemini Flash Lite Image', vendor: 'Google', source: 'Gemini API', description: '', references: 4, aspectRatios: [], transparent: false },
			],
		});
		expect(await screen.findByRole('button', { name: 'openai/gpt-image-2.5-flare (unavailable)' })).toBeTruthy();

		fireEvent.pointerDown(screen.getByRole('button', { name: 'openai/gpt-image-2.5-flare (unavailable)' }), { button: 0, ctrlKey: false });
		fireEvent.click(await screen.findByRole('menuitem', { name: /Default/ }));
		expect(await screen.findByRole('button', { name: 'Default · Gemini Flash Lite Image' })).toBeTruthy();
	});

	it('renders provider, maker, model, and fallback icons in the image model dropdown', async () => {
		page();
		api.imageModels.mockResolvedValue({
			available: true,
			default: 'openrouter/openai/gpt-image-2.5-flare',
			models: [
				{ id: 'openrouter/openai/gpt-image-2.5-flare', name: 'GPT Image 2.5 Flare', vendor: 'OpenAI', source: 'OpenRouter', description: '', references: 16, aspectRatios: [], transparent: true },
				{ id: 'openrouter/sourceful/riverflow-v2-pro', name: 'Riverflow V2 Pro', vendor: 'Sourceful', source: 'OpenRouter', description: '', references: 0, aspectRatios: [], transparent: false },
				{ id: 'google/gemini-3.1-flash-lite-image', name: 'Gemini Flash Lite Image', vendor: 'Google', source: 'Gemini API', description: '', references: 4, aspectRatios: [], transparent: false },
				{ id: 'vercel/openai/gpt-image-2', name: 'GPT Image 2', vendor: 'OpenAI', source: 'Vercel AI Gateway', description: '', references: 4, aspectRatios: [], transparent: true },
				{ id: 'vercel/bfl/flux-2-pro', name: 'FLUX.2 Pro', vendor: 'Black Forest Labs', source: 'Vercel AI Gateway', description: '', references: 4, aspectRatios: [], transparent: false },
			],
		});
		const picker = await screen.findByRole('button', { name: 'Default · GPT Image 2.5 Flare · OpenRouter' });
		expect(picker.querySelector('svg title')?.textContent).toBe('OpenAI');

		fireEvent.pointerDown(picker, { button: 0, ctrlKey: false });
		await waitFor(() => {
			expect(screen.getByText('OpenRouter', { selector: 'span' }).parentElement?.querySelector('svg title')?.textContent).toBe('OpenRouter');
			expect(screen.getByText('Gemini API', { selector: 'span' }).parentElement?.querySelector('svg title')?.textContent).toBe('Google');
			expect(screen.getByText('Vercel AI Gateway', { selector: 'span' }).parentElement?.querySelector('svg title')?.textContent).toBe('Vercel');
		});

		const geminiItem = screen.getByRole('menuitem', { name: 'Gemini Flash Lite Image' });
		expect(geminiItem.querySelector('svg title')?.textContent).toBe('Google');

		const sourcefulTrigger = screen.getByRole('menuitem', { name: 'Sourceful' });
		const sourcefulMark = sourcefulTrigger.querySelector('.sg-menu-item__icon [aria-hidden]');
		expect(sourcefulMark?.textContent).toBe('So');
		expect(sourcefulMark?.querySelector('svg')).toBeNull();

		const openAiTriggers = screen.getAllByRole('menuitem', { name: 'OpenAI' });
		expect(openAiTriggers[0].querySelector('svg title')?.textContent).toBe('OpenAI');

		const bflTrigger = screen.getByRole('menuitem', { name: 'Black Forest Labs' });
		await waitFor(() => expect(bflTrigger.querySelector('svg title')?.textContent).toBe('Black Forest Labs'));

		fireEvent.keyDown(bflTrigger, { key: 'ArrowRight' });
		const fluxItem = await screen.findByRole('menuitem', { name: 'FLUX.2 Pro' });
		expect(fluxItem.querySelector('svg title')?.textContent).toBe('Black Forest Labs');

		fireEvent.click(fluxItem);
		const updated = await screen.findByRole('button', { name: 'FLUX.2 Pro · Vercel AI Gateway' });
		expect(updated.querySelector('svg title')?.textContent).toBe('Black Forest Labs');
	});

	it('renders the vendor icon for an unavailable saved image model', async () => {
		page({ ...general, imageModel: 'openrouter/openai/gpt-image-deleted' });
		api.imageModels.mockResolvedValue({
			available: true,
			default: 'google/gemini-3.1-flash-lite-image',
			models: [
				{ id: 'google/gemini-3.1-flash-lite-image', name: 'Gemini Flash Lite Image', vendor: 'Google', source: 'Gemini API', description: '', references: 4, aspectRatios: [], transparent: false },
			],
		});
		const picker = await screen.findByRole('button', { name: 'openai/gpt-image-deleted (unavailable)' });
		expect(picker.querySelector('svg title')?.textContent).toBe('OpenAI');
	});

	it('keeps Radix menu typeahead matching visible model and vendor names despite leading marks', async () => {
		page();
		api.imageModels.mockResolvedValue({
			available: true,
			default: 'openrouter/openai/gpt-image-2.5-flare',
			models: [
				{ id: 'openrouter/openai/gpt-image-2.5-flare', name: 'GPT Image 2.5 Flare', vendor: 'OpenAI', source: 'OpenRouter', description: '', references: 16, aspectRatios: [], transparent: true },
				{ id: 'google/gemini-3.1-flash-lite-image', name: 'Gemini Flash Lite Image', vendor: 'Google', source: 'Gemini API', description: '', references: 4, aspectRatios: [], transparent: false },
				{ id: 'google/gemini-nano-banana-3', name: 'Nano Banana 3', vendor: 'Google', source: 'Gemini API', description: '', references: 4, aspectRatios: [], transparent: true },
				{ id: 'vercel/meituan/kolors', name: 'Kolors', vendor: 'Meituan', source: 'Vercel AI Gateway', description: '', references: 0, aspectRatios: [], transparent: false },
				{ id: 'vercel/bfl/kontext-pro', name: 'Kontext Pro', vendor: 'Black Forest Labs', source: 'Vercel AI Gateway', description: '', references: 4, aspectRatios: [], transparent: false },
				{ id: 'vercel/bfl/flux-2-pro', name: 'FLUX.2 Pro', vendor: 'Black Forest Labs', source: 'Vercel AI Gateway', description: '', references: 4, aspectRatios: [], transparent: false },
			],
		});
		const picker = await screen.findByRole('button', { name: 'Default · GPT Image 2.5 Flare · OpenRouter' });
		fireEvent.pointerDown(picker, { button: 0, ctrlKey: false });
		await waitFor(() => {
			expect(screen.getByRole('menuitem', { name: 'Meituan' }).querySelector('svg title')?.textContent).toBe('LongCat');
			expect(screen.getByRole('menuitem', { name: 'Black Forest Labs' }).querySelector('svg title')?.textContent).toBe('Black Forest Labs');
		});

		const firstDefault = screen.getByRole('menuitem', { name: /Default/ });
		firstDefault.focus();
		fireEvent.keyDown(firstDefault, { key: 'n' });
		await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Nano Banana 3' })));

		fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
		fireEvent.pointerDown(picker, { button: 0, ctrlKey: false });
		const secondDefault = await screen.findByRole('menuitem', { name: /Default/ });
		secondDefault.focus();
		fireEvent.keyDown(secondDefault, { key: 'm' });
		await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Meituan' })));

		fireEvent.keyDown(screen.getByRole('menuitem', { name: 'Black Forest Labs' }), { key: 'ArrowRight' });
		const kontextItem = await screen.findByRole('menuitem', { name: 'Kontext Pro' });
		const fluxItem = await screen.findByRole('menuitem', { name: 'FLUX.2 Pro' });
		kontextItem.focus();
		expect(document.activeElement).not.toBe(fluxItem);
		fireEvent.keyDown(kontextItem, { key: 'f' });
		await waitFor(() => expect(document.activeElement).toBe(fluxItem));
	});

	it('saves the effort picked for a background model, as every model picker does', async () => {
		const summarizer = {
			id: 'claude-code/claude-sonnet-5-5',
			name: 'Claude Sonnet 5.5',
			vendor: 'Anthropic',
			description: '',
			createdAt: 0,
			contextLength: 1_000_000,
			maxOutput: null,
			price: { input: 0, output: 0 },
			vision: true,
			reasoning: ['off', 'low', 'medium', 'high'],
			defaultReasoning: 'high',
			subscription: 'Claude',
		};
		const settings = {
			...general,
			backgroundModels: { webDigest: null, vision: null, compaction: summarizer.id, replyCheck: null, reviewBrief: null, secondOpinion: null },
			backgroundReasoning: { webDigest: null, vision: null, compaction: null, replyCheck: null, reviewBrief: null, secondOpinion: null },
		};
		page(settings, [summarizer]);
		// The compaction model's picker, in its own row.
		const row = (await screen.findByText('Compaction summaries')).closest('.border-t') as HTMLElement;
		fireEvent.click(within(row).getByRole('button', { name: /^Model and reasoning/ }));
		const effort = await screen.findByRole('slider', { name: 'Thinking' });
		expect(effort.getAttribute('aria-valuetext')).toBe('High');
		fireEvent.change(effort, { target: { value: '1' } });
		expect(effort.getAttribute('aria-valuetext')).toBe('Low');
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));
		await waitFor(() =>
			expect(api.changeGeneralProfile).toHaveBeenCalledWith(0, { action: 'save', id: 'default', settings: { ...settings, backgroundReasoning: { webDigest: null, vision: null, compaction: 'low', replyCheck: null, reviewBrief: null, secondOpinion: null } } }),
		);
	});

	it('says an image model needs an OpenRouter, Gemini API, or Vercel AI Gateway key when there is none', async () => {
		page();
		api.imageModels.mockResolvedValueOnce({ available: false, default: 'openrouter/openai/gpt-image-2.5-flare', models: [] });
		expect(await screen.findByText('Needs an OpenRouter, Gemini API, or Vercel AI Gateway key')).toBeTruthy();
	});
});
