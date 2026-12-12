import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PullRequestDetail, ReviewBrief, ReviewItem, ReviewQueue } from '@/lib/api/workspace';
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
	reviewBrief: vi.fn(),
	writeReviewBrief: vi.fn(),
	askPullRequest: vi.fn(async () => ({ answer: 'It **renames** a value.', model: 'm', cost: 0 })),
	session: vi.fn(),
	reviewRules: vi.fn(),
	saveReviewRules: vi.fn(async (rules: unknown) => ({ rules })),
	reviewInsights: vi.fn(),
}));
vi.mock('@/lib/api', async (original) => ({ ...(await original<typeof import('@/lib/api')>()), api }));
vi.mock('@tanstack/react-router', async (original) => ({
	...(await original<typeof import('@tanstack/react-router')>()),
	useNavigate: () => mocks.navigate,
	Link: ({ children, className }: { children: ReactNode; className?: string }) => <a className={className}>{children}</a>,
}));
const { ReviewsPage, linkedItem, sectionOf } = await import('@/components/pages/reviews-page');
const { lineCommentOf, railWidth } = await import('@/components/review/review-workspace');
const { chapterFiles } = await import('@/components/review/review-brief');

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
	review: { state: 'none', head: null, reviews: 0, open: none, fixing: 0, verdict: null },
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
	review: { state: 'reviewed', head: 'abcdef1234', reviews: 1, open: { ...none, high: 1, low: 2 }, fixing: 0, verdict: { approve: false, reasons: ['1 open finding of medium or worse'], head: 'abcdef1234', at: '2026-11-02T00:00:00Z' } },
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

const PATCH = [
	'diff --git a/src/a.ts b/src/a.ts',
	'--- a/src/a.ts',
	'+++ b/src/a.ts',
	'@@ -1,1 +1,1 @@',
	'-old',
	'+new',
	'diff --git a/tests/a.test.ts b/tests/a.test.ts',
	'--- a/tests/a.test.ts',
	'+++ b/tests/a.test.ts',
	'@@ -1,1 +1,1 @@',
	'-x',
	'+y',
	'',
].join('\n');

const BRIEF: ReviewBrief = {
	url: ASKED.url,
	head: 'f'.repeat(40),
	model: 'openrouter/anthropic/claude-haiku-5.5',
	cost: 0.004,
	createdAt: '2026-11-02T00:00:00Z',
	summary: 'Renames old to new.',
	risk: 'low',
	riskWhy: 'One line changes.',
	claims: [{ claim: 'Renames it everywhere', verdict: 'partly', note: 'Only in a.ts.' }],
	untested: [{ path: 'src/a.ts', what: 'The rename' }],
	checks: ['Open the page'],
	chapters: [
		{ title: 'The rename', summary: 'Where it changes.', hunks: ['src/a.ts#0'] },
		{ title: 'Its test', summary: '', hunks: ['tests/a.test.ts#0'] },
	],
	unread: 0,
};

