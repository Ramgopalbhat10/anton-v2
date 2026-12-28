import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { setPendingPrompt } from '@/lib/pending-prompt';
import { renderWithQueries } from './render';

const mocks = vi.hoisted(() => ({ mutate: vi.fn(), navigate: vi.fn() }));
const api = vi.hoisted(() => ({
	modelEndpoints: vi.fn(async () => ({ endpoints: [] })),
	artifacts: vi.fn(async () => ({ artifacts: Array.from({ length: 5 }, (_, i) => ({
		sessionId: 's1', path: i === 1 ? 'reports/summary.pdf' : `preview-${i}.html`, title: `Preview ${i}`, size: 1024, mtimeMs: Date.now() - i * 1000,
	})) })),
	projects: vi.fn(),
	sessions: vi.fn(),
	profile: vi.fn(async () => ({ name: 'Ada Lovelace' })),
	// A server that can run tasks: Home shows the composer, and the Settings nav no count by Connections.
	setup: vi.fn(async () => ({ slots: [], plans: ['ChatGPT plan'], canRunTasks: true })),
	models: vi.fn(),
	generalSettings: vi.fn(),
	branches: vi.fn(),
	commands: vi.fn(),
	subscriptions: vi.fn(async () => ({ subscriptions: [] })),
	connectors: vi.fn(async () => ({ accounts: [], mailboxes: [], mcpServers: [], composio: { configured: false, accounts: [] } })),
	plugins: vi.fn(async () => ({ marketplaces: ['example/skills'], plugins: [] })),
	catalog: vi.fn(async () => ({ entries: [{ id: 'demo', name: 'frontend-design', description: 'Design interfaces', installed: false }] })),
	installPlugin: vi.fn(async () => ({ plugins: [{ id: 'demo', enabled: true, skills: [{ name: 'frontend-design', active: true }] }] })),
	wakeDraft: vi.fn(async () => ({ waking: true })),
	releaseDraft: vi.fn(async () => ({ released: true })),
	projectFiles: vi.fn(async (id: string, branch: string) => ({
		paths: id === 'p2' ? ['other/repo.ts'] : branch === 'feature/ui' ? ['feature/view.ts'] : ['src/server.ts', 'README.md'],
	})),
}));
vi.mock('@/lib/api', async (original) => ({ ...(await original<typeof import('@/lib/api')>()), api }));
vi.mock('@tanstack/react-router', async (original) => ({ ...(await original<typeof import('@tanstack/react-router')>()), useNavigate: () => mocks.navigate }));
vi.mock('@/lib/create-chat', () => ({ useCreateChat: () => mocks.mutate }));
const { Launcher } = await import('@/components/pages/launcher');
const viewer = await import('@/lib/viewer');

function setup(empty = false) {
	return renderWithQueries(<Launcher />, [
		[
			['projects'],
			{
				projects: empty ? [] : [
					{ id: 'p1', repoFullName: 'acme/demo', defaultBranch: 'main' },
					{ id: 'p2', repoFullName: 'acme/other', defaultBranch: 'main' },
				],
			},
		],
		[['sessions'], { sessions: [] }],
		[['models'], { models: [], default: '' }],
		[['general-settings'], { reasoning: null, planMode: false }],
		[['branches', 'p1'], { branches: ['main', 'feature/ui'] }],
		[['branches', 'p2'], { branches: ['main'] }],
		[['commands'], { commands: [{ name: 'review', prompt: 'Review the branch for bugs.' }] }],
	]);
}

