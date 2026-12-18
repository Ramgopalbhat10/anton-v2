import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { SubagentRun } from '@/lib/api/sessions';
import { renderWithQueries, session } from './render';

const { AgentsCard } = await import('@/components/thread/subagents');
const { plainLine } = await import('@/lib/subagents');
const { AgentsTab } = await import('@/components/workspace/agents-tab');
const { toggleQueuedFix, clearQueuedFixes } = await import('@/lib/fix-queue');
const { ShowPanel, focusRun } = await import('@/lib/workspace');

const now = Date.now();
const run = (patch: Partial<SubagentRun>): SubagentRun => ({
	id: 'run-1',
	agent: 'browser',
	prompt: 'Open news.ycombinator.com and report the top 3 stories.\nUse the comments pages.',
	description: 'Check top Hacker News stories',
	toolCallId: 'call-1',
	status: 'running',
	startedAt: new Date(now - 25_000).toISOString(),
	durationMs: null,
	model: 'gpt-6-luna',
	tokens: 15_000,
	calls: 3,
	steps: [
		{ id: 's1', tool: 'browser', input: { action: 'open', url: 'https://news.ycombinator.com' }, state: 'done', at: new Date(now - 20_000).toISOString(), durationMs: 1200 },
		{ id: 's2', tool: 'browser', input: { action: 'back' }, state: 'running', at: new Date(now - 5_000).toISOString(), durationMs: null },
	],
	writing: null,
	result: null,
	...patch,
});
const finished = run({
	id: 'run-0',
	agent: 'tester',
	prompt: 'Run the tests',
	description: null,
	toolCallId: 'call-0',
	status: 'failed',
	durationMs: 9000,
	tokens: 2000,
	steps: [{ id: 't1', tool: 'bash', input: { command: 'npm test' }, state: 'failed', at: new Date(now).toISOString(), durationMs: 8000 }],
	result: '**npm test** exited 1',
});

describe('Agents card in the thread', () => {
	it('shows each subagent on one line, says what a working one does, and opens the Agents panel on the run', () => {
		const showPanel = vi.fn();
		renderWithQueries(
			<ShowPanel.Provider value={showPanel}>
				<AgentsCard
					sessionId="s1"
					calls={[
						{ toolCallId: 'call-1', agent: 'browser', prompt: run({}).prompt, description: 'Check top Hacker News stories', running: true, failed: false, output: '' },
						{ toolCallId: 'call-0', agent: 'tester', prompt: 'Run the tests', description: '', running: false, failed: true, output: '' },
					]}
				/>
			</ShowPanel.Provider>,
			[[['subagents', 's1'], { runs: [run({}), finished] }]],
		);
		const card = screen.getByRole('region', { name: '2 agents on this reply' });
		// Its kind, steps and time as chips; no totals or footer.
		expect(within(card).getByText('Browser')).toBeTruthy();
		expect(within(card).getByText('2 steps')).toBeTruthy();
		expect(within(card).getByText('Went back')).toBeTruthy();
		expect(within(card).getByText('Failed')).toBeTruthy();
		expect(within(card).queryByText(/tok/)).toBeNull();
		expect(within(card).queryByRole('button', { name: 'Open agents' })).toBeNull();
		// A finished run's answer waits for the peek.
		expect(within(card).queryByText('npm test exited 1')).toBeNull();
		fireEvent.click(screen.getByText('Check top Hacker News stories'));
		expect(showPanel).toHaveBeenCalledWith('Agents');
	});

	it('shows the rest of a subagent on hover: its answer, numbers and a way into the Agents panel', async () => {
		const showPanel = vi.fn();
		renderWithQueries(
			<ShowPanel.Provider value={showPanel}>
				<AgentsCard sessionId="s8" calls={[{ toolCallId: 'call-0', agent: 'tester', prompt: 'Run the tests', description: '', running: false, failed: true, output: '' }]} />
			</ShowPanel.Provider>,
			[[['subagents', 's8'], { runs: [finished] }]],
		);
		fireEvent.pointerEnter(screen.getByText('Run the tests').closest('button') as HTMLElement, { pointerType: 'mouse' });
		const open = await screen.findByRole('button', { name: 'Open in Agents' });
		const peek = open.closest('.in-pop') as HTMLElement;
		expect(within(peek).getByText('npm test exited 1')).toBeTruthy();
		expect(within(peek).getByText('1 step · 9s · 2K tok · gpt-6-luna')).toBeTruthy();
		fireEvent.click(open);
		expect(showPanel).toHaveBeenCalledWith('Agents');
	});

	it('shows full stepCount in AgentsCard and RunPeek when summary carries only the latest step', async () => {
		const showPanel = vi.fn();
		const summaryRun = run({ stepCount: 12, steps: [{ id: 's12', tool: 'browser', input: { action: 'back' }, state: 'running', at: new Date(now - 5_000).toISOString(), durationMs: null }] });
		renderWithQueries(
			<ShowPanel.Provider value={showPanel}>
				<AgentsCard
					sessionId="s-sum"
					calls={[{ toolCallId: 'call-1', agent: 'browser', prompt: summaryRun.prompt, description: 'Check top Hacker News stories', running: true, failed: false, output: '' }]}
				/>
			</ShowPanel.Provider>,
			[[['subagents', 's-sum', 'summary'], { runs: [summaryRun] }]],
		);
		expect(screen.getByText('12 steps')).toBeTruthy();
		expect(screen.getByText('Went back')).toBeTruthy();
		fireEvent.pointerEnter(screen.getByText('Check top Hacker News stories').closest('button') as HTMLElement, { pointerType: 'mouse' });
		const open = await screen.findByRole('button', { name: 'Open in Agents' });
		const peek = open.closest('.in-pop') as HTMLElement;
		expect(within(peek).getByText(/12 steps · /)).toBeTruthy();
	});

	it('turns a Markdown line into plain words for a preview', () => {
		expect(plainLine('\n- **Page title:** [Example](https://example.com) `x`')).toBe('Page title: Example x');
		expect(plainLine('## Done')).toBe('Done');
	});
});

