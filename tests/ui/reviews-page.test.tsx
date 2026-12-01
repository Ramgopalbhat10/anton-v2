import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PullRequestDetail, ReviewItem, ReviewQueue } from '@/lib/api/workspace';
import { renderWithQueries } from './render';

const mocks = vi.hoisted(() => ({ navigate: vi.fn() }));
const api = vi.hoisted(() => ({
	reviews: vi.fn(),
	reviewPull: vi.fn(),
	reviewPullDiff: vi.fn(async () => ({ patch: '' })),
	reviewPullDiffFiles: vi.fn(),
	reviewAnyPullRequest: vi.fn(async () => ({ id: 's-new' })),
	reviewPullRequest: vi.fn(async () => ({ started: true })),
	submitReview: vi.fn(),
	findings: vi.fn(async () => ({ findings: [] })),
	session: vi.fn(),
}));
vi.mock('@/lib/api', async (original) => ({ ...(await original<typeof import('@/lib/api')>()), api }));
vi.mock('@tanstack/react-router', async (original) => ({
	...(await original<typeof import('@tanstack/react-router')>()),
	useNavigate: () => mocks.navigate,
	Link: ({ children, className }: { children: ReactNode; className?: string }) => <a className={className}>{children}</a>,
}));
const { ReviewsPage, linkedItem, sectionOf } = await import('@/components/pages/reviews-page');
const { lineCommentOf } = await import('@/components/review/review-workspace');

const none = { critical: 0, high: 0, medium: 0, low: 0 };
const item = (patch: Partial<ReviewItem>): ReviewItem => ({
	sessionId: null,
	title: 'A change',
	repo: 'acme/demo',
	url: 'https://github.com/acme/demo/pull/1',
	number: 1,
	author: 'grace',
	group: 'ready',
	draft: false,
	reviewing: null,
	conflicts: false,
	checks: null,
	comments: 0,
	additions: 4,
	deletions: 1,
	reasons: ['requested'],
	createdAt: '2026-11-01T00:00:00Z',
	updatedAt: '2026-11-02T00:00:00Z',
	review: { state: 'none', head: null, reviews: 0, open: none, fixing: 0 },
	...patch,
});

const ASKED = item({ title: 'Their change', url: 'https://github.com/acme/demo/pull/9', number: 9 });
const BUGGY = item({
	title: 'Expose invoices over the API',
	url: 'https://github.com/acme/billing/pull/12',
	repo: 'acme/billing',
	number: 12,
	sessionId: 's1',
	author: 'ada',
	reasons: ['anton', 'authored'],
	checks: { passed: 2, failed: 0, pending: 0 },
	review: { state: 'reviewed', head: 'abcdef1234', reviews: 1, open: { ...none, high: 1, low: 2 }, fixing: 0 },
});
const MERGED = item({ title: 'Old work', url: 'https://github.com/acme/demo/pull/3', number: 3, group: 'merged', sessionId: 's2', reasons: ['anton'] });

const detail = (patch: Partial<PullRequestDetail> = {}): PullRequestDetail => ({
	url: ASKED.url,
	number: 9,
	title: 'Their change',
	author: 'grace',
	draft: false,
	headBranch: 'feature',
	headSha: 'f'.repeat(40),
	repo: 'acme/demo',
	body: 'Why it changes.',
	state: 'open',
	baseBranch: 'main',
	commits: [],
	createdAt: '2026-11-01T00:00:00Z',
	mergedAt: null,
	mergedBy: null,
	closedAt: null,
	additions: 4,
	deletions: 1,
	changedFiles: 1,
	mergeable: true,
	approved: false,
	checks: [],
	discussion: [],
	...patch,
});

function setup(queue: Partial<ReviewQueue> = {}) {
	const data: ReviewQueue = { viewer: 'ada', inboxError: null, reviews: [ASKED, BUGGY, MERGED], ...queue };
	api.reviews.mockResolvedValue(data);
	return renderWithQueries(<ReviewsPage />);
}

beforeEach(() => {
	vi.clearAllMocks();
	api.reviewPull.mockImplementation(async (url: string) => (url === BUGGY.url ? detail({ url, number: 12, title: BUGGY.title, author: 'ada', repo: 'acme/billing' }) : detail({ url })));
});

