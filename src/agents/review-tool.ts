import { defineTool } from '@flue/runtime';
import * as v from 'valibot';
import { EVIDENCE, FINDING_KINDS, SEVERITIES } from '../core/findings.ts';
import { postReview } from '../services/git/code-review.ts';

/** One problem a review confirmed; the pull request reviewer and the reviewer subagent report the same shape. */
export const findingInput = (line: string) =>
	v.object({
		title: v.pipe(v.string(), v.minLength(1), v.maxLength(120), v.description('The problem in a few words, like an issue title, such as "Stale cache after restart"')),
		path: v.pipe(v.string(), v.minLength(1), v.description('File path relative to the repository root')),
		line: v.pipe(v.number(), v.integer(), v.minValue(1), v.description(line)),
		kind: v.pipe(
			v.picklist(FINDING_KINDS),
			v.description(
				'security for a problem an attacker can use; bug for any other problem you confirmed; check for something you could not confirm that a person should look at; fyi for something worth knowing that needs no change. check and fyi are flags: they never start a fix.',
			),
		),
		severity: v.pipe(v.picklist(SEVERITIES), v.description('How bad it is if it ships; low for a flag')),
		body: v.pipe(v.string(), v.minLength(1), v.description('The problem, why it matters, and how to fix it')),
		exploit: v.optional(v.pipe(v.string(), v.description('For a security finding: who can trigger it, through what input, and what they gain'))),
		evidence: v.optional(
			v.pipe(
				v.picklist(EVIDENCE),
				v.description('For a bug or security finding: traced when you followed the code path that shows it; reproduced when you ran something that shows it (give it in repro)'),
			),
		),
		repro: v.optional(
			v.pipe(
				v.string(),
				v.maxLength(4000),
				v.description('How to see it fail: the command you ran and what it printed, or a short failing test to add. The fix must turn it green, so make it fail now and pass once fixed.'),
			),
		),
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
