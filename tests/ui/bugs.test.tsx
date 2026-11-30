import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { Finding } from '@/lib/api/findings';
import { renderWithQueries } from './render';

const api = vi.hoisted(() => ({ setFindingStatus: vi.fn(), postFinding: vi.fn() }));
vi.mock('@/lib/api', async (original) => ({ ...(await original<typeof import('@/lib/api')>()), api }));

const { BugsList, fixMessage, quoteOf } = await import('@/components/workspace/bugs');
const { registerThreadSend } = await import('@/lib/thread-send');
const { takeFromInbox } = await import('@/lib/composer-inbox');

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
	it('groups findings by whether they still need you, most severe first, and opens the first', () => {
		renderWithQueries(<BugsList sessionId="s1" findings={FINDINGS} canFix canPost />);
		const attention = within(screen.getByRole('region', { name: 'Needs your attention' }));
		const rows = attention.getAllByRole('listitem');
		expect(rows.map((row) => row.querySelector('button')?.textContent)).toEqual(['Unverified ignores for local stateHigh·config.json', 'Stale cache after restartLow·src/cache.ts:12']);
		expect(within(rows[0]).getByText('What is wrong and how to fix it.')).toBeTruthy();
		expect(attention.getByText('src/cache.ts:12')).toBeTruthy();
		expect(attention.getByText('Fix with Anton')).toBeTruthy();
		const fixed = within(screen.getByRole('region', { name: 'Fixed' }));
		expect(fixed.getByText('Fixed by Anton')).toBeTruthy();
		expect(within(screen.getByRole('region', { name: 'Invalidated' })).getByText('Invalidated by you')).toBeTruthy();
	});

	it('sends a fix to the thread, quotes into the composer, marks and posts', async () => {
		api.setFindingStatus.mockResolvedValue({ findings: [] });
		api.postFinding.mockResolvedValue({ findings: [] });
		const sent: string[] = [];
		const stop = registerThreadSend('s1', (text) => sent.push(text));
		renderWithQueries(<BugsList sessionId="s1" findings={FINDINGS} canFix canPost />);
		fireEvent.click(screen.getByText('Fix with Anton'));
		expect(sent).toEqual([fixMessage(FINDINGS[1])]);
		expect(sent[0]).toMatch(/^Fix bug-2: Unverified ignores for local state \(high, `config\.json`\)\./);
		expect(sent[0]).toMatch(/answer bug-2 with answer_review_comment\.$/);
		fireEvent.click(screen.getByText('Quote in chat'));
		expect(takeFromInbox('s1')).toEqual([{ kind: 'text', text: quoteOf(FINDINGS[1]) }]);
		fireEvent.click(screen.getByText('Mark invalid'));
		await waitFor(() => expect(api.setFindingStatus).toHaveBeenCalledWith('s1', 2, 'invalid'));
		stop();

		fireEvent.click(screen.getByRole('button', { name: /Stale cache after restart/ }));
		fireEvent.click(screen.getByText('Post to GitHub'));
		await waitFor(() => expect(api.postFinding).toHaveBeenCalledWith('s1', 1));
	});

	it('answers a finding on the pull request by its comment, and offers no fix for someone else’s change', () => {
		expect(fixMessage(finding({ source: 'pr', commentId: 'line-9' }))).toMatch(/answer line-9 with answer_review_comment/);
		renderWithQueries(<BugsList sessionId="s2" findings={[FINDINGS[1]]} canFix={false} canPost={false} />);
		expect(screen.queryByText('Fix with Anton')).toBeNull();
		expect(screen.queryByText('Post to GitHub')).toBeNull();
		expect(screen.getByText('Nothing fixed yet.')).toBeTruthy();
	});
});