describe('Reviews', () => {
	it('puts what was asked of you first, then bugs to settle, and keeps merged work under Done', async () => {
		setup();
		const asked = await screen.findByRole('region', { name: 'Asked of you' });
		expect(within(asked).getByText('Their change')).toBeTruthy();
		const bugs = screen.getByRole('region', { name: 'Bugs to settle' });
		expect(within(bugs).getByText('Expose invoices over the API')).toBeTruthy();
		expect(within(bugs).getByText('bugs')).toBeTruthy();
		expect(screen.queryByText('Old work')).toBeNull();
		fireEvent.click(screen.getByRole('tab', { name: /Done/ }));
		expect(within(screen.getByRole('region', { name: 'Merged' })).getByText('Old work')).toBeTruthy();
	});

	it('filters to yours, by repository and by words', async () => {
		setup();
		const list = () => within(screen.getByRole('region', { name: /Asked of you|Bugs to settle|Ready/ }).parentElement!);
		await screen.findByRole('region', { name: 'Asked of you' });
		fireEvent.click(screen.getByRole('button', { name: 'Yours' }));
		expect(screen.queryByRole('region', { name: 'Asked of you' })).toBeNull();
		expect(list().getByText('Expose invoices over the API')).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Yours' }));
		fireEvent.change(screen.getByRole('textbox', { name: 'Filter pull requests' }), { target: { value: 'their' } });
		expect(screen.queryByRole('region', { name: 'Bugs to settle' })).toBeNull();
		expect(within(screen.getByRole('region', { name: 'Asked of you' })).getByText('Their change')).toBeTruthy();
	});

	it('reads a pull request no task has, and starts a review only when asked', async () => {
		setup();
		const review = await screen.findByRole('region', { name: "Anton's review" });
		expect(within(review).getByText('Anton has not reviewed this pull request.')).toBeTruthy();
		await waitFor(() => expect(api.reviewPull).toHaveBeenCalledWith(ASKED.url));
		expect(api.reviewAnyPullRequest).not.toHaveBeenCalled();
		const start = await within(review).findByRole('button', { name: 'Review with Anton' });
		await waitFor(() => expect((start as HTMLButtonElement).disabled).toBe(false));
		fireEvent.click(start);
		await waitFor(() => expect(api.reviewAnyPullRequest).toHaveBeenCalledWith(ASKED.url));
	});

	it('posts your review with its verdict at the head you read', async () => {
		api.submitReview.mockImplementation(async () => detail());
		setup();
		const yours = await screen.findByRole('region', { name: 'Your review' });
		// Narrower than the review's own column, it waits folded under the title.
		fireEvent.click(within(yours).getByRole('button', { name: 'Write a review' }));
		const post = within(yours).getByRole('button', { name: 'Post review' }) as HTMLButtonElement;
		expect(post.disabled).toBe(true);
		fireEvent.change(within(yours).getByRole('textbox', { name: 'Review summary' }), { target: { value: 'Split the migration out.' } });
		fireEvent.click(within(yours).getByRole('radio', { name: 'Request changes' }));
		fireEvent.click(within(yours).getByRole('button', { name: 'Request changes' }));
		await waitFor(() =>
			expect(api.submitReview).toHaveBeenCalledWith({ url: ASKED.url, verdict: 'request-changes', body: 'Split the migration out.', sha: 'f'.repeat(40), comments: [] }),
		);
		expect(await within(yours).findByText('Posted')).toBeTruthy();
	});

	it('shows Anton\'s findings for its own pull request, and keeps you from approving your own', async () => {
		setup();
		fireEvent.click(within(await screen.findByRole('region', { name: 'Bugs to settle' })).getByText('Expose invoices over the API'));
		const review = await screen.findByRole('region', { name: "Anton's review" });
		expect(within(review).getByText(/Last read abcdef1/)).toBeTruthy();
		expect(within(review).getByRole('button', { name: 'Re-review' })).toBeTruthy();
		const yours = await screen.findByRole('region', { name: 'Your review' });
		fireEvent.click(within(yours).getByRole('button', { name: 'Write a review' }));
		fireEvent.click(within(yours).getByRole('radio', { name: 'Approve' }));
		expect(within(yours).queryByRole('button', { name: 'Approve on GitHub' })).toBeNull();
	});
});

describe('Review helpers', () => {
	it('opens a pasted pull request link as its own row', () => {
		expect(linkedItem('https://github.com/acme/demo/pull/42/files')?.url).toBe('https://github.com/acme/demo/pull/42');
		expect(linkedItem('https://example.com/acme/demo/pull/42')).toBeNull();
	});

	it('sorts a pull request into the section that waits on someone first', () => {
		expect(sectionOf(item({ reasons: ['requested'], review: { ...BUGGY.review } }))).toBe('asked');
		expect(sectionOf(BUGGY)).toBe('bugs');
		expect(sectionOf(item({ reasons: ['authored'], group: 'failing' }))).toBe('failing');
		expect(sectionOf(MERGED)).toBe('merged');
	});

	it('sends a range comment as GitHub takes it, ending on its last line', () => {
		expect(lineCommentOf({ path: 'a.ts', side: 'new', line: 4, endLine: 6, code: '', text: ' Why? ' })).toEqual({ path: 'a.ts', side: 'new', line: 6, startLine: 4, body: 'Why?' });
		expect(lineCommentOf({ path: 'a.ts', side: 'old', line: 4, code: '', text: 'Gone' })).toEqual({ path: 'a.ts', side: 'old', line: 4, body: 'Gone' });
	});
});
