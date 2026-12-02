const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');

// Run against ui:fixture: node scripts/ui/diff-sticky-scrollbar.cjs <url>. Checks the sideways scrollbar DiffList pins to
// the bottom of the view: it sticks while a long file runs past the view; in split view with columns of unequal width,
// whichever is wider, it stays where it is put; and it is a named, keyboard-scrollable region.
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
		// Either column can be the wider one, and each target must hold, including one past the narrower column's end.
		for (const [removed, added] of [[600, 300], [300, 600]]) {
			for (const share of [0.25, 0.9]) await checkCase(browser, url, removed, added, share);
		}
		await checkKeyboard(browser, url);
		for (const [removed, added] of [[600, 300], [300, 600]]) {
			for (const share of [null, 0.9]) await checkHandoff(browser, url, removed, added, share);
		}
	} finally {
		await browser.close();
	}
}

function widePatch(removed, added) {
	const context = Array.from({ length: 200 }, (_, i) => ` const line${i + 1} = ${i + 1};`);
	return [
		'diff --git a/src/wide.ts b/src/wide.ts',
		'index 1111111..2222222 100644',
		'--- a/src/wide.ts',
		'+++ b/src/wide.ts',
		'@@ -1,201 +1,201 @@',
		`-const wide = '${'x'.repeat(removed)}';`,
		`+const wide = '${'y'.repeat(added)}';`,
		...context,
		'',
	].join('\n');
}

async function openDiff(browser, url, patch) {
	const page = await browser.newPage({ viewport: { width: 2200, height: 900 } });
	const errors = [];
	page.on('pageerror', (error) => errors.push(`[pageerror] ${error.message}`));
	await page.addInitScript(() => localStorage.setItem('anton.diff.prefs', JSON.stringify({ diffStyle: 'split' })));
	await page.route('**/api/reviews/pull/diff?*', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ patch }) }));
	await page.goto(new URL('/reviews', url).href);
	await page.locator('section[aria-label] button', { hasText: 'Expose invoices over the API' }).first().click();
	await page.getByRole('tab', { name: /^Changes/ }).click();
	await page.getByRole('list', { name: 'Changed files' }).waitFor({ state: 'visible', timeout: 15000 });
	const bar = page.locator('[data-overflowing="true"]').first();
	await bar.waitFor({ state: 'attached', timeout: 15000 });
	return { page, bar, errors };
}

async function checkCase(browser, url, removed, added, share) {
	const label = `removed ${removed}, added ${added}, target ${share * 100}%`;
	const { page, bar, errors } = await openDiff(browser, url, widePatch(removed, added));
	try {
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
		assert.ok(geometry.file > geometry.view + 20, `${label}: expected the file to run past the view: ${JSON.stringify(geometry)}`);
		assert.ok(Math.abs(geometry.bar - geometry.view) <= 1, `${label}: expected the bar on the bottom of the view: ${JSON.stringify(geometry)}`);
		assert.equal(geometry.ranges.length, 2, `${label}: expected split view`);
		assert.ok(Math.abs(geometry.ranges[0] - geometry.ranges[1]) > 200, `${label}: expected columns of unequal width: ${geometry.ranges}`);

		const target = Math.round(geometry.barRange * share);
		await bar.evaluate((element, left) => (element.scrollLeft = left), target);
		await page.waitForTimeout(400);
		const after = await bar.evaluate((element) => ({
			bar: element.scrollLeft,
			columns: [...element.parentElement.querySelector('diffs-container').shadowRoot.querySelectorAll('[data-code]')].map((column) => column.scrollLeft),
		}));
		const widest = Math.max(...geometry.ranges);
		const expected = geometry.ranges.map((range) => Math.min(range, (target * widest) / geometry.barRange));
		assert.ok(Math.abs(after.bar - target) <= 2, `${label}: expected the bar to stay at ${target}, got ${JSON.stringify(after)}`);
		assert.ok(
			after.columns.every((left, at) => Math.abs(left - expected[at]) <= 2),
			`${label}: expected the columns at ${expected.map(Math.round)}, got ${JSON.stringify(after)}`,
		);
		assert.deepEqual(errors, [], `Browser errors detected: ${errors.join('; ')}`);
		console.log(`${label}: bar at ${after.bar} of ${geometry.barRange}, columns ${after.columns.map(Math.round).join('/')}.`);
	} finally {
		await page.close();
	}
}

