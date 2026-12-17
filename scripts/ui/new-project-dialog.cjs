const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');

async function wheel(page, list, target) {
	await list.evaluate((el) => { el.scrollTop = 0; });
	await target.hover();
	const before = await list.evaluate((el) => el.scrollTop);
	await page.mouse.wheel(0, 350);
	await page.waitForFunction(({ el, before }) => el.scrollTop > before, { el: await list.elementHandle(), before }, { timeout: 2000 });
}

async function check() {
	const url = process.argv[2];
	assert(url, 'Pass the running UI fixture URL');
	const browser = await chromium.launch({ executablePath: process.env.PERF_CHROMIUM });
	try {
		for (const [width, height] of [[1280, 800], [390, 640]]) {
			const page = await browser.newPage({ viewport: { width, height }, reducedMotion: 'reduce' });
			await page.route('**/api/projects', async (route) => {
				const response = await route.fetch();
				const { projects: [repo] } = await response.json();
				const projects = Array.from({ length: 30 }, (_, i) => ({ ...repo, id: `p-${i}`, repoFullName: `acme/repo-${i}` }));
				await route.fulfill({ response, json: { projects } });
			});
			await page.goto(new URL('/projects?create=true', url).href);
			const dialog = page.getByRole('dialog', { name: 'New project' });
			const repositories = dialog.getByRole('button', { name: /^Repositories:/ });
			await repositories.waitFor();
			const name = dialog.getByLabel('Project name');
			const icon = dialog.getByRole('button', { name: /Change icon|Choose an icon/ });
			const close = dialog.getByRole('button', { name: 'Close', exact: true });
			const classic = dialog.getByRole('radio', { name: 'Classic' });
			const cancel = dialog.getByRole('button', { name: 'Cancel' });
			const fields = [dialog.getByLabel(/^Goal/), repositories, dialog.getByLabel(/^First message/)];
			await name.fill('Billing');
			if (width === 390) await close.focus();
			const sequence = width === 390 ? [classic, icon, name, ...fields, cancel] : [...fields, close, classic, cancel];
			for (const next of sequence) {
				await page.keyboard.press('Tab');
				assert(await next.evaluate((el) => document.activeElement === el), `Expected Tab to reach ${next} at ${width}px`);
			}
			await repositories.click();
			const picker = page.getByRole('dialog', { name: 'Select repositories' });
			const option = picker.getByRole('button', { name: 'acme/repo-4', exact: true });
			await wheel(page, option.locator('..'), option);
			await page.keyboard.press('Escape');
			await picker.waitFor({ state: 'hidden' });
			assert(await repositories.evaluate((el) => document.activeElement === el), 'Escape returns focus to Repositories');
			await icon.click();
			const icons = page.getByRole('listbox', { name: 'Icons' });
			await wheel(page, icons, icons);
			await page.keyboard.press('Escape');
			await icons.waitFor({ state: 'hidden' });
			assert(await icon.evaluate((el) => document.activeElement === el), 'Escape returns focus to the icon picker');
			const channels = dialog.getByRole('radio', { name: 'Channels' });
			await channels.click();
			await page.setViewportSize({ width: width === 390 ? 1280 : 390, height });
			await page.waitForFunction((narrow) => {
				const form = document.querySelector('[role="dialog"] form');
				return Boolean(form.querySelector('[role="radio"]').compareDocumentPosition(form.querySelector('input')) & Node.DOCUMENT_POSITION_FOLLOWING) === narrow;
			}, width !== 390);
			assert(await channels.evaluate((el) => document.activeElement === el && el.getAttribute('aria-checked') === 'true'), 'Resize keeps focus and the selected view');
			assert.equal(await name.inputValue(), 'Billing');
			console.log(`${width}px: tab order, picker scrolling, Escape and resize passed`);
			await page.close();
		}
	} finally {
		await browser.close();
	}
}

check().catch((error) => {
	console.error(error);
	process.exitCode = 1;
});
