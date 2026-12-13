// Checks that a reply moving from Preparing the response to Thinking (the reply before it settling) moves nothing on screen,
// for a reader at the bottom and one scrolled up, and that a new task's skeleton is laid out as the page that replaces it.
// Usage: node scripts/ui/thread-phase-shift.cjs http://localhost:43160 (a running `npm run ui:fixture`)
const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');

const base = (process.argv[2] ?? 'http://localhost:43160').replace(/\/$/, '');

async function sendAndWatch(page, up) {
	await page.goto(`${base}/agents/perf-task?turns=20`);
	await page.waitForFunction(() => window.__chat && document.querySelector('.thread-rows'));
	await page.waitForTimeout(1200);
	await page.evaluate(async (up) => {
		const el = document.querySelector('.thread-rows').parentElement;
		el.scrollTop = el.scrollHeight;
		await new Promise((resolve) => setTimeout(resolve, 200));
		if (up) {
			el.dispatchEvent(new WheelEvent('wheel', { deltaY: -up }));
			el.scrollTop -= up;
		}
		await new Promise((resolve) => setTimeout(resolve, 300));
		const anchor = [...document.querySelectorAll('[data-chat-input]')].at(-1);
		window.__frames = [];
		const tick = () => {
			window.__frames.push({ gap: el.scrollHeight - el.scrollTop - el.clientHeight, height: el.scrollHeight, anchor: anchor.getBoundingClientRect().top });
			window.__raf = requestAnimationFrame(tick);
		};
		window.__raf = requestAnimationFrame(tick);
	}, up);
	await page.evaluate(() => window.__chat.send('Next question please', { wait: 600, think: 600, ms: 400 }));
	return page.evaluate(() => {
		cancelAnimationFrame(window.__raf);
		return window.__frames;
	});
}

(async () => {
	const browser = await chromium.launch();
	const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });

	const pinned = await sendAndWatch(page, 0);
	for (let i = 1; i < pinned.length; i++) assert.ok(pinned[i].height >= pinned[i - 1].height - 40, `the page shrank by ${pinned[i - 1].height - pinned[i].height}px in one frame`);

	const reading = await sendAndWatch(page, 300);
	const moved = Math.max(...reading.map((frame) => Math.abs(frame.anchor - reading[0].anchor)));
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
