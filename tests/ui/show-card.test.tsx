import { QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ReplyActions } from '@/components/thread/reply-cards';
import { ShowCard } from '@/components/thread/show-card';
import { clearShowStateForTest, clearShowStateMemoryForTest, loadShowState, saveShowState } from '@/lib/show-state';
import { renderWithQueries } from './render';

const SAMPLE_PATCH = [
	'diff --git a/src/sample.ts b/src/sample.ts',
	'index 1111111..2222222 100644',
	'--- a/src/sample.ts',
	'+++ b/src/sample.ts',
	'@@ -2,3 +2,3 @@',
	' const keepOne = 1;',
	'-const oldVal = "a";',
	'+const newVal = "b";',
	' const keepTwo = 2;',
	'',
].join('\n');

function renderDiff(patch: string) {
	return renderWithQueries(
		<ShowCard
			sessionId="s1"
			input={{ title: 'A patch', children: [{ type: 'diff', path: 'src/sample.ts', patch }] }}
			place={{ latest: true, answer: null }}
		/>,
	);
}

describe('show card diffs', () => {
	it('renders a valid git patch with the themed diff renderer', async () => {
		const { container } = renderDiff(SAMPLE_PATCH);

		expect(screen.getByText('src/sample.ts')).toBeTruthy();
		await waitFor(() => {
			const shadow = container.querySelector('diffs-container')?.shadowRoot;
			expect(shadow?.textContent).toContain('const oldVal = "a";');
			expect(shadow?.textContent).toContain('const newVal = "b";');
		});
		expect(container.querySelector('pre')).toBeNull();
	});

	it('keeps headerless or malformed patches as a plain preformatted fallback', () => {
		const patch = '@@ -1 +1 @@\n-old\n+new';
		const { container } = renderDiff(patch);

		expect(container.querySelector('diffs-container')).toBeNull();
		const fallback = container.querySelector('pre');
		expect(fallback?.textContent).toBe(patch);
		expect(fallback?.className).toContain('max-h-80');
	});
});

