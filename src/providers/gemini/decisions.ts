import type { Answer, DecisionModel, Question } from '../../core/ports.ts';

export type GeminiDecisionOptions = { apiUrl: string; apiKey: () => string | null; model: string };

/** A decision is meant to be quick; one that hangs must not hold up the work waiting on it. */
const TIMEOUT_MS = 15_000;
/** Gemini Decision models price input at $0.10 per million tokens and write no output tokens. */
const INPUT_COST_PER_TOKEN = 0.1 / 1_000_000;

type WireQuestion = { type: 'noul'; instructions: string } | { type: 'choice'; instructions: string; criteria: Record<string, string> };
type WireAnswer = { type?: string; noul?: number; choice?: string; probabilities?: Record<string, number> };
type WireResponse = { answers?: Record<string, WireAnswer>; usage?: { total_input_tokens?: number; input_tokens?: number } };

function wireQuestion(question: Question): WireQuestion {
	return question.type === 'yes-no' ? { type: 'noul', instructions: question.instructions } : { type: 'choice', instructions: question.instructions, criteria: question.options };
}

function answerOf(id: string, question: Question, answer: WireAnswer | undefined): Answer {
	if (question.type === 'yes-no' && typeof answer?.noul === 'number') return { yes: answer.noul };
	if (question.type === 'choice' && typeof answer?.choice === 'string') return { choice: answer.choice, probabilities: answer.probabilities ?? {} };
	throw new Error(`The decision model gave no answer for ${id}`);
}

export function geminiDecisions({ apiUrl, apiKey, model }: GeminiDecisionOptions): DecisionModel {
	const bare = model.replace(/^google\//, '');
	return {
		name: `google/${bare}`,
		async decide(state, questions, signal) {
			const key = apiKey();
			if (!key) throw new Error('The decision model needs a Gemini API key. Add one under Settings › Subscriptions.');
			const timeout = AbortSignal.timeout(TIMEOUT_MS);
			const response = await fetch(`${apiUrl.replace(/\/$/, '')}/decisions`, {
				method: 'POST',
				signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
				headers: { 'x-goog-api-key': key, 'Content-Type': 'application/json' },
				body: JSON.stringify({
					model: bare,
					input: [{ type: 'text', text: JSON.stringify(state) }],
					questions: Object.fromEntries(Object.entries(questions).map(([id, question]) => [id, wireQuestion(question)])),
				}),
			});
			if (!response.ok) throw new Error(`Gemini /decisions: ${response.status} ${(await response.text()).slice(0, 300)}`);
			const body = (await response.json()) as WireResponse;
			const inputTokens = body.usage?.total_input_tokens ?? body.usage?.input_tokens ?? 0;
			return {
				answers: Object.fromEntries(Object.entries(questions).map(([id, question]) => [id, answerOf(id, question, body.answers?.[id])])),
				inputTokens,
				cost: inputTokens * INPUT_COST_PER_TOKEN,
			};
		},
	};
}
