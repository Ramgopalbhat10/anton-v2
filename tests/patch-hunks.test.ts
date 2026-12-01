import assert from 'node:assert/strict';
import test from 'node:test';
import { isGeneratedPath, isTestPath, splitPatch } from '../src/core/patch-hunks.ts';
import { labelledDiff, readAnswer } from '../src/services/git/review-brief.ts';

const PATCH = [
	'diff --git a/old.ts b/new.ts',
	'similarity index 90%',
	'rename from old.ts',
	'rename to new.ts',
	'--- a/old.ts',
	'+++ b/new.ts',
	'@@ -1,2 +1,2 @@',
	' keep',
	'-a',
	'+b',
	'@@ -10 +10 @@',
	'-c',
	'+d',
	'diff --git a/logo.png b/logo.png',
	'Binary files a/logo.png and b/logo.png differ',
	'',
].join('\n');

test('a patch splits into files by their new path, each with its header and hunks', () => {
	const files = splitPatch(PATCH);
	assert.deepEqual(
		files.map((file) => [file.path, file.hunks.length]),
		[
			['new.ts', 2],
			['logo.png', 0],
		],
	);
	assert.match(files[0]!.header, /^diff --git a\/old\.ts b\/new\.ts\n[\s\S]*\+\+\+ b\/new\.ts\n$/);
	assert.equal(files[0]!.hunks[1], '@@ -10 +10 @@\n-c\n+d\n');
	assert.equal(files[0]!.header + files[0]!.hunks.join('') + files[1]!.header, PATCH);
});

test('lock files and build output count as generated; tests by folder or name', () => {
	assert.deepEqual(['pnpm-lock.yaml', 'web/dist/app.js', 'api.generated.ts', 'src/app.ts'].map(isGeneratedPath), [true, true, true, false]);
	assert.deepEqual(['tests/a.ts', 'src/a.test.tsx', 'pkg/a_test.go', 'src/testing.ts'].map(isTestPath), [true, true, true, false]);
});

test('the brief reads labels it was given, once each, and gathers the rest last', () => {
	const { labels, text } = labelledDiff(PATCH);
	assert.deepEqual(labels, [
		{ label: 'H1', id: 'new.ts#0' },
		{ label: 'H2', id: 'new.ts#1' },
	]);
	assert.match(text, /Binary files/);
	const brief = readAnswer('```json\n{"summary":"S","risk":"severe","chapters":[{"title":"Second","hunks":["[H2]","H7"]},{"title":"","hunks":["H1"]}],"claims":[{"claim":"C","verdict":"maybe"}]}\n```', labels, []);
	assert.equal(brief.risk, 'medium');
	assert.deepEqual(brief.claims, [{ claim: 'C', verdict: 'unclear', note: '' }]);
	assert.deepEqual(brief.chapters, [
		{ title: 'Second', summary: '', hunks: ['new.ts#1'] },
		{ title: 'Everything else', summary: '', hunks: ['new.ts#0'] },
	]);
	assert.throws(() => readAnswer('No JSON here', labels, []), /did not answer with JSON/);
});
