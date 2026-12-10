const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');

// Run against ui:fixture, not a live account: node scripts/ui/diff-virtualized-keyboard.cjs <url>.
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
		const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
		const errors = [];
		page.on('console', (msg) => {
			if (msg.type() === 'error') errors.push(`[console.error] ${msg.text()}`);
		});
		page.on('pageerror', (error) => errors.push(`[pageerror] ${error.message}`));

		const diffLines = Array.from({ length: 2000 }, (_, i) =>
			i === 0 || i === 1999 ? `+export const line${i + 1} = ${i + 1};` : ` export const line${i + 1} = ${i + 1};`,
		);
		const largePatch = [
			'diff --git a/src/large.ts b/src/large.ts',
			'index 1111111..2222222 100644',
			'--- a/src/large.ts',
			'+++ b/src/large.ts',
			'@@ -1,1998 +1,2000 @@',
			...diffLines,
			'',
		].join('\n');

		await page.route('**/api/sessions/perf-task/changes*', async (route) => {
			await route.fulfill({
				status: 200,
				contentType: 'application/json',
				body: JSON.stringify({
					source: 'live',
					at: null,
					branch: 'anton/perf',
					baseBranch: 'main',
					patch: largePatch,
					log: [{ sha: 'abcdef1234567', subject: 'Large synthetic change', at: '2026-10-01T00:00:00Z' }],
				}),
			});
		});

		await page.goto(new URL('/agents/perf-task?turns=0&panel=Changes', url).href);
		await page.waitForFunction(() => Boolean(window.__chat));
		await page.getByRole('list', { name: 'Changed files' }).waitFor({ state: 'visible', timeout: 15000 });

		const region = page.getByRole('region', { name: /Diff for src\/large\.ts/ });
		await region.waitFor({ state: 'visible', timeout: 15000 });
		await page.waitForFunction(() => {
			const el = document.querySelector('diffs-container');
			return Boolean(el && el.shadowRoot && el.shadowRoot.querySelectorAll('[data-line]').length > 0);
		});

		const initialState = await page.evaluate(() => {
			const shadow = document.querySelector('diffs-container').shadowRoot;
			return {
				mountedCount: shadow.querySelectorAll('[data-line]').length,
				has2000: Boolean(shadow.querySelector('[data-line="2000"]')),
			};
		});
		assert.equal(initialState.has2000, false, 'Expected line 2000 not to be mounted initially by virtualizer');
		assert.ok(initialState.mountedCount < 1000, `Expected virtualizer to mount a subset, saw ${initialState.mountedCount}`);

		await region.focus();
		await page.keyboard.press('End');
		await page.waitForFunction(() => {
			const shadow = document.querySelector('diffs-container')?.shadowRoot;
			return Boolean(shadow?.querySelector('[data-line="2000"]') && shadow?.querySelector('[data-line][data-selected-line]'));
		}, null, { timeout: 10000 });

		await page.keyboard.press('Enter');
		const textarea = page.getByRole('textbox', { name: 'Comment' });
		await textarea.waitFor({ state: 'visible', timeout: 10000 });
		assert.equal(await textarea.evaluate((el) => document.activeElement === el), true, 'Expected Comment textarea to receive focus');
		const box = await textarea.boundingBox();
		assert.ok(box && box.height > 0 && box.y >= 0 && box.y + box.height <= 900, `Expected visible composer box, got ${JSON.stringify(box)}`);
		assert.deepEqual(errors, [], `Browser errors detected: ${errors.join('; ')}`);
		console.log(`Virtualized diff keyboard End+Enter passed (initial mounted=${initialState.mountedCount}, composer y=${Math.round(box.y)}).`);
		await page.close();
		for (const [diffStyle, overflow, colorScheme] of [['split', 'scroll', 'dark'], ['unified', 'wrap', 'light'], ['split', 'wrap', 'light']]) {
			await checkContextFocus(browser, url, diffStyle, overflow, colorScheme);
		}
	} finally {
		await browser.close();
	}
}

