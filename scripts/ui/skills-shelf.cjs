const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');

// Run against ui:fixture: node scripts/ui/skills-shelf.cjs <url>
async function check() {
	const browser = await chromium.launch({ channel: 'chromium', executablePath: process.env.PERF_CHROMIUM });
	try {
		const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, reducedMotion: 'reduce' });
		const role = (type, name) => page.getByRole(type, { name, exact: typeof name === 'string' });
		const search = role('searchbox', 'Search skills');
		const failures = [];
		await page.goto(new URL('/settings/skills', process.argv[2]).href);
		await role('link', 'emil').waitFor();
		for (const tab of ['Discover', /^Installed/]) {
			await search.fill('animate');
			await role('tab', tab).click();
			if (await search.inputValue() !== 'animate') failures.push(`${tab} lost the query`);
		}
		await search.clear();
		await page.emulateMedia({ forcedColors: 'active' });
		async function checkFocus(type, name) {
			const control = role(type, name);
			await control.focus();
			await page.keyboard.press('Shift+Tab');
			await page.keyboard.press('Tab');
			const visible = await control.evaluate((node) => node.matches(':focus-visible') && [null, '::after'].some((part) => {
				const style = getComputedStyle(node, part);
				return style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) >= 2;
			}));
			if (!visible) failures.push(`${name} has no keyboard outline`);
		}
		await checkFocus('link', 'interfaces');
		await checkFocus('link', 'Skills in interfaces');
		await checkFocus('link', 'diagram-design');
		await checkFocus('button', 'Copy /diagram-design');
		await role('tab', 'Discover').click();
		await checkFocus('button', 'All');
		await checkFocus('link', 'document-skills');
		await checkFocus('link', 'frontend-design');
		const chips = role('group', 'Filter by marketplace');
		for (const name of ['anthropics/skills', 'All']) {
			await chips.getByRole('button', { name }).click();
			const marked = await chips.getByRole('button').evaluateAll((buttons) => buttons
				.filter((button) => getComputedStyle(button).textDecorationLine.includes('underline'))
				.map((button) => button.textContent));
			if (marked.length !== 1 || marked[0] !== name) failures.push(`${name} missing selection marker`);
		}
		await page.emulateMedia({ forcedColors: 'none' });
		await role('link', 'document-skills').click();
		await role('button', 'Install 4 skills').waitFor();
		await role('tab', /^Skills/).click();
		await page.getByText('/pdf', { exact: true }).waitFor();
		if (await page.getByRole('button', { name: 'Copy /pdf', disabled: false }).count()) failures.push('Uninstalled /pdf is copyable');
		assert.deepEqual(failures, []);
	} finally {
		await browser.close();
	}
}

check().catch((error) => { console.error(error); process.exitCode = 1; });
