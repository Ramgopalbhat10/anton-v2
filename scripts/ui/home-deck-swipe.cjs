const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');

const first = 'th-invoices';
const second = 'deck-docs';
const last = 'deck-webhooks';
const carousel = (page) => page.getByRole('region', { name: 'Tasks waiting on you' });
const next = (page) => page.getByRole('button', { name: 'Next card' });
const previous = (page) => page.getByRole('button', { name: 'Previous card' });

async function open(page, url, count) {
	await page.goto(new URL(`/?deck=${count}`, url).href);
	const deck = carousel(page);
	await deck.evaluate((node) => node.scrollIntoView({ block: 'center' }));
	return deck;
}

async function settled(deck, id) {
	await deck.locator(`[data-front][data-id="${id}"]:not([data-swipe])`).waitFor();
	assert.equal(await deck.locator('[data-swipe]').count(), 0);
}

async function grab(page, deck) {
	const box = await deck.boundingBox();
	const x = Math.round(box.x + box.width * 0.55);
	const y = Math.round(box.y + 54);
	await page.mouse.move(x, y);
	await page.mouse.down();
	return { x, y, width: box.width };
}

const pose = (card) => card.evaluate((node) => {
	const { a, b, m41 } = new DOMMatrix(getComputedStyle(node).transform);
	return { x: m41, scale: a, tilt: b };
});

async function tabDuringTurn(browser, url) {
	const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, reducedMotion: 'no-preference' });
	await page.clock.install();
	const deck = await open(page, url, 4);
	await settled(deck, first);
	await next(page).click();
	await page.clock.pauseAt(new Date(await page.evaluate(() => Date.now()) + 20));
	assert.equal(await deck.locator('[data-swipe="out"]').getAttribute('data-id', { timeout: 1000 }), first, 'Tabbing starts before the spring finishes');
	await page.keyboard.press('Tab');
	assert(await deck.evaluate((node) => node === document.activeElement), 'The first Tab enters the carousel');
	await page.keyboard.press('Tab');
	assert.deepEqual(await deck.evaluate(() => [document.activeElement.closest('article')?.dataset.id, document.activeElement.textContent]), [second, 'Approve and build'], 'The second Tab reaches the next card’s first action, not the outgoing card');
	await page.clock.runFor(320);
	assert(await deck.getByRole('button', { name: 'Approve and build' }).evaluate((button) => button === document.activeElement), 'The old spring cannot move focus later');

	await page.keyboard.press('Shift+Tab');
	const { x, y } = await grab(page, deck);
	await page.mouse.move(x + 190, y);
	await page.mouse.up();
	assert(await deck.evaluate((node) => node === document.activeElement), 'The carousel can already have focus when a swipe is released');
	await page.keyboard.press('Tab');
	assert(await deck.getByRole('button', { name: 'Answer', exact: true }).evaluate((button) => button === document.activeElement), 'Tab also finishes a committed swipe when focus is already in the carousel');
	await page.close();
}

async function desktop(browser, url) {
	const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, reducedMotion: 'no-preference' });
	const deck = await open(page, url, 4);
	const front = deck.locator('[data-front]');
	const preview = deck.locator('[data-swipe="in"]');
	await settled(deck, first);
	const { x, y } = await grab(page, deck);
	await page.mouse.move(x - 105, y, { steps: 5 });
	const halfway = await pose(front);
	assert.equal(halfway.x, -105, 'The top card tracks the pointer 1:1');
	assert(halfway.tilt < 0, 'It tilts along the swipe');
	assert.equal(await preview.getAttribute('data-id'), second);
	assert((await pose(preview)).scale > 0.955, 'The card underneath advances during the drag');
	assert.equal(await preview.getAttribute('inert'), '');
	await page.mouse.move(x + 65, y, { steps: 5 });
	assert.equal(await preview.getAttribute('data-id'), last, 'Reversing previews the correct card');
	await page.waitForTimeout(120);
	await page.mouse.up();
	await settled(deck, first);

	const release = await grab(page, deck);
	await page.mouse.move(release.x - 190, release.y, { steps: 8 });
	await page.waitForTimeout(120);
	await page.mouse.up();
	assert((await pose(front)).x <= -190, 'The throw starts at the release pose, not back at rest');
	await settled(deck, second);
	assert.equal(await page.getByRole('article').count(), 1, 'Only the current card is exposed');

	const flick = await grab(page, deck);
	await page.mouse.move(flick.x - 80, flick.y);
	await page.mouse.up();
	await settled(deck, 'deck-checks');

	const caught = await grab(page, deck);
	await page.mouse.move(caught.x - 168, caught.y);
	await page.mouse.up();
	// Catch the outgoing card while its center is still within the visible deck.
	await page.mouse.down();
	await page.mouse.move(caught.x + 94, caught.y, { steps: 3 });
	assert((await pose(front)).x > -45, 'A new drag takes control of the moving card');
	await page.waitForTimeout(120);
	await page.mouse.up();
	await settled(deck, 'deck-checks');

	await next(page).click({ clickCount: 2 });
	await settled(deck, first);
	await next(page).click();
	await previous(page).click();
	await settled(deck, first);
	await deck.focus();
	await page.keyboard.press('ArrowLeft');
	await settled(deck, last);
	assert(await deck.evaluate((node) => node === document.activeElement));
	const right = await grab(page, deck);
	await page.mouse.move(right.x + 190, right.y, { steps: 8 });
	await page.mouse.up();
	await settled(deck, 'deck-checks');
	await page.close();
}

