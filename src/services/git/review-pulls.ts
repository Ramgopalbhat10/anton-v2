import { InvalidInputError } from '../../core/errors.ts';
import type { PersonalReviewComment, PullRequestDetail, ReviewVerdict } from '../../core/ports.ts';
import type { DiffFileContents } from '../artifacts/files.ts';
import { getProviders } from '../../providers/index.ts';
import { diffFilesOf } from './pull-requests.ts';
import { pullRequestUrl } from './review-tasks.ts';
import { forgetPullRequest } from './reviews.ts';

/*
 * The Reviews page reads any pull request by its link: one GitHub's search listed, or one pasted in. Reading goes
 * straight to the host, so looking at a pull request never makes a task or starts a sandbox; Anton reviews it only when
 * asked (`reviewPullRequest`).
 */

export const pullRequestByUrl = (link: string): Promise<PullRequestDetail> => getProviders().git.pullRequestDetail(pullRequestUrl(link));

export const pullRequestDiffByUrl = (link: string): Promise<string> => getProviders().git.pullRequestDiff(pullRequestUrl(link));

export const pullRequestFilesByUrl = (link: string, input: { path: string; prevPath?: string }): Promise<DiffFileContents> => diffFilesOf(pullRequestUrl(link), input);

export type ReviewSubmission = { verdict: ReviewVerdict; body: string; sha?: string; comments: PersonalReviewComment[] };

/** The person's own review, posted as the account Anton uses. GitHub wants words with anything but an approval. */
export async function submitReview(link: string, { verdict, body, sha, comments }: ReviewSubmission): Promise<PullRequestDetail> {
	const url = pullRequestUrl(link);
	const { git } = getProviders();
	if (!git.submitReview) throw new InvalidInputError('This git host does not take reviews from Anton.');
	if (verdict !== 'approve' && !body.trim() && comments.length === 0) {
		throw new InvalidInputError(verdict === 'request-changes' ? 'Say what to change, in the summary or a line comment.' : 'Write a summary or add a line comment first.');
	}
	await git.submitReview(url, { verdict, body, commit: sha ?? null, comments }).catch((error: unknown) => {
		// The host says why in words (your own pull request, a line outside the diff, a head that moved).
		const text = error instanceof Error ? error.message : '';
		const reason = /"errors":\["([^"]+)"/.exec(text)?.[1] ?? /"message":"([^"]+)"/.exec(text)?.[1];
		if (!reason) throw error;
		throw new InvalidInputError(`GitHub did not take the review: ${reason}`);
	});
	forgetPullRequest(url);
	return git.pullRequestDetail(url);
}