describe('first run', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		localStorage.clear();
		sessionStorage.clear();
	});
	const button = (name: string) => screen.getByRole('button', { name });
	const next = () => userEvent.click(button('Continue'));

	it('requires a provider, resumes after sign-in, installs a skill and only sends on explicit submit', async () => {
		api.setup.mockResolvedValueOnce({ slots: [], plans: [], canRunTasks: false });
		const first = setup(true);
		await userEvent.click(await screen.findByRole('radio', { name: /Design interfaces/ }, { timeout: 5000 }));
		await next();
		expect(button('Continue').hasAttribute('disabled')).toBe(true);
		expect(screen.queryByRole('textbox')).toBeNull();
		first.unmount();
		const second = setup();
		await screen.findByText('ChatGPT plan');
		await next();
		await screen.findByRole('button', { name: 'Figma (suggested)' });
		second.unmount();
		setup();
		await screen.findByText('Connect your tools');
		await next();
		await userEvent.click(await screen.findByRole('button', { name: 'Install frontend-design' }));
		await screen.findByText('Installed');
		expect(api.installPlugin).toHaveBeenCalledWith({ marketplace: 'example/skills', name: 'frontend-design' });
		await next();
		await userEvent.click(button('Start a chat'));
		expect(screen.getByRole('textbox').textContent).toContain('Sketch a dashboard');
		expect(mocks.mutate).not.toHaveBeenCalled();
		expect(api.wakeDraft).not.toHaveBeenCalled();
		await userEvent.type(screen.getByRole('textbox'), ' Include filters.');
		await userEvent.click(button('Start chat'));
		await waitFor(() => expect(mocks.mutate).toHaveBeenCalledWith(expect.objectContaining({ projectId: undefined, prompt: expect.stringMatching(/^Sketch a dashboard.*Include filters\.$/) })));
		expect(sessionStorage.getItem('anton.onboarding')).toBeNull();
	});

	it('offers setup with a preconfigured model on an empty server, and remembers skipping', async () => {
		const first = setup(true);
		await userEvent.click(await screen.findByRole('button', { name: 'Skip personalization' }));
		expect(screen.queryByText('Your first prompt')).toBeNull();
		await userEvent.click(button('Skip setup'));
		expect(screen.getByRole('textbox').textContent).toBe('');
		first.unmount();
		setup(true);
		await screen.findByRole('button', { name: 'Guided setup' });
		expect(screen.queryByText('What do you want to do first?')).toBeNull();
	});

	it('opens the composer directly for a configured workspace with existing projects', async () => {
		setup();
		await screen.findByRole('textbox');
		expect(screen.queryByText('What do you want to do first?')).toBeNull();
	});
});

