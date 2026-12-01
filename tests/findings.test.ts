import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import type { ReviewInput } from '../src/core/ports.ts';

const dir = mkdtempSync(path.join(os.tmpdir(), 'anton-findings-'));
process.env.ANTON_DATA_DIR = dir;
after(() => rmSync(dir, { recursive: true, force: true }));

const { setProviders } = await import('../src/providers/index.ts');
const { answerFinding, claimCommentFindings, claimFindings, findingsView, linkFindingComments, postFinding, recordFindings, setFindingStatus } = await import('../src/services/git/findings.ts');
const { releaseFindingClaims } = await import('../src/db/review-findings.ts');
const { answerReviewComment } = await import('../src/services/git/review-answers.ts');
const { commentBody, fixSeveritiesFrom, reviewerHandoff, severityOfComment, titleOf } = await import('../src/core/findings.ts');
const { heldBack } = await import('../src/services/git/follow-ups.ts');
const { deleteSessionRecord, insertSession, updateSession } = await import('../src/db/sessions.ts');
const { upsertProject } = await import('../src/db/projects.ts');
const { onChange } = await import('../src/core/changes.ts');

const posted: Array<{ url: string; review: ReviewInput }> = [];
setProviders({
	sandbox: {} as never,
	store: {} as never,
	git: { postReview: async (url: string, review: ReviewInput) => void posted.push({ url, review }) } as never,
	models: { name: 'openrouter', list: async () => [] },
	text: null,
	decisions: null,
});

const project = await upsertProject('acme/bugs', 'main');
const session = (id: string) => insertSession({ id, projectId: project.id, title: 'T', model: 'x', reasoning: null, branch: 'b', baseBranch: 'main', baseSha: 'abc', planMode: false });

const LOW = { title: 'Typo in a log line', path: 'src/log.ts', line: 3, kind: 'bug', severity: 'low', body: 'Says "recieved".' } as const;
const HIGH = { title: 'Cache never expires', path: './src/cache.ts', line: 40, kind: 'bug', severity: 'high', body: 'The TTL is read in seconds but set in milliseconds.' } as const;

test("the reviewer subagent's findings are kept most severe first, numbered per task, and answered by their id", async () => {
	await session('f1');
	const told: string[] = [];
	const stop = onChange((change) => {
		if (change.kind === 'task' && change.what === 'findings') told.push(change.id);
	});
	const recorded = await recordFindings('f1', 'pre-push', [LOW, HIGH], { runId: 'run-1' });
	stop();
	assert.deepEqual(
		recorded.map((finding) => [finding.number, finding.title, finding.path]),
		[
			[1, 'Cache never expires', 'src/cache.ts'],
			[2, 'Typo in a log line', 'src/log.ts'],
		],
	);
	assert.deepEqual(told, ['f1'], 'open pages are told');

	const again = await recordFindings('f1', 'pre-push', [{ ...HIGH, severity: 'critical', line: 41 }]);
	assert.equal(again[0].number, 1, 'the same problem reported again is the same finding');
	assert.equal((await findingsView('f1'))[0].severity, 'critical');
	assert.equal((await findingsView('f1')).length, 2);

	assert.equal(await answerFinding('f1', 'line-3', 'fixed', 'x'), null, 'a comment id is not a finding');
	assert.match(await answerReviewComment('f1', { comment: 'bug-1', verdict: 'fixed', note: 'Read it in milliseconds.' }), /Marked bug-1 fixed/, 'answered with no pull request yet');
	assert.match(await answerReviewComment('f1', { comment: 'bug-2', verdict: 'question', note: 'Keep the old spelling for parsers?' }), /stays open for the user[\s\S]*ask tool/);
	await assert.rejects(() => answerReviewComment('f1', { comment: 'bug-9', verdict: 'fixed', note: 'x' }), /Unknown finding "bug-9"/);
	const [fixed, question] = await findingsView('f1');
	assert.deepEqual([fixed.status, fixed.resolvedBy, fixed.note, fixed.runId], ['fixed', 'agent', 'Read it in milliseconds.', 'run-1']);
	assert.deepEqual([question.status, question.resolvedBy], ['open', null]);

	await setFindingStatus('f1', 2, 'invalid', 'user');
	assert.deepEqual(((await findingsView('f1'))[1]), { ...(await findingsView('f1'))[1], status: 'invalid', resolvedBy: 'user' });
	await setFindingStatus('f1', 2, 'open', 'user');
	assert.equal((await findingsView('f1'))[1].resolvedBy, null, 'reopened, it is no one’s');
	await assert.rejects(() => setFindingStatus('f1', 7, 'fixed', 'user'), /No finding bug-7/);
});

