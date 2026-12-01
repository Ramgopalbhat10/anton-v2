import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { Finding } from '@/lib/api/findings';
import { renderWithQueries, session } from './render';

const api = vi.hoisted(() => ({ setFindingStatus: vi.fn(), postFinding: vi.fn(), claimFindings: vi.fn(), secondOpinion: vi.fn(), generalSettings: vi.fn(async () => ({ backgroundModels: {} })) }));
vi.mock('@/lib/api', async (original) => ({ ...(await original<typeof import('@/lib/api')>()), api }));

const { BugsList, fixMessage, fixesMessage, quoteOf, ruleOf } = await import('@/components/workspace/bugs');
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
	evidence: null,
	repro: null,
	second: null,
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
});

describe('Trusting the findings', () => {
	it('shows a flag apart from the bugs: off the ladder, marked by what it asks', () => {
		renderWithQueries(<BugsList sessionId="s1" findings={[finding({ number: 5, kind: 'check', severity: 'low', title: 'Retry count may be off' }), finding({ number: 6, severity: 'low' })]} canFix canPost />);
		const ladder = within(screen.getByRole('group', { name: 'Findings by severity' }));
		expect(ladder.getByRole('button', { name: /Low/ }).textContent).toContain('1');
		const flag = within(screen.getByRole('list', { name: 'Findings' })).getAllByRole('listitem').find((row) => row.textContent?.includes('Retry count may be off'))!;
		expect(within(flag).getByText('Check this')).toBeTruthy();
		expect(within(flag).queryByRole('img', { name: /severity/ })).toBeNull();
	});

	it('shows how a finding was proved and what another model made of it, and sends the reproduction with its fix', () => {
		const proved = finding({ number: 7, severity: 'high', evidence: 'reproduced', repro: 'npm test -- cache\n× expected 60000', second: { verdict: 'disagree', note: 'Line 40 converts it.', model: 'openrouter/anthropic/claude-sonnet-5.5' } });
		renderWithQueries(<BugsList sessionId="s1" findings={[proved]} canFix canPost />);
		const row = within(screen.getByRole('list', { name: 'Findings' }));
		expect(row.getByText('Reproduced')).toBeTruthy();
		expect(row.getByLabelText('Second opinion disagrees')).toBeTruthy();
		expect(row.getByText(/npm test -- cache/)).toBeTruthy();
		expect(row.getByText('Line 40 converts it.')).toBeTruthy();
		expect(fixMessage(proved)).toMatch(/Reproduction \(a fix must turn it green\):\n```\nnpm test -- cache[\s\S]*answer the finding fixed only once it passes/);
		expect(fixesMessage([proved, finding({ number: 8 })])).toMatch(/fixed only when it passes/);
	});

	it('asks for a second opinion on the open bugs, once it is turned on', async () => {
		const off = renderWithQueries(<BugsList sessionId="s1" findings={[finding({ number: 2, severity: 'high' })]} canFix canPost />);
		await waitFor(() => expect(api.generalSettings).toHaveBeenCalled());
		expect(screen.queryByRole('button', { name: 'Second opinion' })).toBeNull();
		off.unmount();
		api.generalSettings.mockResolvedValue({ backgroundModels: { secondOpinion: 'openrouter/acme/model' } });
		api.secondOpinion.mockResolvedValue({ findings: [finding({ number: 2, severity: 'high', second: { verdict: 'agree', note: 'Yes.', model: 'm' } })] });
		renderWithQueries(<BugsList sessionId="s1" findings={[finding({ number: 2, severity: 'high' })]} canFix canPost />);
		fireEvent.click(await screen.findByRole('button', { name: 'Second opinion' }));
		await waitFor(() => expect(api.secondOpinion).toHaveBeenCalledWith('s1'));
	});

	it('turns the reason you mark a finding invalid for into a REVIEW.md rule for the task', async () => {
		api.setFindingStatus.mockResolvedValue({ findings: [] });
		const wrong = finding({ number: 9, title: 'Cache never expires', path: 'src/cache/ttl.ts', status: 'invalid', resolvedBy: 'user' });
		const first = renderWithQueries(<BugsList sessionId="s9" findings={[wrong]} canFix canPost />);
		fireEvent.click(screen.getByText('Cache never expires'));
		fireEvent.change(screen.getByLabelText(/Why does it not hold/), { target: { value: 'The TTL is in seconds on purpose.' } });
		fireEvent.click(screen.getByRole('button', { name: 'Save reason' }));
		await waitFor(() => expect(api.setFindingStatus).toHaveBeenCalledWith('s9', 9, 'invalid', 'The TTL is in seconds on purpose.'));
		const reasoned = { ...wrong, note: 'The TTL is in seconds on purpose.' };
		expect(ruleOf(reasoned)).toBe('- Do not report "Cache never expires" in `src/cache/`: The TTL is in seconds on purpose.');
		first.unmount();
		renderWithQueries(<BugsList sessionId="s9" findings={[reasoned]} canFix canPost />);
		fireEvent.click(screen.getByText('Cache never expires'));
		expect((screen.getByLabelText('Suggested REVIEW.md rule') as HTMLTextAreaElement).value).toBe(ruleOf(reasoned));
		fireEvent.click(screen.getByRole('button', { name: 'Add to REVIEW.md' }));
		expect(takeFromInbox('s9').map((item) => (item.kind === 'text' ? item.text : ''))[0]).toMatch(/^Add this rule to the repository's REVIEW.md[\s\S]*- Do not report "Cache never expires"/);
	});
});
