import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
	DEFAULT_BUNDLE_BUDGET,
	evaluateBundleBudget,
	extractEntryAssets,
	type BundleBudget,
} from '../scripts/check-bundle-budget.ts';

const TEST_BUDGET: BundleBudget = {
	...DEFAULT_BUNDLE_BUDGET,
	maxJsFiles: 6,
	maxJsGzipKb: 2,
	maxCssGzipKb: 1,
};

function makeHtml(jsRefs: string[], cssRefs: string[] = ['/assets/app-shared-111.css']): string {
	return [
		'<!doctype html><html><head>',
		...cssRefs.map((href) => `<link rel="stylesheet" href="${href}" />`),
		...jsRefs.map((src) => `<link rel="modulepreload" href="${src}" />`),
		jsRefs[0] ? `<script type="module" src="${jsRefs[0]}"></script>` : '',
		'</head><body></body></html>',
	].join('');
}

function pseudoRandomBytes(length: number): Buffer {
	const buf = Buffer.alloc(length);
	let state = 0x12345678;
	for (let i = 0; i < length; i++) {
		state ^= state << 13;
		state ^= state >>> 17;
		state ^= state << 5;
		buf[i] = state & 0xff;
	}
	return buf;
}

describe('bundle budget guardrail', () => {
	it('passes within budget and deduplicates repeated asset references', () => {
		const html = makeHtml([
			'/assets/app-shared-aaa.js',
			'/assets/vendor-react-bbb.js',
			'/assets/vendor-tanstack-ccc.js',
			'/assets/vendor-libs-ddd.js',
			'/assets/vendor-radix-eee.js',
			'/assets/rolldown-runtime-fff.js',
		]);
		const result = evaluateBundleBudget(html, (path) => Buffer.from(`/* ${path} */`), TEST_BUDGET);
		assert.equal(result.ok, true);
		assert.deepEqual(result.errors, []);
		assert.equal(result.jsFiles.length, 6);
		assert.equal(result.cssFiles.length, 1);
		assert.equal(extractEntryAssets(html).js.length, 6);
	});

	it('fails when Home entry JS file count exceeds maxJsFiles', () => {
		const html = makeHtml([
			'/assets/app-shared-1.js',
			'/assets/a-2.js',
			'/assets/b-3.js',
			'/assets/c-4.js',
			'/assets/d-5.js',
			'/assets/e-6.js',
			'/assets/extra-7.js',
		]);
		const result = evaluateBundleBudget(html, () => Buffer.from('x'), TEST_BUDGET);
		assert.equal(result.ok, false);
		assert.match(result.errors[0] ?? '', /file count \(7\) exceeds budget \(6\)/);
	});

	it('fails when Home entry JS gzip size exceeds maxJsGzipKb', () => {
		const html = makeHtml(['/assets/app-shared-1.js']);
		const payload = pseudoRandomBytes(4096);
		const result = evaluateBundleBudget(html, () => payload, TEST_BUDGET);
		assert.equal(result.ok, false);
		assert.ok(result.errors.some((error) => /JS gzip .* exceeds budget \(2 KB\)/.test(error)));
	});

	it('fails when Home entry CSS gzip size exceeds maxCssGzipKb', () => {
		const html = makeHtml(['/assets/app-shared-1.js'], ['/assets/app-shared-big.css']);
		const payload = pseudoRandomBytes(2048);
		const result = evaluateBundleBudget(
			html,
			(path) => (path.endsWith('.css') ? payload : Buffer.from('x')),
			TEST_BUDGET,
		);
		assert.equal(result.ok, false);
		assert.ok(result.errors.some((error) => /CSS gzip .* exceeds budget \(1 KB\)/.test(error)));
	});

	it('fails when forbidden lazy chunks leak into Home entry HTML', () => {
		const html = makeHtml([
			'/assets/app-shared-1.js',
			'/assets/markdown-abc.js',
			'/assets/FileDiff-def.js',
			'/assets/project-sidebar-body-ghi.js',
		]);
		const result = evaluateBundleBudget(html, () => Buffer.from('x'), TEST_BUDGET);
		assert.equal(result.ok, false);
		assert.equal(result.errors.length, 3);
		assert.ok(result.errors.some((error) => error.includes('markdown')));
		assert.ok(result.errors.some((error) => error.includes('FileDiff')));
		assert.ok(result.errors.some((error) => error.includes('project-sidebar-body')));
	});
});
