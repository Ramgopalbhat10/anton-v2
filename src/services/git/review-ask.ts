import { InvalidInputError } from '../../core/errors.ts';
import { getProviders } from '../../providers/index.ts';
import { backgroundReasoning, textEffort } from '../models/general.ts';
import { recordUsage } from '../models/usage.ts';
import { briefModel, labelledDiff, REVIEWS_USAGE } from './review-brief.ts';
import { pullRequestUrl } from './review-tasks.ts';

/*
 * Questions about one pull request, answered from its description and diff by the Pull request briefs model. The
 * conversation lives in the page; each question sends what came before it, so nothing is kept here.
 */

export type AskTurn = { role: 'you' | 'anton'; text: string };
export type AskInput = { question: string; quote?: string; history: AskTurn[] };
export type AskAnswer = { answer: string; model: string; cost: number };

const MAX_TOKENS = 2_000;
const ASK_MS = 120_000;
const MAX_HISTORY = 12;

export const askPrompt = (input: { title: string; body: string | null; diff: string; history: AskTurn[]; question: string; quote?: string }) =>
	[
		'You answer questions about one pull request for the person reviewing it. You have its title, description and diff, nothing else: no repository, no tools.',
		'',
		'<title>',
		input.title,
		'</title>',
		'',
		'<description>',
		input.body?.trim() ? input.body.trim().slice(0, 8_000) : '(none)',
		'</description>',
		'',
		'<diff>',
		input.diff,
		'</diff>',
		...(input.history.length
			? ['', '<conversation>', ...input.history.map((turn) => `${turn.role === 'you' ? 'Reviewer' : 'You'}: ${turn.text}`), '</conversation>']
			: []),
		...(input.quote ? ['', 'The reviewer points at this part of the change:', '<quote>', input.quote, '</quote>'] : []),
		'',
		'<question>',
		input.question,
		'</question>',
		'',
		'Answer in a few short paragraphs or a list, in Markdown. Name files and lines as path:line. When the diff cannot show the answer (code outside it, how it runs), say so and say what to look at instead. Never invent code that is not in the diff.',
	].join('\n');

export async function askAboutPullRequest(link: string, input: AskInput): Promise<AskAnswer> {
	const url = pullRequestUrl(link);
	const question = input.question.trim();
	if (!question) throw new InvalidInputError('Ask a question first.');
	const model = briefModel();
	if (!model) throw new InvalidInputError('Questions about a pull request need an OpenRouter model: choose one in Settings › General › Background models, under Pull request briefs.');
	const { git, text } = getProviders();
	const [pull, patch] = await Promise.all([git.pullRequestDetail(url), git.pullRequestDiff(url)]);
	const { text: diff } = labelledDiff(patch);
	const answer = await text!.write({
		model,
		prompt: askPrompt({ title: pull.title, body: pull.body, diff, history: input.history.slice(-MAX_HISTORY), question, quote: input.quote?.trim() || undefined }),
		maxTokens: MAX_TOKENS,
		reasoning: textEffort(backgroundReasoning('reviewBrief')) ?? 'off',
		timeoutMs: ASK_MS,
	});
	void recordUsage(REVIEWS_USAGE, { inputTokens: answer.inputTokens, outputTokens: answer.outputTokens, cost: answer.cost }, model);
	const reply = answer.text.trim();
	if (!reply) throw new Error('The model wrote no answer. Try again.');
	return { answer: reply, model, cost: answer.cost };
}
