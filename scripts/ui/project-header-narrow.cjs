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
		console.log('Project header panel toggles fit and open at 320, 360 and 390px.');
	} finally {
		await browser.close();
	}
}

check().catch((error) => {
	console.error(error);
	process.exitCode = 1;
});
