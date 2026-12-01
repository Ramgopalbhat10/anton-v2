import assert from 'node:assert/strict';
import test from 'node:test';
import { specialistMessage, specialistsFor } from '../src/core/review-specialists.ts';
import { readOpinions } from '../src/services/git/second-opinion.ts';

test('a review makes only the specialist passes whose files the change touches', () => {
	assert.deepEqual(specialistsFor(['src/db/migrations/0042_add_index.sql', 'README.md']).map((pass) => pass.id), ['migrations']);
	assert.deepEqual(specialistsFor(['src/routes/auth.ts', 'src/web/login-form.tsx']).map((pass) => pass.id), ['security', 'accessibility']);
	assert.equal(specialistMessage(['docs/guide.md', 'src/lib/math.ts']), null);
	assert.match(specialistMessage(['src/workers/sync-queue.ts'])!, /^After your own review[\s\S]*- Concurrency: It touches background work/);
});

test("a second opinion keeps one verdict for each finding it was asked about", () => {
	const opinions = readOpinions('Sure:\n{"opinions":[{"ref":"bug-2","verdict":"disagree","note":"Line 40 converts it."},{"ref":"bug-2","verdict":"agree"},{"ref":"bug-9","verdict":"agree"},{"ref":"bug-3","verdict":"maybe"}]}', ['bug-2', 'bug-3'], 'm');
	assert.deepEqual([...opinions], [
		['bug-2', { verdict: 'disagree', note: 'Line 40 converts it.', model: 'm' }],
		['bug-3', { verdict: 'unsure', note: '', model: 'm' }],
	]);
	assert.throws(() => readOpinions('no', ['bug-2'], 'm'), /did not answer with JSON/);
});
