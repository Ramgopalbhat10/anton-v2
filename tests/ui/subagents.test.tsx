import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { SubagentRun } from '@/lib/api/sessions';
import { renderWithQueries } from './render';

const { AgentsCard } = await import('@/components/thread/subagents');
const { plainLine } = await import('@/lib/subagents');
const { AgentsTab } = await import('@/components/workspace/agents-tab');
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
		// Its kind, steps and time as chips; no totals, lanes or footer: those are the Agents panel's.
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

describe('Agents panel', () => {
	it('says what a phase of a lane was when the pointer rests on it, from one card per lane', async () => {
		focusRun('s8', null);
		const { container } = renderWithQueries(<AgentsTab sessionId="s8" />, [[['subagents', 's8'], { runs: [run({})] }]]);
		const bars = container.querySelectorAll<HTMLElement>('[data-step]');
		expect(bars).toHaveLength(2);
		const card = () => document.querySelector('.in-pop')?.textContent ?? '';
		fireEvent.pointerOver(bars[0]);
		await waitFor(() => expect(card()).toContain('Opened https://news.ycombinator.com'));
		fireEvent.pointerOver(bars[1]);
		await waitFor(() => expect(card()).toContain('Went back'));
		expect(document.querySelectorAll('.in-pop')).toHaveLength(1);
	});
	it('lists the runs once, a line and a lane each, and opens one into its live transcript', () => {
		focusRun('s2', null);
		renderWithQueries(<AgentsTab sessionId="s2" />, [[['subagents', 's2'], { runs: [run({}), finished] }]]);
		const latest = screen.getByRole('region', { name: 'Latest' });
		expect(within(latest).getByText('Check top Hacker News stories')).toBeTruthy();
		expect(within(latest).getByText('Run the tests')).toBeTruthy();
		expect(within(latest).getByText('npm test exited 1')).toBeTruthy();
		// Each run is listed once: no separate timeline repeats its title.
		expect(screen.getAllByText('Check top Hacker News stories')).toHaveLength(1);

		fireEvent.click(within(latest).getAllByRole('button', { name: /Check top Hacker News stories/ })[0]);
		expect(screen.getByText('Brief from the agent')).toBeTruthy();
		expect(screen.getByText(/Use the comments pages/)).toBeTruthy();
		const steps = screen.getByRole('region', { name: 'Steps' });
		expect(within(steps).getAllByRole('listitem').map((item) => item.textContent)).toEqual([expect.stringContaining('Opened https://news.ycombinator.com'), expect.stringContaining('Went back')]);
		expect(screen.getByText('15K')).toBeTruthy();
		expect(screen.getByText('gpt-6-luna')).toBeTruthy();

		fireEvent.click(screen.getByRole('button', { name: 'All agents' }));
		expect(screen.getByRole('region', { name: 'Latest' })).toBeTruthy();
	});

	it('sums the task up in a sentence, a work-mix bar and its totals, and opens a step the decision model drove into its actions', () => {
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
					detail: { outcome: 'needs_confirmation', actions: [{ what: 'Typed email into textbox "Email"', p: 1 }, { what: 'Clicked checkbox "Weekly"', p: 0.62 }], decisions: 4, cost: 0.0004 },
				},
			],
		});
		focusRun('s5', null);
		renderWithQueries(<AgentsTab sessionId="s5" />, [[['subagents', 's5'], { runs: [driven, finished] }]]);
		const overview = screen.getByLabelText('Agents overview');
		const totals = within(overview).getByLabelText('Every run in this task');
		expect([...totals.querySelectorAll('dt')].map((term) => `${term.textContent} ${term.nextSibling?.textContent}`)).toEqual(['Runs 2', 'Steps 2', 'Tokens 17K', 'Jev $0.0004']);
		expect(within(overview).getByText('1 agent working, 1 finished')).toBeTruthy();
		expect(within(overview).getByText('1 failed')).toBeTruthy();
		expect(within(overview).getByRole('img', { name: 'A mix of running commands and browsing over 2 steps.' })).toBeTruthy();

		fireEvent.click(screen.getAllByRole('button', { name: /Check top Hacker News stories/ })[0]);
		const steps = screen.getByRole('region', { name: 'Steps' });
		expect(within(steps).getByText('Fill in the newsletter form')).toBeTruthy();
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
		renderWithQueries(<AgentsTab sessionId="s7" />, [[['subagents', 's7'], { runs: [read] }]]);
		const steps = screen.getByRole('region', { name: 'Steps' });
		expect(within(steps).getByText('Kept 3 of 7 parts of the page for the job')).toBeTruthy();
		expect(within(steps).getByText('Jev 1 · $0.0002')).toBeTruthy();
		// A finished check is not a page being driven.
		expect(within(steps).queryByText('Driving')).toBeNull();
	});

	it('lists a burst of runs in the order they started, says how they ran, and times a quick step in milliseconds', () => {
		focusRun('s6', null);
		const started = (id: string, ago: number, description: string): SubagentRun =>
			run({ id, description, status: 'done', startedAt: new Date(now - ago).toISOString(), durationMs: 4000, steps: [{ id: `${id}-1`, tool: 'read', input: { path: 'src/app.ts' }, state: 'done', at: new Date(now - ago).toISOString(), durationMs: 44 }] });
		// Newest first, as the server lists them.
		renderWithQueries(<AgentsTab sessionId="s6" />, [[['subagents', 's6'], { runs: [started('c', 1000, 'Batch 3'), started('b', 2000, 'Batch 2'), started('a', 3000, 'Batch 1')] }]]);
		expect(screen.getByText('3 browsers ran side by side for 6s')).toBeTruthy();
		expect(screen.getByRole('img', { name: 'All reading: 3 steps.' })).toBeTruthy();
		const done = screen.getByRole('region', { name: 'Latest' });
		expect(within(done).getAllByText(/^Batch/).map((item) => item.textContent)).toEqual(['Batch 1', 'Batch 2', 'Batch 3']);
		fireEvent.click(within(done).getAllByRole('button')[0]);
		expect(within(screen.getByRole('region', { name: 'Steps' })).getByText('44ms')).toBeTruthy();
	});

	it('shows a failed run with why', () => {
		focusRun('s3', 'run-0');
		renderWithQueries(<AgentsTab sessionId="s3" />, [[['subagents', 's3'], { runs: [finished] }]]);
		const why = screen.getByRole('region', { name: 'Why it failed' });
		expect(why.textContent).toContain('npm test exited 1');
	});

	it('says what will show before any subagent runs', () => {
		renderWithQueries(<AgentsTab sessionId="s4" />, [[['subagents', 's4'], { runs: [] }]]);
		expect(screen.getByText('No subagents yet')).toBeTruthy();
	});
});
