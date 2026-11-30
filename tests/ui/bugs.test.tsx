import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { Finding } from '@/lib/api/findings';
import { renderWithQueries, session } from './render';

const api = vi.hoisted(() => ({ setFindingStatus: vi.fn(), postFinding: vi.fn(), claimFindings: vi.fn() }));
vi.mock('@/lib/api', async (original) => ({ ...(await original<typeof import('@/lib/api')>()), api }));

const { BugsList, FixQueue, fixMessage, fixesMessage, quoteOf } = await import('@/components/workspace/bugs');
const { registerThreadSend } = await import('@/lib/thread-send');
const { takeFromInbox } = await import('@/lib/composer-inbox');
const { clearQueuedFixes, queuedFixes } = await import('@/lib/fix-queue');

const finding = (patch: Partial<Finding>): Finding => ({
	id: `f${patch.number ?? 1}`,
	ref: `bug-${patch.number ?? 1}`,
	number: 1,
	source: 'pre-push',
	runId: 'run-1',
	prUrl: null,
	severity: 'medium',
	kind: 'bug',
	title: 'A problem',
	body: 'What is wrong and how to fix it.',
	exploit: null,
	path: 'src/a.ts',
	line: 4,
	status: 'open',
	resolvedBy: null,
	note: null,
	commentId: null,
	postedAt: null,
	claimedAt: null,
	url: null,
	createdAt: '',
	updatedAt: '',
	...patch,
});

const FINDINGS = [
	finding({ number: 1, title: 'Stale cache after restart', severity: 'low', path: 'src/cache.ts', line: 12 }),
	finding({ number: 2, title: 'Unverified ignores for local state', severity: 'high', path: 'config.json', line: null }),
	finding({ number: 3, title: 'Copy replaces text nodes', status: 'fixed', resolvedBy: 'agent', note: 'Kept the nodes.' }),
	finding({ number: 4, title: 'Missing audit baseline', status: 'invalid', resolvedBy: 'user', source: 'pr', commentId: 'line-9', url: 'https://github.com/acme/demo/pull/3#discussion_r9' }),
];

