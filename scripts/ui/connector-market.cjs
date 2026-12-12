const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');

// Run against ui:fixture: node scripts/ui/connector-market.cjs <url>
async function check() {
	const url = new URL('/settings/connectors', process.argv[2]);
	const browser = await chromium.launch({ channel: 'chromium', executablePath: process.env.PERF_CHROMIUM });
	try {
		const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, reducedMotion: 'reduce' });
		const linear = {
			name: 'linear', url: 'https://mcp.linear.app/mcp', tools: [], hasAuth: false, headerNames: [],
			signIn: { state: 'none', since: null, problem: null, clientId: null, pastedClient: false },
			enabled: true, addedAt: '2026-10-17T00:00:00Z',
		};
		await page.route('**/api/connectors', async (route) => {
			const view = await (await route.fetch()).json();
			await route.fulfill({ json: { ...view, mcpServers: [linear], composio: { ...view.composio, configured: true } } });
		});
		await page.route('**/api/composio/toolkits?search=linear', (route) => route.fulfill({ json: { toolkits: [{
			slug: 'linear', name: 'Linear', description: 'Track issues', logo: '', appUrl: 'https://linear.app',
			categories: ['Project management'], toolsCount: 32, noAuth: false,
		}] } }));
		await page.goto(url.href);
		const shadow = (card) => card.evaluate((node) => getComputedStyle(node).boxShadow);
		for (const [role, before, name] of [['link', 'Connect Sentry', 'Connect Figma'], ['button', 'Next collection', 'Ship a release']]) {
			const card = page.getByRole(role, { name, exact: true });
			const initial = await shadow(card);
			assert.notEqual(initial, 'none', `${name} should retain its decorative border`);
			await page.getByRole(role, { name: before, exact: true }).focus();
			await page.keyboard.press('Tab');
			assert(await card.evaluate((node) => node.matches(':focus-visible')), `Tab should focus ${name}`);
			const focused = await shadow(card);
			assert.notEqual(focused, initial, `${name} should show a focus ring`);
			assert.notEqual(focused, 'none');
			if (role === 'button') {
				assert.match(focused, /inset/);
				assert.equal(await card.evaluate((node) => getComputedStyle(node, '::after').boxShadow), focused, 'Ring above the poster artwork');
			}
			await page.keyboard.press('Tab');
			assert.equal(await shadow(card), initial, `${name} ring should clear on blur`);
		}
		await page.getByLabel('Search connectors').fill('linear');
		const linearLink = (section) => page.getByRole('region', { name: section }).getByRole('link', { name: 'Linear', exact: true });
		assert.match(await linearLink('Search results').getAttribute('href', { timeout: 5000 }), /add=composio%3Alinear/);
		assert.match(await linearLink('Your connectors').getAttribute('href'), /c=mcp%3Alinear/);
		await page.getByLabel('Search connectors').clear();
		await page.getByRole('button', { name: 'Ship a release' }).click();
		const collection = page.getByRole('dialog', { name: 'Ship a release' });
		assert.match(await collection.getByRole('link', { name: 'Linear' }).getAttribute('href'), /c=mcp%3Alinear/);
	} finally {
		await browser.close();
	}
}

check().catch((error) => { console.error(error); process.exitCode = 1; });
