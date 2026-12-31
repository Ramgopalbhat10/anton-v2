import { QueryClientProvider } from '@tanstack/react-query';
import type { AgentSendResult, FlueConversationMessage, UseFlueAgentResult } from '@flue/react';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithQueries, session } from './render';

const api = vi.hoisted(() => ({
	editSession: vi.fn(),
	session: vi.fn(async (id: string): Promise<import('@/lib/api/sessions').Session> => ({
		id,
		projectId: 'p1',
		repo: 'acme/demo',
		title: 'Task',
		model: 'openrouter/test/model',
		reasoning: null,
		branch: 'anton/task-s1',
		baseBranch: 'main',
		baseSha: 'abc',
		status: 'stopped',
		working: false,
		workspace: false,
		planMode: false,
		prUrl: null,
		errorMessage: null,
		checkpointAt: null,
		createdAt: '2026-10-03T00:00:00Z',
		pinnedAt: null,
		pullRequest: null,
		usage: { inputTokens: 0, outputTokens: 0, cost: 0 },
		lastInput: null,
		lastInputAt: null,
		asking: null,
		plan: null,
	})),
	changes: vi.fn(async () => ({ patch: '', source: 'saved' })),
	health: vi.fn(async () => ({ ok: true, openRouter: true })),
	budget: vi.fn(async () => ({ limits: { dailyUsd: null, taskUsd: null }, today: 0, task: 0, blocked: null })),
	models: vi.fn(async () => ({ models: [], default: '' })),
	stopAgent: vi.fn(),
	stopSubagent: vi.fn(async () => undefined),
	commands: vi.fn(async () => ({ commands: [] })),
	sessionSkills: vi.fn(async () => ({ skills: [] })),
	subagents: vi.fn(async (): Promise<{ runs: unknown[] }> => ({ runs: [] })),
	scripts: vi.fn(async (): Promise<{ scripts: Record<string, unknown[]> }> => ({ scripts: {} })),
	now: vi.fn(async (): Promise<{ now: unknown }> => ({ now: null })),
	joins: vi.fn(async (): Promise<{ joins: unknown[] }> => ({ joins: [] })),
	waiting: vi.fn(async (): Promise<{ messages: unknown[] }> => ({ messages: [] })),
	fallbackModel: vi.fn(async (): Promise<{ fallback: { model: string; name: string } | null }> => ({ fallback: null })),
	switchToFallbackModel: vi.fn(async () => ({})),
	files: vi.fn(async () => ({ source: 'live', at: null, paths: ['src/app.ts'], changes: [] })),
	settledReply: vi.fn(async (): Promise<{ metadata: Record<string, unknown> | null }> => ({ metadata: null })),
	wakeSession: vi.fn(async () => undefined),
	usage: vi.fn(async () => ({ since: '', today: 0, month: 0, byRepo: [], byModel: [], daily: [] })),
	connectors: vi.fn(async () => ({ accounts: [], mailboxes: [], mcpServers: [], composio: { configured: false, enabled: false, accounts: [] } })),
	runners: vi.fn(async () => ({ sandbox: 'modal', host: true })),
	subscriptions: vi.fn(async () => ({ subscriptions: [] })),
	artifacts: vi.fn(async () => ({ artifacts: [] })),
	storedOutputs: vi.fn(async () => ({ outputs: [] })),
	todos: vi.fn(async () => ({ list: null })),
	skillUsage: vi.fn(async () => ({ uses: [] })),
}));
vi.mock('@/lib/api', async (original) => ({ ...(await original<typeof import('@/lib/api')>()), api }));
// The thread is shown without a router here; a page's link to Artifacts is a plain link to where it goes.
vi.mock('@tanstack/react-router', async (original) => ({
	...(await original<typeof import('@tanstack/react-router')>()),
	// The file viewer closes when the page changes; here there is one page.
	useRouterState: ({ select }: { select: (state: { location: { pathname: string } }) => unknown }) => select({ location: { pathname: '/agents/s1' } }),
	Link: ({ to, params, search, ...rest }: { to: string; params?: Record<string, string>; search?: Record<string, string> } & Record<string, unknown>) => {
		const href = `${Object.entries(params ?? {}).reduce((path, [key, value]) => path.replace(`$${key}`, value), to)}${search ? `?${new URLSearchParams(search)}` : ''}`;
		return <a href={href} {...rest} />;
	},
}));

const { Thread } = await import('@/components/thread/thread');
const { OutputViewerHost } = await import('@/components/content/output-viewer');
const { closeViewer } = await import('@/lib/viewer');
const { setPendingPrompt } = await import('@/lib/pending-prompt');
const { addToComposer } = await import('@/lib/composer-inbox');
const { forgetOpeningPrompt, openingPrompt } = await import('@/lib/starting');
const { taskStatus } = await import('@/lib/working');
const { clearStopped } = await import('@/lib/stopped');
const { setShowPreview } = await import('@/lib/show-preview');
const { useLiveUpdates } = await import('@/lib/live-updates');
const { clearShowStateForTest } = await import('@/lib/show-state');
const { applyTheme } = await import('@/lib/theme');
const { frameUrl, HtmlFrame } = await import('@/components/content/html-frame');

const user = (id: string, text: string) => ({ id, role: 'user', purpose: 'user', display: 'visible', parts: [{ type: 'text', text }] });
const assistant = (id: string, parts: unknown[]) => ({ id, role: 'assistant', purpose: 'assistant', display: 'visible', parts });
const tool = (toolName: string, input: unknown, output?: unknown) => ({
	type: 'dynamic-tool',
	toolName,
	toolCallId: `${toolName}-1`,
	input,
	state: output === undefined ? 'input-available' : 'output-available',
	output,
});

const receipt: AgentSendResult = { streamUrl: 'stream', offset: '0', submissionId: 'sub', uid: 'uid' };

function agent(messages: unknown[], patch: Partial<UseFlueAgentResult> = {}): UseFlueAgentResult {
	return {
		messages: messages as FlueConversationMessage[],
		status: 'idle',
		historyReady: true,
		settlements: [],
		sendMessage: vi.fn(async () => receipt),
		...patch,
	} as unknown as UseFlueAgentResult;
}

function show(flue: UseFlueAgentResult, patch = {}, models: Array<{ id: string; name: string; vendor: string; vision?: boolean; reasoning: string[] }> = []) {
	return renderWithQueries(<Thread sessionId="s1" agent={flue} />, [
		[['session', 's1'], session(patch)],
		[['health'], { ok: true, openRouter: true }],
		[['budget', 's1'], { limits: { dailyUsd: null, taskUsd: null }, today: 0, task: 0, blocked: null }],
		[['models'], { models, default: '' }],
	]);
}