test('a finding from before the push can be posted on the pull request, once, and is then matched to its comment', async () => {
	await session('f2');
	await recordFindings('f2', 'pre-push', [HIGH]);
	await assert.rejects(() => postFinding('f2', 1), /no pull request/);
	await updateSession('f2', { prUrl: 'https://github.com/acme/bugs/pull/4' });
	await postFinding('f2', 1);
	assert.equal(posted.length, 1);
	assert.equal(posted[0].url, 'https://github.com/acme/bugs/pull/4');
	assert.deepEqual(posted[0].review.comments.map((comment) => [comment.path, comment.line]), [['src/cache.ts', 40]]);
	assert.match(posted[0].review.comments[0].body, /^\*\*Bug · high\*\*\n\nThe TTL is read in seconds[\s\S]*<!-- anton-finding -->$/);
	assert.match(posted[0].review.body, /<!-- anton-finding -->/, 'its summary never wakes the agent either');
	await assert.rejects(() => postFinding('f2', 1), /already on the pull request/);
	const [view] = await findingsView('f2');
	assert.equal(view.url, 'https://github.com/acme/bugs/pull/4/files');

	const comment = { id: 'line-77', author: 'anton', body: posted[0].review.comments[0].body, path: 'src/cache.ts', line: 40, at: '' };
	const reply = { ...comment, id: 'line-78', replyTo: 'line-77' };
	const linked = await linkFindingComments('f2', 'https://github.com/acme/bugs/pull/4', [reply, comment]);
	assert.deepEqual(linked.map((finding) => finding.commentId), ['line-77']);
	assert.equal((await findingsView('f2'))[0].url, 'https://github.com/acme/bugs/pull/4#discussion_r77');
	assert.deepEqual(heldBack([comment], ['critical', 'high', 'medium']), ['line-77'], 'a finding posted from Bugs never starts a fix round');

	await deleteSessionRecord('f2');
	assert.deepEqual(await findingsView('f2'), [], 'they go with the task');
});

test('follow-ups fix only the severities the user picked, and leave findings the user already settled', () => {
	const line = (id: string, severity: string) => ({ id, author: 'anton', body: `**Bug · ${severity}**\n\nSomething.`, path: 'a.ts', line: 1, at: '' });
	const comments = [line('line-1', 'critical'), line('line-2', 'high'), line('line-3', 'medium'), line('line-4', 'low'), { id: 'line-5', author: 'ada', body: 'Please rename this.', path: 'a.ts', line: 2, at: '' }];
	assert.deepEqual(heldBack(comments, ['critical', 'high', 'medium']), ['line-4'], 'by default low ones stay for a person');
	assert.deepEqual(heldBack(comments, ['critical']), ['line-2', 'line-3', 'line-4'], "a person's own comment is never held back");
	assert.deepEqual(heldBack(comments, ['critical', 'high', 'medium', 'low'], ['line-1']), ['line-1']);
	assert.equal(severityOfComment('**Security · critical**\n\nx'), 'critical');
	assert.equal(severityOfComment('Looks good'), null);
	assert.equal(severityOfComment(commentBody({ path: 'a', line: 1, body: 'x', kind: 'bug', severity: 'medium' })), 'medium');
});

test('settings saved before severities could be picked keep what they meant', () => {
	assert.deepEqual(fixSeveritiesFrom({}), ['critical', 'high', 'medium']);
	assert.deepEqual(fixSeveritiesFrom({ fixLowFindings: true }), ['critical', 'high', 'medium', 'low']);
	assert.deepEqual(fixSeveritiesFrom({ fixSeverities: ['low', 'critical', 'nope'], fixLowFindings: false }), ['critical', 'low'], 'in order, unknown ones dropped');
	assert.deepEqual(fixSeveritiesFrom({ fixSeverities: [] }), [], 'none at all is a choice too');
	assert.equal(titleOf({ body: '**Bug · low**\n\nThe cache never expires. It reads seconds.' }), 'The cache never expires.');
	assert.equal(titleOf({ title: '  Short  ', body: 'x' }), 'Short');
});

test('a reply owns the findings it was handed until it answers them or ends, and Fix on a declined one reopens it', async () => {
	await session('f9');
	const [high, low] = await recordFindings('f9', 'pre-push', [HIGH, LOW], { claim: ['critical', 'high', 'medium'] });
	assert.ok(high.claimedAt, 'its own fix severities are the reply’s to fix');
	assert.equal(low.claimedAt, null, 'a low one is left to the user');
	await answerFinding('f9', `bug-${high.number}`, 'fixed', 'Done.');
	assert.equal((await findingsView('f9'))[0].claimedAt, null, 'an answer ends the claim');

	await setFindingStatus('f9', low.number, 'invalid', 'agent', 'Not a bug.');
	await claimFindings('f9', [low.number]);
	const reopened = (await findingsView('f9')).find((finding) => finding.number === low.number)!;
	assert.equal(reopened.status, 'open', 'Fix anyway reopens what Anton declined');
	assert.equal(reopened.resolvedBy, null);
	assert.ok(reopened.claimedAt);
	assert.equal(await releaseFindingClaims('f9'), true, 'a reply that ends leaves it to the user again');
	assert.equal(await releaseFindingClaims('f9'), false);
	assert.equal((await findingsView('f9')).every((finding) => finding.claimedAt === null), true);

	const [pr] = await recordFindings('f9', 'pr', [{ ...HIGH, title: 'Other' }], { prUrl: 'https://example.test/pull/1' });
	const { updateFindingRecord } = await import('../src/db/review-findings.ts');
	await updateFindingRecord(pr.id, { commentId: 'line-5' });
	await claimCommentFindings('f9', ['line-5', 'line-6']);
	assert.ok((await findingsView('f9')).find((finding) => finding.number === pr.number)?.claimedAt, 'a follow-up that sends its comment hands it to the reply');
});

