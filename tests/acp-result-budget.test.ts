import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fitResult } from '../src/providers/acp/result-budget.ts';

const out = (text: string) => ({ content: [{ type: 'text' as const, text }], isError: false });
const textOf = (output: { content: { type: string; text?: string }[] }) => output.content.map((part) => part.text ?? '').join('');
const file = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => `${from + i}→${'x'.repeat(60)}`).join('\n');
const size = (text: string) => Buffer.byteLength(text, 'utf8');

test('a result within the budget is returned as it is', () => {
	const small = out(file(1, 50));
	assert.equal(fitResult(small, 9_500, { path: 'a.ts' }, 'read'), small);
});

test('one large file is cut at a line and says where to read on', () => {
	const fitted = textOf(fitResult(out(`${file(1, 600)}\n(lines 1-600 of 900; read on with offset 601)`), 9_500, { path: 'src/a.ts' }, 'read'));
	assert.ok(size(fitted) <= 9_500, `fits: ${size(fitted)}`);
	const last = Number(/(\d+)→x+\n\(Cut/.exec(fitted)![1]);
	assert.ok(last > 100 && last < 600);
	assert.match(fitted, new RegExp(`\\(Cut here to keep this result under about 9 KB, past which it would go to a file you must read back\\. Read next: src/a\\.ts from offset ${last + 1}\\.\\)$`));
});

test('a read of several files keeps whole files first, then names the rest', () => {
	const sections = [`==> a.ts <==\n${file(1, 40)}`, `==> b.ts <==\n${file(1, 40)}`, `==> c.ts <==\n${file(1, 200)}`, `==> d.ts <==\n${file(1, 20)}`];
	const fitted = textOf(fitResult(out(sections.join('\n')), 9_500, { path: 'a.ts', more: [{ path: 'b.ts' }, { path: 'c.ts' }, { path: 'd.ts' }] }, 'read'));
	assert.ok(size(fitted) <= 9_500);
	assert.ok(fitted.startsWith(`${sections[0]}\n${sections[1]}\n==> c.ts <==\n1→`), 'a and b whole, then the start of c');
	assert.doesNotMatch(fitted, /==> d\.ts <==/);
	assert.match(fitted, /Read next: c\.ts from offset \d+, d\.ts\.\)$/);
});

test('another tool is cut at a line and asked for less', () => {
	const fitted = textOf(fitResult(out(Array.from({ length: 400 }, (_, i) => `src/f${i}.ts:1: match ${'y'.repeat(40)}`).join('\n')), 9_500, { pattern: 'match' }, 'grep'));
	assert.ok(size(fitted) <= 9_500);
	assert.match(fitted, /\n\(Cut at 9 of 2\d KB to keep this result under about 9 KB[^)]*Ask for less to see the rest/);
});

test('a result that is not one text is left alone', () => {
	const image = { content: [{ type: 'image' as const, data: 'x'.repeat(50_000), mimeType: 'image/png' }], isError: false };
	assert.equal(fitResult(image, 9_500), image);
});