describe('Bugs', () => {
	it('ranks what needs you by severity on a ladder, opens the worst, and filters by verdict and severity', () => {
		renderWithQueries(<BugsList sessionId="s1" findings={FINDINGS} canFix canPost />);
		const ladder = within(screen.getByRole('group', { name: 'Findings by severity' }));
		expect((ladder.getByRole('button', { name: /Critical/ }) as HTMLButtonElement).disabled).toBe(true);
		expect(ladder.getByRole('button', { name: /High/ }).textContent).toContain('1');
		const list = () => within(screen.getByRole('list', { name: 'Findings' }));
		const rows = list().getAllByRole('listitem');
		expect(rows.map((row) => row.querySelector('[data-bug-row]')?.textContent)).toEqual(['Unverified ignores for local statebug-2config.json', 'Stale cache after restartbug-1src/cache.ts:12']);
		expect(within(rows[0]).getByText('What is wrong and how to fix it.')).toBeTruthy();
		expect(within(rows[0]).getByRole('img', { name: 'High severity' })).toBeTruthy();
		expect(list().getByText('Fix with Anton')).toBeTruthy();

		fireEvent.click(screen.getByRole('radio', { name: /Settled/ }));
		expect(list().getByText('Fixed by Anton')).toBeTruthy();
		expect(list().getByText('Invalid · you')).toBeTruthy();
		fireEvent.click(screen.getByRole('radio', { name: /All/ }));
		fireEvent.click(ladder.getByRole('button', { name: /Low/ }));
		expect(list().getAllByRole('listitem').map((row) => row.querySelector('[data-bug-row]')?.textContent)).toEqual(['Stale cache after restartbug-1src/cache.ts:12']);
	});

	it('sends a fix to the thread, quotes into the composer, marks and posts', async () => {
		api.setFindingStatus.mockResolvedValue({ findings: [] });
		api.postFinding.mockResolvedValue({ findings: [] });
		api.claimFindings.mockResolvedValue({ findings: [] });
		const sent: string[] = [];
		const stop = registerThreadSend('s1', (text) => sent.push(text));
		renderWithQueries(<BugsList sessionId="s1" findings={FINDINGS} canFix canPost />);
		fireEvent.click(screen.getByText('Fix with Anton'));
		expect(sent).toEqual([fixMessage(FINDINGS[1])]);
		expect(sent[0]).toMatch(/^Fix bug-2: Unverified ignores for local state \(high, `config\.json`\)\./);
		expect(sent[0]).toMatch(/answer bug-2 with answer_review_comment\.$/);
		await waitFor(() => expect(api.claimFindings).toHaveBeenCalledWith('s1', [2]));
		fireEvent.click(screen.getByText('Quote in chat'));
		expect(takeFromInbox('s1')).toEqual([{ kind: 'text', text: quoteOf(FINDINGS[1]) }]);
		fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Verdict on bug-2' })).getByRole('radio', { name: 'Invalid' }));
		await waitFor(() => expect(api.setFindingStatus).toHaveBeenCalledWith('s1', 2, 'invalid'));
		stop();

		const stale = screen.getByRole('button', { name: /Stale cache after restart/ });
		fireEvent.keyDown(stale, { key: 'd' });
		await waitFor(() => expect(api.setFindingStatus).toHaveBeenCalledWith('s1', 1, 'fixed'));
		fireEvent.click(stale);
		fireEvent.click(screen.getByText('Post to GitHub'));
		await waitFor(() => expect(api.postFinding).toHaveBeenCalledWith('s1', 1));
	});

	it('answers a finding on the pull request by its comment, and offers no fix for someone else’s change', () => {
		expect(fixMessage(finding({ source: 'pr', commentId: 'line-9' }))).toMatch(/answer line-9 with answer_review_comment/);
		renderWithQueries(<BugsList sessionId="s2" findings={[FINDINGS[1]]} canFix={false} canPost={false} />);
		expect(screen.queryByText('Fix with Anton')).toBeNull();
		expect(screen.queryByText('Post to GitHub')).toBeNull();
		fireEvent.click(screen.getByRole('radio', { name: /Settled/ }));
		expect(screen.getByText('Nothing settled yet.')).toBeTruthy();
	});

	it('leaves what Anton is fixing to Anton, and queues a Fix asked while it works', () => {
		clearQueuedFixes('s3');
		const sent: string[] = [];
		const stop = registerThreadSend('s3', (text) => sent.push(text));
		const mine = [finding({ number: 1, title: 'Being fixed', severity: 'high', claimedAt: '2026-11-30T00:00:00Z' }), finding({ number: 2, title: 'Left to you', severity: 'low' })];
		renderWithQueries(<BugsList sessionId="s3" findings={mine} canFix canPost={false} />, [[['session', 's3'], session({ id: 's3', working: true })]]);
		const rows = within(screen.getByRole('list', { name: 'Findings' })).getAllByRole('listitem');
		expect(within(rows[0]).getByText('Anton is fixing')).toBeTruthy();
		expect(within(rows[0]).queryByRole('button', { name: /^Fix (with Anton|after this reply|anyway)$/ })).toBeNull();
		fireEvent.click(within(rows[0]).getByRole('radio', { name: 'Invalid' }));
		expect(api.setFindingStatus).not.toHaveBeenCalledWith('s3', 1, 'invalid');
		expect(screen.getByText('Anton is fixing 1 now')).toBeTruthy();

		fireEvent.click(screen.getByRole('button', { name: /Left to you/ }));
		fireEvent.click(screen.getByText('Fix after this reply'));
		expect(sent).toEqual([]);
		expect(queuedFixes('s3')).toEqual([2]);
		expect(within(rows[1]).getByText('Next reply')).toBeTruthy();
		fireEvent.click(screen.getByText('Take out of the queue'));
		expect(queuedFixes('s3')).toEqual([]);
		stop();
	});

	it('sends the queue as one message once the reply ends, but not over a question Anton asked', async () => {
		api.claimFindings.mockResolvedValue({ findings: [] });
		clearQueuedFixes('s4');
		const sent: string[] = [];
		const stop = registerThreadSend('s4', (text) => sent.push(text));
		const mine = [finding({ number: 3, title: 'Third' }), finding({ number: 5, title: 'Fifth', source: 'pr', commentId: 'line-7' }), finding({ number: 6, title: 'Done already', status: 'fixed' })];
		const { toggleQueuedFix } = await import('@/lib/fix-queue');
		for (const number of [3, 5, 6]) toggleQueuedFix('s4', number);
		const seed: Array<[unknown[], unknown]> = [[['findings', 's4'], { findings: mine }]];
		const { rerender, client } = renderWithQueries(<FixQueue sessionId="s4" idle={false} asking={false} />, seed);
		expect(screen.getByText('They go to Anton as one message when this reply ends.')).toBeTruthy();
		expect(sent).toEqual([]);

		const { QueryClientProvider } = await import('@tanstack/react-query');
		rerender(<QueryClientProvider client={client}><FixQueue sessionId="s4" idle asking /></QueryClientProvider>);
		expect(sent).toEqual([]);
		expect(screen.getByText('Anton asked you something first. Answer it, or send these now.')).toBeTruthy();

		rerender(<QueryClientProvider client={client}><FixQueue sessionId="s4" idle asking={false} /></QueryClientProvider>);
		await waitFor(() => expect(sent).toHaveLength(1));
		expect(sent[0]).toBe(fixesMessage([mine[0], mine[1]]));
		expect(sent[0]).toMatch(/^Fix these 2 findings\./);
		expect(sent[0]).toMatch(/answer bug-3, line-7 with answer_review_comment\.$/);
		await waitFor(() => expect(api.claimFindings).toHaveBeenCalledWith('s4', [3, 5]));
		expect(queuedFixes('s4')).toEqual([]);
		stop();
	});
});
