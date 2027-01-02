import { defineTool, useTool } from '@flue/runtime';
import * as v from 'valibot';
import { advisesWriter } from '../../../core/auto-models.ts';
import type { AgentModel } from '../../../core/types.ts';
import { logProblem } from '../../../core/log.ts';
import { getProviders } from '../../../providers/index.ts';
import { forkSource, transcriptOf } from '../../../services/context/conversation-fork.ts';
import { escalate, escalationNote } from '../../../services/models/auto.ts';
import { textEffort } from '../../../services/models/general.ts';
import { parseRouted } from '../../../core/model-route.ts';
import { modelFor } from '../../../services/tasks/sessions.ts';
import { countReplySpend } from '../../../services/models/response-usage.ts';
import { recordUsage } from '../../../services/models/usage.ts';
import { noteConsult, consultsThisReply } from '../../../services/replies/consults.ts';
import { recordSideCall } from '../../../services/context/response-trace.ts';

const ADVISOR_PROMPT = (question: string) =>
	'You advise a coding agent (the writer) that is working on a task in a repository. Below is its conversation so far: the request, what it read and ran, and what it did. ' +
	'You have no tools and cannot open files: judge only from what is here. Where you need something the writer has not read, tell it exactly what to read or run (file, symbol, command) instead of guessing. ' +
	'Answer the writer\'s question in under 300 words, starting with one of these words:\n' +
	'PLAN: the steps to take, naming files and functions.\n' +
	'CORRECTION: what is wrong in its approach or change, and the fix.\n' +
	'STOP: it is done, or going in circles; say what to finish with.\n' +
	'HAND OVER: the task is beyond the writer and the stronger model should take it over; say why in a sentence.\n\n' +
	'<conversation>\n__TRANSCRIPT__\n</conversation>\n\n' +
	`The writer asks:\n<question>\n${question}\n</question>`;

const HAND_OVER = /^\s*\**\s*HAND OVER\b/i;
/** Room for the answer and a reasoning model's thinking. */
const MAX_TOKENS = 6_000;
const TIMEOUT_MS = 180_000;

export function consultDescription(name: string, limit: number): string {
	return (
		`Ask ${name}, a stronger model, for advice. It reads this conversation as it stands, so do not repeat what is in it; it has no tools and opens no files. ` +
		'Use it before your first edit on a change that spans several files, when the same check fails twice, or when you are unsure between approaches. ' +
		`Ask one specific question. At most ${limit} a reply.`
	);
}

export function useConsult(id: string, advisor: AgentModel, name: string, limit: number) {
	useTool(
		defineTool({
			name: 'consult',
			description: consultDescription(name, limit),
			input: v.object({ question: v.pipe(v.string(), v.minLength(1), v.maxLength(4_000), v.description('What you want advice on: the decision, what you tried and what you saw')) }),
			run: async ({ data, signal }) => {
				// Left unmounted on the advisor's own model; this catches a writer change between the render and the call.
				if (!advisesWriter(advisor, modelFor(id).model)) return { output: 'You now run on the advisor\'s own model, so decide yourself.' };
				if (consultsThisReply(id) >= limit) return { output: `You have asked ${limit} times this reply; decide from what you have.` };
				const text = getProviders().text;
				const source = forkSource(id);
				if (!text?.runs(advisor.model) || !source) return { output: 'The advisor cannot be reached now; carry on yourself.' };
				const prompt = ADVISOR_PROMPT(data.question).replace('__TRANSCRIPT__', () => transcriptOf(source.messages));
				const started = Date.now();
				try {
					const answer = await text.write({ model: advisor.model, prompt, maxTokens: MAX_TOKENS, reasoning: textEffort(advisor.reasoning), timeoutMs: TIMEOUT_MS }, signal);
					// The runtime sees only the consult tool: the advisor's own call goes on the reply's trace beside it.
					recordSideCall(id, {
						purpose: 'advisor',
						model: parseRouted(advisor.model).model,
						startedAt: started,
						durationMs: Date.now() - started,
						usage: { input: answer.inputTokens, output: answer.outputTokens, cost: answer.cost },
						asked: data.question,
						answer: answer.text,
					});
					void recordUsage(id, { inputTokens: answer.inputTokens, outputTokens: answer.outputTokens, cost: answer.cost }, advisor.model);
					countReplySpend(id, answer.cost);
					const handOver = HAND_OVER.test(answer.text);
					noteConsult(id, { model: advisor.model, inputTokens: answer.inputTokens, outputTokens: answer.outputTokens, cost: answer.cost, ms: Date.now() - started, handOver });
					if (!handOver) return { output: answer.text };
					const reason = 'the advisor judged the task beyond the everyday writer';
					const moved = await escalate(id, reason, 'advisor').catch((error: unknown) => {
						logProblem('warn', 'Auto could not escalate', error, id);
						return null;
					});
					return { output: moved ? `${answer.text}\n\n${escalationNote(moved.to, reason)}` : answer.text };
				} catch (error) {
					if (signal?.aborted) throw error;
					logProblem('warn', 'The advisor did not answer', error, id);
					recordSideCall(id, {
						purpose: 'advisor',
						model: parseRouted(advisor.model).model,
						startedAt: started,
						durationMs: Date.now() - started,
						usage: null,
						asked: data.question,
						answer: '',
						error: error instanceof Error ? error.message : 'The advisor did not answer',
					});
					noteConsult(id, { model: advisor.model, inputTokens: 0, outputTokens: 0, cost: 0, ms: Date.now() - started, handOver: false, failed: true });
					return { output: 'The advisor did not answer; carry on yourself.' };
				}
			},
		}),
	);
}
