import { defineTool, useTool } from '@flue/runtime';
import * as v from 'valibot';
import { PLAN_WRITE_REFUSAL } from '../../../flue/task-sandbox.ts';
import { queuePullRequest } from '../../../services/replies/push-gate.ts';
import { isPlanning, noteWorkspace } from '../../../services/tasks/agent-runner.ts';
import { mergeBaseBranch } from '../../../services/git/base-merge.ts';
import { readCiLog } from '../../../services/git/ci-log.ts';
import { answerReviewComment, readReviewThreads } from '../../../services/git/review-answers.ts';
import { VERDICTS } from '../../../core/review-follow-up.ts';
import { mountTool } from './deferred.ts';

export function useOpenPullRequest(id: string) {
	useTool(
		defineTool({
			name: 'open_pull_request',
			description:
				'Commit changes on this branch and queue the PR; Anton pushes and opens/updates it once when your reply and checks finish (call once it works, or again only to change title/body).',
			input: v.object({
				title: v.pipe(v.string(), v.minLength(1), v.description('Imperative PR title')),
				body: v.pipe(v.string(), v.description('Markdown summary of changes and why')),
			}),
			async run({ data }) {
				if (isPlanning(id)) throw new Error(PLAN_WRITE_REFUSAL);
				return { output: await queuePullRequest(id, data) };
			},
		}),
	);
}

export function useMergeBaseBranch(id: string) {
	mountTool(
		defineTool({
			name: 'merge_base_branch',
			description: 'Merge the latest base branch from GitHub into this task branch; commit your changes first, then resolve any conflicts, commit, and call open_pull_request.',
			input: v.object({}),
			async run() {
				if (isPlanning(id)) throw new Error(PLAN_WRITE_REFUSAL);
				// It changes the files, so the task's reads come from its sandbox from now on.
				noteWorkspace(id);
				return { output: await mergeBaseBranch(id) };
			},
		}),
	);
}

export function useAnswerReviewComment(id: string) {
	mountTool(
		defineTool({
			name: 'answer_review_comment',
			description:
				'Answer a PR review thread (bracketed id e.g. line-123) or reviewer finding (bug-3): fixed (what changed), declined (why it does not hold/out of scope), or question (ask user with ask at end). Fixed/declined threads resolve and reach the next review.',
			input: v.object({
				comment: v.pipe(v.string(), v.description('Comment id (line-123) or finding id (bug-3)')),
				verdict: v.pipe(v.picklist(VERDICTS), v.description('fixed, declined or question')),
				note: v.pipe(v.string(), v.minLength(1), v.description('1–2 sentence reply for reviewer and user')),
			}),
			async run({ data }) {
				return { output: await answerReviewComment(id, data) };
			},
		}),
	);
}

export function useReadReviewComments(id: string) {
	mountTool(
		defineTool({
			name: 'read_review_comments',
			description: "Read PR review threads with replies and resolved/outdated state, plus Anton's review findings that are not line comments (bug-N), open by default, using answer_review_comment ids.",
			input: v.object({
				all: v.optional(v.pipe(v.boolean(), v.description('Include resolved threads'))),
			}),
			async run({ data }) {
				return { output: await readReviewThreads(id, data) };
			},
		}),
	);
}

export function useReadCiLog(id: string) {
	mountTool(
		defineTool({
			name: 'read_ci_log',
			description: "Read a failed CI job's log: its failing part (failed tests, type and lint errors) by default, or the lines matching pattern. Without url, the pull request's first failed check.",
			input: v.object({
				url: v.optional(v.pipe(v.string(), v.description('The check URL a Checks failed message gave'))),
				pattern: v.optional(v.pipe(v.string(), v.description('Regular expression, case-insensitive: return the matching lines with context'))),
				context: v.optional(v.pipe(v.number(), v.description('Lines around each match, default 3, at most 10'))),
			}),
			async run({ data }) {
				return { output: await readCiLog(id, data) };
			},
		}),
	);
}
