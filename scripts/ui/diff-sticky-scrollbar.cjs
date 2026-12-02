const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');

// Run against ui:fixture: node scripts/ui/diff-sticky-scrollbar.cjs <url>. Checks the sideways scrollbar DiffList pins to
// the bottom of the view: it sticks while a long file runs past the view, and in split view with columns of unequal
// width it stays where it is put instead of being pushed to the end by the narrower column.
async function check() {
	const url = process.argv[2];
	assert(url, 'Pass the running UI fixture URL');
	const executablePath = process.env.PERF_CHROMIUM || undefined;
	const browser = await chromium.launch({
		channel: 'chromium',
		...(executablePath ? { executablePath } : {}),
		ignoreDefaultArgs: ['--hide-scrollbars'],
	});
	try {
		const page = await browser.newPage({ viewport: { width: 2200, height: 900 } });
		const errors = [];
		page.on('pageerror', (error) => errors.push(`[pageerror] ${error.message}`));
		await page.addInitScript(() => localStorage.setItem('anton.diff.prefs', JSON.stringify({ diffStyle: 'split' })));

		const context = Array.from({ length: 200 }, (_, i) => ` const line${i + 1} = ${i + 1};`);
		const patch = [
			'diff --git a/src/wide.ts b/src/wide.ts',
			'index 1111111..2222222 100644',
			'--- a/src/wide.ts',
			'+++ b/src/wide.ts',
			'@@ -1,201 +1,201 @@',
			`-const wide = '${'x'.repeat(600)}';`,
			`+const wide = '${'y'.repeat(300)}';`,
			...context,
			'',
		].join('\n');
		await page.route('**/api/reviews/pull/diff?*', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ patch }) }));

		await page.goto(new URL('/reviews', url).href);
		await page.locator('section[aria-label] button', { hasText: 'Expose invoices over the API' }).first().click();
		await page.getByRole('tab', { name: /^Changes/ }).click();
		await page.getByRole('list', { name: 'Changed files' }).waitFor({ state: 'visible', timeout: 15000 });
		const bar = page.locator('[data-overflowing="true"]').first();
		await bar.waitFor({ state: 'attached', timeout: 15000 });

		const geometry = await bar.evaluate((element) => {
			let scroller = element.parentElement;
			while (scroller && !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
			const columns = [...element.parentElement.querySelector('diffs-container').shadowRoot.querySelectorAll('[data-code]')];
			return {
				bar: element.getBoundingClientRect().bottom,
				view: scroller.getBoundingClientRect().bottom,
				file: element.parentElement.getBoundingClientRect().bottom,
				ranges: columns.map((column) => column.scrollWidth - column.clientWidth),
				barRange: element.scrollWidth - element.clientWidth,
			};
		});
		assert.ok(geometry.file > geometry.view + 20, `Expected the file to run past the view: ${JSON.stringify(geometry)}`);
		assert.ok(Math.abs(geometry.bar - geometry.view) <= 1, `Expected the bar on the bottom of the view: ${JSON.stringify(geometry)}`);
		assert.equal(geometry.ranges.length, 2, 'Expected split view');
		assert.ok(Math.abs(geometry.ranges[0] - geometry.ranges[1]) > 200, `Expected columns of unequal width: ${geometry.ranges}`);

		const target = Math.round(geometry.barRange / 4);
		await bar.evaluate((element, left) => (element.scrollLeft = left), target);
		await page.waitForTimeout(400);
		const after = await bar.evaluate((element) => ({
			bar: element.scrollLeft,
			columns: [...element.parentElement.querySelector('diffs-container').shadowRoot.querySelectorAll('[data-code]')].map((column) => column.scrollLeft),
		}));
		assert.ok(Math.abs(after.bar - target) <= 2, `Expected the bar to stay at ${target}, got ${JSON.stringify(after)}`);
		assert.ok(after.columns.every((left) => left > 0), `Expected the columns to follow the bar: ${JSON.stringify(after)}`);
		assert.deepEqual(errors, [], `Browser errors detected: ${errors.join('; ')}`);
		console.log(`Sticky diff scrollbar passed (bar at ${after.bar} of ${geometry.barRange}, columns ${after.columns.join('/')}).`);
	} finally {
		await browser.close();
	}
}

check().catch((error) => {
	console.error(error);
	process.exitCode = 1;
});