async function mobile(browser, url) {
	const page = await browser.newPage({ viewport: { width: 390, height: 780 }, isMobile: true, hasTouch: true, colorScheme: 'dark' });
	const deck = await open(page, url, 2);
	const session = await page.context().newCDPSession(page);
	const box = await deck.boundingBox();
	const x = Math.round(box.x + box.width / 2);
	const y = Math.round(box.y + 55);
	const touch = (type, dx = 0, dy = 0) => session.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' || type === 'touchCancel' ? [] : [{ x: x + dx, y: y + dy }] });
	const dragLeft = async () => {
		await touch('touchStart');
		await touch('touchMove', -35);
		await touch('touchMove', -125);
		// Chromium may deliver the last touchmove on the next frame.
		await page.waitForFunction(() => new DOMMatrix(getComputedStyle(document.querySelector('.home-deck-card[data-front]')).transform).m41 === -125);
	};
	assert.equal(await deck.locator('.home-deck-layer').count(), 1);
	await dragLeft();
	await touch('touchCancel');
	await settled(deck, first);

	const answer = deck.getByRole('button', { name: 'Answer', exact: true });
	await deck.focus();
	await page.keyboard.press('Tab');
	assert(await answer.evaluate((button) => button === document.activeElement), 'The outgoing action has keyboard focus before the touch swipe');
	await dragLeft();
	await touch('touchEnd');
	const front = deck.locator('[data-front]');
	await deck.locator(`[data-front][data-id="${second}"]`).waitFor();
	await page.keyboard.press('ArrowLeft');
	assert.equal(await front.getAttribute('data-id'), first);
	assert.deepEqual(await pose(front), { x: 0, scale: 1, tilt: 0 }, 'Returning to the original card clears its outgoing transform');
	assert.equal(await deck.locator('[data-swipe]').count(), 0, 'Neither card keeps a swipe layer after the turn');
	await page.keyboard.press('Tab');
	assert(await answer.evaluate((button) => button === document.activeElement), 'The restored card’s controls are back in the tab order');
	await page.keyboard.press('ArrowRight');
	await settled(deck, second);

	await touch('touchStart');
	for (let dy = -20; dy >= -160; dy -= 20) await touch('touchMove', 0, dy);
	await touch('touchEnd');
	await settled(deck, second);
	assert((await deck.boundingBox()).y < box.y - 40, 'A vertical touch gesture scrolls the page around the deck');
	assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'The deck does not widen the mobile page');
	await page.close();
}

async function reduced(browser, url) {
	const page = await browser.newPage({ viewport: { width: 320, height: 780 }, reducedMotion: 'reduce' });
	const deck = await open(page, url, 2);
	const { x, y } = await grab(page, deck);
	await page.mouse.move(x - 100, y, { steps: 4 });
	assert.deepEqual(await pose(deck.locator('[data-front]')), { x: -100, scale: 1, tilt: 0 });
	assert.equal(await deck.locator('[data-swipe="in"]').count(), 0, 'Reduced motion omits linked depth and tilt');
	await page.mouse.up();
	assert.equal(await deck.locator('[data-front]').getAttribute('data-id'), second);
	assert.equal(await deck.locator('[data-swipe]').count(), 0, 'Reduced motion does not animate a release');
	await next(page).click();
	assert.equal(await deck.locator('[data-front]').getAttribute('data-id'), first);
	const single = await open(page, url, 1);
	assert.equal(await next(page).count(), 0);
	assert.equal(await single.locator('.home-deck-layer').count(), 0);
	await page.close();
}

async function check() {
	const url = process.argv[2];
	assert(url, 'Pass the running UI fixture URL');
	const browser = await chromium.launch({ executablePath: process.env.PERF_CHROMIUM });
	try {
		await tabDuringTurn(browser, url);
		await desktop(browser, url);
		await mobile(browser, url);
		await reduced(browser, url);
		console.log('Home deck passed: direct drag, release and interruption, focus during turns, touch cancel and scrolling, and reduced motion.');
	} finally {
		await browser.close();
	}
}

check().catch((error) => {
	console.error(error);
	process.exitCode = 1;
});