describe('new task composer', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		localStorage.clear();
		localStorage.setItem('anton.onboarding', 'done');
	});
	it('opens incognito from an icon-only action', async () => {
		setup();
		const button = screen.getByRole('button', { name: 'Start a chat that keeps nothing' });
		expect(button.textContent).toBe('');
		expect(button.className).toContain('sg-icon-btn');
		await userEvent.click(button);
		expect(mocks.navigate).toHaveBeenCalledWith({ to: '/incognito' });
	});
	it('shares one draft, branch, attachment and sandbox across Home and Explore', async () => {
		setup();
		const box = screen.getByRole('textbox');
		await userEvent.click(screen.getByRole('button', { name: 'Branch: main' }));
		await userEvent.click(screen.getByRole('menuitem', { name: 'feature/ui' }));
		fireEvent.drop(box.closest('form')!, { dataTransfer: { files: [new File(['notes'], 'notes.txt')], types: ['Files'] } });
		await screen.findByText('notes.txt');
		await userEvent.type(box, 'My changes');
		expect(api.artifacts).not.toHaveBeenCalled();
		await userEvent.click(await screen.findByRole('button', { name: 'Explore all' }));
		await screen.findByText('Start from scratch', {}, { timeout: 5000 });
		expect(screen.getByRole('tab', { name: 'Explore', selected: true })).toBeTruthy();
		expect(screen.getByRole('textbox')).toBe(box);
		expect(screen.getByText('notes.txt')).toBeTruthy();
		await userEvent.click(screen.getByRole('button', { name: /^Map a codebase/ }));
		await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
		expect(box.textContent).toBe('My changes');
		await userEvent.click(screen.getByRole('button', { name: /^Release notes/ }));
		await userEvent.click(screen.getByRole('button', { name: 'Add to draft' }));
		await waitFor(() => expect(document.activeElement).toBe(box));
		await userEvent.click(screen.getByRole('tab', { name: 'Home' }));
		expect(screen.getByRole('textbox')).toBe(box);
		expect(api.wakeDraft).toHaveBeenCalledTimes(1);
		expect(api.releaseDraft).not.toHaveBeenCalled();
		expect(mocks.mutate).not.toHaveBeenCalled();
		await userEvent.click(screen.getByRole('button', { name: 'Start task' }));
		expect(mocks.mutate).toHaveBeenCalledWith(expect.objectContaining({
			prompt: expect.stringMatching(/^My changes\n\nDraft release notes/), branch: 'feature/ui', projectId: 'p1',
			files: [expect.objectContaining({ name: 'notes.txt' })],
		}));
	});
	it('fills a general task, protects an existing draft and leaves scratch prompts editable', async () => {
		setup(true);
		const box = await screen.findByRole('textbox');
		await userEvent.click(await screen.findByRole('button', { name: /^Release notes/ }));
		expect(box.textContent).toContain('Turn the changes below into release notes');
		await userEvent.click(screen.getByRole('tab', { name: 'Home' }));
		await userEvent.keyboard('{ArrowRight}');
		await userEvent.click(await screen.findByRole('button', { name: 'Diagram' }));
		await userEvent.click(screen.getByRole('button', { name: 'Replace draft' }));
		await waitFor(() => expect(document.activeElement).toBe(box));
		await userEvent.keyboard('checkout');
		expect(box.textContent).toBe('Draw a diagram of checkout');
		expect(mocks.mutate).not.toHaveBeenCalled();
		expect(api.wakeDraft).not.toHaveBeenCalled();
	});
	it('moves focus into recent artifacts, lets the draft dialog handle Escape first, and restores the card on close', async () => {
		const { OutputViewerHost } = await import('@/components/content/output-viewer');
		const router = createRouter({ routeTree: createRootRoute({ component: OutputViewerHost }), history: createMemoryHistory({ initialEntries: ['/'] }) });
		try {
			setup();
			renderWithQueries(<RouterProvider router={router} />);
			await userEvent.click(screen.getByRole('tab', { name: 'Explore' }));
			await screen.findByText('Preview 0');
			expect(screen.queryByText('Preview 4')).toBeNull();
			expect(document.querySelector('iframe')).toBeNull();
			await userEvent.click(screen.getByRole('radio', { name: 'List' }));
			expect(screen.getByRole('radio', { name: 'List', checked: true })).toBeTruthy();
			const card = screen.getByRole('button', { name: /^Preview 1/ });
			card.focus();
			await userEvent.keyboard('{Enter}');
			const sheet = await screen.findByRole('complementary', { name: 'Viewing summary.pdf' });
			expect(within(sheet).getByText('2 of 4')).toBeTruthy();
			expect(document.activeElement).toBe(within(sheet).getByRole('button', { name: 'Close' }));
			await userEvent.type(screen.getByRole('textbox'), 'Keep this draft');
			await userEvent.click(screen.getByRole('button', { name: 'Code' }));
			await screen.findByRole('dialog', { name: 'Use this prompt?' });
			await userEvent.keyboard('{ArrowRight}{Escape}');
			expect(screen.queryByRole('dialog')).toBeNull();
			expect(screen.getByRole('complementary', { name: 'Viewing summary.pdf' })).toBe(sheet);
			expect(screen.getByRole('textbox').textContent).toBe('Keep this draft');
			await userEvent.click(within(sheet).getByRole('button', { name: 'Close' }));
			await waitFor(() => expect(document.activeElement).toBe(card));
			expect(mocks.navigate).not.toHaveBeenCalled();
		} finally {
			viewer.closeViewer();
		}
	});
	it('uses command and file chips and submits the expanded command with the original file path', async () => {
		setup();
		const box = screen.getByRole('textbox');
		await userEvent.type(box, '/rev');
		await screen.findByRole('option', { name: /\/review/ });
		await userEvent.keyboard('{Tab}');
		expect(screen.getByLabelText('Command /review')).toBeTruthy();
		await userEvent.keyboard('Check @serv');
		await screen.findByRole('option', { name: /server.ts/ });
		await userEvent.keyboard('{Tab}');
		expect(screen.getByLabelText('File src/server.ts').textContent).toBe('@server.ts');
		expect(screen.getByLabelText('File src/server.ts').getAttribute('title')).toBe('src/server.ts');
		expect(api.projectFiles).toHaveBeenCalledWith('p1', 'main');
		await userEvent.keyboard('{Control>}{Enter}{/Control}');
		await waitFor(() =>
			expect(mocks.mutate).toHaveBeenCalledWith(
				expect.objectContaining({ projectId: 'p1', branch: 'main', prompt: 'Review the branch for bugs.\n\nCheck @src/server.ts' }),
			),
		);
	});
	it('wakes a sandbox for the task as its prompt is typed, and starts the task under that id', async () => {
		setup();
		await waitFor(() => expect(screen.getByRole('button', { name: /Start task/ })).toBeTruthy());
		expect(api.wakeDraft).not.toHaveBeenCalled();
		await userEvent.type(screen.getByRole('textbox'), 'Fix the flaky upload test');
		await waitFor(() => expect(api.wakeDraft).toHaveBeenCalledTimes(1));
		const [projectId, taskId, branch] = api.wakeDraft.mock.calls[0] as unknown as [string, string, string];
		expect([projectId, branch]).toEqual(['p1', 'main']);
		await userEvent.keyboard('{Control>}{Enter}{/Control}');
		await waitFor(() => expect(mocks.mutate).toHaveBeenCalledWith(expect.objectContaining({ id: taskId, projectId: 'p1' })));
	});
	it('lets the woken sandbox go when the prompt is cleared', async () => {
		setup();
		const box = screen.getByRole('textbox');
		await userEvent.type(box, 'Something');
		await waitFor(() => expect(api.wakeDraft).toHaveBeenCalledTimes(1));
		const taskId = (api.wakeDraft.mock.calls[0] as unknown as [string, string])[1];
		await userEvent.clear(box);
		await waitFor(() => expect(api.releaseDraft).toHaveBeenCalledWith(taskId));
	});
	it('starts the task with the provider routing picked in the model picker', async () => {
		const gateway = { id: 'openrouter/test/model', name: 'Test model', vendor: 'Test', description: '', createdAt: 0, contextLength: 128000, maxOutput: null, price: { input: 1, output: 2 }, vision: false, reasoning: [], defaultReasoning: 'off' };
		renderWithQueries(<Launcher />, [
			[['projects'], { projects: [] }],
			[['sessions'], { sessions: [] }],
			[['models'], { models: [gateway], default: gateway.id }],
			[['general-settings'], { reasoning: null, planMode: false }],
			[['commands'], { commands: [] }],
		]);
		await userEvent.click(screen.getByRole('button', { name: /^Model and reasoning/ }));
		await userEvent.click(await screen.findByRole('button', { name: 'Routing: Auto' }));
		await userEvent.click(screen.getByRole('button', { name: /Throughput/ }));
		await userEvent.keyboard('{Escape}');
		await userEvent.type(screen.getByRole('textbox'), 'Hello');
		await userEvent.keyboard('{Control>}{Enter}{/Control}');
		await waitFor(() => expect(mocks.mutate).toHaveBeenCalledWith(expect.objectContaining({ model: gateway.id, route: { sort: 'throughput' } })));
	});
	it('inherits a routed default without leaking it after switching to a plan model', async () => {
		const gateway = { id: 'openrouter/test/model', name: 'Gateway', vendor: 'Test', description: '', createdAt: 0, contextLength: 128000, maxOutput: null, price: { input: 1, output: 2 }, vision: false, reasoning: [], defaultReasoning: 'off' };
		renderWithQueries(<Launcher />, [
			[['projects'], { projects: [] }], [['sessions'], { sessions: [] }],
			[['models'], { models: [gateway, { ...gateway, id: 'openai/plan', name: 'Plan', subscription: 'ChatGPT' }], default: `${gateway.id}#sort=price` }],
			[['general-settings'], { reasoning: null, planMode: false }], [['commands'], { commands: [] }],
		]);
		await userEvent.click(screen.getByRole('button', { name: /^Model and reasoning/ }));
		expect(await screen.findByRole('button', { name: 'Routing: Price' })).toBeTruthy();
		await userEvent.click(screen.getByRole('option', { name: /Plan/ }));
		await userEvent.keyboard('{Escape}');
		await userEvent.type(screen.getByRole('textbox'), 'Hello');
		await userEvent.keyboard('{Control>}{Enter}{/Control}');
		await waitFor(() => expect(mocks.mutate).toHaveBeenCalledWith(expect.objectContaining({ model: 'openai/plan', route: null })));
	});
	it('keeps Enter as a newline and submits only with the modifier shortcut', async () => {
		setup();
		await userEvent.type(screen.getByRole('textbox'), 'First line');
		await userEvent.keyboard('{Enter}Second line');
		expect(mocks.mutate).not.toHaveBeenCalled();
		await userEvent.keyboard('{Control>}{Enter}{/Control}');
		await waitFor(() => expect(mocks.mutate).toHaveBeenCalledWith(expect.objectContaining({ prompt: 'First line\nSecond line' })));
	});
	it('refreshes file suggestions when the chosen branch or repository changes', async () => {
		setup();
		const box = screen.getByRole('textbox');
		await userEvent.type(box, '@');
		await screen.findByRole('option', { name: /server.ts/ });
		await userEvent.click(screen.getByRole('button', { name: /^Branch: main/ }));
		await userEvent.click(screen.getByRole('menuitem', { name: 'feature/ui' }));
		await screen.findByRole('option', { name: /view.ts/ });
		expect(screen.queryByRole('option', { name: /server.ts/ })).toBeNull();
		await userEvent.click(screen.getByRole('button', { name: /^Repository: acme\/demo/ }));
		await userEvent.click(screen.getByRole('menuitem', { name: 'acme/other' }));
		await screen.findByRole('option', { name: /repo.ts/ });
		expect(screen.queryByRole('option', { name: /view.ts/ })).toBeNull();
		expect(api.projectFiles).toHaveBeenCalledWith('p2', 'main');
	});
	it('starts a chat with no repository: no branch or plan mode, and the choice is remembered', async () => {
		const { unmount } = setup();
		expect(screen.getByRole('button', { name: /^Plan mode/ })).toBeTruthy();
		expect(screen.queryByLabelText('How a task runs')).toBeNull();
		await userEvent.click(screen.getByRole('button', { name: /^Repository: acme\/demo/ }));
		await userEvent.click(screen.getByRole('menuitem', { name: /General task|Task type: general task/ }));
		expect(screen.getByRole('button', { name: /General task|Task type: general task/ })).toBeTruthy();
		expect(screen.queryByRole('button', { name: /^Branch: main/ })).toBeNull();
		expect(screen.queryByRole('button', { name: /^Plan mode/ })).toBeNull();
		expect(screen.queryByLabelText('How a chat runs')).toBeNull();
		expect(screen.queryByRole('group', { name: 'Ways to begin' })).toBeNull();
		await userEvent.type(screen.getByRole('textbox'), 'What is new in React 19?');
		await userEvent.click(screen.getByRole('button', { name: 'Start chat' }));
		await waitFor(() =>
			expect(mocks.mutate).toHaveBeenCalledWith(expect.objectContaining({ projectId: undefined, branch: undefined, planMode: false, prompt: 'What is new in React 19?' })),
		);
		unmount();
		// The real create remembers it; the next New task starts as a chat too, and a repo can be picked back.
		localStorage.setItem('anton.project', 'none');
		setup();
		expect(screen.getByRole('button', { name: 'Start chat' })).toBeTruthy();
		await userEvent.click(screen.getByRole('button', { name: /General task|Task type: general task/ }));
		await userEvent.click(screen.getByRole('menuitem', { name: 'acme/demo' }));
		expect(screen.getByRole('button', { name: 'Start task' })).toBeTruthy();
		expect(screen.getByRole('button', { name: /^Branch: main/ })).toBeTruthy();
	});
	it('takes images and any other files, pasted, dropped or picked, and starts the task with them', async () => {
		setup();
		const box = screen.getByRole('textbox');
		fireEvent.paste(box, { clipboardData: { files: [new File(['png'], 'image.png', { type: 'image/png' })], getData: () => '' } });
		const form = box.closest('form')!;
		fireEvent.drop(form, { dataTransfer: { files: [new File(['xlsx'], 'sales.xlsx')], types: ['Files'] } });
		expect(await screen.findByText('sales.xlsx')).toBeTruthy();
		await screen.findByRole('button', { name: /^Remove pasted-\d+\.png$/ });
		await userEvent.type(box, 'Chart the sales');
		await userEvent.click(screen.getByRole('button', { name: 'Start task' }));
		await waitFor(() => expect(mocks.mutate).toHaveBeenCalled());
		const input = mocks.mutate.mock.calls[0]![0];
		expect(input.prompt).toBe('Chart the sales');
		expect(input.images).toEqual([expect.objectContaining({ mimeType: 'image/png', data: btoa('png') })]);
		expect(input.files).toEqual([expect.objectContaining({ name: 'sales.xlsx' })]);
	});

	it('keeps a prompt with more secrets than a chat can have until one is removed, then sends it', async () => {
		setup();
		await userEvent.type(screen.getByRole('textbox'), 'Try the API');
		await userEvent.click(screen.getByRole('button', { name: 'Add files, secrets and connectors' }));
		await userEvent.click(await screen.findByRole('menuitem', { name: /Secrets for this chat/ }));
		const lines = Array.from({ length: 51 }, (_, i) => `S${i}=value`).join('\n');
		fireEvent.paste(await screen.findByLabelText('Name'), { clipboardData: { getData: () => lines, files: [] } });
		expect((await screen.findByRole('alert')).textContent).toBe('A chat can have up to 50 secrets. Remove 1.');
		expect(screen.getByRole('button', { name: 'Start task', hidden: true }).hasAttribute('disabled')).toBe(true);
		fireEvent.submit(document.querySelector('.home-composer')!);
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(mocks.mutate).not.toHaveBeenCalled();
		await userEvent.click(screen.getByRole('button', { name: 'Remove S50' }));
		await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
		fireEvent.submit(document.querySelector('.home-composer')!);
		await waitFor(() => expect(mocks.mutate).toHaveBeenCalledTimes(1));
		const [chat] = mocks.mutate.mock.calls[0]!;
		expect(chat.prompt).toBe('Try the API');
		expect(Object.keys(chat.secrets)).toHaveLength(50);
	});

	it('prefills the homepage composer from a pending home prompt and consumes it once', async () => {
		const starter = 'Build an interactive analytics dashboard web app.';
		setPendingPrompt('home', starter);
		setup();
		expect(screen.getByRole('textbox').textContent).toBe(starter);
		expect(sessionStorage.getItem('anton.pending.home')).toBeNull();
	});
});
