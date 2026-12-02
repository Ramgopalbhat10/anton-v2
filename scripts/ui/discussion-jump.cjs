// Discussion jumps to GitHub threads on the Reviews page and in a task's PR panel, against `npm run ui:fixture`:
// an outdated thread (line-54) lands where its code now is with its header in view even when taller than the view,
// and a current thread on the number the outdated one still carries (line-55) lands on its own card.
// Run against ui:fixture: node scripts/ui/discussion-jump.cjs <url>.
const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');
const url = process.argv[2];
assert(url, 'Pass the running UI fixture URL');
const MOVED = 'This line moved since the review.';
const CURRENT = 'Current note on this very line.';
async function openDiscussion(page, surface) {
	const tab = page.getByRole('tab', { name: /^Discussion/ });
	await tab.last().click();
	await page.waitForTimeout(400);
}
async function jump(page, text, label) {
	await page.evaluate(({ text, label, MOVED, CURRENT }) => {
		for (const marked of document.querySelectorAll('[data-probe]')) marked.removeAttribute('data-probe');
		for (const button of document.querySelectorAll('button')) {
			if (!/workspace\.ts:133$/.test(button.textContent.trim())) continue;
			let node = button.parentElement;
			while (node && !node.textContent.includes(MOVED) && !node.textContent.includes(CURRENT)) node = node.parentElement;
			if (node && node.textContent.includes(text) && !node.textContent.includes(text === MOVED ? CURRENT : MOVED)) button.setAttribute('data-probe', 'jump');
		}
	}, { text, label, MOVED, CURRENT });
	const button = page.locator('[data-probe="jump"]');
	assert.equal(await button.count(), 1, `one jump link for "${text}"`);
	await button.click();
	await page.waitForTimeout(2200);
	return page.evaluate((text) => {
		const card = [...document.querySelectorAll('details')].find((each) => each.textContent.includes(text));
		if (!card) return null;
		let scroller = card.parentElement;
		while (scroller && !['auto', 'scroll'].includes(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
		const view = scroller.getBoundingClientRect(), box = card.getBoundingClientRect();
		return { slot: card.closest('[slot]')?.getAttribute('slot'), top: Math.round(box.top - view.top), bottom: Math.round(box.bottom - view.top), view: Math.round(Math.min(view.bottom, innerHeight) - view.top) };
	}, text);
}
async function check(page, surface, thread) {
	const label = `${thread.path}:${thread.line}`;
	await openDiscussion(page, surface);
	const long = await jump(page, MOVED, label);
	console.log(surface, 'moved', JSON.stringify(long));
	assert.ok(long.slot !== `annotation-additions-${thread.line}` && long.slot !== 'annotation-additions-0', `the outdated thread sits where its code now is: ${long.slot}`);
	assert.ok(long.bottom > long.view, 'the long thread is taller than the view');
	assert.ok(long.top >= 32 && long.top < long.view - 40, `the long thread's header shows under the file header: ${JSON.stringify(long)}`);
	await openDiscussion(page, surface);
	const current = await jump(page, CURRENT, label);
	console.log(surface, 'current', JSON.stringify(current));
	assert.equal(current.slot, `annotation-additions-${thread.line}`);
	assert.ok(current.top >= 0 && current.bottom <= current.view, `the clicked thread is in view: ${JSON.stringify(current)}`);
}
(async () => {
	const pull = await (await fetch(`${url}/api/reviews/pull?url=https://github.com/acme/billing-api/pull/12`)).json();
	const thread = pull.discussion.find((entry) => entry.id === 'line-55');
	assert.ok(thread, 'the fixture has the threads (its patch needs git history through HEAD~10)');
	const browser = await chromium.launch({ channel: 'chromium', executablePath: process.env.PERF_CHROMIUM || undefined });
	const page = await browser.newPage({ viewport: { width: 1441, height: 900 } });
	await page.goto(`${url}/reviews`);
	await page.locator('section[aria-label] button', { hasText: 'Expose invoices over the API' }).first().click();
	await check(page, 'reviews', thread);
	await page.goto(`${url}/agents/th-api?app=code`);
	await page.waitForTimeout(3000);
	await page.getByRole('button', { name: /^PR$/ }).first().click();
	await page.waitForTimeout(1500);
	await check(page, 'pr-panel', thread);
	await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