describe('Thread', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		api.waiting.mockResolvedValue({ messages: [] });
		api.joins.mockResolvedValue({ joins: [] });
		forgetOpeningPrompt('s1');
	});

	it('leaves breathing room between the end of the conversation and the composer', () => {
		const view = show(agent([user('u1', 'Go'), assistant('a1', [{ type: 'text', text: 'Done' }])]));
		const rows = view.container.querySelector('.thread-rows');
		expect(rows?.parentElement?.className).toContain('pb-5');
	});

	it('animates one header from submission through tools, text and usage, then leaves a static mark', async () => {
		const view = show(agent([user('u1', 'Go')], { status: 'submitted' }));
		const update = (flue: UseFlueAgentResult) => view.rerender(<QueryClientProvider client={view.client}><Thread sessionId="s1" agent={flue} /></QueryClientProvider>);
		expect(screen.getAllByRole('status', { name: 'Anton is working' })).toHaveLength(1);
		for (const parts of [[], [tool('bash', { command: 'ls' })], [tool('bash', { command: 'ls' }, { output: 'ok' }), { type: 'text', text: 'Writing the final answer', state: 'streaming' }]]) {
			update(agent([user('u1', 'Go'), assistant('a1', parts)], { status: 'streaming' }));
			expect(screen.getAllByRole('status', { name: 'Anton is working' })).toHaveLength(1);
			expect(view.container.querySelector('.group\\/reply .anton-working')).toBeTruthy();
		}
		const done = { ...assistant('a1', [{ type: 'text', text: 'The whole answer', state: 'done' }]), metadata: { usage: { inputTokens: 1, outputTokens: 1, cost: 0 } } };
		update(agent([user('u1', 'Go'), done], { status: 'streaming' }));
		expect(screen.getByRole('status', { name: 'Anton is working' })).toBeTruthy();
		update(agent([user('u1', 'Go'), done]));
		await waitFor(() => expect(screen.queryByRole('status', { name: 'Anton is working' })).toBeNull());
		expect(screen.getByText('The whole answer')).toBeTruthy();
		expect(view.container.querySelector('.group\\/reply .anton-logo')).toBeTruthy();
	});

	it.each([['error', false], ['error', true], ['failed', false], ['failed', true], ['aborted', false], ['aborted', true]] as const)('stops the icon on %s (partial reply: %s)', async (outcome, partial) => {
		const before = [user('u1', 'Go'), ...(partial ? [assistant('a1', [{ type: 'text', text: 'Partial answer', state: 'streaming' }])] : [])];
		const view = show(agent(before, { status: partial ? 'streaming' : 'submitted' }));
		if (outcome === 'aborted') {
			api.stopAgent.mockResolvedValueOnce(undefined);
			fireEvent.click(screen.getByRole('button', { name: 'Stop the agent' }));
			await waitFor(() => expect(api.stopAgent).toHaveBeenCalledWith('s1'));
		}
		const messages = outcome === 'error' ? before : [...before, { id: 'settled', role: 'system', display: 'visible', parts: [], settlement: { outcome } }];
		view.rerender(<QueryClientProvider client={view.client}><Thread sessionId="s1" agent={agent(messages, { status: outcome === 'error' ? 'error' : 'idle', error: new Error('Disconnected') })} /></QueryClientProvider>);
		await waitFor(() => expect(screen.queryByRole('status', { name: 'Anton is working' })).toBeNull());
		if (outcome === 'error') expect(screen.getByText(/Disconnected/)).toBeTruthy();
		if (partial) expect(screen.getByText('Partial answer')).toBeTruthy();
	});

	it('does not animate history when submitting a follow-up without usage metadata', () => {
		const done = { ...assistant('a1', [{ type: 'text', text: 'Earlier reply' }]), submissionId: 'sub-1' };
		const view = show(agent([done, user('u2', 'Next')], { status: 'submitted', settlements: [{ submissionId: 'sub-1', outcome: 'completed' }] }));
		expect(screen.getAllByRole('status', { name: 'Anton is working' })).toHaveLength(1);
		expect(view.container.querySelector('.group\\/reply .anton-working')).toBeNull();
	});

	it('keeps the single working icon on the first segment when a message joins the reply', async () => {
		api.joins.mockResolvedValueOnce({ joins: [{ text: 'Are you stuck?', afterTool: 'bash-1', final: false, at: new Date().toISOString() }] });
		const reply = { ...assistant('a1', [tool('bash', { command: 'npm test' }, { output: 'ok' }), { type: 'text', text: 'Still working', state: 'streaming' }]), submissionId: 'sub-1' };
		const view = show(agent([user('u1', 'Go'), reply, { ...user('u2', 'Are you stuck?'), submissionId: 'sub-2' }], { status: 'streaming' }));
		await screen.findByText('Sent while Anton worked, read here');
		expect(view.container.querySelectorAll('.group\\/reply')).toHaveLength(2);
		expect(screen.getAllByRole('status', { name: 'Anton is working' })).toHaveLength(1);
		const mark = view.container.querySelector('.group\\/reply .anton-working');
		expect(mark).toBeTruthy();
		const whole = { ...reply, metadata: { usage: { inputTokens: 1, outputTokens: 1, cost: 0 } } };
		for (const settlements of [[], [{ submissionId: 'sub-1', outcome: 'completed' as const }, { submissionId: 'sub-2', outcome: 'completed' as const, answeredBySubmissionId: 'sub-1' }]]) {
			view.rerender(<QueryClientProvider client={view.client}><Thread sessionId="s1" agent={agent([user('u1', 'Go'), whole, { ...user('u2', 'Are you stuck?'), submissionId: 'sub-2' }], { status: 'streaming', settlements })} /></QueryClientProvider>);
			expect(screen.getAllByRole('status', { name: 'Anton is working' })).toHaveLength(1);
			expect(view.container.querySelector('.group\\/reply .anton-working')).toBe(mark);
		}
	});

	it('renders replies as markdown and steps as one card, with a link to the pull request', () => {
		show(
			agent([
				user('u1', 'Open a PR'),
				assistant('a1', [
					tool('bash', { command: 'npm test' }, { output: 'ok' }),
					tool('open_pull_request', { title: 'Fix' }, { output: { url: 'https://github.com/acme/demo/pull/7' } }),
					{ type: 'text', text: '## Done\n\n- one\n- two' },
				]),
			]),
		);
		expect(screen.getByRole('heading', { name: 'Done' })).toBeTruthy();
		expect(screen.getAllByRole('listitem')).toHaveLength(2);
		expect(screen.getByText('2 steps')).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: /Worked/ }));
		expect(screen.getByRole('link', { name: 'acme/demo/pull/7' }).getAttribute('href')).toBe('https://github.com/acme/demo/pull/7');
	});

	it('draws no step for a todo update, whether it sent the whole list or only the items that changed', () => {
		show(
			agent([
				user('u1', 'Add the flag'),
				assistant('a1', [
					tool('update_todos', { todos: [{ content: 'Add the flag', status: 'in_progress' }, { content: 'Test it', status: 'pending' }] }, { output: 'Todo list saved: 0/2 done.' }),
					tool('bash', { command: 'npm test' }, { output: 'ok' }),
					tool('update_todos', { changes: [{ item: 1, status: 'completed', evidence: 'ran it' }, { item: 2, status: 'in_progress' }] }, { output: 'Todo list saved: 1/2 done.' }),
					{ type: 'text', text: 'Added the flag.' },
				]),
			]),
		);
		// The list shows as the pill above the composer, from the saved list, not in the thread.
		expect(screen.getByText('Added the flag.')).toBeTruthy();
		expect(screen.getByText('1 step')).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: /Worked/ }));
		expect(screen.queryByText(/update_todos|Todo list saved/)).toBeNull();
	});

	it('shows the unpushed diff, bash edits too, on the composer rather than at the end of a reply', async () => {
		const patch = 'diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-old\n+new\n';
		api.changes.mockResolvedValue({ patch, source: 'saved' });
		show(agent([assistant('old', [{ type: 'text', text: 'Earlier reply' }]), user('u1', 'Change files'), assistant('a1', [tool('bash', { command: 'edit files' }, { output: 'done' }), { type: 'text', text: 'Done' }])]), { repo: 'acme/demo' });
		const chip = await screen.findByRole('button', { name: 'Changes: 1 file, 1 additions, 1 deletions' });
		fireEvent.click(chip);
		expect(within(screen.getByRole('list', { name: 'Changed files' })).getByRole('button', { name: /a.ts/ })).toBeTruthy();
		expect(screen.queryByRole('region', { name: 'Unpushed changes' })).toBeNull();
		expect(screen.queryByRole('region', { name: 'Files changed' })).toBeNull();
	});
	it('shows edited filenames on the collapsed reasoning header', () => {
		show(agent([assistant('a1', [tool('edit', { path: 'src/edited.ts', oldText: 'old', newText: 'new' }, { output: 'ok' })])]));
		const header = screen.getByRole('button', { name: /Worked/ });
		expect(header.getAttribute('aria-expanded')).toBe('false');
		expect(within(header).getByText('edited.ts')).toBeTruthy();
		fireEvent.click(header);
		expect(screen.getByText('src/edited.ts')).toBeTruthy();
	});
	it('shows the files an apply_patch call changed, as edits are shown', () => {
		const input = ['*** Begin Patch', '*** Update File: src/one.ts', '@@', '-a', '+b', '+c', '*** Add File: src/two.ts', '+x', '*** End Patch'].join('\n');
		show(agent([assistant('a1', [tool('apply_patch', { input }, { output: 'Success.' })])]));
		const header = screen.getByRole('button', { name: /Worked/ });
		expect(within(header).getByText('one.ts, two.ts').getAttribute('title')).toBe('src/one.ts, src/two.ts');
		fireEvent.click(header);
		expect(screen.getByText('src/one.ts, src/two.ts')).toBeTruthy();
		expect(screen.getByText('+3')).toBeTruthy();
		expect(screen.getByText('-1')).toBeTruthy();
	});
	it('counts the lines of every change in one edit call', () => {
		const edits = [{ oldText: 'a', newText: 'b\nc' }, { oldText: 'd\ne', newText: 'f\ng\nh' }];
		show(agent([assistant('a1', [tool('edit', { path: 'src/edited.ts', edits }, { output: 'ok' })])]));
		fireEvent.click(screen.getByRole('button', { name: /Worked/ }));
		expect(screen.getByText('+5')).toBeTruthy();
		expect(screen.getByText('-3')).toBeTruthy();
	});

	it('shows work handed to subagents as an agents card, not as steps, matched to their runs', async () => {
		api.subagents.mockResolvedValue({
			runs: [
				{
					id: 'run-1', agent: 'browser', prompt: 'Count the posts', description: null, toolCallId: 'task-1', status: 'running', startedAt: new Date().toISOString(),
					durationMs: null, model: 'gpt-6-luna', tokens: 6300, calls: 2,
					steps: [{ id: 's1', tool: 'browser', input: { action: 'click', target: 'text=Blog' }, state: 'running', at: new Date().toISOString(), durationMs: null }],
					writing: null, result: null,
				},
			],
		});
		show(agent([user('u1', 'Count the posts'), assistant('a1', [tool('task', { agent: 'browser', prompt: 'Count the posts', description: 'Count blog posts' }), tool('read', { path: 'README.md' }, { output: 'x' })])]));
		expect(await screen.findByRole('region', { name: '1 agent on this reply' })).toBeTruthy();
		expect(screen.getByText('Count blog posts')).toBeTruthy();
		expect(screen.queryByText(/Delegated to/)).toBeNull();
		// The latest step, as the thread would describe it, and the run's steps.
		expect(await screen.findByText(/Clicked/)).toBeTruthy();
		// The subagent's card counts its own step, and other tools stay in the steps card.
		expect(screen.getAllByText('1 step')).toHaveLength(2);
	});

	it('shows a proposed plan, and approving turns plan mode off before telling the agent to build', async () => {
		const flue = agent([user('u1', 'Plan it'), assistant('a1', [tool('propose_plan', { plan: '1. Change **app.ts**' }, { output: 'shown' })])]);
		const order: string[] = [];
		api.editSession.mockImplementation(async (_id: string, change: object) => {
			order.push('plan mode off');
			return session(change);
		});
		vi.mocked(flue.sendMessage).mockImplementation(async (text: string) => {
			order.push(text);
			return receipt;
		});
		show(flue, { planMode: true });
		expect(screen.getByText('app.ts').tagName).toBe('STRONG');
		fireEvent.click(screen.getByRole('button', { name: 'Approve and build' }));
		await waitFor(() => expect(order).toEqual(['plan mode off', 'Your plan is approved. Go ahead and build it.']));
		expect(api.editSession).toHaveBeenCalledWith('s1', { planMode: false });
	});

	it('offers no approval outside plan mode or while the agent works', () => {
		const messages = [user('u1', 'Plan it'), assistant('a1', [tool('propose_plan', { plan: '1. Change app.ts' }, { output: 'shown' })])];
		show(agent(messages));
		expect(screen.queryByRole('button', { name: 'Approve and build' })).toBeNull();
		show(agent(messages, { status: 'streaming' }), { planMode: true });
		expect(screen.queryByRole('button', { name: 'Approve and build' })).toBeNull();
	});

	it('offers no approval in plan mode until the last reply proposes a plan', () => {
		// Plan mode turned on in a task that has already answered: there is no plan yet.
		show(agent([user('u1', 'Fix the bug'), assistant('a1', [{ type: 'text', text: 'Fixed it.' }])]), { planMode: true });
		expect(screen.queryByRole('button', { name: 'Approve and build' })).toBeNull();
		// A reply that asks something before planning has nothing to approve either.
		show(
			agent([
				user('u1', 'Plan it'),
				assistant('a1', [tool('propose_plan', { plan: '1. Change app.ts' }, { output: 'shown' })]),
				user('u2', 'Use a queue instead'),
				assistant('a2', [{ type: 'text', text: 'Which queue should it use?' }]),
			]),
			{ planMode: true },
		);
		expect(screen.queryByRole('button', { name: 'Approve and build' })).toBeNull();
	});

	it('marks a plan approved once you approved it', () => {
		show(
			agent([
				user('u1', 'Plan it'),
				assistant('a1', [tool('propose_plan', { plan: '1. Change app.ts' }, { output: 'shown' })]),
				user('u2', 'Your plan is approved. Go ahead and build it.'),
				assistant('a2', [{ type: 'text', text: 'Built it.' }]),
			]),
		);
		expect(screen.getByText('Approved')).toBeTruthy();
	});

	it('says once, quietly, that a turn was stopped, however many messages the stop settled', () => {
		const stopped = (id: string) => ({ id, role: 'system', purpose: 'advisory', display: 'visible', parts: [{ type: 'text', text: 'Submission was aborted.' }], settlement: { outcome: 'aborted' } });
		show(agent([user('u1', 'Go'), stopped('x'), stopped('y')]));
		expect(screen.getAllByText('Stopped')).toHaveLength(1);
		expect(screen.queryByText('Submission was aborted.')).toBeNull();
	});

	it('offers a failed reply again on the default model, and says when its plan turned it away', async () => {
		api.fallbackModel.mockResolvedValue({ fallback: { model: 'openrouter/moonshotai/kimi-k2.6', name: 'Kimi K2.6' } });
		const failed = { id: 'f1', role: 'system', purpose: 'advisory', display: 'visible', parts: [{ type: 'text', text: 'Cloud Agent is not available for free users' }], settlement: { outcome: 'failed' } };
		const flue = agent([user('u1', 'Study t3code'), failed]);
		show(flue);
		expect(await screen.findByText(/plan turned this reply away/)).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Retry on Kimi K2.6' }));
		await waitFor(() => expect(flue.sendMessage).toHaveBeenCalledWith('Continue'));
		expect(api.switchToFallbackModel).toHaveBeenCalledWith('s1');
	});

	it('says a message waits for a running subagent, and stops it to have the message read now', async () => {
		api.subagents.mockResolvedValue({
			runs: [{ id: 'run-1', agent: 'browser', prompt: 'Check the page', description: null, toolCallId: 'task-1', status: 'running', startedAt: new Date().toISOString(), durationMs: null, model: null, tokens: 0, calls: 0, steps: [], writing: null, result: null }],
		});
		show(agent([user('u1', 'Check it'), assistant('a1', [tool('task', { agent: 'browser', prompt: 'Check the page' })]), user('u2', 'Why so long?')], { status: 'streaming' }));
		expect(await screen.findByText('Anton reads your message when the browser agent finishes. Stop it to have it read now.')).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Stop browser agent' }));
		await waitFor(() => expect(api.stopSubagent).toHaveBeenCalledWith('s1', 'run-1'));
		// The agents card stops it too.
		expect(screen.getByRole('button', { name: 'Stop the browser agent' })).toBeTruthy();
	});

	it('leaves the running state the moment Stop is pressed, and reads the conversation again when its stream has not caught up', async () => {
		api.now.mockResolvedValue({ now: { what: 'running', tool: 'task', detail: 'browser', chars: 0, since: new Date().toISOString() } });
		const refresh = vi.fn();
		show(agent([user('u1', 'Find deals'), assistant('a1', [tool('task', { agent: 'browser', prompt: 'Check prices' })])], { status: 'streaming', refresh }));
		expect(await screen.findByText('Waiting on the browser agent')).toBeTruthy();
		api.now.mockResolvedValue({ now: null });
		let answer = () => {};
		api.stopAgent.mockImplementationOnce(() => new Promise<void>((resolve) => (answer = resolve)));
		const sessionReads = api.session.mock.calls.length;
		fireEvent.click(screen.getByRole('button', { name: 'Stop the agent' }));
		// Before the server answers, though the live stream still says it is running.
		await waitFor(() => expect(screen.queryByRole('button', { name: 'Stop the agent' })).toBeNull());
		expect(screen.queryByText('Waiting on the browser agent')).toBeNull();
		await waitFor(() => expect(screen.queryByRole('status', { name: 'Anton is working' })).toBeNull());
		answer();
		// Stop has answered, so the server has settled: the task is read again, and the conversation in case it fell behind.
		await waitFor(() => expect(api.session.mock.calls.length).toBeGreaterThan(sessionReads));
		await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1), { timeout: 2000 });
		expect(api.subagents.mock.calls.length).toBeGreaterThan(1);
	});

	it('shows the running state again when a reply starts after the stop', async () => {
		api.session.mockResolvedValue(session({ id: 's1', working: true, stoppedAt: null }));
		const view = show(agent([user('u1', 'Go'), assistant('a1', [tool('bash', { command: 'ls' })])], { status: 'streaming' }));
		api.session.mockResolvedValue(session({ id: 's1', working: false, stoppedAt: new Date().toISOString() }));
		api.stopAgent.mockResolvedValueOnce(undefined);
		fireEvent.click(await screen.findByRole('button', { name: 'Stop the agent' }));
		await waitFor(() => expect(screen.queryByRole('button', { name: 'Stop the agent' })).toBeNull());
		// A follow-up starts a new reply: the server clears the stop and counts the task working.
		api.session.mockResolvedValue(session({ id: 's1', working: true, stoppedAt: null }));
		await act(() => view.client.invalidateQueries({ queryKey: ['session', 's1'] }));
		expect(await screen.findByRole('button', { name: 'Stop the agent' })).toBeTruthy();
		api.session.mockReset();
	});

	it("shows Anton's comments and checks in a follow-up, not the guidance it gives the agent", () => {
		const text = 'New comments on your pull request (https://example.test/pull/9):\n1. [line-2] @ada on src/a.ts line 4: Rename this\n<anton-guidance>\nFor each one, first check it against the code.\n</anton-guidance>';
		show(agent([user('u1', text)]));
		expect(screen.getByText(/Rename this/)).toBeTruthy();
		expect(screen.queryByText(/For each one/)).toBeNull();
		expect(screen.queryByText(/anton-guidance/)).toBeNull();
	});

	it('says in the header of the live steps card what the agent is doing, and for how long, with no line below', async () => {
		const since = new Date(Date.now() - 42_000).toISOString();
		api.now.mockResolvedValue({ now: { what: 'writing', tool: 'write', detail: 'outputs/nourish/app.js', chars: 6200, since } });
		show(agent([user('u1', 'Build it'), assistant('a1', [tool('write', { path: 'outputs/nourish/styles.css' }, { output: 'ok' })])], { status: 'streaming' }));
		expect(await screen.findByText('Writing app.js · 6.1 KB')).toBeTruthy();
		expect(screen.getAllByText('Writing app.js · 6.1 KB')).toHaveLength(1);
		expect(screen.getByText('42s')).toBeTruthy();
		// The status is the header of the card, so it shows with the card closed too.
		const header = screen.getByRole('button', { name: /Writing app\.js/ });
		expect(header.getAttribute('aria-expanded')).toBe('true');
		// One mark: the spinner, with the chevron kept for the pointer.
		expect(within(header).getByRole('status')).toBeTruthy();
		expect(header.querySelector('svg.icon-chevron-down')?.getAttribute('class')).toContain('hidden');
		fireEvent.click(header);
		expect(screen.getByRole('button', { name: /Writing app\.js/ }).getAttribute('aria-expanded')).toBe('false');
		expect(screen.queryByRole('button', { name: /Worked/ })).toBeNull();
	});

	it('says Worked once the answer starts streaming, with no line below it while the answer streams', async () => {
		api.now.mockResolvedValue({ now: { what: 'replying', since: new Date().toISOString() } });
		show(agent([user('u1', 'Build it'), assistant('a1', [tool('bash', { command: 'ls' }, { output: 'x' }), { type: 'text', text: 'Here is what I found.' }])], { status: 'streaming' }));
		await waitFor(() => expect(api.now).toHaveBeenCalled());
		expect(screen.getByRole('button', { name: /Worked/ })).toBeTruthy();
		expect(screen.queryByText('Writing the reply')).toBeNull();
	});

	it('never says the reply is being written once it is whole, while the task wraps up', async () => {
		api.now.mockResolvedValue({ now: { what: 'replying', since: new Date(Date.now() - 23_000).toISOString() } });
		const done = { ...assistant('a1', [{ type: 'text', text: 'ETH is at $3,900.' }]), metadata: { usage: { inputTokens: 1, outputTokens: 1, cost: 0 } } };
		show(agent([user('u1', 'What is the ETH price today?'), done], { status: 'streaming' }));
		await waitFor(() => expect(api.now).toHaveBeenCalled());
		await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
		expect(screen.getByText('Wrapping up')).toBeTruthy();
		expect(screen.queryByText('Writing the reply')).toBeNull();
		expect(screen.queryByText('23s')).toBeNull();
	});

	it('says the pull request is being reviewed, not that the reply wraps up, while the Reviewer runs after it', async () => {
		api.now.mockResolvedValue({ now: { what: 'running', tool: 'bash', detail: 'npm test', chars: 0, by: 'reviewer', since: new Date(Date.now() - 41_000).toISOString() } });
		const done = { ...assistant('a1', [{ type: 'text', text: 'Opened the pull request.' }]), metadata: { usage: { inputTokens: 1, outputTokens: 1, cost: 0 } } };
		show(agent([user('u1', 'Fix the export button.'), done], { status: 'streaming' }));
		await waitFor(() => expect(api.now).toHaveBeenCalled());
		await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
		expect(screen.getByText('Reviewing the pull request · Running a command')).toBeTruthy();
		expect(screen.queryByText('Wrapping up')).toBeNull();
		expect(screen.getByText('41s')).toBeTruthy();
	});

	it('keeps the line at the foot when the agent works on after its text with no card to say so', async () => {
		api.now.mockResolvedValue({ now: { what: 'writing', tool: 'bash', since: new Date().toISOString() } });
		show(agent([user('u1', 'Build it'), assistant('a1', [tool('bash', { command: 'ls' }, { output: 'x' }), { type: 'text', text: 'Now the tests.' }])], { status: 'streaming' }));
		expect(await screen.findByText('Writing a command')).toBeTruthy();
	});

	it('says the response is being prepared before a follow-up begins, and keeps a finished reply finished', async () => {
		api.now.mockResolvedValue({ now: null });
		const done = { ...assistant('a1', [tool('bash', { command: 'ls' }, { output: 'x' })]), metadata: { usage: { inputTokens: 1, outputTokens: 1, cost: 0 } } };
		show(agent([user('u1', 'Go'), done, user('u2', 'Now the tests')], { status: 'streaming' }));
		expect(await screen.findByText('Preparing the response')).toBeTruthy();
		expect(screen.queryByText('Live')).toBeNull();
		const worked = screen.getByRole('button', { name: /Worked/ });
		// Done, only the chevron.
		expect(within(worked).queryByRole('status')).toBeNull();
		expect(worked.querySelector('svg.icon-chevron-down')?.getAttribute('class')).not.toContain('hidden');
	});

	it('counts a task working on the server as busy, though this page sent nothing', () => {
		expect(taskStatus('idle', true)).toBe('streaming');
		expect(taskStatus('connecting', true)).toBe('streaming');
		expect(taskStatus('idle', false)).toBe('idle');
		expect(taskStatus('error', true)).toBe('error');
	});

	it('says a message sent mid-reply joins that reply, rather than reading as unanswered', () => {
		const sent = (id: string, text: string, submissionId: string) => ({ ...user(id, text), submissionId });
		const done = { ...assistant('a1', [{ type: 'text', text: "I'm still working on it." }]), metadata: { usage: { inputTokens: 1, outputTokens: 1, cost: 0 } } };
		const view = show(
			agent([sent('u1', 'Build it', 'sub-1'), done, sent('u2', 'Why did you stop?', 'sub-2')], {
				settlements: [
					{ submissionId: 'sub-1', outcome: 'completed' },
					{ submissionId: 'sub-2', outcome: 'completed', answeredBySubmissionId: 'sub-1' },
				],
			} as Partial<UseFlueAgentResult>),
		);
		expect(screen.getByText('Read while Anton worked on the reply above')).toBeTruthy();
		view.unmount();
		// While the reply is still being written, it says when it will be read.
		show(agent([sent('u1', 'Build it', 'sub-1'), assistant('a1', [tool('bash', { command: 'ls' })]), sent('u2', 'Why did you stop?', 'sub-2')], { status: 'streaming' }));
		expect(screen.getByText('Anton reads this between its steps')).toBeTruthy();
	});

	it('still shows a message sent mid-reply after the thread is opened again, until Anton reads it', async () => {
		const sent = (id: string, text: string, submissionId: string) => ({ ...user(id, text), submissionId });
		api.waiting.mockResolvedValue({ messages: [{ id: 'sub-2', text: 'Are you stuck?', at: new Date().toISOString() }] });
		// The page that sent it showed it as its own; one opened since knows it only from the server.
		const view = show(agent([sent('u1', 'Run the app', 'sub-1'), assistant('a1', [tool('start_workspace', { reason: 'run it' })]), user('local-1', 'Are you stuck?')], { status: 'streaming' }));
		await waitFor(() => expect(api.waiting).toHaveBeenCalled());
		expect(screen.getAllByText('Are you stuck?')).toHaveLength(1);
		view.unmount();
		show(agent([sent('u1', 'Run the app', 'sub-1'), assistant('a1', [tool('start_workspace', { reason: 'run it' })])], { status: 'streaming' }));
		expect(await screen.findByText('Are you stuck?')).toBeTruthy();
		expect(screen.getByText('Anton reads this between its steps')).toBeTruthy();
		api.waiting.mockResolvedValue({ messages: [] });
	});

	it('puts a message read mid-reply where Anton read it: the steps before it, the message, then the answer', async () => {
		const sent = (id: string, text: string, submissionId: string) => ({ ...user(id, text), submissionId });
		const reply = {
			...assistant('a1', [
				{ ...tool('task', { agent: 'browser', prompt: 'Check the engine', description: 'Inspect the engine' }), toolCallId: 'task-1', state: 'output-available', output: 'stopped' },
				{ type: 'text', text: 'The review is stopped; packaging the engine now.' },
			]),
			submissionId: 'sub-1',
			metadata: { usage: { inputTokens: 1, outputTokens: 1, cost: 0 } },
		};
		api.joins.mockResolvedValue({ joins: [{ text: 'Why is it taking so long?', afterTool: 'task-1', final: false, at: new Date().toISOString() }] });
		show(
			agent([sent('u1', 'Build it', 'sub-1'), reply, sent('u2', 'Why is it taking so long?', 'sub-2')], {
				settlements: [
					{ submissionId: 'sub-1', outcome: 'completed' },
					{ submissionId: 'sub-2', outcome: 'completed', answeredBySubmissionId: 'sub-1' },
				],
			} as Partial<UseFlueAgentResult>),
		);
		const note = await screen.findByText('Sent while Anton worked, read here');
		const question = screen.getByText('Why is it taking so long?');
		const answer = screen.getByText('The review is stopped; packaging the engine now.');
		expect(question.compareDocumentPosition(answer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		expect(note).toBeTruthy();
		expect(screen.queryByText('Read while Anton worked on the reply above')).toBeNull();
		api.joins.mockResolvedValue({ joins: [] });
	});

	it('draws a connector call as the tool it ran', () => {
		show(
			agent([
				assistant('a1', [
					tool('connector_tools', { query: 'mail' }, 'Gmail: on'),
					tool('connector_call', { tool: 'gmail_search', arguments: { query: 'invoice' } }, 'thread_id t1'),
				]),
			]),
		);
		fireEvent.click(screen.getByRole('button', { name: /Worked/ }));
		expect(screen.getByText('Looked up connector tools for')).toBeTruthy();
		expect(screen.getByText('Searched Gmail for')).toBeTruthy();
		expect(screen.getByText('invoice')).toBeTruthy();
		expect(screen.queryByText(/connector_call/)).toBeNull();
	});

	it('sends the prompt typed on the launcher once the history has loaded', async () => {
		setPendingPrompt('s1', 'Start here');
		const flue = agent([]);
		show(flue);
		await waitFor(() => expect(flue.sendMessage).toHaveBeenCalledWith('Start here'));
	});

	it('puts a failed handover\'s images back beside newer ones, leaving the limit for you to settle', async () => {
		const png = (id: string) => ({ id, filename: `${id}.png`, mimeType: 'image/png', data: 'cG5n', preview: 'data:image/png;base64,cG5n' });
		setPendingPrompt('s1', 'Review the original screenshot', [png('original')]);
		let reject: (error: Error) => void = () => undefined;
		const flue = agent([user('u1', 'Hi'), assistant('a1', [{ type: 'text', text: 'Hello.' }])], {
			sendMessage: vi.fn(() => new Promise<AgentSendResult>((_, fail) => (reject = fail))),
		});
		show(flue, {}, [{ id: 'openrouter/test/model', name: 'Test Model', vendor: 'Test', vision: true, reasoning: [] }]);
		await waitFor(() => expect(flue.sendMessage).toHaveBeenCalled());
		for (const id of ['new-0', 'new-1', 'new-2', 'new-3']) addToComposer('s1', { kind: 'image', image: png(id) });
		await screen.findByRole('button', { name: 'Remove new-3.png' });
		reject(new Error('Mock submission rejected'));
		expect(await screen.findByRole('button', { name: 'Remove original.png' })).toBeTruthy();
		expect(screen.getByRole('button', { name: 'Remove new-3.png' })).toBeTruthy();
		expect(await screen.findByText('Remove 1 image to send (up to 4 per message).')).toBeTruthy();
		expect(screen.getByRole('textbox').textContent).toBe('Review the original screenshot');
	});

	it('puts a handed-over message back in the composer, with why, when it is not accepted', async () => {
		setPendingPrompt('s1', 'Approved. Build it.');
		const flue = agent([user('u1', 'Plan the billing page'), assistant('a1', [{ type: 'text', text: 'Here is the plan.' }])], {
			sendMessage: vi.fn(async () => {
				throw new Error('The agent is offline');
			}),
		});
		show(flue);
		await waitFor(() => expect(flue.sendMessage).toHaveBeenCalledWith('Approved. Build it.'));
		const box = await screen.findByRole('textbox');
		await waitFor(() => expect(box.textContent).toBe('Approved. Build it.'));
		expect(await screen.findByText('Not sent: The agent is offline')).toBeTruthy();
	});

	it('shows the opening prompt, project images, and attached files while handingBrief is in flight, and keeps them until messages arrive', async () => {
		const brief = [
			'Prorate mid-cycle plan changes',
			'<attachment name="plan-change.png" path="plan-change.png" kind="PNG image" size="1024" library="project">\nAn image.\n</attachment>',
			'<attachment name="rules.md" path="rules.md" kind="Markdown" size="512" library="project">\n# Rules\n</attachment>',
		].join('\n\n');
		const view = show(
			agent([], { status: 'streaming', historyReady: false }),
			{ spaceId: 'space_1', working: true, threadState: 'working', brief: null, handingBrief: brief },
			[{ id: 'openrouter/test/model', name: 'Test Model', vendor: 'Test', vision: true, reasoning: [] }],
		);
		expect(screen.getByText('Prorate mid-cycle plan changes')).toBeTruthy();
		const img = screen.getByRole('img', { name: 'plan-change.png' });
		expect(img.getAttribute('src')).toBe('/api/spaces/space_1/file?path=plan-change.png');
		expect(screen.getByText('rules.md')).toBeTruthy();
		expect(screen.getByText('Preparing the response')).toBeTruthy();

		// Handover settles on the server before Flue's history refresh returns messages: keep showing the opening message with no blink.
		act(() => {
			view.client.setQueryData(['session', 's1'], session({ spaceId: 'space_1', working: true, threadState: 'working', brief: null, handingBrief: null }));
		});
		view.rerender(
			<QueryClientProvider client={view.client}>
				<Thread sessionId="s1" agent={agent([], { status: 'streaming', historyReady: true })} />
			</QueryClientProvider>,
		);
		expect(screen.getByText('Prorate mid-cycle plan changes')).toBeTruthy();
		expect(screen.getByRole('img', { name: 'plan-change.png' })).toBeTruthy();
		expect(screen.getByText('rules.md')).toBeTruthy();

		// Once Flue lists the delivered message, show it once from Flue without repeating the opening block.
		view.rerender(
			<QueryClientProvider client={view.client}>
				<Thread
					sessionId="s1"
					agent={agent([
						{
							id: 'u1',
							role: 'user',
							purpose: 'user',
							display: 'visible',
							parts: [
								{ type: 'text', text: brief },
								{ type: 'file', mediaType: 'image/png', url: '/api/agents/coder/s1/attachments/att-1', filename: 'plan-change.png' },
							],
						},
					], { status: 'streaming' })}
				/>
			</QueryClientProvider>,
		);
		expect(screen.getAllByText('Prorate mid-cycle plan changes')).toHaveLength(1);
		expect(screen.getAllByText('rules.md')).toHaveLength(1);
	});

	it('shows attachments and images on a queued thread and keeps HistorySkeleton while loading an already-working thread', () => {
		const brief = [
			'Wait in queue',
			'<attachment name="shot.png" path="shot.png" kind="PNG image" size="256" library="project">\nAn image.\n</attachment>',
			'<attachment name="notes.md" path="notes.md" kind="Markdown" size="128" library="project">\nNotes\n</attachment>',
		].join('\n\n');
		const queued = show(
			agent([]),
			{ spaceId: 'space_1', working: false, threadState: 'queued', brief, handingBrief: null },
		);
		expect(screen.getByText('Wait in queue')).toBeTruthy();
		expect(screen.getByRole('img', { name: 'shot.png' }).getAttribute('src')).toBe('/api/spaces/space_1/file?path=shot.png');
		expect(screen.getByText('notes.md')).toBeTruthy();
		expect(screen.getByText('Queued: it starts when a slot frees.')).toBeTruthy();
		queued.unmount();
		forgetOpeningPrompt('s1');

		// Already-working thread whose history is still loading and has no brief shows HistorySkeleton, not a bare Preparing the response.
		show(
			agent([], { status: 'streaming', historyReady: false }),
			{ spaceId: 'space_1', working: true, threadState: 'working', brief: null, handingBrief: null },
		);
		expect(screen.queryByText('Preparing the response')).toBeNull();
	});

	it('keeps the opening preview and thumbnails across queued /waiting and its clearing until Flue history arrives', async () => {
		const brief = [
			'Prorate mid-cycle plan changes',
			'<attachment name="plan-change.png" path="plan-change.png" kind="PNG image" size="1024" library="project">\nAn image.\n</attachment>',
			'<attachment name="rules.md" path="rules.md" kind="Markdown" size="512" library="project">\n# Rules\n</attachment>',
		].join('\n\n');
		const at = new Date().toISOString();
		const view = show(
			agent([], { status: 'streaming', historyReady: false }),
			{ spaceId: 'space_1', working: true, threadState: 'working', brief: null, handingBrief: brief },
			[{ id: 'openrouter/test/model', name: 'Test Model', vendor: 'Test', vision: true, reasoning: [], price: { input: 0, output: 0 }, contextLength: 128_000, createdAt: 0 } as never],
		);
		await waitFor(() => {
			expect(openingPrompt('s1')).toBe(brief);
			expect(view.client.getQueryData(['waiting', 's1'])).toEqual({ messages: [] });
		});
		expect(screen.getByRole('img', { name: 'plan-change.png' }).getAttribute('src')).toBe('/api/spaces/space_1/file?path=plan-change.png');
		expect(screen.queryByText('plan-change.png')).toBeNull();
		expect(screen.getByText('rules.md')).toBeTruthy();

		// Handover clears handingBrief while Flue only knows the brief as a queued /waiting submission (with a follow-up queued behind it).
		api.waiting.mockResolvedValue({
			messages: [
				{ id: 'sub-1', text: brief, at },
				{ id: 'sub-2', text: 'Also check refunds', at },
			],
		});
		act(() => {
			view.client.setQueryData(['session', 's1'], session({ spaceId: 'space_1', working: true, threadState: 'working', brief: null, handingBrief: null }));
			view.client.setQueryData(['waiting', 's1'], {
				messages: [
					{ id: 'sub-1', text: brief, at },
					{ id: 'sub-2', text: 'Also check refunds', at },
				],
			});
		});
		expect(await screen.findByText('Also check refunds')).toBeTruthy();
		expect(screen.getAllByText('Prorate mid-cycle plan changes')).toHaveLength(1);
		expect(screen.getByRole('img', { name: 'plan-change.png' }).getAttribute('src')).toBe('/api/spaces/space_1/file?path=plan-change.png');
		expect(screen.queryByText('plan-change.png')).toBeNull();
		expect(screen.getAllByText('rules.md')).toHaveLength(1);
		expect(openingPrompt('s1')).toBe(brief);
		expect(screen.getAllByText('Anton reads this between its steps')).toHaveLength(1);

		// /waiting clears once the submission starts running, before Flue history returns the message: opening still holds.
		api.waiting.mockResolvedValue({ messages: [] });
		act(() => {
			view.client.setQueryData(['waiting', 's1'], { messages: [] });
		});
		view.rerender(
			<QueryClientProvider client={view.client}>
				<Thread sessionId="s1" agent={agent([], { status: 'streaming', historyReady: true })} />
			</QueryClientProvider>,
		);
		await waitFor(() => expect(screen.queryByText('Also check refunds')).toBeNull());
		expect(screen.getAllByText('Prorate mid-cycle plan changes')).toHaveLength(1);
		expect(screen.getByRole('img', { name: 'plan-change.png' }).getAttribute('src')).toBe('/api/spaces/space_1/file?path=plan-change.png');
		expect(screen.getByText('rules.md')).toBeTruthy();
		expect(openingPrompt('s1')).toBe(brief);

		// Once Flue history returns the real user message, opening retires and the cached brief is forgotten.
		view.rerender(
			<QueryClientProvider client={view.client}>
				<Thread
					sessionId="s1"
					agent={agent([
						{
							id: 'u1',
							role: 'user',
							purpose: 'user',
							display: 'visible',
							submissionId: 'sub-1',
							parts: [
								{ type: 'text', text: brief },
								{ type: 'file', mediaType: 'image/png', url: '/api/agents/coder/s1/attachments/att-1', filename: 'plan-change.png' },
							],
						},
					], { status: 'streaming' })}
				/>
			</QueryClientProvider>,
		);
		await waitFor(() => expect(openingPrompt('s1')).toBeUndefined());
		expect(screen.getAllByText('Prorate mid-cycle plan changes')).toHaveLength(1);
		expect(screen.getAllByText('rules.md')).toHaveLength(1);
	});

	it('keeps joined messages inside the active reply without a duplicate Anton header when sending while a command or subagent runs', async () => {
		api.joins.mockResolvedValue({
			joins: [{ text: 'Any progress?', afterTool: 'bash-1', final: false, at: new Date().toISOString(), hostSubmissionId: 'sub-1' }],
		});
		const reply = {
			...assistant('a1', [
				tool('bash', { command: 'npm test' }, { output: 'ok' }),
				{ type: 'text', text: 'Next checking subagent.' },
				{ ...tool('task', { agent: 'browser', prompt: 'Inspect' }), toolCallId: 'task-1' },
			]),
			submissionId: 'sub-1',
		};
		const u1 = { ...user('u1', 'Run checks'), submissionId: 'sub-1' };
		const u2 = { ...user('u2', 'Any progress?'), submissionId: 'sub-2' };
		const u3 = user('local:3', 'Also check logs');
		const view = show(agent([u1, reply, u2, u3], { status: 'submitted' }));

		await screen.findByText('Sent while Anton worked, read here');
		const firstJoined = screen.getByText('Any progress?');
		const continuation = screen.getByText('Next checking subagent.');
		const newSend = screen.getByText('Also check logs');
		expect(firstJoined.compareDocumentPosition(continuation) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		expect(continuation.compareDocumentPosition(newSend) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		expect(screen.getAllByRole('status', { name: 'Anton is working' })).toHaveLength(1);
		expect(view.container.querySelector('.group\\/reply .anton-working')).toBeTruthy();
		api.joins.mockResolvedValue({ joins: [] });
	});

	it('never revives a stopped reply, mislabels a new input, ghost-renders stale waiting items, or fires catch-up refreshes after starting again', async () => {
		api.stopAgent.mockImplementationOnce(async () => {
			api.waiting.mockResolvedValue({ messages: [] });
		});
		api.joins.mockResolvedValue({
			joins: [{ text: 'Continue', afterTool: 'bash-1', final: false, at: new Date().toISOString() }],
		});
		api.waiting.mockResolvedValue({ messages: [{ id: 'sub-stale', text: 'Stale queued prompt', at: new Date().toISOString() }] });
		const refresh = vi.fn();
		const stoppedReply = {
			...assistant('a1', [tool('bash', { command: 'sleep 10' }), { type: 'text', text: 'Partial before stop' }]),
			submissionId: 'sub-1',
		};
		const u1 = { ...user('u1', 'Run'), submissionId: 'sub-1' };
		const view = show(agent([u1, stoppedReply], { status: 'streaming', refresh }));
		expect(await screen.findByText('Stale queued prompt')).toBeTruthy();

		fireEvent.click(screen.getByRole('button', { name: 'Stop the agent' }));
		await waitFor(() => expect(api.stopAgent).toHaveBeenCalledWith('s1'));
		expect(screen.queryByText('Stale queued prompt')).toBeNull();

		// User immediately sends a new message before SSE delivers submission_settled.
		act(() => clearStopped(view.client, 's1'));
		const u2 = { ...user('u2', 'Continue'), submissionId: 'sub-2' };
		view.rerender(
			<QueryClientProvider client={view.client}>
				<Thread sessionId="s1" agent={agent([u1, stoppedReply, u2], { status: 'streaming', refresh })} />
			</QueryClientProvider>,
		);

		expect(screen.queryByText('Live')).toBeNull();
		expect(screen.queryByText('Anton reads this between its steps')).toBeNull();
		expect(screen.queryByText('Sent while Anton worked, read here')).toBeNull();
		const partial = screen.getByText('Partial before stop');
		const followUp = screen.getByText('Continue');
		expect(partial.compareDocumentPosition(followUp) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

		// Pending stop catch-up refreshes must have been cancelled when the new reply started.
		await act(() => new Promise((resolve) => setTimeout(resolve, 1100)));
		expect(refresh).not.toHaveBeenCalled();

		// Once settlement arrives, ordering remains strictly intact.
		const aborted = { id: 'aborted-1', role: 'system', purpose: 'advisory', display: 'visible', parts: [], settlement: { outcome: 'aborted' } };
		view.rerender(
			<QueryClientProvider client={view.client}>
				<Thread
					sessionId="s1"
					agent={agent([u1, stoppedReply, aborted, u2], {
						status: 'streaming',
						settlements: [{ submissionId: 'sub-1', outcome: 'aborted' }],
						refresh,
					})}
				/>
			</QueryClientProvider>,
		);
		expect(screen.queryByText('Live')).toBeNull();
		expect(screen.queryByText('Sent while Anton worked, read here')).toBeNull();
		expect(screen.getByText('Partial before stop').compareDocumentPosition(screen.getByText('Continue')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		api.joins.mockResolvedValue({ joins: [] });
	});

	it('preserves stopped reply id and skips catch-up refreshes when sending immediately while stop is still in flight', async () => {
		let resolveStop!: () => void;
		api.stopAgent.mockImplementationOnce(
			() =>
				new Promise<void>((resolve) => {
					resolveStop = resolve;
				}),
		);
		api.joins.mockResolvedValue({
			joins: [{ text: 'Start fresh', afterTool: 'bash-1', final: false, at: new Date().toISOString() }],
		});
		const refresh = vi.fn();
		const stoppedReply = {
			...assistant('a1', [tool('bash', { command: 'sleep 10' }), { type: 'text', text: 'Stopped mid-way' }]),
			submissionId: 'sub-1',
		};
		const u1 = { ...user('u1', 'Run'), submissionId: 'sub-1' };
		const view = show(agent([u1, stoppedReply], { status: 'streaming', refresh }));
		await waitFor(() => expect(view.client.getQueryData(['joins', 's1'])).toBeDefined());

		fireEvent.click(screen.getByRole('button', { name: 'Stop the agent' }));
		await waitFor(() => expect(api.stopAgent).toHaveBeenCalledWith('s1'));

		// User sends a new message while stopAgent is still in flight.
		act(() => clearStopped(view.client, 's1'));
		const u2 = { ...user('u2', 'Start fresh'), submissionId: 'sub-2' };
		view.rerender(
			<QueryClientProvider client={view.client}>
				<Thread sessionId="s1" agent={agent([u1, stoppedReply, u2], { status: 'streaming', refresh })} />
			</QueryClientProvider>,
		);

		// Stop resolves after the new send already started: stoppedReply stays terminated and no catch-up refresh timers are scheduled.
		await act(async () => resolveStop());
		expect(screen.queryByText('Live')).toBeNull();
		expect(screen.queryByText('Anton reads this between its steps')).toBeNull();
		expect(screen.queryByText('Sent while Anton worked, read here')).toBeNull();
		expect(screen.getByText('Stopped mid-way').compareDocumentPosition(screen.getByText('Start fresh')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

		await act(() => new Promise((resolve) => setTimeout(resolve, 1100)));
		expect(refresh).not.toHaveBeenCalled();
	});

	it('keeps message order intact and does not revive a completed reply when sending while PR review runs', async () => {
		api.joins.mockResolvedValue({
			joins: [{ text: 'Check formatting too', afterTool: 'open_pull_request-1', final: true, at: new Date().toISOString() }],
		});
		const done = {
			...assistant('a1', [
				tool('open_pull_request', { title: 'Fix' }, { output: { url: 'https://github.com/acme/demo/pull/9' } }),
				{ type: 'text', text: 'Opened PR #9.' },
			]),
			submissionId: 'sub-1',
			metadata: { usage: { inputTokens: 10, outputTokens: 5, cost: 0 } },
		};
		const u1 = { ...user('u1', 'Ship it'), submissionId: 'sub-1' };
		const u2Optimistic = user('local:1', 'Check formatting too');
		const view = show(
			agent([u1, done, u2Optimistic], {
				status: 'streaming',
				settlements: [{ submissionId: 'sub-1', outcome: 'completed' }],
			}),
			{ working: true },
		);

		await waitFor(() => expect(view.client.getQueryData(['joins', 's1'])).toBeDefined());
		expect(screen.queryByText('Live')).toBeNull();
		expect(screen.queryByText('Anton reads this between its steps')).toBeNull();
		expect(screen.queryByText('Sent while Anton worked, read here')).toBeNull();
		expect(screen.getByText('Opened PR #9.').compareDocumentPosition(screen.getByText('Check formatting too')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

		const u2Admitted = { ...user('local:1', 'Check formatting too'), submissionId: 'sub-2' };
		view.rerender(
			<QueryClientProvider client={view.client}>
				<Thread
					sessionId="s1"
					agent={agent([u1, done, u2Admitted], {
						status: 'streaming',
						settlements: [{ submissionId: 'sub-1', outcome: 'completed' }],
					})}
				/>
			</QueryClientProvider>,
		);

		expect(screen.queryByText('Live')).toBeNull();
		expect(screen.queryByText('Anton reads this between its steps')).toBeNull();
		expect(screen.queryByText('Sent while Anton worked, read here')).toBeNull();
		expect(screen.getByText('Ship it').compareDocumentPosition(screen.getByText('Opened PR #9.')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		expect(screen.getByText('Opened PR #9.').compareDocumentPosition(screen.getByText('Check formatting too')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
	});

});

describe('response details', () => {
	it('shows the recorded response duration rather than the sum of fast tools, including after reload', () => {
		const reply = {
			...assistant('a1', [
				{ type: 'reasoning', text: 'Thinking through the task', state: 'done' },
				{ ...tool('run_script', { code: 'text(42)' }, { output: '42' }), durationMs: 1400 },
			]),
			metadata: { startedAt: 1000, durationMs: 73_500 },
		};
		const view = show(agent([reply]));
		expect(screen.getByRole('button', { name: /Worked for 1m 13s/ })).toBeTruthy();
		view.unmount();
		show(agent([reply]));
		expect(screen.getByRole('button', { name: /Worked for 1m 13s/ })).toBeTruthy();
	});
	it('times reasoning-only responses and shows total response time once across split traces', () => {
		show(
			agent([
				{
					...assistant('a1', [
						{ type: 'reasoning', text: 'First thought', state: 'done' },
						{ type: 'text', text: 'Checking one more thing' },
						{ type: 'reasoning', text: 'Second thought', state: 'done' },
					]),
					metadata: { durationMs: 14_000 },
				},
			]),
		);
		expect(screen.getAllByRole('button', { name: /Worked for 14s/ })).toHaveLength(1);
		expect(screen.getByRole('button', { name: /^Worked 1 step$/ })).toBeTruthy();
	});
	it('does not claim full response timing for legacy messages that only have tool durations', () => {
		show(agent([assistant('a1', [{ ...tool('run_script', { code: 'text(42)' }, { output: '42' }), durationMs: 1400 }])]));
		expect(screen.getByRole('button', { name: /^Worked 1 step$/ })).toBeTruthy();
		expect(screen.queryByRole('button', { name: /Worked for/ })).toBeNull();
	});
	it('collapses script output when completed and the whole reasoning when work ends', async () => {
		const parts = [tool('run_script', { code: 'text(42)' })];
		const view = show(agent([assistant('a1', parts)], { status: 'streaming' }));
		expect(screen.getByRole('button', { name: /Working/ }).getAttribute('aria-expanded')).toBe('true');
		expect(screen.getByRole('button', { name: /Ran a script/ }).getAttribute('aria-expanded')).toBe('true');
		view.rerender(
			<QueryClientProvider client={view.client}>
				<Thread sessionId="s1" agent={agent([assistant('a1', [tool('run_script', { code: 'text(42)' }, { output: '42' })])], { status: 'streaming' })} />
			</QueryClientProvider>,
		);
		await waitFor(() => expect(screen.getByRole('button', { name: /Ran a script/ }).getAttribute('aria-expanded')).toBe('false'));
		fireEvent.click(screen.getByRole('button', { name: /Ran a script/ }));
		expect(screen.getByText(/text\(42\)/)).toBeTruthy();
		view.rerender(
			<QueryClientProvider client={view.client}>
				<Thread sessionId="s1" agent={agent([assistant('a1', [tool('run_script', { code: 'text(42)' }, { output: '42' })])])} />
			</QueryClientProvider>,
		);
		await waitFor(() => expect(screen.getByRole('button', { name: /Worked/ }).getAttribute('aria-expanded')).toBe('false'));
	});
	it('lists the calls a running script makes, and how many it made', async () => {
		api.scripts.mockResolvedValue({
			scripts: {
				'run_script-1': [
					{ tool: 'mcp__linear__search_issues', input: '{"query":"crash"}', state: 'done', durationMs: 240 },
					{ tool: 'decide', input: '[{"issue":7}]', state: 'running', durationMs: null },
				],
			},
		});
		show(agent([assistant('a1', [tool('run_script', { code: 'await tools.mcp__linear__search_issues({ query: "crash" })' })])], { status: 'streaming' }));
		expect(await screen.findByText('linear · search_issues')).toBeTruthy();
		expect(screen.getByText('{"query":"crash"}')).toBeTruthy();
		expect(screen.getByText('240ms')).toBeTruthy();
		expect(screen.getByText('decide')).toBeTruthy();
		expect(screen.getByRole('button', { name: /Ran a script 2 calls/ })).toBeTruthy();
		expect(api.scripts).toHaveBeenCalledWith('s1');
	});
	it('opens and closes completed command output through its trace row', () => {
		show(agent([assistant('a1', [tool('bash', { command: 'npm test' }, { output: 'All tests passed' })])]));
		fireEvent.click(screen.getByRole('button', { name: /Worked/ }));
		const command = screen.getByRole('button', { name: 'Ran npm test' });
		expect(command.getAttribute('aria-expanded')).toBe('false');
		const details = document.getElementById(command.getAttribute('aria-controls')!);
		expect(details?.getAttribute('aria-hidden')).toBe('true');
		fireEvent.click(command);
		expect(command.getAttribute('aria-expanded')).toBe('true');
		expect(details?.textContent).toContain('All tests passed');
		fireEvent.click(command);
		expect(details?.getAttribute('aria-hidden')).toBe('true');
	});
	it('counts a reply with its subagents, says a plan paid, and breaks the count down on hover', async () => {
		show(
			agent([
				{
					...assistant('a1', [{ type: 'text', text: 'There are 4 posts.' }]),
					metadata: {
						usage: { inputTokens: 16_419, outputTokens: 276, cost: 0, cachedTokens: 6_000 },
						usageParts: {
							main: { inputTokens: 8_510, outputTokens: 92, cost: 0, cachedTokens: 6_000, calls: 2 },
							subagents: { inputTokens: 7_909, outputTokens: 184, cost: 0, cachedTokens: 0, calls: 4 },
						},
						billing: 'plan',
					},
				},
				{ ...assistant('a2', [{ type: 'text', text: 'Older reply.' }]), metadata: { usage: { inputTokens: 20, outputTokens: 10, cost: 0.01 } } },
			]),
		);
		// Every call it made counted, and how many: each sends the conversation again. A reply from before plans were named says only that a plan paid.
		const line = screen.getByText('17K tokens · 6 calls · plan');
		fireEvent.pointerEnter(line, { pointerType: 'mouse' });
		const peek = (await screen.findByText('This reply')).closest('.in-pop') as HTMLElement;
		expect(within(peek).getByRole('img', { name: '16,695 tokens: 16,419 in, 6,000 of them cached, and 276 out' })).toBeTruthy();
		expect(within(peek).getByText('Your plan')).toBeTruthy();
		// Who made the calls, without a cost column on a plan.
		const rows = within(peek).getAllByRole('row').map((row) => row.textContent);
		expect(rows).toEqual(['Made byCallsTokens', 'The agent28.6K', 'Subagents48.1K']);
		expect(within(peek).getByText('Run on your plan: no charge per token.')).toBeTruthy();
		// A reply from before the breakdown keeps its plain count and spend.
		expect(screen.getByText('30 tokens · $0.010')).toBeTruthy();
	});

	it('gives a reply that failed partway its trace and count, kept by the server as its finish never ran', async () => {
		api.settledReply.mockResolvedValue({ metadata: { traceId: 'tr-1', usage: { inputTokens: 900, outputTokens: 100, cost: 0.02 }, billing: 'api', durationMs: 4000 } });
		const failed = { id: 'f1', role: 'system', purpose: 'advisory', display: 'visible', parts: [{ type: 'text', text: 'Usage limit reached.' }], settlement: { outcome: 'failed' } };
		show(
			agent(
				[
					{ ...user('u1', 'Go'), submissionId: 'sub-1' },
					{ ...assistant('a1', [{ type: 'text', text: 'Halfway there.' }]), submissionId: 'sub-1' },
					{ ...assistant('a0', [{ type: 'text', text: 'An older reply.' }]), submissionId: 'sub-0' },
					failed,
				],
				{ settlements: [{ submissionId: 'sub-0', outcome: 'completed' }, { submissionId: 'sub-1', outcome: 'failed' }] },
			),
		);
		expect(await screen.findByText('1K tokens · $0.020')).toBeTruthy();
		expect(screen.getByRole('button', { name: /trace/i })).toBeTruthy();
		expect(api.settledReply).toHaveBeenCalledTimes(1);
		expect(api.settledReply).toHaveBeenCalledWith('s1', 'sub-1');
	});

	it('breaks down a per-token reply with what it was charged, leaving out a side that made no calls', async () => {
		show(
			agent([
				{
					...assistant('a1', [{ type: 'text', text: 'Done.' }]),
					metadata: {
						usage: { inputTokens: 40_000, outputTokens: 2_000, cost: 0.05, cachedTokens: 30_000 },
						usageParts: {
							main: { inputTokens: 30_000, outputTokens: 1_500, cost: 0.04, cachedTokens: 30_000, calls: 3 },
							subagents: { inputTokens: 10_000, outputTokens: 500, cost: 0.01, cachedTokens: 0, calls: 0 },
						},
						billing: 'api',
					},
				},
			]),
		);
		fireEvent.pointerEnter(screen.getByText('42K tokens · 3 calls · $0.050'), { pointerType: 'mouse' });
		const peek = (await screen.findByText('This reply')).closest('.in-pop') as HTMLElement;
		expect(within(peek).getByText('Charged')).toBeTruthy();
		// A side with no calls is left out of the table.
		expect(within(peek).getAllByRole('row').map((row) => row.textContent)).toEqual(['Made byCallsTokensCost', 'The agent332K$0.040']);
		expect(within(peek).getByText("75% of the input came from the provider's cache, which costs less.")).toBeTruthy();
	});

	it('names the plan that ran a reply, sets the largest context against the window, marks where it compacted, and says when it estimated', async () => {
		show(
			agent([
				{
					...assistant('a1', [{ type: 'text', text: 'Done.' }]),
					metadata: {
						usage: { inputTokens: 3_300_000, outputTokens: 23_000, cost: 0 },
						usageParts: {
							main: { inputTokens: 650_000, outputTokens: 11_000, cost: 0, cachedTokens: 0, calls: 10 },
							subagents: { inputTokens: 2_650_000, outputTokens: 12_000, cost: 0, cachedTokens: 0, calls: 40 },
						},
						billing: 'plan',
						context: { peak: 380_000, window: 1_000_000 },
						plan: { gateway: 'opencode-go', name: 'OpenCode Go' },
						compactions: [{ at: '2026-10-23T08:00:00.000Z', before: 382_000, after: 14_000 }],
						estimated: true,
					},
				},
			]),
		);
		// The compaction shows in the conversation, where it happened.
		expect(screen.getByRole('separator', { name: 'Conversation compacted' }).textContent).toBe('Conversation compacted382K → 14K tokens');
		const line = screen.getByText('~3.3M tokens · 50 calls · OpenCode Go');
		fireEvent.pointerEnter(line, { pointerType: 'mouse' });
		const peek = (await screen.findByText('This reply')).closest('.in-pop') as HTMLElement;
		expect(within(peek).getByText('OpenCode Go')).toBeTruthy();
		expect(within(peek).queryByText('Your plan')).toBeNull();
		expect(within(peek).getByText('Largest context').nextElementSibling?.textContent).toBe('380K of 1M · 38%');
		expect(within(peek).queryByText(/Compacted|sends the conversation again/)).toBeNull();
		expect(within(peek).getByText(/Cursor reports tokens only for a whole run/)).toBeTruthy();
		expect(within(peek).getByText('Run on your OpenCode Go plan: no charge per token.')).toBeTruthy();
	});

	it('copies only the response text, including markdown, before its token count', async () => {
		const writeText = vi.fn(async () => undefined);
		Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
		show(
			agent([
				{
					...assistant('a1', [{ type: 'text', text: '**Done**' }, tool('bash', { command: 'secret' }, { output: 'private' })]),
					metadata: { usage: { inputTokens: 20, outputTokens: 10, cost: 0.01 } },
				},
			]),
		);
		fireEvent.click(screen.getByRole('button', { name: 'Copy response' }));
		await waitFor(() => expect(writeText).toHaveBeenCalledWith('**Done**'));
		expect(await screen.findByRole('button', { name: 'Copied' })).toBeTruthy();
	});

	it('shows a question from the ask tool as options to tap, and once answered only the question and the pick', () => {
		const ask = tool('ask', { question: 'Which database?', options: [{ label: 'Postgres', detail: 'Managed, on Neon' }, { label: 'SQLite' }], recommended: 0 }, 'Stop here.');
		const flue = agent([user('u1', 'Set up storage'), assistant('a1', [ask])]);
		const { unmount } = show(flue);
		expect(screen.getByRole('heading', { name: 'Which database?' })).toBeTruthy();
		expect(screen.getByText('Recommended')).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: /SQLite/ }));
		expect(flue.sendMessage).toHaveBeenCalledWith('SQLite');
		unmount();

		const { unmount: done } = show(agent([user('u1', 'Set up storage'), assistant('a1', [ask]), user('u2', 'Postgres'), assistant('a2', [{ type: 'text', text: 'On it.' }])]));
		const answered = screen.getByRole('region', { name: 'Answered question' });
		expect(within(answered).getByRole('heading', { name: 'Which database?' })).toBeTruthy();
		expect(within(answered).getByText('Postgres')).toBeTruthy();
		expect(within(answered).getByText('You chose')).toBeTruthy();
		expect(within(answered).queryByText('SQLite')).toBeNull();
		expect(screen.queryByRole('button', { name: /SQLite/ })).toBeNull();
		done();

		show(agent([user('u1', 'Set up storage'), assistant('a1', [ask]), user('u2', 'Use MySQL instead'), assistant('a2', [{ type: 'text', text: 'On it.' }])]));
		expect(within(screen.getByRole('region', { name: 'Answered question' })).getByText('You answered')).toBeTruthy();
	});

	it('draws a show card: stats, a sortable table, a live formula, and a form that sends its values', () => {
		const card = tool(
			'show',
			{
				title: 'Plan the seats',
				children: [
					{ type: 'stat', label: 'Monthly', value: 1200, format: 'currency', change: '+4%' },
					{ type: 'table', columns: [{ key: 'name' }, { key: 'seats' }], rows: [{ name: 'Ada', seats: 3 }, { name: 'Bo', seats: 9 }, { name: 'Cy', seats: 1 }] },
					{ type: 'number', name: 'seats', label: 'Seats', value: 2, slider: true, min: 1, max: 10 },
					{ type: 'value', label: 'Total', formula: 'seats * 10', format: 'currency' },
					{ type: 'form', title: 'Order', submit: 'Order seats', children: [{ type: 'select', name: 'plan', label: 'Plan', options: [{ label: 'Team', value: 'team' }, { label: 'Business', value: 'biz' }] }] },
				],
			},
			'The user sees this card.',
		);
		const flue = agent([user('u1', 'Seats?'), assistant('a1', [card])]);
		show(flue);
		expect(screen.getByRole('heading', { name: 'Plan the seats' })).toBeTruthy();
		expect(screen.getByText('$1,200.00')).toBeTruthy();
		expect(screen.getByText('$20.00')).toBeTruthy();
		fireEvent.change(screen.getByRole('slider'), { target: { value: '7' } });
		expect(screen.getByText('$70.00')).toBeTruthy();

		const names = () => screen.getAllByRole('row').slice(1).map((row) => row.textContent);
		const sortBySeats = () => fireEvent.click(within(screen.getAllByRole('columnheader')[1]).getByRole('button'));
		sortBySeats();
		expect(names()).toEqual(['Cy1', 'Ada3', 'Bo9']);
		sortBySeats();
		expect(names()).toEqual(['Bo9', 'Ada3', 'Cy1']);

		fireEvent.change(screen.getByRole('combobox'), { target: { value: 'biz' } });
		fireEvent.click(screen.getByRole('button', { name: 'Order seats' }));
		expect(flue.sendMessage).toHaveBeenCalledWith('Submitted "Order":\n- Plan: Business');
	});

	it('keeps a failed card as a step with its error, and shows a page as a card that opens beside the chat or in a new tab, never in the reply', async () => {
		closeViewer();
		const failed = { ...tool('show', { children: [{ type: 'stat' }] }), state: 'output-error', errorText: 'The card is not valid' };
		// One render_html drew in the reply before; it is a card now too.
		const page = tool('render_html', { title: 'Explainer', html: '<div>x</div>' }, { output: { path: 'renders/explainer-abc123.html', title: 'Explainer', height: 300 } });
		renderWithQueries(
			<>
				<Thread sessionId="s1" agent={agent([user('u1', 'Explain'), assistant('a1', [failed, page])])} />
				<OutputViewerHost />
			</>,
			[
				[['session', 's1'], session()],
				[['health'], { ok: true, openRouter: true }],
				[['budget', 's1'], { limits: { dailyUsd: null, taskUsd: null }, today: 0, task: 0, blocked: null }],
				[['models'], { models: [], default: '' }],
				[['outputs', 's1'], { source: 'saved', at: null, outputs: [{ path: 'renders/explainer-abc123.html', size: 1, mtimeMs: 1 }] }],
			],
		);
		expect(screen.getByText('1 step')).toBeTruthy();
		// No frame of the page at all, not even a thumbnail, until it is opened.
		expect(document.querySelector('iframe')).toBeNull();
		expect(screen.getByText('renders/explainer-abc123.html')).toBeTruthy();
		expect(screen.getByRole('link', { name: 'Open Explainer in a new tab' }).getAttribute('href')).toBe('/apps/open?sessionId=s1&path=renders%2Fexplainer-abc123.html');
		fireEvent.click(screen.getByRole('button', { name: 'Open' }));
		expect(await screen.findByRole('complementary', { name: 'Viewing explainer-abc123.html' })).toBeTruthy();
		expect(screen.getByText('· Open beside the chat')).toBeTruthy();
		fireEvent.keyDown(window, { key: 'Escape' });
		await waitFor(() => expect(screen.queryByRole('complementary')).toBeNull());
		fireEvent.click(screen.getByRole('button', { name: 'Open Explainer beside the chat' }));
		expect(await screen.findByRole('complementary', { name: 'Viewing explainer-abc123.html' })).toBeTruthy();
		fireEvent.keyDown(window, { key: 'Escape' });
	});

	it('shows a page while it is written, then its version, with its file not again among the reply files', () => {
		closeViewer();
		const writing = tool('save_page', { title: 'Chart workspace', html: '<div>' });
		const { unmount } = show(agent([user('u1', 'Build it'), assistant('a1', [writing])], { status: 'streaming' }));
		expect(screen.getAllByRole('status').some((status) => status.textContent?.includes('Writing the page'))).toBe(true);
		expect(screen.getByText('Chart workspace')).toBeTruthy();
		unmount();

		const wrote = tool('write', { path: '../outputs/apps/chart.html', content: '<html></html>' }, 'ok');
		const saved = { ...tool('save_page', { path: 'apps/chart.html', edits: [{ oldText: 'a', newText: 'b' }] }, { output: { path: 'apps/chart.html', title: 'Chart workspace', version: 3 } }), toolCallId: 'page-2' };
		show(agent([user('u1', 'Add padding'), assistant('a1', [wrote, saved])]));
		expect(screen.getByText('· v3')).toBeTruthy();
		expect(screen.getByRole('link', { name: 'Open Chart workspace in a new tab' }).getAttribute('href')).toBe('/apps/open?sessionId=s1&path=apps%2Fchart.html');
		expect(screen.queryByRole('list', { name: 'Files from this reply' })).toBeNull();
	});

	it('draws an image the agent made where it made it, in its shape while it draws, and not again among the files', async () => {
		closeViewer();
		const drawing = tool('generate_image', { prompt: 'A lighthouse at dusk', aspect_ratio: '16:9' });
		const { unmount } = show(agent([user('u1', 'Draw a lighthouse'), assistant('a1', [drawing])], { status: 'streaming' }));
		const frame = screen.getAllByRole('status').find((status) => status.textContent === 'Making an image')!;
		expect(frame.style.aspectRatio).toBe('16 / 9');
		unmount();

		const made = tool('generate_image', { prompt: 'A lighthouse at dusk', aspect_ratio: '16:9' }, { output: { path: 'images/lighthouse-abc123.png', model: 'OpenAI: GPT Image 2.5 Flare', note: '' } });
		const text = 'Here it is: [lighthouse](../outputs/images/lighthouse-abc123.png)';
		renderWithQueries(
			<>
				<Thread sessionId="s1" agent={agent([user('u1', 'Draw a lighthouse'), assistant('a1', [made, { type: 'text', text }])])} />
				<OutputViewerHost />
			</>,
			[
				[['session', 's1'], session()],
				[['health'], { ok: true, openRouter: true }],
				[['budget', 's1'], { limits: { dailyUsd: null, taskUsd: null }, today: 0, task: 0, blocked: null }],
				[['models'], { models: [], default: '' }],
				[['outputs', 's1'], { source: 'saved', at: null, outputs: [{ path: 'images/lighthouse-abc123.png', size: 1, mtimeMs: 1 }] }],
			],
		);
		expect(screen.getByRole('img', { name: 'A lighthouse at dusk' }).getAttribute('src')).toBe('/api/sessions/s1/output?path=images%2Flighthouse-abc123.png');
		expect(screen.getByText('OpenAI: GPT Image 2.5 Flare')).toBeTruthy();
		expect(screen.queryByRole('list', { name: 'Files from this reply' })).toBeNull();
		fireEvent.click(screen.getByRole('img', { name: 'A lighthouse at dusk' }).closest('button')!);
		expect(await screen.findByRole('complementary', { name: 'Viewing lighthouse-abc123.png' })).toBeTruthy();
		fireEvent.keyDown(window, { key: 'Escape' });
	});

	it('shows the files a reply made as cards, and opens a linked one beside the chat, ready to mark up', async () => {
		closeViewer();
		const text = 'Both are in the Library:\n\n- [Editable SVG](../outputs/stream-architecture.svg)\n- [Browser-rendered PNG](../outputs/stream-architecture.png)\n\n![Preview](../outputs/stream-architecture.png)\n\nNotes in [the report](../outputs/reports/notes.md).';
		const shot = tool('screenshot', { url: 'http://localhost:5173' }, { output: { path: '../outputs/screenshots/home-1.png', title: 'Home' } });
		// A check screenshot it deleted before the reply ended is not one of its files.
		const check = tool('screenshot', { url: 'http://localhost:5173' }, { output: { path: '../outputs/check-1.png', title: 'Check' } });
		renderWithQueries(
			<>
				<Thread sessionId="s1" agent={agent([user('u1', 'Draw it'), assistant('a1', [shot, check, { type: 'text', text }])])} />
				<OutputViewerHost />
			</>,
			[
				[['session', 's1'], session()],
				[['health'], { ok: true, openRouter: true }],
				[['budget', 's1'], { limits: { dailyUsd: null, taskUsd: null }, today: 0, task: 0, blocked: null }],
				[['models'], { models: [], default: '' }],
				[['outputs', 's1'], { source: 'saved', at: null, outputs: ['screenshots/home-1.png', 'stream-architecture.svg', 'stream-architecture.png', 'reports/notes.md'].map((path) => ({ path, size: 1, mtimeMs: 1 })) }],
			],
		);
		// Its screenshot first, then the files its words link, each once.
		const cards = within(screen.getByRole('list', { name: 'Files from this reply' })).getAllByRole('listitem');
		expect(cards.map((card) => card.getAttribute('title'))).toEqual([
			'Open screenshots/home-1.png',
			'Open stream-architecture.svg',
			'Open stream-architecture.png',
			'Open reports/notes.md',
		]);
		// An image it saved draws in place; links keep the file's own address for a new tab.
		expect(screen.getByRole('img', { name: 'Preview' }).getAttribute('src')).toBe('/api/sessions/s1/output?path=stream-architecture.png');
		const link = screen.getByRole('link', { name: 'Browser-rendered PNG' });
		expect(link.getAttribute('href')).toBe('/api/sessions/s1/output?path=stream-architecture.png');
		fireEvent.click(link);
		const viewer = await screen.findByRole('complementary', { name: 'Viewing stream-architecture.png' });
		expect(within(viewer).getByText('3 of 4')).toBeTruthy();
		expect(within(viewer).getByRole('button', { name: /Mark up/ })).toBeTruthy();
		fireEvent.click(within(viewer).getByRole('button', { name: 'Next file' }));
		expect(await screen.findByRole('complementary', { name: 'Viewing notes.md' })).toBeTruthy();
		fireEvent.keyDown(window, { key: 'Escape' });
		await waitFor(() => expect(screen.queryByRole('complementary')).toBeNull());
	});

	it('says a page, an image or a file you deleted was deleted, instead of drawing it broken', () => {
		closeViewer();
		const page = tool('render_html', { title: 'Explainer', html: '<div>x</div>' }, { output: { path: 'renders/explainer-abc123.html', title: 'Explainer', height: 300 } });
		const made = { ...tool('generate_image', { prompt: 'A lighthouse' }, { output: { path: 'images/lighthouse-abc123.png', model: 'x', note: '' } }), toolCallId: 'image-2' };
		const text = 'See ![Chart](../outputs/chart.png) and [the report](../outputs/reports/notes.md).';
		renderWithQueries(<Thread sessionId="s1" agent={agent([user('u1', 'Make them'), assistant('a1', [page, made, { type: 'text', text }])])} />, [
			[['session', 's1'], session()],
			[['health'], { ok: true, openRouter: true }],
			[['budget', 's1'], { limits: { dailyUsd: null, taskUsd: null }, today: 0, task: 0, blocked: null }],
			[['models'], { models: [], default: '' }],
			[
				['outputs', 's1'],
				{ source: 'saved', at: null, outputs: [], deleted: ['renders/explainer-abc123.html', 'images/lighthouse-abc123.png', 'chart.png', 'reports/notes.md'] },
			],
		]);
		expect(screen.queryByTitle('Explainer')).toBeNull();
		expect(screen.getByRole('note', { name: 'Deleted page: explainer-abc123.html' })).toBeTruthy();
		expect(screen.queryByRole('img', { name: 'A lighthouse' })).toBeNull();
		expect(screen.getByRole('note', { name: 'Deleted image: lighthouse-abc123.png' })).toBeTruthy();
		// In the reply's words: no broken picture, and the link struck through rather than opening nothing.
		expect(screen.queryByRole('img', { name: 'Chart' })).toBeNull();
		expect(screen.getByText('Chart').closest('[role="note"]')?.textContent).toContain('This image was deleted');
		expect(screen.queryByRole('link', { name: 'the report' })).toBeNull();
		expect(screen.getByTitle('This file was deleted').textContent).toContain('the report');
		// Its cards stay, saying so, and open nothing.
		const cards = within(screen.getByRole('list', { name: 'Files from this reply' })).getAllByRole('listitem');
		expect(cards.map((card) => card.getAttribute('title'))).toEqual(['chart.png was deleted', 'reports/notes.md was deleted']);
		expect(cards.every((card) => card.tagName === 'DIV')).toBe(true);
	});
});

describe('chat navigation scrolling', () => {
	it('keeps following for a short conversation and a target clamped to the bottom', () => {
		const { container } = show(agent([user('u1', 'Latest input')]));
		const target = container.querySelector<HTMLElement>('[data-chat-input="u1"]')!;
		const scroller = target.parentElement!.parentElement!;
		Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 500 });
		Object.defineProperty(scroller, 'scrollHeight', { configurable: true, value: 400 });
		fireEvent.click(screen.getByRole('button', { name: /Go to input 1/ }));
		expect(screen.queryByRole('button', { name: /Jump to latest/ })).toBeNull();
		Object.defineProperty(scroller, 'scrollHeight', { configurable: true, value: 2000 });
		scroller.scrollTop = 1500;
		vi.spyOn(target, 'getBoundingClientRect').mockReturnValue({ top: 600 } as DOMRect);
		vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue({ top: 0 } as DOMRect);
		fireEvent.click(screen.getByRole('button', { name: /Go to input 1/ }));
		expect(screen.queryByRole('button', { name: /Jump to latest/ })).toBeNull();
	});

	it('releases following when navigating to an older input without reserving a gutter', () => {
		const { container } = show(agent([user('u1', 'Earlier input')]));
		const target = container.querySelector<HTMLElement>('[data-chat-input="u1"]')!;
		const scroller = target.parentElement!.parentElement!;
		expect(scroller.className).not.toContain('pr-[52px]');
		Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 500 });
		Object.defineProperty(scroller, 'scrollHeight', { configurable: true, value: 2000 });
		scroller.scrollTop = 1500;
		vi.spyOn(target, 'getBoundingClientRect').mockReturnValue({ top: -1000 } as DOMRect);
		vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue({ top: 0 } as DOMRect);
		const scroll = vi.spyOn(scroller, 'scrollTo').mockImplementation(() => {});
		fireEvent.click(screen.getByRole('button', { name: /Go to input 1/ }));
		expect(screen.getByRole('button', { name: /Jump to latest/ })).toBeTruthy();
		expect(scroll).toHaveBeenCalledWith({ top: 488, behavior: 'smooth' });
	});
	it('fetches the file list for its links when it opens and when a reply starts or ends, not after every tool call', async () => {
		const messages = [assistant('a1', [{ type: 'text', text: 'See `src/app.ts`.' }])];
		const view = show(agent(messages));
		await waitFor(() => expect(api.files).toHaveBeenCalledTimes(1));
		// A tool call marks the list stale; the thread waits for the reply to end.
		await act(() => view.client.invalidateQueries({ queryKey: ['files', 's1'] }));
		expect(api.files).toHaveBeenCalledTimes(1);
		view.rerender(
			<QueryClientProvider client={view.client}>
				<Thread sessionId="s1" agent={agent(messages, { status: 'streaming' })} />
			</QueryClientProvider>,
		);
		await waitFor(() => expect(api.files).toHaveBeenCalledTimes(2));
		await act(() => view.client.invalidateQueries({ queryKey: ['files', 's1'] }));
		view.rerender(
			<QueryClientProvider client={view.client}>
				<Thread sessionId="s1" agent={agent(messages)} />
			</QueryClientProvider>,
		);
		await waitFor(() => expect(api.files).toHaveBeenCalledTimes(3));
	});
	it('lets finished rows skip drawing off screen, but never the latest reply or the one being written', () => {
		show(agent([user('u1', 'First'), assistant('a1', [{ type: 'text', text: 'Old reply' }]), user('u2', 'Second'), assistant('a2', [{ type: 'text', text: 'Writing' }])], { status: 'streaming' }));
		const settled = (text: string) => Boolean(screen.getByText(text).closest('.thread-row-settled'));
		expect(settled('First')).toBe(true);
		expect(settled('Old reply')).toBe(true);
		expect(settled('Writing')).toBe(false);
	});
});

describe('progressive show streaming, inline page preview, and light theme sync', () => {
	beforeEach(() => {
		clearShowStateForTest();
		setShowPreview('s1', null);
		applyTheme('dark');
	});
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it('renders a live show-preview mid-stream and preserves user slider state when the settled card lands', () => {
		const liveMsg = { ...assistant('a1', [{ type: 'text', text: 'Here are the numbers:', state: 'streaming' }]), submissionId: 'sub-show' };
		const view = show(agent([user('u1', 'Estimate cost'), liveMsg], { status: 'streaming' }));

		act(() => {
			setShowPreview('s1', {
				toolCallId: 'show-live-1',
				spec: {
					title: 'Cost estimate',
					children: [
						{ type: 'number', name: 'seats', label: 'Seats', value: 2, min: 1, max: 10, slider: true },
						{ type: 'value', label: 'Total', formula: 'seats * 15', format: 'currency' },
					],
				},
			});
		});

		expect(screen.getByRole('heading', { name: 'Cost estimate' })).toBeTruthy();
		expect(screen.getByText('Drawing…')).toBeTruthy();
		expect(screen.getByText('$30.00')).toBeTruthy();

		// Drag slider while the card is still streaming.
		fireEvent.change(screen.getByRole('slider'), { target: { value: '5' } });
		expect(screen.getByText('$75.00')).toBeTruthy();

		// Handover to settled tool output with the same toolCallId keeps the slider value.
		const settledCard = {
			type: 'dynamic-tool',
			toolName: 'show',
			toolCallId: 'show-live-1',
			state: 'output-available',
			input: {
				title: 'Cost estimate',
				children: [
					{ type: 'number', name: 'seats', label: 'Seats', value: 2, min: 1, max: 10, slider: true },
					{ type: 'value', label: 'Total', formula: 'seats * 15', format: 'currency' },
				],
			},
			output: 'Shown',
		};
		act(() => setShowPreview('s1', null));
		view.rerender(
			<QueryClientProvider client={view.client}>
				<Thread
					sessionId="s1"
					agent={agent([user('u1', 'Estimate cost'), { ...assistant('a1', [{ type: 'text', text: 'Here are the numbers:' }, settledCard]), submissionId: 'sub-show' }])}
				/>
			</QueryClientProvider>,
		);

		expect(screen.queryByText('Drawing…')).toBeNull();
		expect(screen.getByText('$75.00')).toBeTruthy();
	});

	it('toggles an opt-in inline preview on PageCard and collapses it when opening beside the chat', async () => {
		closeViewer();
		const page = tool('save_page', { title: 'Dashboard', html: '<div>ok</div>' }, { output: { path: 'renders/dashboard-abc123.html', title: 'Dashboard', version: 1 } });
		renderWithQueries(
			<>
				<Thread sessionId="s1" agent={agent([user('u1', 'Build dashboard'), assistant('a1', [page])])} />
				<OutputViewerHost />
			</>,
			[
				[['session', 's1'], session()],
				[['health'], { ok: true, openRouter: true }],
				[['budget', 's1'], { limits: { dailyUsd: null, taskUsd: null }, today: 0, task: 0, blocked: null }],
				[['models'], { models: [], default: '' }],
				[['outputs', 's1'], { source: 'saved', at: null, outputs: [{ path: 'renders/dashboard-abc123.html', size: 1, mtimeMs: 1 }] }],
			],
		);

		// No iframe mounts until the user clicks Preview.
		expect(document.querySelector('iframe')).toBeNull();
		const previewBtn = screen.getByRole('button', { name: 'Preview' });
		expect(previewBtn.getAttribute('aria-expanded')).toBe('false');

		fireEvent.click(previewBtn);
		expect(screen.getByRole('button', { name: 'Hide' }).getAttribute('aria-expanded')).toBe('true');
		const frame = document.querySelector('iframe[title="Dashboard"]') as HTMLIFrameElement;
		expect(frame).toBeTruthy();
		expect(frame.getAttribute('src')).toBe('/api/sessions/s1/render-frame?path=renders%2Fdashboard-abc123.html&v=1');

		fireEvent.click(screen.getByRole('button', { name: 'Hide' }));
		expect(document.querySelector('iframe')).toBeNull();

		// Opening beside the chat also collapses any open inline preview.
		fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
		expect(document.querySelectorAll('iframe')).toHaveLength(1);
		fireEvent.click(screen.getByRole('button', { name: 'Open' }));
		expect(await screen.findByRole('complementary', { name: 'Viewing dashboard-abc123.html' })).toBeTruthy();
		expect(screen.getByRole('button', { name: 'Preview' }).getAttribute('aria-expanded')).toBe('false');
		fireEvent.keyDown(window, { key: 'Escape' });
	});

	it('syncs dark and light theme changes to HtmlFrame without reloading the iframe src', () => {
		expect(frameUrl('s1', 'renders/a.html', 0, 'dark')).toBe('/api/sessions/s1/render-frame?path=renders%2Fa.html');
		expect(frameUrl('s1', 'renders/a.html', 2, 'light')).toBe('/api/sessions/s1/render-frame?path=renders%2Fa.html&v=2&theme=light');

		const view = renderWithQueries(<HtmlFrame sessionId="s1" path="renders/a.html" title="Demo" />);
		const frame = view.container.querySelector('iframe') as HTMLIFrameElement;
		const initialSrc = frame.getAttribute('src');
		expect(initialSrc).toBe('/api/sessions/s1/render-frame?path=renders%2Fa.html');

		const postMessage = vi.fn();
		Object.defineProperty(frame, 'contentWindow', { value: { postMessage }, configurable: true });

		act(() => applyTheme('light'));
		expect(frame.getAttribute('src')).toBe(initialSrc);
		expect(frame.style.colorScheme).toBe('light');
		expect(postMessage).toHaveBeenCalledWith(
			expect.objectContaining({
				jsonrpc: '2.0',
				method: 'ui/notifications/host-context-changed',
				params: expect.objectContaining({ theme: 'light' }),
			}),
			window.location.origin,
		);
		act(() => applyTheme('dark'));
	});

	it('clears stale show-preview cards when the event stream drops and reconnects before a new reply', () => {
		const sources: Array<{
			url: string;
			onmessage: ((event: MessageEvent) => void) | null;
			onerror: ((event: Event) => void) | null;
			onopen: ((event: Event) => void) | null;
			close: ReturnType<typeof vi.fn>;
		}> = [];
		class MockEventSource {
			url: string;
			onmessage: ((event: MessageEvent) => void) | null = null;
			onerror: ((event: Event) => void) | null = null;
			onopen: ((event: Event) => void) | null = null;
			close = vi.fn();
			constructor(url: string) {
				this.url = url;
				sources.push(this);
			}
		}
		vi.stubGlobal('EventSource', MockEventSource);

		function LiveBridge() {
			useLiveUpdates();
			return null;
		}

		const firstLive = { ...assistant('a1', [{ type: 'text', text: 'Working on first', state: 'streaming' }]), submissionId: 'sub-1' };
		const view = renderWithQueries(
			<>
				<LiveBridge />
				<Thread sessionId="s1" agent={agent([user('u1', 'First'), firstLive], { status: 'streaming' })} />
			</>,
		);

		const es = sources[0];
		expect(es).toBeTruthy();
		act(() => {
			es.onopen?.(new Event('open'));
			es.onmessage?.(
				new MessageEvent('message', {
					data: JSON.stringify({
						kind: 'show-preview',
						id: 's1',
						preview: {
							toolCallId: 'old-call',
							spec: { title: 'Old preview', children: [{ type: 'text', text: 'stale' }] },
						},
					}),
				}),
			);
		});
		expect(screen.getByRole('heading', { name: 'Old preview' })).toBeTruthy();

		// Stream drops before the null clear event, then reconnects.
		act(() => {
			es.onerror?.(new Event('error'));
			es.onopen?.(new Event('open'));
		});

		// New streaming reply in the same session must not show the old preview.
		const settledFirst = { ...assistant('a1', [{ type: 'text', text: 'First done' }]), submissionId: 'sub-1' };
		const secondLive = { ...assistant('a2', [{ type: 'text', text: 'Second reply', state: 'streaming' }]), submissionId: 'sub-2' };
		view.rerender(
			<QueryClientProvider client={view.client}>
				<LiveBridge />
				<Thread sessionId="s1" agent={agent([user('u1', 'First'), settledFirst, user('u2', 'Second'), secondLive], { status: 'streaming' })} />
			</QueryClientProvider>,
		);
		expect(screen.queryByRole('heading', { name: 'Old preview' })).toBeNull();
	});
});

describe('Step image previews', () => {
	beforeEach(() => {
		closeViewer();
		vi.clearAllMocks();
		api.waiting.mockResolvedValue({ messages: [] });
		api.joins.mockResolvedValue({ joins: [] });
		forgetOpeningPrompt('s1');
	});

	it('shows a small preview for images read from /tmp and opens them from either the row or the thumbnail', async () => {
		const readImage = tool(
			'read',
			{ path: '/tmp/v/east.jpg' },
			[
				{ type: 'text', text: '/tmp/v/east.jpg, an image:' },
				{ type: 'image', data: 'att_entry_tool_outcome_abc_1', mimeType: 'image/jpeg' },
			],
		);
		renderWithQueries(
			<>
				<Thread sessionId="s1" agent={agent([user('u1', 'Inspect captures'), assistant('a1', [readImage])], { status: 'streaming' })} />
				<OutputViewerHost />
			</>,
			[
				[['session', 's1'], session()],
				[['health'], { ok: true, openRouter: true }],
				[['budget', 's1'], { limits: { dailyUsd: null, taskUsd: null }, today: 0, task: 0, blocked: null }],
				[['models'], { models: [], default: '' }],
				[['outputs', 's1'], { source: 'saved', at: null, outputs: [], deleted: ['/tmp/v/east.jpg'] }],
			],
		);

		const img = screen.getByRole('img', { name: '/tmp/v/east.jpg' });
		expect(img.getAttribute('src')).toBe('/api/agents/coder/s1/attachments/att_entry_tool_outcome_abc_1');
		expect(img.className).toContain('max-h-24');
		expect(img.className).toContain('max-w-40');

		// Clicking the heading row itself opens the image viewer.
		const buttons = screen.getAllByRole('button', { name: /east\.jpg/ });
		expect(buttons.length).toBeGreaterThanOrEqual(2);
		fireEvent.click(buttons[0]);
		const viewer = await screen.findByRole('complementary', { name: 'Viewing east.jpg' });
		expect(within(viewer).getByText('/tmp/v')).toBeTruthy();
		expect(within(viewer).getByRole('img', { name: 'east.jpg' }).getAttribute('src')).toBe('/api/agents/coder/s1/attachments/att_entry_tool_outcome_abc_1');
		fireEvent.keyDown(window, { key: 'Escape' });
		await waitFor(() => expect(screen.queryByRole('complementary')).toBeNull());

		// Clicking the thumbnail also opens it.
		fireEvent.click(img.closest('button')!);
		expect(await screen.findByRole('complementary', { name: 'Viewing east.jpg' })).toBeTruthy();
		fireEvent.keyDown(window, { key: 'Escape' });
	});

	it('matches multiple images in one read call to their paths and steps through them in the viewer', async () => {
		const multiRead = tool(
			'read',
			{ path: '/tmp/v/a.png', more: [{ path: '/tmp/v/b.webp' }] },
			[
				{ type: 'text', text: '==> /tmp/v/a.png <==\n/tmp/v/a.png, an image:' },
				{ type: 'image', data: 'att_a_1', mimeType: 'image/png' },
				{ type: 'text', text: '\n==> /tmp/v/b.webp <==\n/tmp/v/b.webp, an image:' },
				{ type: 'image', data: 'att_b_1', mimeType: 'image/webp' },
			],
		);
		renderWithQueries(
			<>
				<Thread
					sessionId="inc-1"
					conversationUrl="/api/agents/incognito/inc-1"
					agent={agent([user('u1', 'Compare'), assistant('a1', [multiRead])], { status: 'streaming' })}
				/>
				<OutputViewerHost />
			</>,
			[
				[['session', 'inc-1'], session({ id: 'inc-1' })],
				[['health'], { ok: true, openRouter: true }],
				[['budget', 'inc-1'], { limits: { dailyUsd: null, taskUsd: null }, today: 0, task: 0, blocked: null }],
				[['models'], { models: [], default: '' }],
			],
		);

		const first = screen.getByRole('img', { name: '/tmp/v/a.png' });
		const second = screen.getByRole('img', { name: '/tmp/v/b.webp' });
		expect(first.getAttribute('src')).toBe('/api/agents/incognito/inc-1/attachments/att_a_1');
		expect(second.getAttribute('src')).toBe('/api/agents/incognito/inc-1/attachments/att_b_1');

		fireEvent.click(first.closest('button')!);
		const viewer = await screen.findByRole('complementary', { name: 'Viewing a.png' });
		expect(within(viewer).getByText('1 of 2')).toBeTruthy();
		fireEvent.click(within(viewer).getByRole('button', { name: 'Next file' }));
		expect(await screen.findByRole('complementary', { name: 'Viewing b.webp' })).toBeTruthy();
		fireEvent.keyDown(window, { key: 'Escape' });
	});

	it('opens screenshot steps from either the row or thumbnail in small size and handles broken read images', async () => {
		const shot = tool('screenshot', { url: 'http://localhost:5173' }, { output: { path: '../outputs/screenshots/home.png', title: 'Home' } });
		const broken = {
			...tool('read', { path: '/tmp/v/missing.png' }, [
				{ type: 'text', text: '/tmp/v/missing.png, an image:' },
				{ type: 'image', data: 'att_missing', mimeType: 'image/png' },
			]),
			toolCallId: 'read-broken',
		};
		const unsafeSvg = {
			...tool('read', { path: '/tmp/v/icon.svg' }, [
				{ type: 'text', text: '/tmp/v/icon.svg, an image:' },
				{ type: 'image', data: 'PHN2Zz4=', mimeType: 'image/svg+xml' },
			]),
			toolCallId: 'read-svg',
		};
		renderWithQueries(
			<>
				<Thread sessionId="s1" agent={agent([user('u1', 'Check'), assistant('a1', [shot, broken, unsafeSvg])], { status: 'streaming' })} />
				<OutputViewerHost />
			</>,
			[
				[['session', 's1'], session()],
				[['health'], { ok: true, openRouter: true }],
				[['budget', 's1'], { limits: { dailyUsd: null, taskUsd: null }, today: 0, task: 0, blocked: null }],
				[['models'], { models: [], default: '' }],
				[['outputs', 's1'], { source: 'saved', at: null, outputs: [{ path: 'screenshots/home.png', size: 1, mtimeMs: 1 }] }],
			],
		);

		const shotImg = screen.getByRole('img', { name: 'screenshots/home.png' });
		expect(shotImg.className).toContain('max-h-24');
		expect(shotImg.className).toContain('max-w-40');

		// SVG data blocks are never rendered as inline images.
		expect(screen.queryByRole('img', { name: '/tmp/v/icon.svg' })).toBeNull();

		// Broken read image swaps to a compact filename fallback.
		const brokenImg = screen.getByRole('img', { name: '/tmp/v/missing.png' });
		fireEvent.error(brokenImg);
		expect(await screen.findByText('missing.png')).toBeTruthy();

		// Clicking the screenshot heading row opens the viewer.
		const shotRowBtn = screen.getByRole('button', { name: /Took a screenshot of/ });
		fireEvent.click(shotRowBtn);
		expect(await screen.findByRole('complementary', { name: 'Viewing home.png' })).toBeTruthy();
		fireEvent.keyDown(window, { key: 'Escape' });
	});
});