beforeEach(() => {
	vi.clearAllMocks();
	localStorage.clear();
	api.reviewBrief.mockResolvedValue({ brief: null, current: false, available: true });
	api.writeReviewBrief.mockResolvedValue(BRIEF);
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
		fireEvent.change(screen.getByRole('searchbox', { name: 'Filter pull requests' }), { target: { value: 'their' } });
		expect(screen.queryByRole('region', { name: 'Bugs to settle' })).toBeNull();
		expect(within(screen.getByRole('region', { name: 'Asked of you' })).getByText('Their change')).toBeTruthy();
	});

	it('holds the Repository filter, disabled, while pull requests load, and drops it for a single repository', async () => {
		let resolve: (value: ReviewQueue) => void = () => {};
		api.reviews.mockImplementationOnce(() => new Promise<ReviewQueue>((done) => (resolve = done)));
		renderWithQueries(<ReviewsPage />);
		const menu = screen.getByRole('button', { name: 'Repository' }) as HTMLButtonElement;
		expect(menu.disabled).toBe(true);
		resolve({ viewer: 'ada', inboxError: null, reviews: [ASKED] });
		await screen.findByRole('region', { name: 'Asked of you' });
		expect(screen.queryByRole('button', { name: 'Repository' })).toBeNull();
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
		expect(within(review).getByText(/Anton would not approve yet: 1 open finding of medium or worse\./)).toBeTruthy();
		expect(within(review).getByText(/never approves on its own/)).toBeTruthy();
	});

	it('edits the default rules and gives one repository its own', async () => {
		const { DEFAULT_RULE } = await import('../../src/core/review-rules');
		api.reviewRules.mockResolvedValue({ rules: { default: DEFAULT_RULE, repos: {} }, repos: ['acme/demo', 'acme/billing'], gate: true });
		setup();
		fireEvent.click(await screen.findByRole('button', { name: 'Review rules' }));
		const others = await screen.findByRole('switch', { name: "Other people's" });
		fireEvent.click(others);
		fireEvent.change(screen.getByRole('textbox', { name: 'Only these authors' }), { target: { value: 'grace, @linus' } });
		fireEvent.change(screen.getByRole('textbox', { name: 'Only when it touches' }), { target: { value: 'src/**\n*.sql\n' } });
		fireEvent.change(screen.getByRole('textbox', { name: 'Spend cap in dollars' }), { target: { value: '2.5' } });
		fireEvent.click(screen.getByRole('switch', { name: 'Anton Review status' }));
		fireEvent.click(screen.getByRole('button', { name: 'Fewer reviews' }));
		fireEvent.click(within(screen.getByRole('group', { name: 'Save changes' })).getByRole('button', { name: 'Save' }));
		await waitFor(() => expect(api.saveReviewRules).toHaveBeenCalledTimes(1));
		expect(api.saveReviewRules.mock.calls[0]![0]).toEqual({
			default: { ...DEFAULT_RULE, others: true, authors: ['grace', '@linus'], paths: ['src/**', '*.sql'], spendCap: 2.5, gate: true, maxReviews: 2 },
			repos: {},
		});
		expect(await screen.findByText('Saved.')).toBeTruthy();
	});

	it.each([12, 0])('keeps March 2 in a rolling week across spring-forward (%i reviews that day)', async (reviews) => {
		// Seven elapsed days ending Mar 9 at 00:30 PDT begin Mar 1 at 23:30 PST.
		const repo = 'acme/billing';
		const row = {
			reviews: 2 + reviews, cost: 1 + reviews / 2, findings: 3, fixed: 3, invalid: 0, open: 0, precision: 1,
			costPerReview: 0.5, costPerFixed: (1 + reviews / 2) / 3, pulls: 1, merged: 0, mergeHours: null,
		};
		api.reviewInsights.mockResolvedValue({
			days: 7, since: '2026-03-02T07:30:00Z', through: '2026-03-09',
			total: { key: 'All', ...row }, byRepo: [{ key: repo, ...row }], byReviewer: [{ key: 'unknown', ...row }],
			shadow: { verdicts: 0, wouldApprove: 0, mergedAsIs: 0, changedAfter: 0, heldBack: 0 },
			daily: [
				{ day: '2026-03-01', repo, reviews: 2, cost: 1 },
				...(reviews ? [{ day: '2026-03-02', repo, reviews, cost: reviews / 2 }] : []),
			],
			outcomes: [{ day: reviews ? '2026-03-02' : '2026-03-01', status: 'fixed', count: 3 }],
			bySeverity: [{ severity: 'high', fixed: 3, invalid: 0, open: 0 }], mergeHours: [],
		});
		setup();
		fireEvent.click(await screen.findByRole('button', { name: 'Review insights' }));
		fireEvent.click(await screen.findByRole('radio', { name: '7 days' }));
		const overview = within(await screen.findByRole('region', { name: 'Overview' }));
		function secondDay() {
			const chart = overview.getByRole('figure');
			fireEvent.keyDown(chart, { key: 'Home' });
			fireEvent.keyDown(chart, { key: 'ArrowRight' });
			return chart;
		}
		const chart = secondDay();
		expect(overview.getByText('Mar 2')).toBeTruthy();
		expect(overview.getByLabelText(String(reviews))).toBeTruthy();
		fireEvent.keyDown(chart, { key: 'End' });
		fireEvent.keyDown(chart, { key: 'ArrowLeft' });
		expect(overview.getByText('7-day avg').textContent).toContain(reviews ? '1.7' : '0');
		fireEvent.click(overview.getByRole('button', { name: /Spent/ }));
		secondDay();
		expect(overview.getByLabelText(reviews ? '$6.00' : '$0')).toBeTruthy();
		fireEvent.click(overview.getByRole('button', { name: /Precision: show findings by day/ }));
		secondDay();
		expect(overview.getByLabelText(reviews ? '3' : '0')).toBeTruthy();
	});

	it('shows what reviews cost and how often their findings hold, and how shadow approval did', async () => {
		const row = (key: string) => ({ key, reviews: 4, cost: 1.2, findings: 6, fixed: 3, invalid: 1, open: 2, precision: 0.75, costPerReview: 0.3, costPerFixed: 0.4, pulls: 3, merged: 2, mergeHours: 30 });
		api.reviewInsights.mockResolvedValue({
			days: 30,
			since: '2026-10-31T18:00:00Z',
			through: '2026-11-30',
			total: row('All'),
			byRepo: [row('acme/billing')],
			byReviewer: [row('openrouter/anthropic/claude-sonnet-5.5')],
			shadow: { verdicts: 3, wouldApprove: 2, mergedAsIs: 1, changedAfter: 1, heldBack: 1 },
			daily: [{ day: '2026-10-31', repo: 'acme/billing', reviews: 1, cost: 0.3 }, { day: '2026-11-30', repo: 'acme/billing', reviews: 3, cost: 0.9 }],
			outcomes: [
				{ day: '2026-11-30', status: 'fixed', count: 3 },
				{ day: '2026-11-30', status: 'invalid', count: 1 },
			],
			mergeHours: [20, 40],
			bySeverity: [
				{ severity: 'critical', fixed: 0, invalid: 0, open: 0 },
				{ severity: 'high', fixed: 3, invalid: 1, open: 2 },
				{ severity: 'medium', fixed: 0, invalid: 0, open: 0 },
				{ severity: 'low', fixed: 0, invalid: 0, open: 0 },
			],
		});
		setup();
		fireEvent.click(await screen.findByRole('button', { name: 'Review insights' }));
		expect(await screen.findByRole('meter', { name: /Precision/ })).toBeTruthy();
		expect(screen.getByText('75%', { selector: '.in-figure' })).toBeTruthy();
		expect(screen.getByText('30h', { selector: '.in-figure' })).toBeTruthy();
		const severity = within(screen.getByRole('list', { name: 'Precision by severity' })).getAllByRole('listitem');
		expect(severity).toHaveLength(4);
		for (const stat of ['Fixed: 3', 'Invalid: 1', 'Open: 2', 'Precision: 75%']) expect(severity[1].textContent).toContain(stat);
		const reviews = within(screen.getByRole('region', { name: 'Reviews by day' }));
		const trend = reviews.getByRole('figure', { name: /Reviews posted per day/ });
		fireEvent.keyDown(trend, { key: 'Home' });
		expect(reviews.getByLabelText('1')).toBeTruthy();
		fireEvent.keyDown(trend, { key: 'End' });
		expect(reviews.getByLabelText('3')).toBeTruthy();
		// Each figure opens its detail, and a second click closes it.
		const merge = screen.getByRole('button', { name: /Median to merge/ });
		fireEvent.click(merge);
		expect(merge.getAttribute('aria-expanded')).toBe('true');
		expect(within(screen.getByRole('list', { name: 'Merged pull requests by time to merge' })).getByRole('listitem', { name: '1–3d: 1' })).toBeTruthy();
		expect(screen.getByText('Under 24h').parentElement?.textContent).toContain('50%');
		fireEvent.click(screen.getByRole('button', { name: /Per fixed bug/ }));
		const costs = within(screen.getByRole('region', { name: 'What a fixed bug cost' }));
		expect(costs.getAllByText('$0.40')).toHaveLength(2);
		expect(costs.getAllByText('3 fixes · $1.20 spent')).toHaveLength(2);
		fireEvent.click(screen.getByRole('button', { name: /Spent/ }));
		expect(screen.getByRole('figure', { name: /Spend on reviews per day/ })).toBeTruthy();
		expect(merge.getAttribute('aria-expanded')).toBe('false');
		fireEvent.click(screen.getByRole('button', { name: /Precision: show findings by day/ }));
		expect(screen.getByRole('figure', { name: /Bugs found per day/ })).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: /Precision: show findings by day/ }));
		expect(screen.queryByRole('figure', { name: /Bugs found per day/ })).toBeNull();
		const byRepo = screen.getByRole('region', { name: 'By repository' });
		expect(within(byRepo).getByRole('rowheader', { name: /acme\/billing/ })).toBeTruthy();
		fireEvent.click(within(byRepo).getByRole('radio', { name: 'Reviewer' }));
		const byReviewer = screen.getByRole('region', { name: 'By reviewer model' });
		expect(within(byReviewer).getByText('claude-sonnet-5.5')).toBeTruthy();
		fireEvent.click(within(byReviewer).getByRole('button', { name: 'Show as a table' }));
		expect(within(byReviewer).getByRole('columnheader', { name: 'Per fixed bug' })).toBeTruthy();
		expect(within(screen.getByRole('region', { name: 'Shadow approval' })).getByText(/1 merged though it would not/)).toBeTruthy();
		fireEvent.click(screen.getByRole('radio', { name: '90 days' }));
		await waitFor(() => expect(api.reviewInsights).toHaveBeenCalledWith(90));
	});
});