describe('show card declarative interactivity, streaming and persistence', () => {
	beforeEach(() => {
		clearShowStateForTest();
	});

	it('evaluates when conditions, named tabs, details disclosures, horizontal-bar chart selection, and string formulas', () => {
		const spec = {
			title: 'Planner',
			children: [
				{
					type: 'row',
					columns: 2,
					children: [
						{ type: 'number', name: 'seats', label: 'Seats', value: 4, min: 1, max: 20, slider: true },
						{ type: 'toggle', name: 'annual', label: 'Annual', value: false },
					],
				},
				{
					type: 'row',
					columns: 2,
					children: [
						{ type: 'value', label: 'Tier', formula: 'seats >= 10 ? "Enterprise" : "Team"' },
						{ type: 'badge', label: 'Discount active', tone: 'success', when: 'seats >= 10 || annual' },
					],
				},
				{
					type: 'tabs',
					name: 'mode',
					label: 'View mode',
					tabs: [
						{
							label: 'Chart',
							value: 'chart',
							children: [
								{
									type: 'chart',
									kind: 'horizontal-bar',
									name: 'picked',
									title: 'Latency',
									x: 'model',
									series: [{ key: 'ms', label: 'Median' }],
									data: [
										{ model: 'Fast', ms: 300 },
										{ model: 'Strong', ms: 900 },
									],
									format: 'duration',
								},
								{ type: 'value', label: 'Chosen model', formula: 'picked != "" ? picked : "None"' },
							],
						},
						{
							label: 'Notes',
							value: 'notes',
							children: [{ type: 'text', text: 'Notes panel body' }],
						},
					],
				},
				{ type: 'value', label: 'Active mode', formula: 'mode == "notes" ? "Reading notes" : "Viewing chart"' },
				{
					type: 'details',
					summary: 'Methodology',
					children: [{ type: 'text', text: 'Measured on cached runs.' }],
				},
			],
		};

		const { container } = renderWithQueries(<ShowCard sessionId="s1" input={spec} place={{ latest: true, answer: null }} />);

		// Initial conditional badge is hidden, leaving only the single visible item in the second row.
		expect(screen.getByText('Team')).toBeTruthy();
		expect(screen.queryByText('Discount active')).toBeNull();
		const grids = container.querySelectorAll('.grid');
		expect(grids[1]?.children).toHaveLength(1);

		// Dragging slider reveals conditional badge and updates string formula.
		fireEvent.change(screen.getByRole('slider'), { target: { value: '12' } });
		expect(screen.getByText('Enterprise')).toBeTruthy();
		expect(screen.getByText('Discount active')).toBeTruthy();
		expect(grids[1]?.children).toHaveLength(2);

		// Clicking a horizontal-bar row updates the named chart input and clear button resets it.
		expect(screen.getByText('None')).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: /Fast/ }));
		expect(screen.getByRole('button', { name: 'Clear Fast selection' })).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Clear Fast selection' }));
		expect(screen.getByText('None')).toBeTruthy();

		// Switching tabs updates both panel content and the named tab formula.
		expect(screen.getByText('Viewing chart')).toBeTruthy();
		fireEvent.click(screen.getByRole('tab', { name: 'Notes' }));
		expect(screen.getByText('Notes panel body')).toBeTruthy();
		expect(screen.getByText('Reading notes')).toBeTruthy();

		// Details disclosure opens and closes cleanly.
		const toggle = screen.getByRole('button', { name: 'Methodology' });
		expect(toggle.getAttribute('aria-expanded')).toBe('false');
		fireEvent.click(toggle);
		expect(toggle.getAttribute('aria-expanded')).toBe('true');
		expect(screen.getByText('Measured on cached runs.')).toBeTruthy();
	});

	it('persists slider, tab and details state across unmount/remount when cardId is provided', () => {
		const spec = {
			title: 'Calculator',
			children: [
				{ type: 'number', name: 'qty', label: 'Qty', value: 2, min: 1, max: 10, slider: true },
				{ type: 'value', label: 'Total', formula: 'qty * 5', format: 'currency' },
				{
					type: 'tabs',
					label: 'Sections',
					tabs: [
						{ label: 'One', children: [{ type: 'text', text: 'First tab' }] },
						{ label: 'Two', children: [{ type: 'text', text: 'Second tab' }] },
					],
				},
				{ type: 'details', summary: 'Extra', children: [{ type: 'text', text: 'Hidden note' }] },
			],
		};

		const first = renderWithQueries(<ShowCard sessionId="s-persist" cardId="call-9" input={spec} place={{ latest: true, answer: null }} />);
		fireEvent.change(screen.getByRole('slider'), { target: { value: '8' } });
		fireEvent.click(screen.getByRole('tab', { name: 'Two' }));
		fireEvent.click(screen.getByRole('button', { name: 'Extra' }));
		expect(screen.getByText('$40.00')).toBeTruthy();
		first.unmount();

		renderWithQueries(<ShowCard sessionId="s-persist" cardId="call-9" input={spec} place={{ latest: true, answer: null }} />);
		expect(screen.getByText('$40.00')).toBeTruthy();
		expect(screen.getByText('Second tab')).toBeTruthy();
		expect(screen.getByRole('button', { name: 'Extra' }).getAttribute('aria-expanded')).toBe('true');
	});

	it('disables submits and placeholders images while streaming, and preserves user slider edits when settled', () => {
		const send = vi.fn();
		const partial = {
			title: 'Live card',
			children: [
				{ type: 'number', name: 'seats', label: 'Seats', value: 2, min: 1, max: 10, slider: true },
				{ type: 'value', label: 'Cost', formula: 'seats * 10', format: 'currency' },
				{ type: 'image', path: 'screenshots/home.png', alt: 'Home' },
				{ type: 'button', label: 'Apply', primary: true },
			],
		};
		const view = renderWithQueries(
			<ReplyActions.Provider value={{ send, busy: false }}>
				<ShowCard sessionId="s1" cardId="call-stream" input={partial} place={{ latest: true, answer: null }} streaming />
			</ReplyActions.Provider>,
		);

		expect(screen.getByText('Drawing…')).toBeTruthy();
		expect(screen.getByText('Loading image…')).toBeTruthy();
		expect(screen.queryByRole('img', { name: 'Home' })).toBeNull();
		expect((screen.getByRole('button', { name: 'Apply' }) as HTMLButtonElement).disabled).toBe(true);

		// User interacts while card is still streaming.
		fireEvent.change(screen.getByRole('slider'), { target: { value: '6' } });
		expect(screen.getByText('$60.00')).toBeTruthy();

		// Settled spec adds another input while keeping the user's slider edit.
		const full = {
			...partial,
			children: [...partial.children, { type: 'toggle', name: 'fast', label: 'Fast mode', value: true }],
		};
		view.rerender(
			<QueryClientProvider client={view.client}>
				<ReplyActions.Provider value={{ send, busy: false }}>
					<ShowCard sessionId="s1" cardId="call-stream" input={full} place={{ latest: true, answer: null }} streaming={false} />
				</ReplyActions.Provider>
			</QueryClientProvider>,
		);
		expect(screen.queryByText('Drawing…')).toBeNull();
		expect(screen.getByText('$60.00')).toBeTruthy();
		expect(screen.getByRole('img', { name: 'Home' })).toBeTruthy();
		expect(screen.getByRole('switch', { name: 'Fast mode' }).getAttribute('aria-checked')).toBe('true');
		expect((screen.getByRole('button', { name: 'Apply' }) as HTMLButtonElement).disabled).toBe(false);
		fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
		expect(send).toHaveBeenCalledWith('Apply');
	});

	it('submits only active-tab fields for both unnamed and named tabs inside a form', () => {
		const send = vi.fn();
		const unnamedSpec = {
			children: [
				{
					type: 'form',
					title: 'Auth',
					children: [
						{
							type: 'tabs',
							label: 'Method',
							tabs: [
								{ label: 'Token', children: [{ type: 'text_input', name: 'token', label: 'API token', value: 'default-tok' }] },
								{ label: 'Key', children: [{ type: 'text_input', name: 'key', label: 'SSH key', value: '' }] },
							],
						},
					],
				},
			],
		};
		const view = renderWithQueries(
			<ReplyActions.Provider value={{ send, busy: false }}>
				<ShowCard key="form-unnamed" sessionId="s-tabs" cardId="form-unnamed" input={unnamedSpec} place={{ latest: true, answer: null }} />
			</ReplyActions.Provider>,
		);

		fireEvent.click(screen.getByRole('tab', { name: 'Key' }));
		fireEvent.change(screen.getByRole('textbox', { name: 'SSH key' }), { target: { value: 'ssh-ed25519 AAA' } });
		fireEvent.click(screen.getByRole('button', { name: 'Submit' }));
		expect(send).toHaveBeenCalledWith('Submitted "Auth":\n- SSH key: ssh-ed25519 AAA');

		send.mockClear();
		const namedSpec = {
			children: [
				{
					type: 'form',
					title: 'Target',
					children: [
						{
							type: 'tabs',
							name: 'env',
							label: 'Environment',
							tabs: [
								{ label: 'Staging', value: 'staging', children: [{ type: 'text_input', name: 'stagingHost', label: 'Staging host', value: 'stg.local' }] },
								{ label: 'Prod', value: 'prod', children: [{ type: 'text_input', name: 'prodHost', label: 'Prod host', value: 'prod.local' }] },
							],
						},
					],
				},
			],
		};
		view.rerender(
			<QueryClientProvider client={view.client}>
				<ReplyActions.Provider value={{ send, busy: false }}>
					<ShowCard key="form-named" sessionId="s-tabs" cardId="form-named" input={namedSpec} place={{ latest: true, answer: null }} />
				</ReplyActions.Provider>
			</QueryClientProvider>,
		);

		fireEvent.click(screen.getByRole('tab', { name: 'Prod' }));
		fireEvent.change(screen.getByRole('textbox', { name: 'Prod host' }), { target: { value: 'api.example.com' } });
		fireEvent.click(screen.getByRole('button', { name: 'Submit' }));
		expect(send).toHaveBeenCalledWith('Submitted "Target":\n- Environment: Prod\n- Prod host: api.example.com');
	});

	it('skips closed details fields on form submit and includes them once opened', () => {
		const send = vi.fn();
		const spec = {
			children: [
				{
					type: 'form',
					title: 'Notes',
					children: [
						{
							type: 'details',
							summary: 'Optional note',
							children: [{ type: 'text_input', name: 'note', label: 'Note', value: 'default note' }],
						},
					],
				},
			],
		};
		const first = renderWithQueries(
			<ReplyActions.Provider value={{ send, busy: false }}>
				<ShowCard key="details-closed" sessionId="s-details" cardId="d1" input={spec} place={{ latest: true, answer: null }} />
			</ReplyActions.Provider>,
		);
		fireEvent.click(screen.getByRole('button', { name: 'Submit' }));
		expect(send).toHaveBeenCalledWith('Submitted "Notes"');
		first.unmount();

		send.mockClear();
		renderWithQueries(
			<ReplyActions.Provider value={{ send, busy: false }}>
				<ShowCard key="details-open" sessionId="s-details" cardId="d2" input={spec} place={{ latest: true, answer: null }} />
			</ReplyActions.Provider>,
		);
		fireEvent.click(screen.getByRole('button', { name: 'Optional note' }));
		fireEvent.click(screen.getByRole('button', { name: 'Submit' }));
		expect(send).toHaveBeenCalledWith('Submitted "Notes":\n- Note: default note');
	});

	it('includes named tabs and named chart selections when submitting a form', () => {
		const send = vi.fn();
		const spec = {
			children: [
				{
					type: 'form',
					title: 'Review',
					children: [
						{
							type: 'tabs',
							name: 'section',
							tabs: [
								{ label: 'A', children: [] },
								{ label: 'B', children: [] },
							],
						},
						{
							type: 'chart',
							kind: 'horizontal-bar',
							name: 'picked',
							x: 'item',
							series: [{ key: 'val' }],
							data: [
								{ item: 'A', val: 10 },
								{ item: 'B', val: 20 },
							],
						},
					],
				},
			],
		};
		renderWithQueries(
			<ReplyActions.Provider value={{ send, busy: false }}>
				<ShowCard sessionId="s-named-inputs" cardId="ni1" input={spec} place={{ latest: true, answer: null }} />
			</ReplyActions.Provider>,
		);
		fireEvent.click(screen.getByRole('tab', { name: 'B' }));
		fireEvent.click(screen.getByRole('button', { name: /A/ }));
		fireEvent.click(screen.getByRole('button', { name: 'Submit' }));
		expect(send).toHaveBeenCalledWith('Submitted "Review":\n- section: B\n- picked: A');
	});

	it('renders horizontal-bar charts with negative values on a signed scale with a zero baseline', () => {
		const spec = {
			children: [
				{
					type: 'chart',
					kind: 'horizontal-bar',
					title: 'Changes',
					x: 'label',
					series: [{ key: 'delta', label: 'Delta' }],
					data: [
						{ label: 'Loss big', delta: -80 },
						{ label: 'Loss small', delta: -10 },
						{ label: 'Flat', delta: 0 },
						{ label: 'Gain', delta: 20 },
					],
				},
			],
		};
		const { container } = renderWithQueries(<ShowCard sessionId="s-neg" input={spec} place={{ latest: true, answer: null }} />);
		const baselines = container.querySelectorAll('[data-baseline="zero"]');
		expect(baselines.length).toBe(4);
		expect((baselines[0] as HTMLElement).style.left).toBe('80%');
		const bars = Array.from(container.querySelectorAll('[data-bar="delta"]')) as HTMLElement[];
		expect(bars).toHaveLength(4);
		expect(bars[0].style.left).toBe('0%');
		expect(bars[0].style.width).toBe('80%');
		expect(bars[1].style.left).toBe('70%');
		expect(bars[1].style.width).toBe('10%');
		expect(bars[2].style.width).toBe('0%');
		expect(bars[3].style.left).toBe('80%');
		expect(bars[3].style.width).toBe('20%');
	});

	it('removes superseded localStorage state when an update exceeds MAX_BYTES', () => {
		saveShowState('s-big', 'card-1', { values: { note: 'short' }, tabs: {}, details: {} });
		expect(localStorage.getItem('anton.show-state:s-big:card-1')).toContain('short');

		saveShowState('s-big', 'card-1', { values: { note: 'x'.repeat(20_000) }, tabs: {}, details: {} });
		expect(localStorage.getItem('anton.show-state:s-big:card-1')).toBeNull();
		expect(loadShowState('s-big', 'card-1').values.note).toBe('x'.repeat(20_000));

		// Simulate page reload (clears only in-memory cache).
		clearShowStateMemoryForTest();
		expect(loadShowState('s-big', 'card-1').values.note).toBeUndefined();
	});

	it('supports immediate keyboard selection and explicit live-region announcements on named Cartesian charts', () => {
		const spec = {
			children: [
				{
					type: 'chart',
					kind: 'bar',
					name: 'picked',
					title: 'Latency',
					x: 'item',
					series: [{ key: 'ms', label: 'Latency' }],
					data: [
						{ item: 'A', ms: 10 },
						{ item: 'B', ms: 20 },
					],
				},
			],
		};
		renderWithQueries(<ShowCard sessionId="s-kb" cardId="kb1" input={spec} place={{ latest: true, answer: null }} />);
		const figure = screen.getByRole('figure', { name: 'Latency' });
		const describedBy = figure.getAttribute('aria-describedby');
		expect(describedBy).toBeTruthy();
		expect(document.getElementById(describedBy!)?.textContent).toMatch(/Enter or Space/i);
		const live = figure.querySelector('[aria-live="polite"]')!;

		// Initial focus without arrows: Enter selects first point immediately.
		fireEvent.keyDown(figure, { key: 'Enter' });
		expect(live.textContent).toBe('Selected A');
		fireEvent.keyDown(figure, { key: 'Enter' });
		expect(live.textContent).toBe('Cleared A selection');

		// Reviewer repro: from a fresh focus, Right arrow inspects point A, then two Enter presses announce select and clear.
		fireEvent.blur(figure);
		fireEvent.keyDown(figure, { key: 'ArrowRight' });
		expect(live.textContent).toContain('A:');
		fireEvent.keyDown(figure, { key: 'Enter' });
		expect(live.textContent).toBe('Selected A');
		fireEvent.keyDown(figure, { key: 'Enter' });
		expect(live.textContent).toBe('Cleared A selection');
	});

	it('serializes the active tab label even when the selected tab uses an explicit empty string value', () => {
		const send = vi.fn();
		const spec = {
			children: [
				{
					type: 'form',
					title: 'Review',
					children: [
						{
							type: 'tabs',
							name: 'section',
							tabs: [
								{ label: 'Full', value: 'full', children: [{ type: 'text_input', name: 'summary', value: 'All changes' }] },
								{ label: 'No changes', value: '', children: [{ type: 'text_input', name: 'reason', value: 'No edits needed' }] },
							],
						},
					],
				},
			],
		};
		renderWithQueries(
			<ReplyActions.Provider value={{ send, busy: false }}>
				<ShowCard sessionId="s-empty-tab" cardId="et1" input={spec} place={{ latest: true, answer: null }} />
			</ReplyActions.Provider>,
		);

		fireEvent.click(screen.getByRole('tab', { name: 'No changes' }));
		fireEvent.click(screen.getByRole('button', { name: 'Submit' }));
		expect(send).toHaveBeenCalledWith('Submitted "Review":\n- section: No changes\n- reason: No edits needed');
	});
});
