import { fireEvent, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { ModelSpan, Trace } from '../../src/core/trace';
import { renderWithQueries } from './render';

const { TraceModal } = await import('@/components/thread/trace-modal');
const { autoZoom, callNumber, modelChanges, modelsUsed, traceRows, traceStats, traceTree } = await import('@/lib/trace-view');

const usage = (input: number, cacheRead: number, cacheWrite = 0) => ({ input, output: 50, cacheRead, cacheWrite, cost: 0.002 });
const model = (id: string, lane: string, start: number, patch: Partial<ModelSpan> = {}): ModelSpan => ({
	kind: 'model',
	id,
	lane,
	start,
	durationMs: 800,
	error: null,
	purpose: 'agent',
	model: 'openrouter/anthropic/claude-sonnet-5.5',
	served: null,
	usage: usage(200, 4000),
	parts: { systemPrompt: 1000, skills: 0, tools: 2000, mcpTools: 0, messages: 1200 },
	messages: 3,
	added: [{ role: 'user', text: 'Fix the login bug', chars: 17 }],
	addedMore: 0,
	prompt: 'p1',
	toolset: 't1',
	output: { text: '', thinking: '', toolCalls: [] },
	finish: 'toolUse',
	...patch,
});

const trace: Trace = {
	id: 'trace-1',
	sessionId: 's1',
	startedAt: '2026-10-26T10:00:00.000Z',
	durationMs: 6000,
	model: 'openrouter/anthropic/claude-sonnet-5.5',
	prompts: { p1: 'You are Anton.', p2: 'You are Anton, with a sandbox.' },
	toolsets: { t1: [{ name: 'read', tokens: 120 }] },
	dropped: 0,
	spans: [
		model('m1', 'main', 0, { usage: usage(4200, 0, 4000), output: { text: '', thinking: '', toolCalls: [{ id: 'c1', name: 'read' }, { id: 'c2', name: 'task' }] } }),
		{ kind: 'tool', id: 'c1', lane: 'main', start: 900, durationMs: 40, error: null, tool: 'read', input: '{"path":"src/login.ts"}', output: 'export function login() {}', outputChars: 26 },
		{ kind: 'tool', id: 'c2', lane: 'main', start: 950, durationMs: 3000, error: null, tool: 'task', input: '{"prompt":"Find the tests"}', output: 'tests/login.test.ts', outputChars: 19 },
		{ kind: 'agent', id: 'sub', lane: 'sub', start: 960, durationMs: 2900, error: null, agent: 'explorer', parent: 'main', call: 'c2', description: 'Find the tests', prompt: 'Find the tests', result: 'tests/login.test.ts' },
		model('s1', 'sub', 1000, { usage: usage(900, 0) }),
		{ kind: 'tool', id: 'g1', lane: 'sub', start: 1900, durationMs: 1500, error: 'No such file', tool: 'grep', input: '{"pattern":"login"}', output: 'No such file', outputChars: 12 },
		model('m2', 'main', 4000, { prompt: 'p2', usage: usage(4300, 0) }),
	],
};

describe('a reply’s trace', () => {
	it('puts a subagent’s calls under the call that started it, and adds up the reply', () => {
		const rows = traceRows(traceTree(trace), new Set());
		expect(rows.map((row) => `${'  '.repeat(row.depth)}${row.key}`)).toEqual(['reply', '  model:m1', '  tool:c1', '  agent:sub', '    model:s1', '    tool:g1', '  model:m2']);
		expect(traceRows(traceTree(trace), new Set(['agent:sub'])).map((row) => row.key)).not.toContain('model:s1');
		expect(traceRows(traceTree(trace), new Set(), 'login.ts').map((row) => row.key)).toEqual(['reply', 'tool:c1']);
		const stats = traceStats(trace);
		expect([stats.modelCalls, stats.toolCalls, stats.agents, stats.errors, stats.slowest]).toEqual([3, 3, 1, 1, 'c2']);
		expect(stats.reuse).toBe(0);
		// The first call's 8,200 tokens could be read by no call; the second read back all of them.
		const reread = { ...trace, spans: [trace.spans[0], model('m2', 'main', 4000, { usage: usage(3000, 8200) })] };
		expect(traceStats(reread).reuse).toBe(1);
		expect(traceStats(reread).hit).toBeLessThan(0.6);
	});

	it('shows the timeline, and a model call’s context, cache and what it added when picked', async () => {
		renderWithQueries(<TraceModal sessionId="s1" traceId="trace-1" onClose={() => {}} />, [[['trace', 's1', 'trace-1'], trace]]);
		const dialog = screen.getByRole('dialog', { name: 'Reply trace' });
		expect(within(dialog).getAllByRole('treeitem')).toHaveLength(7);
		// The last call's system prompt changed after the sandbox started, so its cache missed.
		fireEvent.click(within(dialog).getAllByRole('treeitem')[6]);
		const card = screen.getByRole('complementary', { name: 'Step details' });
		expect(within(card).getByText('Miss')).toBeTruthy();
		expect(within(card).getByText(/system prompt changed since the previous call/)).toBeTruthy();
		fireEvent.click(within(dialog).getAllByRole('treeitem')[2]);
		expect(within(screen.getByRole('complementary', { name: 'Step details' })).getByText('export function login() {}')).toBeTruthy();
	});

	it('marks where a conversation’s model changed, and stretches a long reply so its calls read', () => {
		const switched: Trace = {
			...trace,
			spans: [...trace.spans, model('m3', 'main', 5000, { model: 'openrouter/google/gemini-3.1-pro', served: 'google/gemini-3.1-pro', usage: usage(300, 4000) })],
		};
		expect(modelChanges(trace)).toEqual([]);
		const [change] = modelChanges(switched);
		expect([change.span, change.from.id, change.to.id, change.lane]).toEqual(['m3', 'm2', 'm3', 'main']);
		expect(modelsUsed(switched).map((use) => `${use.model}:${use.calls}`)).toEqual(['openrouter/anthropic/claude-sonnet-5.5:3', 'openrouter/google/gemini-3.1-pro:1']);
		// A 6s reply fits; a 10 minute one of 800ms calls is stretched, but not past its cap.
		expect(autoZoom(trace, 900).zoom).toBe(1);
		const long = autoZoom({ ...trace, durationMs: 600_000 }, 900);
		expect(long.zoom).toBeGreaterThan(10);
		expect(long.zoom).toBeLessThanOrEqual(long.most);

		renderWithQueries(<TraceModal sessionId="s1" traceId="trace-1" onClose={() => {}} />, [[['trace', 's1', 'trace-1'], switched]]);
		const dialog = screen.getByRole('dialog', { name: 'Reply trace' });
		fireEvent.click(within(dialog).getAllByRole('treeitem')[7]);
		expect(within(screen.getByRole('complementary', { name: 'Step details' })).getByText(/Changed from .* on the call before/)).toBeTruthy();
		expect(within(dialog).getByRole('slider', { name: 'Timeline width' })).toBeTruthy();
	});

	it("shows Auto's routing and advisor calls as steps, and which writer ran the reply and why", () => {
		const side = (id: string, purpose: string, start: number, modelId: string, asked: string, answer: string) =>
			model(id, 'main', start, { purpose, model: modelId, usage: { input: 500, output: 40, cacheRead: 0, cacheWrite: 0, cost: 0.001 }, added: [{ role: 'user', text: asked, chars: asked.length }], prompt: '', toolset: '', output: { text: answer, thinking: '', toolCalls: [] }, finish: null });
		const auto: Trace = {
			...trace,
			model: 'claude-code/claude-opus-5-5',
			auto: { class: 'risky', by: 'model', writer: 'strong', everyday: 'google/gemini-helium', strong: 'claude-code/claude-opus-5-5', advisor: 'claude-code/claude-opus-5-5', escalation: null },
			spans: [
				side('r1', 'route', 0, 'openrouter/~typesafe/jev-latest', 'Redesign the model picker', 'Classed risky (risky 72%, contained 20%, easy 8%).'),
				model('m1', 'main', 1000, { model: 'claude-code/claude-opus-5-5' }),
				side('a1', 'advisor', 2000, 'claude-code/claude-opus-5-5', 'Which layout?', 'PLAN: keep the list.'),
				model('m2', 'main', 4000, { model: 'claude-code/claude-opus-5-5' }),
			],
		};
		const [, first, advisor, second] = auto.spans as ModelSpan[];
		expect([callNumber(auto, first), callNumber(auto, second), callNumber(auto, advisor)]).toEqual([1, 2, 1]);
		expect(modelChanges(auto)).toEqual([]);

		renderWithQueries(<TraceModal sessionId="s1" traceId="trace-1" onClose={() => {}} />, [[['trace', 's1', 'trace-1'], auto]]);
		const dialog = screen.getByRole('dialog', { name: 'Reply trace' });
		expect(within(dialog).getByText('Auto · strong writer')).toBeTruthy();
		const rows = within(dialog).getAllByRole('treeitem');
		expect(within(rows[1]).getByText('Auto routing')).toBeTruthy();
		expect(within(rows[3]).getByText('Advisor')).toBeTruthy();

		fireEvent.click(rows[1]);
		let card = screen.getByRole('complementary', { name: 'Step details' });
		expect(within(card).getByText('Asked')).toBeTruthy();
		expect(within(card).getByText('Redesign the model picker')).toBeTruthy();
		expect(within(card).queryByText('Cache')).toBeNull();

		fireEvent.click(rows[0]);
		card = screen.getByRole('complementary', { name: 'Step details' });
		expect(within(card).getByText('Everyday writer')).toBeTruthy();
		expect(within(card).getByText('Not in this reply')).toBeTruthy();
		expect(within(card).getByText('Asked 1 time')).toBeTruthy();
		expect(within(card).getByText('The latest message was classed risky, so the strong writer runs the task.')).toBeTruthy();
		fireEvent.click(within(card).getByText('See the routing step'));
		expect(within(screen.getByRole('complementary', { name: 'Step details' })).getByText('Redesign the model picker')).toBeTruthy();
	});
});
