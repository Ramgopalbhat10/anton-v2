import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import * as v from 'valibot';
import { getProviders } from '../providers/index.ts';
import { openRouterKey } from '../providers/openrouter/key.ts';
import { hostRunnerAvailable } from '../services/tasks/runners.ts';
import { reviewQueue } from '../services/git/reviews.ts';
import { reviewPullRequest } from '../services/git/review-tasks.ts';
import { pullRequestByUrl, pullRequestDiffByUrl, pullRequestFilesByUrl, submitReview } from '../services/git/review-pulls.ts';
import { InvalidInputError } from '../core/errors.ts';
import { streamChanges } from '../services/tasks/change-stream.ts';
import { recentProblems } from '../core/log.ts';
import { body } from './shared.ts';

const app = new Hono();

app.get('/api/events', (c) => streamSSE(c, (stream) => streamChanges(stream)));

app.get('/api/health', (c) =>
	c.json({
		ok: true,
		openRouter: openRouterKey() !== null,
		providers: { sandbox: getProviders().sandbox.name, store: getProviders().store.name, git: getProviders().git.name },
	}),
);

app.get('/api/runners', (c) => c.json({ sandbox: getProviders().sandbox.name, host: hostRunnerAvailable() }));

app.get('/api/logs', (c) => c.json({ logs: recentProblems() }));

app.get('/api/reviews', async (c) => c.json(await reviewQueue()));
app.post('/api/reviews', async (c) => {
	const { url } = await body(c, v.object({ url: v.pipe(v.string(), v.maxLength(500)) }));
	return c.json(await reviewPullRequest(url), 201);
});

// Any pull request by its link, read from the host without a task: what the Reviews page shows before Anton is asked to review it.
const linkOf = (c: { req: { query: (name: string) => string | undefined } }) => (c.req.query('url') ?? '').slice(0, 500);
app.get('/api/reviews/pull', async (c) => c.json(await pullRequestByUrl(linkOf(c))));
app.get('/api/reviews/pull/diff', async (c) => c.json({ patch: await pullRequestDiffByUrl(linkOf(c)) }));
app.get('/api/reviews/pull/diff-files', async (c) => {
	const path = c.req.query('path') ?? '';
	if (!path) throw new InvalidInputError('Specify a file path');
	return c.json(await pullRequestFilesByUrl(linkOf(c), { path, prevPath: c.req.query('prevPath') || undefined }));
});
const LINE = v.pipe(v.number(), v.integer(), v.minValue(1));
const REVIEW = v.object({
	url: v.pipe(v.string(), v.maxLength(500)),
	verdict: v.picklist(['comment', 'approve', 'request-changes']),
	body: v.pipe(v.string(), v.maxLength(60_000)),
	sha: v.optional(v.pipe(v.string(), v.regex(/^[0-9a-f]{40}$/))),
	comments: v.pipe(
		v.array(v.object({ path: v.pipe(v.string(), v.minLength(1), v.maxLength(1000)), line: LINE, startLine: v.optional(LINE), side: v.picklist(['old', 'new']), body: v.pipe(v.string(), v.minLength(1), v.maxLength(60_000)) })),
		v.maxLength(200),
	),
});
app.post('/api/reviews/pull/review', async (c) => {
	const { url, ...review } = await body(c, REVIEW);
	return c.json(await submitReview(url, review));
});

export const miscRoutes = app;
