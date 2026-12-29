import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RepeatReads } from '../src/providers/acp/repeat-reads.ts';

const out = (text: string) => ({ content: [{ type: 'text' as const, text }], isError: false });
const textOf = (output: { content: { type: string; text?: string }[] }) => output.content.map((part) => part.text ?? '').join('');
const file = (from: number, to: number, change: Record<number, string> = {}) =>
	Array.from({ length: to - from + 1 }, (_, i) => `${from + i}→${change[from + i] ?? `line ${from + i}`}`).join('\n');

test('lines the agent already read, unchanged, come back as a note; asked again at once, in full', () => {
	const reads = new RepeatReads();
	assert.equal(textOf(reads.answer({ path: 'src/a.ts' }, out(`${file(1, 400)}\n(lines 1-400 of 900; read on with offset 401)`))), `${file(1, 400)}\n(lines 1-400 of 900; read on with offset 401)`);
	const again = textOf(reads.answer({ path: 'src/a.ts', offset: 120, limit: 31 }, out(file(120, 150))));
	assert.equal(again, '(lines 120-150 unchanged since you read them, so still in your context. If you no longer have them, make the same read again and they come in full.)');
	assert.equal(textOf(reads.answer({ path: 'src/a.ts', offset: 120, limit: 31 }, out(file(120, 150)))), file(120, 150), 'the same read straight after the note');
	assert.match(textOf(reads.answer({ path: 'src/a.ts', offset: 120, limit: 31 }, out(file(120, 150)))), /unchanged since you read them/, 'and noted again after that');
});

test('a changed line, lines never read, another file or repository, and errors come in full', () => {
	const reads = new RepeatReads();
	reads.answer({ path: 'src/a.ts' }, out(file(1, 50)));
	assert.equal(textOf(reads.answer({ path: 'src/a.ts' }, out(file(1, 50, { 7: 'edited' })))), file(1, 50, { 7: 'edited' }));
	assert.match(textOf(reads.answer({ path: 'src/a.ts' }, out(file(1, 50, { 7: 'edited' })))), /unchanged/, 'the edited lines are what it holds now');
	assert.equal(textOf(reads.answer({ path: 'src/a.ts', offset: 40, limit: 20 }, out(file(40, 59)))), file(40, 59));
	assert.equal(textOf(reads.answer({ path: 'src/b.ts' }, out(file(1, 50)))), file(1, 50));
	assert.equal(textOf(reads.answer({ path: 'src/a.ts', repo: 'acme/other' }, out(file(1, 50)))), file(1, 50));
	const failed = { content: [{ type: 'text' as const, text: file(1, 5) }], isError: true };
	assert.equal(reads.answer({ path: 'src/a.ts' }, failed), failed);
});

test('in a read of several files, only the ones it holds are noted', () => {
	const reads = new RepeatReads();
	reads.answer({ path: 'src/a.ts' }, out(file(1, 10)));
	const both = ['==> src/a.ts <==', file(1, 10), '', '==> src/b.ts <==', file(1, 3)].join('\n');
	assert.equal(
		textOf(reads.answer({ path: 'src/a.ts', more: [{ path: 'src/b.ts' }] }, out(both))),
		['==> src/a.ts <==', '(lines 1-10 unchanged since you read them, so still in your context. If you no longer have them, make the same read again and they come in full.)', '==> src/b.ts <==', file(1, 3)].join('\n'),
	);
});
