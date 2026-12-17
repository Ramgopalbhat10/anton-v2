const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');

async function check() {
	const url = process.argv[2];
	assert(url, 'Pass the running UI fixture URL');
	const browser = await chromium.launch({ executablePath: process.env.PERF_CHROMIUM });
	try {
		for (const width of [320, 360, 390]) {
			const page = await browser.newPage({ viewport: { width, height: 740 }, reducedMotion: 'reduce' });
			for (const [path, label, opens] of [
				['/projects/space-billing?view=channels', 'Show work', 'Hide work'],
				['/projects/space-billing', 'Show the coordinator', 'Hide the coordinator'],
			]) {
				await page.goto(new URL(path, url).href);
				if (path.includes('view=channels')) {
					const switcher = page.getByRole('button', { name: /^Switch channel: / });
					await switcher.waitFor({ state: 'visible' });
					const bounds = await switcher.evaluate((node) => {
						const rect = node.getBoundingClientRect();
						return { left: rect.left, right: rect.right };
					});
					assert(bounds.left >= 0 && bounds.right <= width, `Switch channel fits the ${width}px viewport (spans ${bounds.left}–${bounds.right}px)`);
					await switcher.click();
					await page.getByRole('menuitem', { name: 'invoices', exact: true }).click();
					await page.waitForFunction(() => document.querySelector('h1')?.textContent?.trim() === 'invoices');
				}
				const button = page.getByRole('button', { name: label, exact: true });
				await button.waitFor({ state: 'visible' });
				const { left, right, hit } = await button.evaluate((node) => {
					const rect = node.getBoundingClientRect();
					const target = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
					return { left: rect.left, right: rect.right, hit: Boolean(target && node.contains(target)) };
				});
				assert(left >= 0 && right <= width, `${label} fits the ${width}px viewport (spans ${left}–${right}px)`);
				assert(hit, `${label} can be hit at its center at ${width}px`);
				await button.click();
				await page.getByRole('button', { name: opens, exact: true }).waitFor({ state: 'visible' });
			}
			await page.close();
		}
		{
			const page = await browser.newPage({ viewport: { width: 320, height: 260 }, reducedMotion: 'reduce' });
			await page.goto(new URL('/projects/space-billing?view=channels', url).href);
			await page.getByRole('button', { name: /^Switch channel: / }).click();
			const menu = page.getByRole('menu');
			await menu.waitFor({ state: 'visible' });
			const bottom = await menu.evaluate((node) => node.getBoundingClientRect().bottom);
			assert(bottom - 260 <= 0.5, `Switch channel menu fits the short viewport within subpixel rounding (bottom ${bottom}px of 260px)`);
			const manage = page.getByRole('menuitem', { name: 'Manage channels…', exact: true });
			await manage.scrollIntoViewIfNeeded();
			await manage.click();
			await page.getByRole('dialog', { name: 'Channels' }).waitFor({ state: 'visible' });
			await page.close();
		}
		console.log('Project header panel toggles fit and open, and the Channels phone switcher fits, switches and scrolls, at phone sizes.');
	} finally {
		await browser.close();
	}
}

check().catch((error) => {
	console.error(error);
	process.exitCode = 1;
});
