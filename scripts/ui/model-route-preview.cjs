const assert = require('node:assert/strict');
const { chromium, devices } = require('playwright-core');

// Run against ui:fixture: node scripts/ui/model-route-preview.cjs <url>
async function check(browser, url, touch) {
	const page = await browser.newPage(touch ? devices['iPhone 13'] : {});
	page.setDefaultTimeout(5000);
	const changes = [];
	await page.route('**/api/models', async (route) => {
		const response = await route.fetch();
		const catalog = await response.json();
		await route.fulfill({ response, json: { ...catalog, enabled: catalog.models.map((model) => model.id) } });
	});
	await page.route('**/api/sessions/perf-task', async (route) => {
		if (route.request().method() === 'PATCH') changes.push(route.request().postDataJSON());
		const response = await route.fetch();
		const session = await response.json();
		await route.fulfill({ response, json: Object.assign(session, ...changes) });
	});
	await page.goto(new URL('/agents/perf-task?turns=0', url).href);
	await page.getByRole('button', { name: /^Model and reasoning/ }).click();
	const waitForSave = () => page.waitForResponse((response) => response.request().method() === 'PATCH' && response.url().endsWith('/api/sessions/perf-task'));
	if (!touch) {
		const saved = waitForSave();
		await page.getByRole('option', { name: /Gemini 4 Neon/ }).click();
		await saved;
		await page.getByRole('option', { name: /Gemini 4 Neon/, selected: true }).waitFor();
		changes.length = 0;
	}
	const search = page.getByRole('combobox', { name: 'Search models' });
	const action = page.getByRole('button', { name: 'Route Model 298' });
	const cancel = page.getByRole('button', { name: 'Cancel routing' });
	await search.fill('Model 298');
	if (touch) {
		await page.locator('[aria-label="Route Model 298"]').waitFor({ state: 'attached' });
		assert(await action.isVisible(), 'The row has a visible Route action on touch screens');
		await action.tap();
		await cancel.waitFor();
		assert.deepEqual(changes, [], 'Inspecting providers must not select the model');
		await cancel.tap();
		await page.setViewportSize({ width: 320, height: 720 });
		await action.tap();
		await cancel.waitFor();
		assert.deepEqual(changes, [], 'Cancel and reopen do not change the task');
		const saved = waitForSave();
		await page.getByRole('button', { name: 'Latency' }).tap();
		await saved;
		assert.deepEqual(changes, [{ model: 'openrouter/vendor-18/model-298', reasoning: null, route: { sort: 'latency' } }]);
	} else {
		await action.press('Enter');
		await cancel.waitFor();
		await page.keyboard.press('Tab');
		assert(await cancel.evaluate((node) => node === document.activeElement));
		await page.keyboard.press('Enter');
		await cancel.waitFor({ state: 'detached' });
		assert(await action.evaluate((node) => node === document.activeElement), 'Cancel returns focus to the row action');
		await page.keyboard.press('Enter');
		await cancel.waitFor();
		await search.fill('Gemini');
		await action.waitFor({ state: 'detached' });
		await cancel.press('Enter');
		assert(await search.evaluate((node) => node === document.activeElement), 'Cancel falls back to search if the row disappeared');
		assert.deepEqual(changes, []);
	}
}

async function main() {
	const browser = await chromium.launch({ executablePath: process.env.PERF_CHROMIUM });
	try {
		const results = await Promise.allSettled([false, true].map((touch) => check(browser, process.argv[2], touch)));
		for (const result of results) {
			if (result.status === 'rejected') {
				console.error(result.reason);
				process.exitCode = 1;
			}
		}
	} finally {
		await browser.close();
	}
}

main();