// The bar is a tab stop wherever it shows (Chromium makes scrollers focusable), so it must say what it is and scroll by keys.
async function checkKeyboard(browser, url) {
	const { page, errors } = await openDiff(browser, url, widePatch(600, 300));
	try {
		const region = page.getByRole('region', { name: 'Scroll src/wide.ts sideways' });
		await region.focus();
		await page.keyboard.press('ArrowRight');
		await page.keyboard.press('ArrowRight');
		await page.waitForTimeout(400);
		const left = await region.evaluate((element) => ({ bar: element.scrollLeft, columns: [...element.parentElement.querySelector('diffs-container').shadowRoot.querySelectorAll('[data-code]')].map((column) => column.scrollLeft) }));
		assert.ok(left.bar > 0 && left.columns.every((value) => value > 0), `Expected ArrowRight on the bar to scroll the code: ${JSON.stringify(left)}`);
		const shadow = await region.evaluate((element) => getComputedStyle(element).boxShadow);
		assert.notEqual(shadow, 'none', 'Expected a focus ring on the focused bar');
		assert.deepEqual(errors, [], `Browser errors detected: ${errors.join('; ')}`);
		console.log(`Keyboard: the named bar scrolls to ${left.bar}, columns ${left.columns.map(Math.round).join('/')}.`);
	} finally {
		await page.close();
	}
}

// Pierre follows whichever column scrolled last for 300 ms and ignores the other: the bar, used straight after the
// narrower column was scrolled, must still move both, and must not let that column's clamped offset pull the wider back.
async function checkHandoff(browser, url, removed, added, share) {
	const label = `handoff, removed ${removed}, added ${added}, ${share === null ? 'ArrowRight' : `target ${share * 100}%`}`;
	const { page, bar, errors } = await openDiff(browser, url, widePatch(removed, added));
	try {
		const box = await bar.evaluate((element, at) => {
			const narrow = element.parentElement.querySelector('diffs-container').shadowRoot.querySelectorAll('[data-code]')[at];
			const rect = narrow.getBoundingClientRect();
			return { x: rect.left + rect.width / 2, y: rect.top + 40 };
		}, removed < added ? 0 : 1);
		await page.mouse.move(box.x, box.y);
		await page.mouse.wheel(300, 0);
		await page.waitForTimeout(50);
		let target = null;
		if (share === null) {
			await bar.focus();
			await page.keyboard.press('ArrowRight');
		} else {
			target = await bar.evaluate((element, share) => (element.scrollLeft = Math.round((element.scrollWidth - element.clientWidth) * share)), share);
		}
		await page.waitForTimeout(600);
		const after = await bar.evaluate((element) => {
			const columns = [...element.parentElement.querySelector('diffs-container').shadowRoot.querySelectorAll('[data-code]')];
			return {
				bar: element.scrollLeft,
				barRange: element.scrollWidth - element.clientWidth,
				columns: columns.map((column) => column.scrollLeft),
				ranges: columns.map((column) => column.scrollWidth - column.clientWidth),
			};
		});
		const widest = Math.max(...after.ranges);
		const aimed = (after.bar * widest) / after.barRange;
		const expected = after.ranges.map((range) => Math.min(range, aimed));
		if (target !== null) assert.ok(Math.abs(after.bar - target) <= 2, `${label}: expected the bar to stay at ${target}, got ${JSON.stringify(after)}`);
		assert.ok(Math.max(...after.columns) > 300, `${label}: expected the bar to move the code on: ${JSON.stringify(after)}`);
		assert.ok(
			after.columns.every((left, at) => Math.abs(left - expected[at]) <= 2),
			`${label}: expected the columns at ${expected.map(Math.round)}, got ${JSON.stringify(after)}`,
		);
		assert.deepEqual(errors, [], `Browser errors detected: ${errors.join('; ')}`);
		console.log(`${label}: bar at ${Math.round(after.bar)} of ${after.barRange}, columns ${after.columns.map(Math.round).join('/')}.`);
	} finally {
		await page.close();
	}
}

check().catch((error) => {
	console.error(error);
	process.exitCode = 1;
});