async function checkContextFocus(browser, url, diffStyle, overflow, colorScheme) {
	const path = 'src/collapsed-context.ts';
	const oldLines = Array.from({ length: 1000 }, (_, i) => `export const line${i + 1} = 0;`);
	const newLines = oldLines.slice();
	const hunks = [100, 500, 900].flatMap((i) => {
		newLines[i] = `export const line${i + 1} = 1;`;
		return [`@@ -${i - 3},9 +${i - 3},9 @@`, ...oldLines.slice(i - 4, i).map((line) => ` ${line}`), `-${oldLines[i]}`, `+${newLines[i]}`, ...oldLines.slice(i + 1, i + 5).map((line) => ` ${line}`)];
	});
	const patch = [`diff --git a/${path} b/${path}`, 'index 1111111..2222222 100644', `--- a/${path}`, `+++ b/${path}`, ...hunks, ''].join('\n');
	const page = await browser.newPage({ viewport: { width: 1840, height: 490 }, colorScheme, reducedMotion: 'reduce' });
	try {
		await page.addInitScript((prefs) => {
			localStorage.setItem('anton.workspace-width', '1200');
			localStorage.setItem('anton.diff.prefs', JSON.stringify(prefs));
		}, { diffStyle, overflow });
		await page.route('**/api/sessions/perf-task/changes*', (route) => route.fulfill({ json: { source: 'live', branch: 'anton/perf', baseBranch: 'main', patch, log: [] } }));
		await page.route('**/api/sessions/perf-task/diff-files?*', (route) => route.fulfill({ json: { oldText: [...oldLines, ''].join('\n'), newText: [...newLines, ''].join('\n') } }));
		await page.goto(new URL('/agents/perf-task?turns=0&panel=Changes', url).href);
		const region = page.getByRole('region', { name: new RegExp(`Diff for ${path}`) });
		await region.locator(`pre[data-diff-type="${diffStyle === 'split' ? 'split' : 'single'}"][data-overflow="${overflow}"]`).waitFor();
		const middle = region.locator('[data-expand-index="1"] [data-anton-context]');
		const step = middle.getByRole('button', { name: 'Show 5 lines from the top of this gap' });
		await step.waitFor();
		await assertFlushContext(region);
		await step.focus();
		await page.keyboard.press('Enter');
		await middle.getByRole('button', { name: 'Show all 386 unchanged lines' }).waitFor();
		const stepped = await focusedPosition(page, region);
		assert.equal(stepped.action, 'Show 5 lines from the top of this gap');
		assertInView(stepped, `${diffStyle}: the middle gap's restored button`);

		const all = region.getByRole('button', { name: 'Show all 96 unchanged lines' });
		await all.focus();
		await page.keyboard.press('Enter');
		await all.waitFor({ state: 'detached' });
		await page.waitForFunction(() => Boolean(document.querySelector('diffs-container')?.shadowRoot?.querySelector('[data-line="96"][data-line-type="context-expanded"]')));
		const position = await focusedPosition(page, region);
		assert.equal(position.line, '96', `${diffStyle}: focus goes to the revealed line next to the hunk: ${JSON.stringify(position)}`);
		assertInView(position, `${diffStyle}: the leading gap's revealed line`);
		console.log(`${diffStyle}/${overflow}: keyboard focus stays visible after middle and leading context expansion.`);
	} finally {
		await page.close();
	}
}

async function assertFlushContext(region) {
	const geometry = await region.locator('diffs-container').evaluate((host) => {
		const root = host.shadowRoot;
		const header = host.closest('[role="listitem"]').firstElementChild;
		const probe = document.createElement('div');
		probe.style.backgroundColor = 'var(--bg-raised)';
		host.after(probe);
		const raised = getComputedStyle(probe).backgroundColor;
		probe.remove();
		const bars = [...root.querySelectorAll('[data-separator-first] [data-anton-context], [data-expand-index="1"] [data-anton-context]')];
		return bars.map((bar) => {
			const separator = bar.parentElement;
			const before = separator.hasAttribute('data-separator-first') ? header : separator.previousElementSibling;
			const after = separator.nextElementSibling;
			const rect = bar.getBoundingClientRect();
			return { color: getComputedStyle(bar).backgroundColor, raised, height: rect.height, gapAbove: rect.top - before.getBoundingClientRect().bottom, gapBelow: after.getBoundingClientRect().top - rect.bottom };
		});
	});
	assert.equal(geometry.length, 2, 'Expected leading and middle collapsed-context bars');
	for (const { color, raised, height, gapAbove, gapBelow } of geometry) {
		assert.equal(color, raised, 'Collapsed context uses Aura’s raised neutral surface');
		assert.equal(height, 32, 'The bar still fits the separator height reserved by the virtualizer');
		assert.ok(Math.abs(gapAbove) < 1 && Math.abs(gapBelow) < 1, `Expected flush edges, got ${gapAbove}px above and ${gapBelow}px below`);
	}
}

async function focusedPosition(page, region) {
	// Let Pierre apply its scroll anchor after replacing the separator.
	await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
	return region.locator('diffs-container').evaluate((host) => {
		const focused = host.shadowRoot.activeElement;
		let scroller = host.parentElement;
		while (scroller && !/auto|scroll/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
		const view = scroller.getBoundingClientRect();
		const rect = focused?.getBoundingClientRect();
		return { line: focused?.dataset.line, action: focused?.getAttribute('aria-label'), top: rect && rect.top - view.top, bottom: rect && rect.bottom - view.top, view: view.height };
	});
}

function assertInView(position, label) {
	assert.ok(position.top >= 32 && position.bottom <= position.view, `${label} should fit below the sticky header: ${JSON.stringify(position)}`);
}

check().catch((error) => {
	console.error(error);
	process.exitCode = 1;
});
