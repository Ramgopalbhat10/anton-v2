import { QueryClientProvider } from '@tanstack/react-query';
import type { FlueConversationMessage, UseFlueAgentResult } from '@flue/react';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithQueries, session } from './render';

const api = vi.hoisted(() => ({
	editSession: vi.fn(),
	session: vi.fn(),
	changes: vi.fn(async () => ({ patch: '', source: 'saved' })),
	health: vi.fn(),
	budget: vi.fn(),
	models: vi.fn(),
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
const { setPendingPrompt } = await import('@/lib/pending-prompt');
const { forgetOpeningPrompt, openingPrompt, rememberOpeningPrompt } = await import('@/lib/starting');

function agent(messages: unknown[], patch: Partial<UseFlueAgentResult> = {}): UseFlueAgentResult {
	return {
		messages: messages as FlueConversationMessage[],
		status: 'idle',
		historyReady: true,
		settlements: [],
		sendMessage: vi.fn(async () => undefined),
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

describe('Thread opening preview', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		api.changes.mockResolvedValue({ patch: '', source: 'saved' });
		api.waiting.mockResolvedValue({ messages: [] });
		forgetOpeningPrompt('s1');
	});

	it('keeps the opening preview and attachments visible when a follow-up local echo arrives before the brief', async () => {
		const brief = [
			'Prorate mid-cycle plan changes',
			'<attachment name="plan-change.png" path="plan-change.png" kind="PNG image" size="1024" library="project">\nAn image.\n</attachment>',
			'<attachment name="rules.md" path="rules.md" kind="Markdown" size="512" library="project">\n# Rules\n</attachment>',
		].join('\n\n');
		const sendMessage = vi.fn(async () => undefined);
		const view = show(
			agent([], { status: 'streaming', historyReady: false, sendMessage }),
			{ spaceId: 'space_1', working: true, threadState: 'working', brief: null, handingBrief: brief },
			[{ id: 'openrouter/test/model', name: 'Test Model', vendor: 'Test', vision: true, reasoning: [], price: { input: 0, output: 0 }, contextLength: 128_000, createdAt: 0 } as never],
		);
		await waitFor(() => expect(openingPrompt('s1')).toBe(brief));

		const box = screen.getByRole('textbox', { name: 'Add to what the agent is doing' });
		await userEvent.type(box, 'Also check refunds');
		await userEvent.click(screen.getByRole('button', { name: 'Send message' }));
		await waitFor(() => expect(sendMessage).toHaveBeenCalledWith('Also check refunds', { images: [] }));

		const localFollowUp = {
			id: 'local:1',
			role: 'user',
			purpose: 'user',
			display: 'visible',
			parts: [{ type: 'text', text: 'Also check refunds', state: 'done' }],
		};
		view.rerender(
			<QueryClientProvider client={view.client}>
				<Thread sessionId="s1" agent={agent([localFollowUp], { status: 'submitted', historyReady: true, sendMessage })} />
			</QueryClientProvider>,
		);
		expect(screen.getAllByText('Prorate mid-cycle plan changes')).toHaveLength(1);
		expect(screen.getByRole('img', { name: 'plan-change.png' }).getAttribute('src')).toBe('/api/spaces/space_1/file?path=plan-change.png');
		expect(screen.getAllByText('rules.md')).toHaveLength(1);
		expect(screen.getByText('Also check refunds')).toBeTruthy();
		expect(openingPrompt('s1')).toBe(brief);

		// Handover clears handingBrief before Flue lists the brief: keep both the opening preview and local follow-up.
		act(() => {
			view.client.setQueryData(['session', 's1'], session({ spaceId: 'space_1', working: true, threadState: 'working', brief: null, handingBrief: null }));
		});
		expect(screen.getAllByText('Prorate mid-cycle plan changes')).toHaveLength(1);
		expect(screen.getByRole('img', { name: 'plan-change.png' }).getAttribute('src')).toBe('/api/spaces/space_1/file?path=plan-change.png');
		expect(screen.getAllByText('rules.md')).toHaveLength(1);
		expect(screen.getByText('Also check refunds')).toBeTruthy();
		expect(openingPrompt('s1')).toBe(brief);

		// Once Flue lists the opening submission in history, retire the opening preview and forget the cached brief.
		view.rerender(
			<QueryClientProvider client={view.client}>
				<Thread
					sessionId="s1"
					agent={agent(
						[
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
							{ ...localFollowUp, submissionId: 'sub-2' },
						],
						{ status: 'streaming', historyReady: true, sendMessage },
					)}
				/>
			</QueryClientProvider>,
		);
		await waitFor(() => expect(openingPrompt('s1')).toBeUndefined());
		expect(screen.getAllByText('Prorate mid-cycle plan changes')).toHaveLength(1);
		expect(screen.getAllByText('rules.md')).toHaveLength(1);
		expect(screen.getAllByText('Also check refunds')).toHaveLength(1);
	});

	it('keeps opening preview across a failed follow-up send and retires it on stop or opening failure', async () => {
		const brief = [
			'Prorate mid-cycle plan changes',
			'<attachment name="rules.md" path="rules.md" kind="Markdown" size="512" library="project">\n# Rules\n</attachment>',
		].join('\n\n');
		rememberOpeningPrompt('s1', brief);
		const failedFollowUp = {
			id: 'local:1',
			role: 'user',
			purpose: 'user',
			display: 'visible',
			parts: [{ type: 'text', text: 'Also check refunds', state: 'done' }],
		};
		const view = show(
			agent([failedFollowUp], {
				status: 'error',
				historyReady: true,
				failedSends: [{ id: 'local:1', message: 'Also check refunds', error: new Error('Offline') }],
			}),
			{ spaceId: 'space_1', working: true, threadState: 'working', brief: null, handingBrief: null },
		);
		expect(screen.getAllByText('Prorate mid-cycle plan changes')).toHaveLength(1);
		expect(screen.getAllByText('rules.md')).toHaveLength(1);
		expect(openingPrompt('s1')).toBe(brief);

		// Stopping the running thread retires the opening preview and clears the remembered brief.
		view.rerender(
			<QueryClientProvider client={view.client}>
				<Thread sessionId="s1" agent={agent([], { status: 'streaming', historyReady: true })} />
			</QueryClientProvider>,
		);
		api.stopAgent.mockResolvedValueOnce(undefined);
		fireEvent.click(screen.getByRole('button', { name: 'Stop the agent' }));
		await waitFor(() => expect(openingPrompt('s1')).toBeUndefined());
		expect(screen.queryByText('Prorate mid-cycle plan changes')).toBeNull();
		view.unmount();

		// An aborted settlement for the opening submission retires the preview too.
		rememberOpeningPrompt('s1', brief);
		const abortedView = show(
			agent([{ id: 'aborted-1', role: 'system', purpose: 'advisory', display: 'visible', parts: [{ type: 'text', text: 'Submission was aborted.' }], settlement: { outcome: 'aborted' } }], {
				settlements: [{ submissionId: 'sub-1', outcome: 'aborted' }],
			}),
			{ spaceId: 'space_1', working: false, threadState: 'waiting', brief: null, handingBrief: null },
		);
		await waitFor(() => expect(openingPrompt('s1')).toBeUndefined());
		expect(screen.queryByText('Prorate mid-cycle plan changes')).toBeNull();
		abortedView.unmount();

		// An opening submission failure retires the preview too.
		rememberOpeningPrompt('s1', brief);
		show(
			agent([], { status: 'error', settlements: [{ submissionId: 'sub-1', outcome: 'failed' }] }),
			{ spaceId: 'space_1', status: 'error', working: false, threadState: 'waiting', brief: null, handingBrief: null },
		);
		await waitFor(() => expect(openingPrompt('s1')).toBeUndefined());
		expect(screen.queryByText('Prorate mid-cycle plan changes')).toBeNull();
	});

	it('retires an assembled create-chat opening prompt cleanly when Flue echoes local:1', async () => {
		const assembled = [
			'Look at the attached file.',
			'<attachment name="spec.txt" path="spec.txt" kind="text" size="12">\nhello world\n</attachment>',
		].join('\n\n');
		rememberOpeningPrompt('s1', assembled);
		setPendingPrompt('s1', assembled);
		const localFirst = {
			id: 'local:1',
			role: 'user',
			purpose: 'user',
			display: 'visible',
			parts: [{ type: 'text', text: assembled, state: 'done' }],
		};
		const sendMessage = vi.fn(async () => undefined);
		const view = show(agent([], { status: 'idle', historyReady: true, sendMessage }), { working: true, threadState: 'working' });
		await waitFor(() => expect(sendMessage).toHaveBeenCalledWith(assembled));
		view.rerender(
			<QueryClientProvider client={view.client}>
				<Thread sessionId="s1" agent={agent([localFirst], { status: 'submitted', historyReady: true, sendMessage })} />
			</QueryClientProvider>,
		);
		await waitFor(() => expect(openingPrompt('s1')).toBeUndefined());
		expect(screen.getAllByText('spec.txt')).toHaveLength(1);
	});
});