function renderPanel(id: string, runs: SubagentRun[]) {
	return renderWithQueries(<AgentsTab sessionId={id} />, [
		[['session', id], session({ id })],
		[['findings', id], { findings: [] }],
		[['subagents', id], { runs }],
	]);
}

describe('Agents panel', () => {
	it('keeps the focused Activity step expanded when the run finishes, but reopens on Response', async () => {
		const user = userEvent.setup();
		const live = run({});
		focusRun('follow', live.id);
		const { client } = renderPanel('follow', [live]);
		const activity = screen.getByRole('tabpanel', { name: 'Activity' });
		const step = within(activity).getByRole('button', { name: /Went back/ });
		step.focus();
		await user.keyboard('{Enter}');
		activity.scrollTop = 80;
		const steps = live.steps.map((entry) => ({ ...entry, state: 'done', durationMs: entry.durationMs ?? 500 }));
		client.setQueryData(['subagents', 'follow'], { runs: [{ ...live, steps, status: 'done', durationMs: 25000, result: 'Complete answer' }] });
		await waitFor(() => expect(screen.queryByRole('button', { name: 'Stop the browser agent' })).toBeNull());
		expect(screen.getByRole('tab', { selected: true }).textContent).toBe('Activity');
		expect(screen.getByRole('tabpanel')).toBe(activity);
		expect(activity.scrollTop).toBe(80);
		expect(step.getAttribute('aria-expanded')).toBe('true');
		expect(document.activeElement).toBe(step);
		await user.click(screen.getByRole('button', { name: 'All agents' }));
		await user.click(screen.getByText('Check top Hacker News stories'));
		expect(screen.getByRole('tabpanel', { name: 'Response' }).textContent).toContain('Complete answer');
	});

	it('moves between the available run tabs with arrows and tabs into the linked panel', async () => {
		const user = userEvent.setup();
		focusRun('keys', finished.id);
		renderPanel('keys', [finished]);
		const response = screen.getByRole('tab', { name: 'Response' });
		const activity = screen.getByRole('tab', { name: 'Activity' });
		response.focus();
		await user.keyboard('{ArrowRight}');
		expect(document.activeElement).toBe(activity);
		expect(screen.getByRole('tab', { selected: true })).toBe(activity);
		await user.keyboard('{ArrowRight}');
		expect(document.activeElement).toBe(response);
		await user.keyboard('{ArrowLeft}');
		expect(document.activeElement).toBe(activity);
		await user.keyboard('{Home}');
		expect(document.activeElement).toBe(response);
		const panel = screen.getByRole('tabpanel', { name: 'Response' });
		expect(document.getElementById(response.getAttribute('aria-controls')!)).toBe(panel);
		expect(document.getElementById(panel.getAttribute('aria-labelledby')!)).toBe(response);
		await user.tab();
		expect(document.activeElement).toBe(panel);
	});

	it('uses a single keyboard stop and arrow selection for the run filters', async () => {
		const user = userEvent.setup();
		renderPanel('filter-keys', [run({}), finished]);
		const filters = within(screen.getByRole('radiogroup', { name: 'Show runs' }));
		filters.getByRole('radio', { name: /All/ }).focus();
		await user.keyboard('{ArrowLeft}');
		expect(document.activeElement).toBe(filters.getByRole('radio', { name: /Running/, checked: true }));
		expect(screen.queryByText('Run the tests')).toBeNull();
		await user.keyboard('{ArrowRight}');
		expect(document.activeElement).toBe(filters.getByRole('radio', { name: /All/, checked: true }));
		await user.tab();
		expect(document.activeElement).toBe(screen.getByRole('button', { name: /Check top Hacker News stories/ }));
	});

	it('shows the full original response, then only the findings belonging to that run', () => {
		const s = 'review';
		const review = run({ agent: 'reviewer', status: 'done', result: '**Answer**\n\nThe last paragraph.' });
		const bug = { id: 'f1', runId: review.id, ref: 'bug-1', number: 1, title: 'Small inputs', body: 'Safari may zoom.', status: 'open', severity: 'medium', kind: 'bug', repro: 'Focus the field' };
		const claimed = { ...bug, id: 'f2', number: 2, runId: 'claimed', claimedAt: '2026-01-01' };
		const queued = { ...bug, id: 'f3', number: 3, runId: 'queued' };
		toggleQueuedFix(s, 3);
		const { unmount } = renderWithQueries(<AgentsTab sessionId={s} />, [
			[['session', s], session({ id: s, working: true })],
			[['findings', s], { findings: [bug, claimed, queued, { ...bug, runId: null }] }],
			[['subagents', s], { runs: [review, { ...review, id: 'claimed' }, { ...review, id: 'queued' }] }],
		]);
		const pending = screen.getByRole('region', { name: 'Needs you' });
		fireEvent.click(within(pending).getByRole('button'));
		const response = screen.getByRole('tabpanel', { name: 'Response' });
		expect(within(response).getByText('Answer').tagName).toBe('STRONG');
		expect(within(response).getByText('The last paragraph.')).toBeTruthy();
		expect(within(response).getByRole('button', { name: 'Copy response' })).toBeTruthy();
		fireEvent.click(screen.getByRole('tab', { name: /Findings.*1/ }));
		expect(screen.getByText('Safari may zoom.')).toBeTruthy();
		expect(screen.getByText('How to reproduce')).toBeTruthy();
		expect(screen.getByRole('button', { name: 'Quote in chat' })).toBeTruthy();
		unmount();
		clearQueuedFixes(s);
	});

	it('shows live writing and the final response for a run opened from chat, without a findings tab', async () => {
		focusRun('direct', 'run-1');
		const { client } = renderPanel('direct', [run({ writing: 'Partial answer' })]);
		expect(screen.queryByRole('tab', { name: /Findings/ })).toBeNull();
		fireEvent.click(screen.getByRole('tab', { name: 'Response' }));
		expect(await screen.findByText('Partial answer')).toBeTruthy();
		client.setQueryData(['subagents', 'direct'], { runs: [run({ status: 'done', result: 'Complete answer' })] });
		expect(await screen.findByText('Complete answer')).toBeTruthy();
	});

	it('groups runs, filters the list and returns from live Activity with the filter intact', () => {
		focusRun('s2', null);
		renderPanel('s2', [run({}), finished]);
		const running = screen.getByRole('region', { name: 'Running' });
		expect(within(running).getByText('Check top Hacker News stories')).toBeTruthy();
		const done = screen.getByRole('region', { name: 'Finished' });
		expect(within(done).getByText('Run the tests')).toBeTruthy();
		expect(within(done).getByText('npm test exited 1')).toBeTruthy();
		fireEvent.click(screen.getByRole('radio', { name: /Running/ }));
		expect(screen.queryByText('Run the tests')).toBeNull();
		fireEvent.click(screen.getByText('Check top Hacker News stories'));
		expect(screen.getByRole('tabpanel', { name: 'Activity' })).toBeTruthy();
		expect(screen.getByRole('button', { name: 'Stop the browser agent' })).toBeTruthy();
		fireEvent.click(screen.getByText('Brief from the agent'));
		expect(screen.getByText(/Use the comments pages/)).toBeTruthy();
		const steps = screen.getByRole('region', { name: 'Steps' });
		expect(
			within(steps)
				.getAllByRole('listitem')
				.map((item) => item.textContent),
		).toEqual([expect.stringContaining('Opened https://news.ycombinator.com'), expect.stringContaining('Went back')]);
		expect(screen.getByText('15K')).toBeTruthy();
		expect(screen.getByText('gpt-6-luna')).toBeTruthy();

		fireEvent.click(screen.getByRole('button', { name: 'All agents' }));
		expect(screen.getByRole('radio', { name: /Running/, checked: true })).toBeTruthy();
	});

	it('opens a step the decision model drove into its actions', () => {
		const driven = run({
			id: 'run-2',
			toolCallId: 'call-2',
			steps: [
				{
					id: 'd1',
					tool: 'browser',
					input: { action: 'do', goal: 'Fill in the newsletter form' },
					state: 'done',
					at: new Date(now - 20_000).toISOString(),
					durationMs: 2900,
					detail: {
						outcome: 'needs_confirmation',
						actions: [
							{ what: 'Typed email into textbox "Email"', p: 1 },
							{ what: 'Clicked checkbox "Weekly"', p: 0.62 },
						],
						decisions: 4,
						cost: 0.0004,
					},
				},
			],
		});
		focusRun('s5', null);
		renderPanel('s5', [driven, finished]);
		fireEvent.click(screen.getAllByRole('button', { name: /Check top Hacker News stories/ })[0]);
		const steps = screen.getByRole('region', { name: 'Steps' });
		expect(within(steps).getByText('Fill in the newsletter form')).toBeTruthy();
		fireEvent.click(within(steps).getByText('Fill in the newsletter form'));
		expect(within(steps).getByText('Typed email into textbox "Email"')).toBeTruthy();
		expect(within(steps).getByText('0.62')).toBeTruthy();
		expect(within(steps).getByText('Needs confirmation')).toBeTruthy();
		expect(within(steps).getByText('Jev 4 · $0.0004')).toBeTruthy();
	});

	it('shows the checks the decision model made on a plain step, with what it judged and what it cost', () => {
		const read = run({
			id: 'run-7',
			toolCallId: 'call-7',
			status: 'done',
			steps: [
				{
					id: 'o1',
					tool: 'browser',
					input: { action: 'open', url: 'https://mrgb.in' },
					state: 'done',
					at: new Date(now - 9000).toISOString(),
					durationMs: 1200,
					detail: { outcome: null, actions: [{ what: 'Kept 3 of 7 parts of the page for the job', p: null }], decisions: 1, cost: 0.0002 },
				},
			],
		});
		focusRun('s7', 'run-7');
		renderPanel('s7', [read]);
		fireEvent.click(screen.getByRole('tab', { name: 'Activity' }));
		fireEvent.click(screen.getByText('Expand all'));
		const steps = screen.getByRole('region', { name: 'Steps' });
		expect(within(steps).getByText('Kept 3 of 7 parts of the page for the job')).toBeTruthy();
		expect(within(steps).getByText('Jev 1 · $0.0002')).toBeTruthy();
		// A finished check is not a page being driven.
		expect(within(steps).queryByText('Driving')).toBeNull();
	});

	it('lists newest runs first and times a quick step in milliseconds', () => {
		focusRun('s6', null);
		const started = (id: string, ago: number, description: string): SubagentRun =>
			run({
				id,
				description,
				status: 'done',
				startedAt: new Date(now - ago).toISOString(),
				durationMs: 4000,
				steps: [{ id: `${id}-1`, tool: 'read', input: { path: 'src/app.ts' }, state: 'done', at: new Date(now - ago).toISOString(), durationMs: 44 }],
			});
		// Newest first, as the server lists them.
		renderPanel('s6', [started('c', 1000, 'Batch 3'), started('b', 2000, 'Batch 2'), started('a', 3000, 'Batch 1')]);
		const done = screen.getByRole('region', { name: 'Finished' });
		expect(
			within(done)
				.getAllByText(/^Batch/)
				.map((item) => item.textContent),
		).toEqual(['Batch 3', 'Batch 2', 'Batch 1']);
		fireEvent.click(within(done).getAllByRole('button')[0]);
		expect(screen.getByText('No written response.')).toBeTruthy();
		fireEvent.click(screen.getByRole('tab', { name: 'Activity' }));
		expect(within(screen.getByRole('region', { name: 'Steps' })).getByText('44ms')).toBeTruthy();
	});

	it('shows a failed run with why', () => {
		focusRun('s3', 'run-0');
		renderPanel('s3', [finished]);
		const why = screen.getByRole('region', { name: 'Why it failed' });
		expect(why.textContent).toContain('npm test exited 1');
	});

	it('says what will show before any subagent runs', () => {
		renderPanel('s4', []);
		expect(screen.getByText('No subagents yet')).toBeTruthy();
	});
});
