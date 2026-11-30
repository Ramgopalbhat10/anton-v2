import { defineTool } from '@flue/runtime';
import * as v from 'valibot';
import { FINDING_KINDS, SEVERITIES } from '../core/findings.ts';
import { postReview } from '../services/git/code-review.ts';

/** One problem a review confirmed; the pull request reviewer and the reviewer subagent report the same shape. */
export const findingInput = (line: string) =>
	v.object({
		title: v.pipe(v.string(), v.minLength(1), v.maxLength(120), v.description('The problem in a few words, like an issue title, such as "Stale cache after restart"')),
		path: v.pipe(v.string(), v.minLength(1), v.description('File path relative to the repository root')),
		line: v.pipe(v.number(), v.integer(), v.minValue(1), v.description(line)),
		kind: v.pipe(v.picklist(FINDING_KINDS), v.description('security for a problem an attacker can use; bug for anything else')),
		severity: v.pipe(v.picklist(SEVERITIES), v.description('How bad it is if it ships')),
		body: v.pipe(v.string(), v.minLength(1), v.description('The problem, why it matters, and how to fix it')),
		exploit: v.optional(v.pipe(v.string(), v.description('For a security finding: who can trigger it, through what input, and what they gain'))),
	});

export const postReviewTool = (id: string) =>
	defineTool({
		name: 'post_review',
		description: 'Post your review on the pull request: a short summary and one comment per problem, most severe first. Call it once, at the end.',
		input: v.object({
			summary: v.pipe(v.string(), v.description('One to three sentences: what the change does and whether it is ready')),
			findings: v.pipe(v.array(findingInput('Line in the new version of the file, on a line the change added or modified')), v.maxLength(20)),
		}),
		run: async ({ data }) => ({ output: await postReview(id, data) }),
	});
