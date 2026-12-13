// Checks that a reply moving from Preparing the response to Thinking (the reply before it settling) moves nothing on screen,
// for a reader at the bottom and one scrolled up, and that a new task's skeleton is laid out as the page that replaces it.
// Usage: node scripts/ui/thread-phase-shift.cjs http://localhost:43160 (a running `npm run ui:fixture`)
const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');

const base = (process.argv[2] ?? 'http://localhost:43160').replace(/\/$/, '');

const WAIT_MS = 1200;

/** Sends from the composer, so the page tracks the submission as a real send and shows Preparing the response until the reply is listed. `up` scrolls the reader up that far while it shows. */
async function sendAndWatch(page, up) {
	await page.goto(`${base}/agents/perf-task?turns=20`);
	await page.waitForFunction(() => window.__chat && document.querySelector('.thread-rows'));
	await page.waitForTimeout(1200);
	await page.evaluate((wait) => {
		const el = document.querySelector('.thread-rows').parentElement;
		el.scrollTop = el.scrollHeight;
		window.__chat.replyNext({ wait, think: 800, ms: 400 });
		window.__frames = [];
		window.__anchor = null;
		const t0 = performance.now();
		const tick = () => {
			const text = document.querySelector('.thread-rows').innerText.slice(-300);
			window.__frames.push({
				t: performance.now() - t0,
				preparing: text.includes('Preparing the response'),
				thinking: text.includes('Thinking'),
				height: el.scrollHeight,
				anchor: window.__anchor ? window.__anchor.getBoundingClientRect().top : null,
			});
			window.__raf = requestAnimationFrame(tick);
		};
		window.__raf = requestAnimationFrame(tick);
	}, WAIT_MS);
	await page.locator('.composer [role="textbox"]').click();
	await page.keyboard.type('Next question please');
	await page.keyboard.press('Enter');
	await page.waitForFunction(() => document.querySelector('.thread-rows').innerText.includes('Preparing the response'), null, { timeout: 2000 });
	if (up)
		await page.evaluate(async (up) => {
			const el = document.querySelector('.thread-rows').parentElement;
			el.dispatchEvent(new WheelEvent('wheel', { deltaY: -up }));
			el.scrollTop -= up;
			await new Promise((resolve) => setTimeout(resolve, 100));
			window.__anchor = [...document.querySelectorAll('[data-chat-input]')].at(-1);
		}, up);
	await page.waitForFunction(() => !window.__chat.streaming() && !document.querySelector('[aria-label="Stop the agent"]'), null, { timeout: WAIT_MS + 8000 });
	const frames = await page.evaluate(() => {
		cancelAnimationFrame(window.__raf);
		return window.__frames;
	});
	const preparing = frames.filter((frame) => frame.preparing && !frame.thinking);
	assert.ok(preparing.length && preparing.at(-1).t - preparing[0].t > WAIT_MS / 2, 'Preparing the response did not show while the reply was on its way');
	assert.ok(frames.findIndex((frame) => frame.thinking) > frames.indexOf(preparing[0]), 'Thinking never followed Preparing the response');
	return frames;
}

(async () => {
	const browser = await chromium.launch();
	const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });

	const pinned = await sendAndWatch(page, 0);
	for (let i = 1; i < pinned.length; i++) assert.ok(pinned[i].height >= pinned[i - 1].height - 40, `the page shrank by ${pinned[i - 1].height - pinned[i].height}px in one frame`);

	const reading = await sendAndWatch(page, 300);
	const held = reading.filter((frame) => frame.anchor !== null);
	assert.ok(held.some((frame) => frame.thinking), 'the reader scrolled up only after Thinking began');
	const moved = Math.max(...held.map((frame) => Math.abs(frame.anchor - held[0].anchor)));
	assert.ok(moved < 2, `a reader scrolled up saw the conversation move ${moved}px`);

	await page.goto(`${base}/agents/perf-task?turns=0`);
	await page.waitForFunction(() => document.querySelector('.composer'));
	await page.waitForTimeout(800);
	const boxes = await page.evaluate(async () => {
		const { startInBackground } = await import('/lib/starting.ts');
		const session = await (await fetch('/api/sessions/perf-task')).json();
		const measure = () => {
			const header = document.querySelector('header');
			const composer = [...document.querySelectorAll('.composer')].at(-1).getBoundingClientRect();
			return { border: getComputedStyle(header).borderBottomWidth, headerBottom: header.getBoundingClientRect().bottom, composer: [composer.left, composer.top, composer.width, composer.height] };
		};
		let made;
		startInBackground({ setQueryData: () => undefined }, session, 'How does the scheduler work?', () => new Promise((resolve) => (made = () => resolve(session))));
		await new Promise((resolve) => setTimeout(resolve, 600));
		const skeleton = measure();
		made();
		await new Promise((resolve) => setTimeout(resolve, 600));
		return { skeleton, page: measure() };
	});
	assert.deepEqual(boxes.skeleton, boxes.page, 'the starting skeleton is laid out differently from the task page');

	await browser.close();
	console.log('thread phase shift: ok');
})().catch((error) => {
	console.error(error);
	process.exit(1);
});
