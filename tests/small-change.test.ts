import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, beforeEach, test } from 'node:test';
import type { DecisionModel, Question } from '../src/core/ports.ts';

const dir = mkdtempSync(path.join(os.tmpdir(), 'anton-small-change-'));
process.env.ANTON_DATA_DIR = dir;
after(() => rmSync(dir, { recursive: true, force: true }));

const { setProviders } = await import('../src/providers/index.ts');
const { changedLines, classifyChange, coversRequest, LARGE_CHANGE_LINES, SMALL_CHANGE_LINES, skipReason } = await import('../src/services/replies/small-change.ts');

let yes = 0;
let probabilities: Record<string, number> = {};
let asked: Array<{ state: Record<string, unknown>; questions: Record<string, Question> }> = [];
const decisions: DecisionModel = {
	name: 'test',
	decide: async (state, questions) => {
		asked.push({ state, questions });
		const answer = (key: string) => (questions[key].type === 'choice' ? { choice: Object.entries(probabilities).sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'risky', probabilities } : { yes });
		return { answers: Object.fromEntries(Object.keys(questions).map((key) => [key, answer(key)])), inputTokens: 10, cost: 0 };
	},
};
const providers = (withDecisions: boolean) =>
	setProviders({ sandbox: {} as never, store: {} as never, git: {} as never, models: { name: 'openrouter', list: async () => [] }, ...(withDecisions ? { decisions } : {}) } as never);

const hunk = (lines: number) =>
	`diff --git a/src/web/thread.tsx b/src/web/thread.tsx\n--- a/src/web/thread.tsx\n+++ b/src/web/thread.tsx\n@@ -1,${lines} +1,${lines} @@\n context\n` +
	Array.from({ length: lines }, (_, i) => `-<div className="pb-${i}">\n+<div className="pb-${i + 1}">`).join('\n');

beforeEach(() => {
	asked = [];
	providers(true);
});

test('changed lines count what the hunks add and remove, not the file headers', () => {
	assert.equal(changedLines(hunk(1)), 2);
	assert.equal(changedLines(`${hunk(1)}\n${hunk(2)}`), 6);
	assert.equal(changedLines('diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n---- a removed SQL comment\n'), 1, 'a removed line that starts with dashes still counts');
});

test('one choice sorts a change into Trivial, Contained or Risky, leaning to Risky when unsure', async () => {
	probabilities = { trivial: 0.95, contained: 0.04, risky: 0.01 };
	assert.deepEqual(await classifyChange('t', hunk(1), 'Tighten the padding.'), { class: 'trivial', by: 'model', risky: 0.01 });
	const question = asked[0].questions.change;
	assert.equal(question.type, 'choice');
	assert.deepEqual(Object.keys(question.type === 'choice' ? question.options : {}), ['trivial', 'contained', 'risky']);
	assert.deepEqual(Object.keys(asked[0].state), ['diff', 'request']);

	probabilities = { trivial: 0.7, contained: 0.25, risky: 0.05 };
	assert.equal((await classifyChange('t', hunk(1))).class, 'contained', 'not sure enough of Trivial');
	probabilities = { trivial: 0.1, contained: 0.78, risky: 0.12 };
	assert.equal((await classifyChange('t', hunk(1))).class, 'risky', 'a tenth on Risky is enough to review it');
	probabilities = { contained: 0.95, risky: 0.05 };
	assert.equal((await classifyChange('t', hunk(SMALL_CHANGE_LINES)))?.class, 'contained', 'a model answer holds past the small size');
});

test('documentation and large changes are settled without the model, and size decides without one', async () => {
	assert.deepEqual(await classifyChange('t', 'diff --git a/docs/x.md b/docs/x.md\n@@ -1 +1 @@\n-a\n+b\n'), { class: 'trivial', by: 'docs', risky: 0 });
	assert.equal((await classifyChange('t', hunk(LARGE_CHANGE_LINES))).class, 'risky');
	assert.equal(asked.length, 0);
	providers(false);
	assert.deepEqual(await classifyChange('t', hunk(SMALL_CHANGE_LINES / 2)), { class: 'contained', by: 'size', risky: null });
	assert.equal((await classifyChange('t', hunk(SMALL_CHANGE_LINES))).class, 'risky');
	assert.match(skipReason({ class: 'contained', by: 'size', risky: null }), /decision model was unavailable/);
	assert.equal(skipReason({ class: 'trivial', by: 'model', risky: 0 }), 'styling, copy or docs only');
});

test('a small diff covers the request only when the decision model is sure it does', async () => {
	yes = 0.97;
	assert.equal(await coversRequest('t', 'Make it pb-1.', hunk(1)), true);
	assert.deepEqual(Object.keys(asked[0].state), ['request', 'diff']);
	yes = 0.8;
	assert.equal(await coversRequest('t', 'Make it pb-1.', hunk(1)), false);
	yes = 1;
	assert.equal(await coversRequest('t', 'Make it pb-1.', hunk(SMALL_CHANGE_LINES)), false);
	providers(false);
	assert.equal(await coversRequest('t', 'Make it pb-1.', hunk(1)), false);
});

test('aborted signals skip decision calls and forward abort signals through decide()', async () => {
	const received: Array<AbortSignal | undefined> = [];
	providers(false);
	const customDecisions: DecisionModel = {
		name: 'test',
		decide: async (_state, questions, signal) => {
			received.push(signal);
			return { answers: Object.fromEntries(Object.keys(questions).map((key) => [key, questions[key].type === 'choice' ? { choice: 'trivial', probabilities: { trivial: 1 } } : { yes: 0.99 }])), inputTokens: 1, cost: 0 };
		},
	};
	setProviders({
		sandbox: {} as never,
		store: {} as never,
		git: {} as never,
		models: { name: 'openrouter', list: async () => [] },
		decisions: customDecisions,
	} as never);

	const alreadyAborted = AbortSignal.abort();
	assert.equal((await classifyChange('t', hunk(1), undefined, alreadyAborted)).by, 'size', 'no model is asked once aborted');
	assert.equal(await coversRequest('t', 'Make it pb-1.', hunk(1), alreadyAborted), false);
	assert.equal(received.length, 0);

	const controller = new AbortController();
	assert.equal((await classifyChange('t', hunk(1), undefined, controller.signal)).class, 'trivial');
	assert.equal(received[0], controller.signal);
});
