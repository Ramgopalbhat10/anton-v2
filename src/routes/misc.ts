import { SKILL_INSIGHT_DAYS, skillDetail, skillInsights } from '../services/insights/skill-insights.ts';
import { addGoldenCase, draftSkillFix, EVAL_SIZES, judgeRunYourself, removeGoldenCase, skillEvalView, startSkillEval, stopSkillEval } from '../services/insights/skill-evals.ts';
import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import * as v from 'valibot';
import { getProviders } from '../providers/index.ts';
import { openRouterKey } from '../providers/openrouter/key.ts';
import { hostRunnerAvailable } from '../services/tasks/runners.ts';
import { reviewQueue } from '../services/git/reviews.ts';
import { reviewPullRequest } from '../services/git/review-tasks.ts';
import { pullRequestByUrl, pullRequestDiffByUrl, pullRequestFilesByUrl, submitReview } from '../services/git/review-pulls.ts';
import { briefView, writeBrief } from '../services/git/review-brief.ts';
import { askAboutPullRequest } from '../services/git/review-ask.ts';
import { InvalidInputError } from '../core/errors.ts';
import { GATE_LEVELS, MAX_REVIEW_RUNS, MAX_SPEND_CAP } from '../core/review-rules.ts';
import { REASONING_LEVELS } from '../core/ports.ts';
import { reviewRules, setReviewRules } from '../services/git/review-rules.ts';
import { INSIGHT_DAYS, reviewInsights } from '../services/git/review-insights.ts';
import { listProjects } from '../db/projects.ts';
import { streamChanges } from '../services/tasks/change-stream.ts';
import { recentProblems } from '../core/log.ts';
import { body, sameOriginSettings } from './shared.ts';

const app = new Hono();
app.use('/api/reviews/rules', sameOriginSettings);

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
// The brief and walkthrough: GET reads the kept one, POST writes one for the head the pull request has now.
app.get('/api/reviews/pull/brief', async (c) => c.json(await briefView(linkOf(c), c.req.query('head') || undefined)));
app.post('/api/reviews/pull/brief', async (c) => {
	const { url, fresh } = await body(c, v.object({ url: v.pipe(v.string(), v.maxLength(500)), fresh: v.optional(v.boolean(), false) }));
	return c.json(await writeBrief(url, { fresh }));
});
const TURN = v.object({ role: v.picklist(['you', 'anton']), text: v.pipe(v.string(), v.maxLength(20_000)) });
app.post('/api/reviews/pull/ask', async (c) => {
	const { url, ...input } = await body(
		c,
		v.object({
			url: v.pipe(v.string(), v.maxLength(500)),
			question: v.pipe(v.string(), v.minLength(1), v.maxLength(4_000)),
			quote: v.optional(v.pipe(v.string(), v.maxLength(20_000))),
			history: v.optional(v.pipe(v.array(TURN), v.maxLength(40)), []),
		}),
	);
	return c.json(await askAboutPullRequest(url, input));
});

// Which pull requests Anton reviews on its own: one default rule and a rule per repository that wants its own.
app.get('/api/reviews/rules', async (c) => {
	const [rules, projects] = await Promise.all([reviewRules(), listProjects()]);
	return c.json({ rules, repos: projects.map((project) => project.repoFullName), gate: Boolean(getProviders().git.setCommitStatus) });
});
const NAMES = v.pipe(v.array(v.pipe(v.string(), v.maxLength(200))), v.maxLength(40));
const RULE = v.object({
	own: v.boolean(),
	others: v.boolean(),
	authors: NAMES,
	paths: NAMES,
	labels: NAMES,
	skipLabels: NAMES,
	drafts: v.boolean(),
	maxReviews: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(MAX_REVIEW_RUNS)),
	effort: v.nullable(v.picklist(REASONING_LEVELS)),
	spendCap: v.nullable(v.pipe(v.number(), v.minValue(0.01), v.maxValue(MAX_SPEND_CAP))),
	gate: v.boolean(),
	gateAt: v.picklist(GATE_LEVELS),
	shadowApprove: v.boolean(),
});
app.put('/api/reviews/rules', async (c) => {
	const input = await body(c, v.object({ default: RULE, repos: v.pipe(v.record(v.pipe(v.string(), v.maxLength(200)), RULE), v.check((repos) => Object.keys(repos).length <= 200, 'Too many repositories')) }));
	return c.json({ rules: await setReviewRules(input) });
});
app.get('/api/reviews/insights', async (c) => {
	const days = Number(c.req.query('days') ?? 30);
	return c.json(await reviewInsights((INSIGHT_DAYS as readonly number[]).includes(days) ? days : 30));
});

const skillDays = (raw: string | undefined) => {
	const days = Number(raw ?? 30);
	return (SKILL_INSIGHT_DAYS as readonly number[]).includes(days) ? days : 30;
};
app.get('/api/insights/skills', async (c) => c.json(await skillInsights(skillDays(c.req.query('days')))));
app.get('/api/insights/skills/:name', async (c) => c.json(await skillDetail(c.req.param('name'), skillDays(c.req.query('days')))));

// Phase 4: a skill's with-and-without replays, judged blind.
app.get('/api/insights/skills/:name/evals', async (c) => c.json(await skillEvalView(c.req.param('name'))));
app.post('/api/insights/skills/:name/evals', async (c) => {
	const { size } = await body(c, v.object({ size: v.picklist(EVAL_SIZES) }));
	return c.json(await startSkillEval(c.req.param('name'), size), 201);
});
app.post('/api/insights/skills/:name/golden', async (c) => {
	const input = await body(
		c,
		v.object({ projectId: v.pipe(v.string(), v.minLength(1), v.maxLength(200)), prompt: v.pipe(v.string(), v.maxLength(20_000)), expectation: v.pipe(v.string(), v.maxLength(8_000)) }),
	);
	return c.json(await addGoldenCase(c.req.param('name'), input), 201);
});
app.delete('/api/insights/skills/:name/golden/:id', async (c) => {
	await removeGoldenCase(c.req.param('name'), c.req.param('id'));
	return c.json({ ok: true });
});
app.post('/api/skill-evals/:id/stop', async (c) => {
	await stopSkillEval(c.req.param('id'));
	return c.json({ ok: true });
});
app.post('/api/skill-evals/:id/draft-fix', async (c) => c.json({ draft: await draftSkillFix(c.req.param('id')) }));
app.post('/api/skill-evals/runs/:id/judge', async (c) => {
	const { pick } = await body(c, v.object({ pick: v.picklist(['A', 'B', 'tie']) }));
	await judgeRunYourself(c.req.param('id'), pick);
	return c.json({ ok: true });
});

export const miscRoutes = app;
