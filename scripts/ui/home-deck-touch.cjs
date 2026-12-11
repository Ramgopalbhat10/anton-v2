const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');

const original = 'th-invoices';
const next = 'touch-plan';

async function withDeck(browser, url, check) {
	const page = await browser.newPage({ viewport: { width: 390, height: 780 }, isMobile: true, hasTouch: true });
	try {
		await page.route((requestUrl) => requestUrl.pathname === '/api/sessions', async (route) => {
			const response = await route.fetch();
			const body = await response.json();
			const question = body.sessions.find((row) => row.id === original);
			body.sessions.push({ ...question, id: next, title: 'Split the docs by version', asking: null, planMode: true, plan: '1. Add a version switcher', checkpointAt: '2020-01-01T00:00:00Z' });
			await route.fulfill({ response, json: body });
		});
		await page.goto(url);
		const deck = page.getByRole('region', { name: 'Tasks waiting on you' });
		await deck.evaluate((node) => node.scrollIntoView({ block: 'center' }));
		const front = deck.locator('[data-pos="0"]');
		assert.equal(await front.getAttribute('data-id'), original);
		const box = await front.boundingBox();
		const client = await page.context().newCDPSession(page);
		const x = Math.round(box.x + box.width / 2);
		const y = Math.round(box.y + 55);
		const send = (type, offsets = []) => client.send('Input.dispatchTouchEvent', {
			type,
			touchPoints: offsets.map((dx, id) => ({ id, x: x + dx, y })),
		});
		await check({ page, deck, front, send });
	} finally {
		await page.close();
	}
}

async function cancelThenSwipe({ page, deck, front, send }) {
	const drag = async () => {
		await send('touchStart', [0]);
		await send('touchMove', [-35]);
		await send('touchMove', [-125]);
		await page.waitForFunction(() => document.querySelector('.home-deck-card[data-pos="0"]').style.transform === 'translate3d(-31.25px, 0px, 0px)');
	};
	await drag();
	await send('touchCancel');
	assert.equal(await front.getAttribute('data-id'), original, 'A cancelled swipe must not turn the deck');
	assert.equal(await front.evaluate((node) => node.style.transform), '', 'Cancellation clears the drag transform');
	assert.equal(await deck.locator('.is-dragging').count(), 0);

	await drag();
	await send('touchEnd');
	assert.equal(await front.getAttribute('data-id'), next, 'A released swipe still turns the deck');
}

async function pinch({ page, front, send }) {
	await send('touchStart', [-20, 20]);
	for (const spread of [28, 36, 48, 60, 72, 84, 95]) await send('touchMove', [-spread, spread]);
	await send('touchEnd');
	await page.waitForFunction(() => visualViewport.scale > 1.3, undefined, { timeout: 2000 });
	assert.equal(await front.getAttribute('data-id'), original, 'Pinch zoom must not turn the deck');
}

async function main() {
	const url = process.argv[2];
	assert(url, 'Pass the running UI fixture URL');
	const browser = await chromium.launch({ executablePath: process.env.PERF_CHROMIUM });
	try {
		const results = await Promise.allSettled([withDeck(browser, url, cancelThenSwipe), withDeck(browser, url, pinch)]);
		const failures = results.filter((result) => result.status === 'rejected');
		for (const { reason } of failures) console.error(reason);
		assert.equal(failures.length, 0, 'Touch cancellation, release and pinch-zoom checks');
		console.log('Home deck passed: touch cancellation, subsequent swipe, and pinch zoom.');
	} finally {
		await browser.close();
	}
}

main().catch((error) => {
	console.error(error);
	process.exitCode = 1;
});
