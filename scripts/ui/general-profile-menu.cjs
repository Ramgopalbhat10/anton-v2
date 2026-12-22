const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');

async function check() {
	const url = process.argv[2];
	assert(url, 'Pass the running UI fixture URL');
	const browser = await chromium.launch({ executablePath: process.env.PERF_CHROMIUM });
	try {
		for (const width of [1024, 390]) {
			const page = await browser.newPage({ viewport: { width, height: 500 }, reducedMotion: 'reduce' });
			await page.route('**/api/settings/general/profiles', async (route) => {
				const response = await route.fetch();
				const view = await response.json();
				const profiles = Array.from({ length: 50 }, (_, i) => ({ ...view.profiles[0], id: String(i), name: `Profile ${i + 1}` }));
				await route.fulfill({ response, json: { ...view, profiles, activeId: '0' } });
			});
			await page.goto(new URL('/settings/general?turns=0', url).href);
			await page.getByRole('button', { name: 'Choose profile: Profile 1', exact: true }).click();
			const menu = page.getByRole('menu');
			const last = page.getByRole('menuitem', { name: 'Profile 50' });
			await last.waitFor();
			await menu.hover();
			await page.mouse.wheel(0, 2000);
			await page.waitForFunction((el) => el.scrollTop > 0 && el.scrollTop + el.clientHeight >= el.scrollHeight - 1, await menu.elementHandle(), { timeout: 2000 });
			const box = await last.boundingBox();
			await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
			await page.getByRole('button', { name: 'Choose profile: Profile 50' }).waitFor({ timeout: 2000 });
			await page.close();
		}
	} finally {
		await browser.close();
	}
}

check().catch((error) => { console.error(error); process.exitCode = 1; });