describe('Understanding the change', () => {
	it('writes the brief for the head you open, once, and leads from what is untested to its file', async () => {
		api.reviewPullDiff.mockResolvedValue({ patch: PATCH });
		setup();
		expect(await screen.findByText('Renames old to new.')).toBeTruthy();
		expect(api.writeReviewBrief).toHaveBeenCalledTimes(1);
		expect(api.writeReviewBrief).toHaveBeenCalledWith(ASKED.url, false);
		const claims = screen.getByRole('region', { name: 'What the description claims' });
		expect(within(claims).getByText('Partly')).toBeTruthy();
		expect(screen.getByRole('button', { name: 'Rewrite' })).toBeTruthy();
		fireEvent.click(within(screen.getByRole('region', { name: 'Changed without a test' })).getByRole('button', { name: 'src/a.ts' }));
		expect(await screen.findByRole('list', { name: 'Changed files' })).toBeTruthy();
		expect(api.writeReviewBrief).toHaveBeenCalledTimes(1);
	});

	it('walks the change chapter by chapter, marking each read', async () => {
		api.reviewBrief.mockResolvedValue({ brief: BRIEF, current: true, available: true });
		api.reviewPullDiff.mockResolvedValue({ patch: PATCH });
		setup();
		fireEvent.click(await screen.findByRole('tab', { name: /Walkthrough/ }));
		const first = await screen.findByRole('region', { name: 'Chapter 1: The rename' });
		expect(within(first).getByRole('listitem', { name: 'src/a.ts' })).toBeTruthy();
		expect(within(first).queryByRole('listitem', { name: 'tests/a.test.ts' })).toBeNull();
		expect(screen.getByText('0/2 read')).toBeTruthy();
		fireEvent.click(within(first).getByRole('button', { name: 'Mark read and next' }));
		expect(await screen.findByRole('region', { name: 'Chapter 2: Its test' })).toBeTruthy();
		expect(screen.getByText('1/2 read')).toBeTruthy();
		expect(api.writeReviewBrief).not.toHaveBeenCalled();
	});

	it('names the chapter you are on between chevrons, with the rest folded away', async () => {
		api.reviewBrief.mockResolvedValue({ brief: BRIEF, current: true, available: true });
		api.reviewPullDiff.mockResolvedValue({ patch: PATCH });
		setup();
		fireEvent.click(await screen.findByRole('tab', { name: /Walkthrough/ }));
		await screen.findByRole('region', { name: 'Chapter 1: The rename' });
		const chapters = screen.getByRole('navigation', { name: 'Chapters' });
		const toggle = within(chapters).getByRole('button', { name: /1 of 2\s*The rename/ });
		expect(toggle.getAttribute('aria-expanded')).toBe('false');
		expect(within(chapters).queryByRole('button', { name: /Its test/ })).toBeNull();
		expect((within(chapters).getByRole('button', { name: 'Previous chapter' }) as HTMLButtonElement).disabled).toBe(true);
		fireEvent.click(within(chapters).getByRole('button', { name: 'Next chapter' }));
		expect(await screen.findByRole('region', { name: 'Chapter 2: Its test' })).toBeTruthy();
		expect((within(chapters).getByRole('button', { name: 'Next chapter' }) as HTMLButtonElement).disabled).toBe(true);
		const shown = within(chapters).getByRole('button', { name: /2 of 2\s*Its test/ });
		fireEvent.click(shown);
		expect(shown.getAttribute('aria-expanded')).toBe('true');
		fireEvent.click(within(chapters).getByRole('button', { name: /The rename/ }));
		expect(await screen.findByRole('region', { name: 'Chapter 1: The rename' })).toBeTruthy();
		expect(within(chapters).getByRole('button', { name: /1 of 2/ }).getAttribute('aria-expanded')).toBe('false');
	});

	it('keeps your place on the chapter controls as chapters change', async () => {
		api.reviewBrief.mockResolvedValue({ brief: BRIEF, current: true, available: true });
		api.reviewPullDiff.mockResolvedValue({ patch: PATCH });
		setup();
		fireEvent.click(await screen.findByRole('tab', { name: /Walkthrough/ }));
		await screen.findByRole('region', { name: 'Chapter 1: The rename' });
		const chapters = screen.getByRole('navigation', { name: 'Chapters' });
		const toggle = within(chapters).getByRole('button', { name: /1 of 2/ });
		const next = within(chapters).getByRole('button', { name: 'Next chapter' });
		next.focus();
		fireEvent.click(next);
		await screen.findByRole('region', { name: 'Chapter 2: Its test' });
		expect(document.activeElement).toBe(toggle);
		fireEvent.click(toggle);
		const choice = within(chapters).getByRole('button', { name: /The rename/ });
		choice.focus();
		fireEvent.click(choice);
		await screen.findByRole('region', { name: 'Chapter 1: The rename' });
		expect(document.activeElement).toBe(toggle);
	});

	it('draws a chapter title\'s link as text inside the chapter buttons', async () => {
		const chapters = [{ ...BRIEF.chapters[0]!, title: 'One `setup` [guide](https://example.org/guide)' }, BRIEF.chapters[1]!];
		api.reviewBrief.mockResolvedValue({ brief: { ...BRIEF, chapters }, current: true, available: true });
		api.reviewPullDiff.mockResolvedValue({ patch: PATCH });
		setup();
		fireEvent.click(await screen.findByRole('tab', { name: /Walkthrough/ }));
		const nav = await screen.findByRole('navigation', { name: 'Chapters' });
		const toggle = within(nav).getByRole('button', { name: /1 of 2\s*One setup guide/ });
		expect(toggle.querySelector('code')?.textContent).toBe('setup');
		fireEvent.click(toggle);
		expect(within(nav).getAllByRole('button', { name: /One setup guide/ })).toHaveLength(2);
		expect(nav.querySelector('a')).toBeNull();
	});

	it('draws the brief\'s Markdown rather than its marks', async () => {
		api.reviewBrief.mockResolvedValue({
			brief: { ...BRIEF, summary: 'Renames `old` to **new**.', claims: [{ claim: 'Renames `old`', verdict: 'done', note: 'In `a.ts`.' }], checks: ['Open **the page**'] },
			current: true,
			available: true,
		});
		api.reviewPullDiff.mockResolvedValue({ patch: PATCH });
		setup();
		const summary = await screen.findByRole('region', { name: 'Summary' });
		expect(summary.querySelector('code')?.textContent).toBe('old');
		expect(summary.querySelector('strong')?.textContent).toBe('new');
		const claims = screen.getByRole('region', { name: 'What the description claims' });
		expect([...claims.querySelectorAll('code')].map((code) => code.textContent)).toEqual(['old', 'a.ts']);
		expect(screen.getByRole('region', { name: 'Check by hand' }).querySelector('strong')?.textContent).toBe('the page');
		expect(document.body.textContent).not.toContain('`');
	});

	it('asks about a chapter with it quoted, and carries the conversation', async () => {
		api.reviewBrief.mockResolvedValue({ brief: BRIEF, current: true, available: true });
		api.reviewPullDiff.mockResolvedValue({ patch: PATCH });
		setup();
		fireEvent.click(await screen.findByRole('tab', { name: /Walkthrough/ }));
		fireEvent.click(within(await screen.findByRole('region', { name: 'Chapter 1: The rename' })).getByRole('button', { name: 'Ask about this' }));
		expect(screen.getByText('About: The rename')).toBeTruthy();
		const box = screen.getByRole('textbox', { name: 'Ask about this change' });
		fireEvent.change(box, { target: { value: 'Why?' } });
		fireEvent.keyDown(box, { key: 'Enter' });
		await waitFor(() => expect(api.askPullRequest).toHaveBeenCalledWith({ url: ASKED.url, question: 'Why?', quote: expect.stringContaining('+new'), history: [] }));
		expect(await screen.findByText('renames')).toBeTruthy();
		expect(screen.queryByText('About: The rename')).toBeNull();
		fireEvent.change(box, { target: { value: 'And then?' } });
		fireEvent.click(screen.getByRole('button', { name: 'Ask' }));
		await waitFor(() => expect(api.askPullRequest).toHaveBeenLastCalledWith(expect.objectContaining({ question: 'And then?', history: [expect.objectContaining({ role: 'you' }), { role: 'anton', text: 'It **renames** a value.' }] })));
	});

	it('folds tests and keeps a Viewed mark on each file', async () => {
		api.reviewPullDiff.mockResolvedValue({ patch: PATCH });
		setup();
		fireEvent.click(await screen.findByRole('tab', { name: /Changes/ }));
		const files = await screen.findByRole('list', { name: 'Changed files' });
		const test = within(files).getByRole('listitem', { name: 'tests/a.test.ts' });
		expect(within(test).getByText('Test')).toBeTruthy();
		expect(within(test).getAllByRole('button')[0]!.getAttribute('aria-expanded')).toBe('false');
		const viewed = within(files).getByRole('checkbox', { name: 'Viewed src/a.ts' });
		fireEvent.click(viewed);
		expect(viewed.getAttribute('aria-checked')).toBe('true');
		expect(screen.getByText('1/2 viewed')).toBeTruthy();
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

	it('builds a chapter from its hunks, in file order', () => {
		const byId = new Map([
			['src/a.ts#1', { header: 'diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n', hunk: '@@ -9 +9 @@\n-c\n+d\n', index: 1 }],
			['src/a.ts#0', { header: 'diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n', hunk: '@@ -1 +1 @@\n-a\n+b\n', index: 0 }],
		]);
		const [file] = chapterFiles({ title: 'T', summary: '', hunks: ['src/a.ts#1', 'src/a.ts#0', 'gone.ts#0'] }, byId);
		expect(file?.lines.filter((line) => line.kind === 'add').map((line) => line.text)).toEqual(['b', 'd']);
	});

	it('sends a range comment as GitHub takes it, ending on its last line', () => {
		expect(lineCommentOf({ path: 'a.ts', side: 'new', line: 4, endLine: 6, code: '', text: ' Why? ' })).toEqual({ path: 'a.ts', side: 'new', line: 6, startLine: 4, body: 'Why?' });
		expect(lineCommentOf({ path: 'a.ts', side: 'old', line: 4, code: '', text: 'Gone' })).toEqual({ path: 'a.ts', side: 'old', line: 4, body: 'Gone' });
	});

	it('gives the review rail the room the reader leaves, within its bounds, unless it was dragged', () => {
		expect(railWidth(1446, null).width).toBe(486);
		expect(railWidth(1200, null).width).toBe(360);
		expect(railWidth(1600, 320).width).toBe(320);
		expect(railWidth(2400, null).width).toBe(760);
		expect(railWidth(1600, 500).width).toBe(500);
		// A wider choice gives way to the reader on a narrower row.
		expect(railWidth(1000, 700)).toEqual({ width: 440, max: 440 });
	});
});
