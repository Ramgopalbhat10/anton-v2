import assert from 'node:assert/strict';
import { test } from 'node:test';
import { forgetPages, pageForAgent } from '../src/services/browser/page-memory.ts';

const page = (items: string[]) => ['- banner:', '  - link "Home"', '- main:', ...items.map((item) => `  - listitem: ${item}`), '- contentinfo:', '  - text: Footer'].join('\n');
const list = Array.from({ length: 30 }, (_, index) => `Story ${index + 1}`);

test('a page comes back whole the first time, and as unchanged after', () => {
	forgetPages('t:panel');
	const first = page(list);
	assert.equal(pageForAgent('t:panel', 'https://news.ycombinator.com/', first), first);
	assert.match(pageForAgent('t:panel', 'https://news.ycombinator.com/#top', first), /^\(This page is unchanged since the last step/);
	assert.equal(pageForAgent('t:panel', 'https://news.ycombinator.com/', first, true), first, 'full asks for all of it');
});

test('a changed page comes back as its changes, with context, and back on an earlier page diffs against that view', () => {
	forgetPages('t:panel');
	pageForAgent('t:panel', 'https://news.ycombinator.com/', page(list));
	pageForAgent('t:panel', 'https://news.ycombinator.com/item?id=1', '- main:\n  - text: Comments');
	const changed = [...list];
	changed[4] = 'Story 5 (updated)';
	const answer = pageForAgent('t:panel', 'https://news.ycombinator.com/', page(changed));
	assert.match(answer, /^\(Changes since 2 steps ago/);
	assert.match(answer, /^- {3}- listitem: Story 5$/m);
	assert.match(answer, /^\+ {3}- listitem: Story 5 \(updated\)$/m);
	assert.match(answer, /^ {4}- listitem: Story 4$/m, 'a line of context before');
	assert.ok(!answer.includes('Story 20'), 'far from the change is left out');
	assert.ok(answer.length < page(changed).length / 2);
});

test('a page that mostly changed comes back whole, and browsers are remembered apart', () => {
	forgetPages('t:panel');
	forgetPages('t:sandbox');
	pageForAgent('t:panel', 'http://x.test/', page(list));
	const other = page(list.map((item) => `${item}!`));
	assert.equal(pageForAgent('t:panel', 'http://x.test/', other), other);
	assert.equal(pageForAgent('t:sandbox', 'http://x.test/', other), other, 'the sandbox browser has not seen it');
});

test('prefix/suffix trimmed diff handles pure insertions, pure deletions, uneven middle edits, and 1400-line pages', () => {
	forgetPages('t:trim');
	const rows = Array.from({ length: 1400 }, (_, i) => `  - text: Row ${i}`);
	pageForAgent('t:trim', 'http://trim.test/', rows.join('\n'));

	// Pure insertion (midN === 0)
	const withInsert = [...rows.slice(0, 700), '  - text: Inserted A', '  - text: Inserted B', ...rows.slice(700)];
	const insertDiff = pageForAgent('t:trim', 'http://trim.test/', withInsert.join('\n'));
	assert.match(insertDiff, /^\+ {3}- text: Inserted A$/m);
	assert.match(insertDiff, /^\+ {3}- text: Inserted B$/m);
	assert.ok(!insertDiff.includes('Row 100'));

	// Pure deletion (midM === 0)
	const deleteDiff = pageForAgent('t:trim', 'http://trim.test/', rows.join('\n'));
	assert.match(deleteDiff, /^- {3}- text: Inserted A$/m);
	assert.match(deleteDiff, /^- {3}- text: Inserted B$/m);
	assert.ok(!deleteDiff.includes('Row 1300'));

	// Replacement + extra appended line inside middle
	const withEdit = [...rows];
	withEdit.splice(700, 1, '  - text: Replaced 700', '  - text: Extra 700b');
	const editDiff = pageForAgent('t:trim', 'http://trim.test/', withEdit.join('\n'));
	assert.match(editDiff, /^- {3}- text: Row 700$/m);
	assert.match(editDiff, /^\+ {3}- text: Replaced 700$/m);
	assert.match(editDiff, /^\+ {3}- text: Extra 700b$/m);
	assert.match(editDiff, /^ {4}- text: Row 699$/m);
});