test("the reviewer subagent hands the agent only the findings Fix on its own picks; the rest reach it as the user's, with no fix", () => {
	const recorded = [
		{ number: 1, title: 'Races readers', severity: 'high' as const },
		{ number: 2, title: 'Stale cache', severity: 'medium' as const },
		{ number: 3, title: 'Stray space', severity: 'low' as const },
	];
	const some = reviewerHandoff(recorded, ['critical', 'high', 'medium']);
	assert.match(some, /^Recorded Races readers as bug-1; Stale cache as bug-2; Stray space as bug-3\./);
	assert.match(some, /bug-3 \(low\) is the user's, not the agent's: the user's settings have the agent fix only critical, high and medium findings\./);
	assert.match(some, /under "Left for the user", with no fix and no how-to/);
	assert.match(some, /End your answer with this line, exactly: Fix only bug-1 and bug-2\. bug-3 stays with the user: do not change code for it or answer it\.$/);

	const none = reviewerHandoff(recorded, []);
	assert.match(none, /bug-1 \(high\), bug-2 \(medium\), bug-3 \(low\) are the user's, not the agent's: the user fixes every finding themselves\./);
	assert.match(none, /exactly: Fix none of these: bug-1, bug-2 and bug-3 stay with the user\. Do not change code for them or answer them\.$/);

	const all = reviewerHandoff(recorded, ['critical', 'high', 'medium', 'low']);
	assert.equal(all, 'Recorded Races readers as bug-1; Stale cache as bug-2; Stray space as bug-3. Name each by its id in your answer.');
});

test('flags are kept for a person: never claimed, never sent in a fix round, and named apart from bugs', async () => {
	await session('f10');
	const FLAG = { title: 'Retry count may be off', path: 'src/retry.ts', line: 8, kind: 'check', severity: 'low', body: 'Could not confirm whether 0 means none.' } as const;
	const recorded = await recordFindings('f10', 'pre-push', [FLAG, HIGH], { claim: ['critical', 'high', 'medium', 'low'] });
	assert.deepEqual(
		recorded.map((finding) => [finding.kind, Boolean(finding.claimedAt)]),
		[
			['bug', true],
			['check', false],
		],
	);
	const told = reviewerHandoff(recorded, ['critical', 'high', 'medium', 'low']);
	assert.match(told, /bug-2 \(check this\) is the user's, not the agent's: flags are for a person to weigh\./);
	assert.match(told, /exactly: Fix only bug-1\. bug-2 stays with the user/);
	const body = commentBody(FLAG);
	assert.match(body, /^\*\*Check this\*\*\n\nCould not confirm/);
	assert.equal(severityOfComment(body), null);
	assert.deepEqual(heldBack([{ id: 'line-9', author: 'anton', body, at: '', path: 'src/retry.ts', line: 8, replyTo: null }], ['critical', 'high', 'medium', 'low']), ['line-9']);
});

test('a reproduction travels with the finding: kept, written into its comment, and named in the handoff as what a fix must turn green', async () => {
	await session('f11');
	const repro = 'npx vitest run tests/cache.test.ts -t ttl\n× expected 60000, got 60';
	const [kept] = await recordFindings('f11', 'pre-push', [{ ...HIGH, evidence: 'reproduced', repro }]);
	assert.deepEqual([kept!.evidence, kept!.repro], ['reproduced', repro]);
	assert.match(commentBody({ ...HIGH, evidence: 'reproduced', repro }), /\*\*Reproduction\*\* \(reproduced\):\n\n```\nnpx vitest run/);
	assert.match(commentBody({ ...HIGH, evidence: 'traced' }), /_Evidence: traced\._$/);
	assert.match(reviewerHandoff([kept!], ['high']), /Give each reproduction in full: A finding with a reproduction is fixed only when it passes/);
	const [again] = await recordFindings('f11', 'pre-push', [HIGH]);
	assert.equal(again!.repro, repro, 'a re-review that leaves it out keeps the reproduction');
});

test('a reason given with Invalid is kept as the user\'s note', async () => {
	await session('f12');
	const [kept] = await recordFindings('f12', 'pr', [HIGH], { prUrl: 'https://github.com/acme/bugs/pull/1' });
	const settled = await setFindingStatus('f12', kept!.number, 'invalid', 'user', 'The TTL is in seconds on purpose');
	assert.deepEqual([settled.status, settled.resolvedBy, settled.note], ['invalid', 'user', 'The TTL is in seconds on purpose']);
});
