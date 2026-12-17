import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fauxAssistantMessage, fauxProvider, fauxText } from '@earendil-works/pi-ai';
import { eitherText, eitherVision, gatewayText, registerProvider } from '../src/flue/background-models.ts';
import { isAgentProgram, runsInBackground } from '../src/core/background-gateways.ts';
import type { TextModel } from '../src/core/ports.ts';

test('background calls reach a plan or gateway model through the providers the agents use', async () => {
	const faux = fauxProvider({ provider: 'opencode-go', models: [{ id: 'kimi-k3', name: 'Kimi K3' }] });
	registerProvider(faux.provider);
	faux.setResponses([fauxAssistantMessage([fauxText('Nothing is missing.')])]);
	assert.ok(gatewayText.runs('opencode-go/kimi-k3'));
	assert.ok(!gatewayText.runs('opencode-go/unknown'), 'a model the plan does not list');
	assert.ok(!gatewayText.runs('devin/swe-2'), 'Devin opens a container for each call');
	const answer = await gatewayText.write({ model: 'opencode-go/kimi-k3', prompt: 'Check the change.', maxTokens: 200 });
	assert.equal(answer.text, 'Nothing is missing.');
});

test('OpenRouter models keep their own port, and need its key', async () => {
	const calls: string[] = [];
	const openRouter: TextModel = { runs: (model) => model.startsWith('openrouter/'), write: async ({ model }) => (calls.push(model), { text: 'ok', inputTokens: 1, outputTokens: 1, cost: 0 }) };
	const text = eitherText(openRouter);
	assert.ok(text.runs('openrouter/acme/model'));
	await text.write({ model: 'openrouter/acme/model', prompt: 'hi', maxTokens: 5 });
	assert.deepEqual(calls, ['openrouter/acme/model']);
	assert.ok(!eitherText(null).runs('openrouter/acme/model'), 'no key, no OpenRouter');
	assert.ok(!eitherVision(null).runs('claude-code/claude-opus-5'), "an agent program cannot be handed a screenshot");
});

test('which gateways a background task may name', () => {
	assert.ok(runsInBackground('openai/gpt-5.5'));
	assert.ok(runsInBackground('claude-code/claude-sonnet-5.5'));
	assert.ok(runsInBackground('google/gemini-4-neon'));
	assert.ok(!runsInBackground('antigravity/gemini-3'));
	assert.ok(isAgentProgram('cursor/composer-2'));
	assert.ok(!isAgentProgram('vercel/openai/gpt-5.5'));
});

test('reply check, briefs and second opinion stay off until a model is set for them', async () => {
	const { backgroundModel } = await import('../src/services/models/general.ts');
	assert.equal(backgroundModel('replyCheck'), null);
	assert.equal(backgroundModel('reviewBrief'), null);
	assert.equal(backgroundModel('secondOpinion'), null);
	assert.ok(backgroundModel('webDigest'), 'web results keep their default');
});
