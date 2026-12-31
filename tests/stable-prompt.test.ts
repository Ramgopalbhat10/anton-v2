import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dateLine, dateText, nextDate } from '../src/flue/stable-prompt.ts';

const day = (iso: string) => new Date(`${iso}T12:00:00`);

test('the date goes into the conversation at the first message, again when the day changes, and every tenth message', () => {
	const first = nextDate(null, day('2026-12-31'));
	assert.equal(first.body, `Today is ${dateText(day('2026-12-31'))}.`);
	let shown = first.shown;
	for (let message = 2; message <= 10; message++) {
		const next = nextDate(shown, day('2026-12-31'));
		assert.equal(next.body, null, `message ${message} says nothing new`);
		shown = next.shown;
	}
	assert.match(nextDate(shown, day('2026-12-31')).body ?? '', /^Today is /, 'resent so a compaction never loses it');
	const tomorrow = nextDate(first.shown, day('2027-01-01'));
	assert.equal(tomorrow.body, `Today is ${dateText(day('2027-01-01'))}.`);
	assert.deepEqual(tomorrow.shown, { date: dateText(day('2027-01-01')), since: 1 });
});

test("a subagent's instructions end with the date Flue used to add", () => {
	assert.equal(dateLine(day('2026-12-31')), ' Date: Thu, Dec 31, 2026.');
});
