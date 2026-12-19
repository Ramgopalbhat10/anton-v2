import { fireEvent, screen, waitFor, within } from '@testing-library/react';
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
	saveGeneralSettings: vi.fn(),
	models: vi.fn(),
	subscriptions: vi.fn(),
	setPinnedModels: vi.fn(),
	imageModels: vi.fn(),
	modelEndpoints: vi.fn(async () => ({ endpoints: [] })),
	backgroundModelDefaults: vi.fn(),
}));

vi.mock('@/lib/api', async (original) => ({ ...(await original<typeof import('@/lib/api')>()), api }));

const { GeneralPage } = await import('@/components/settings/general');

function page(settings: object = general, models: object[] = []) {
	api.generalSettings.mockResolvedValue(settings);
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
	api.saveGeneralSettings.mockImplementation(async (settings: typeof general) => settings);
	return renderWithQueries(<GeneralPage />);
}

describe('General settings', () => {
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
		expect(api.saveGeneralSettings).not.toHaveBeenCalled();
		await userEvent.click(screen.getByRole('button', { name: 'Save' }));
		const routed = `${gateway.id}#sort=latency`;
		const patch = caller === 'default' ? { model: routed } : caller === 'title' ? { titleModel: routed }
			: callers.slice(2, 8).includes(caller) ? { agentModels: { ...helpers, [caller]: { model: routed, reasoning: 'low' } } }
			: { backgroundModels: { ...settings.backgroundModels, [caller]: routed } };
		await waitFor(() => expect(api.saveGeneralSettings).toHaveBeenCalledWith({ ...settings, ...patch }));
	});
	it("runs the pre-push review on its own model, shown as the Reviewer's until one is picked", async () => {
		const cheap = { ...gateway, id: 'openrouter/acme/cheap', name: 'Cheap' };
		const reviewer = { model: gateway.id, reasoning: 'high' };
		page({ ...general, agentModels: { ...general.agentModels, reviewer } }, [gateway, cheap]);
		expect(await screen.findByText("Reviewer's model")).toBeTruthy();
		fireEvent.click(screen.getByRole('switch', { name: 'Pre-push reviewer uses its own model' }));
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));
		await waitFor(() => expect(api.saveGeneralSettings).toHaveBeenCalledTimes(1));
		const saved = api.saveGeneralSettings.mock.calls[0]![0].agentModels;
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
		expect(api.saveGeneralSettings).not.toHaveBeenCalled();
	});
	it('keeps Reply check, Pull request briefs and Second opinion off until turned on', async () => {
		const gatewayModel = { id: 'openrouter/acme/model', name: 'Gateway', vendor: 'Acme', description: '', createdAt: 0, contextLength: 128000, maxOutput: null, price: { input: 1, output: 2 }, vision: true, reasoning: [], defaultReasoning: null };
		page(general, [gatewayModel]);
		for (const title of ['Reply check', 'Pull request briefs', 'Second opinion']) expect((await screen.findByRole('switch', { name: title })).getAttribute('aria-checked')).toBe('false');
		fireEvent.click(screen.getByRole('switch', { name: 'Reply check' }));
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));
		await waitFor(() => expect(api.saveGeneralSettings).toHaveBeenCalledTimes(1));
		expect(api.saveGeneralSettings.mock.calls[0]![0].backgroundModels.replyCheck).toBe('openrouter/acme/model');
		expect(api.saveGeneralSettings.mock.calls[0]![0].backgroundModels.secondOpinion).toBeNull();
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
		await waitFor(() => expect(api.saveGeneralSettings).toHaveBeenCalledWith({ ...settings, agentModels: { ...settings.agentModels, explorer: { model: `${base.id}[1m][fast]`, reasoning: 'low' } } }));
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
		expect(api.saveGeneralSettings).not.toHaveBeenCalled();
		expect(screen.getByText('Unsaved changes')).toBeTruthy();

		fireEvent.click(save);
		await waitFor(() =>
			expect(api.saveGeneralSettings).toHaveBeenCalledWith({ ...general, planMode: true, visualReplies: 'more', compactAt: null, claudeCodeCompactAt: 400_000 }),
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
		await waitFor(() => expect(api.saveGeneralSettings).toHaveBeenCalledWith({ ...settings, prePushReview: false, fixSeverities: ['critical', 'high', 'low'] }));
	});

	it('puts the page back as saved on Cancel', async () => {
		page();
		const codeMode = await screen.findByRole('switch', { name: 'Code mode' });
		fireEvent.click(codeMode);
		expect(codeMode.getAttribute('aria-checked')).toBe('true');
		fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
		expect(codeMode.getAttribute('aria-checked')).toBe('false');
		expect(screen.queryByText('Unsaved changes')).toBeNull();
		expect(api.saveGeneralSettings).not.toHaveBeenCalled();
	});

	it('picks the image model the agent draws with, by maker, or leaves the default', async () => {
		page();
		const picker = await screen.findByRole('button', { name: 'Default · GPT Image 2.5 Flare' });
		fireEvent.pointerDown(picker, { button: 0, ctrlKey: false });
		fireEvent.keyDown(await screen.findByRole('menuitem', { name: /Google/ }), { key: 'ArrowRight' });
		fireEvent.click(await screen.findByRole('menuitem', { name: 'Gemini 3.1 Flash Image' }));
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));
		await waitFor(() => expect(api.saveGeneralSettings).toHaveBeenCalledWith({ ...general, imageModel: 'openrouter/google/gemini-3.1-flash-image' }));
		expect(await screen.findByRole('button', { name: 'Gemini 3.1 Flash Image' })).toBeTruthy();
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
			expect(api.saveGeneralSettings).toHaveBeenCalledWith({ ...settings, backgroundReasoning: { webDigest: null, vision: null, compaction: 'low', replyCheck: null, reviewBrief: null, secondOpinion: null } }),
		);
	});

	it('says an image model needs an OpenRouter or Gemini API key when there is none', async () => {
		api.imageModels.mockResolvedValueOnce({ available: false, default: 'openrouter/openai/gpt-image-2.5-flare', models: [] });
		page();
		expect(await screen.findByText('Needs an OpenRouter or Gemini API key')).toBeTruthy();
	});
});
