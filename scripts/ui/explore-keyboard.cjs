const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');
const { viewerPdfPath } = require('./artifact-fixture.ts');

const url = process.argv[2];
assert(url, 'Pass the running UI fixture URL');

async function check(browser, width) {
	const page = await browser.newPage({ viewport: { width, height: 850 }, reducedMotion: 'reduce' });
	page.setDefaultTimeout(5000);
	try {
		await page.goto(url);
		const tab = (name) => page.getByRole('tab', { name, exact: true });
		const button = (name) => page.getByRole('button', { name, exact: true });
		const press = (key) => page.keyboard.press(key);
		const viewer = page.locator('.sg-viewer-sheet');
		const close = viewer.getByRole('button', { name: 'Close', exact: true });
		const card = page.getByRole('button', { name: new RegExp(viewerPdfPath.split('/').pop()) });
		const focused = (element) => element.evaluate((node) => node === document.activeElement);
		const focusRing = async (name) => tab(name).evaluate((node) => {
			const style = getComputedStyle(node);
			const sample = document.createElement('span');
			sample.style.boxShadow = 'var(--focus-inset)';
			node.append(sample);
			const ring = getComputedStyle(sample).boxShadow;
			sample.remove();
			return node.matches(':focus-visible') && (style.outlineStyle !== 'none' || (ring !== 'none' && style.boxShadow.includes(ring)));
		});
		await tab('Explore').click();
		await press('ArrowLeft');
		await page.getByRole('tab', { name: 'Home', selected: true }).waitFor();
		const homeRing = await focusRing('Home');
		await press('ArrowRight');
		await page.getByRole('tab', { name: 'Explore', selected: true }).waitFor();
		const exploreRing = await focusRing('Explore');

		await card.focus();
		await press('Enter');
		await close.waitFor();
		await page.waitForFunction(() => document.querySelector('.sg-viewer-sheet iframe'));
		const focusedClose = await focused(close);
		await press('Tab');
		const inside = () => viewer.evaluate((node) => node.contains(document.activeElement));
		const tabInside = await inside();
		assert.deepEqual({ homeRing, exploreRing, focusedClose, tabInside },
			{ homeRing: true, exploreRing: true, focusedClose: true, tabInside: true });
		await close.focus();
		if (width < 640) {
			const previous = viewer.getByRole('button', { name: 'Previous file' });
			await previous.focus();
			await press('Shift+Tab');
			assert.equal(await inside(), true, 'Shift+Tab stays in the phone sheet');
			await press('Tab');
			assert.equal(await focused(previous), true, 'Tab wraps to the first viewer control');
		} else {
			await page.locator('.home-composer [role=textbox]').fill('Keep this draft');
			await button('Code').click();
			const dialog = page.getByRole('dialog', { name: 'Use this prompt?' });
			await dialog.waitFor();
			await press('ArrowRight');
			const sameFile = await viewer.getAttribute('aria-label');
			await press('Escape');
			await dialog.waitFor({ state: 'detached' });
			assert.equal(await viewer.count(), 1, 'Escape cancels only the draft dialog');
			assert.equal(sameFile, `Viewing ${viewerPdfPath.split('/').pop()}`, 'Arrows in a dialog do not change the file');
			await button('Code').and(page.locator(':focus')).waitFor();
			await button('Code').click();
			await dialog.waitFor();
			await page.setViewportSize({ width: 390, height: 850 });
			await dialog.locator(':focus').waitFor();
			await press('Escape');
			await dialog.waitFor({ state: 'detached' });
			await close.and(page.locator(':focus')).waitFor();
			await press('Tab');
			assert.equal(await inside(), true, 'After dismissing the resized dialog, Tab stays in the sheet');
			await page.setViewportSize({ width, height: 850 });
			await button('Code').click();
			await dialog.waitFor();
			await page.setViewportSize({ width: 390, height: 850 });
			await dialog.locator(':focus').waitFor();
			await page.setViewportSize({ width, height: 850 });
			await press('Escape');
			await dialog.waitFor({ state: 'detached' });
			await button('Code').and(page.locator(':focus')).waitFor();
			await page.locator('.home-composer [role=textbox]').focus();
			await page.setViewportSize({ width: 390, height: 850 });
			await close.and(page.locator(':focus')).waitFor();
			await press('Tab');
			assert.equal(await inside(), true, 'Shrinking to one pane moves focus out of the covered composer');
			await close.focus();
		}
		await press('Escape');
		await viewer.waitFor({ state: 'detached' });
		await card.and(page.locator(':focus')).waitFor();
		console.log(`Explore keyboard checks passed at ${width}px`);
	} finally {
		await page.close();
	}
}

(async () => {
	const browser = await chromium.launch({ executablePath: process.env.PERF_CHROMIUM });
	try {
		for (const width of [1250, 390]) {
			try { await check(browser, width); }
			catch (error) { console.error(width, error); process.exitCode = 1; }
		}
	} finally {
		await browser.close();
	}
})();
