const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');
const { viewerModuleSource, viewerVideoPaths } = require('./artifact-fixture.ts');

const names = viewerVideoPaths.map((path) => path.split('/').pop());

async function ready(video) {
	await video.waitFor({ state: 'visible' });
	const player = await video.elementHandle();
	await video.page().waitForFunction((element) => element.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA, player);
	assert(await video.evaluate((player) => player.controls && player.paused && player.duration > 5));
}

async function toggle(video) {
	// Chromium's native play/pause button at the bottom left of the controls.
	const { height } = await video.boundingBox();
	await video.click({ position: { x: 28, y: height - 28 } });
}

async function check() {
	const url = process.argv[2];
	assert(url, 'Pass the running UI fixture URL');
	const browser = await chromium.launch({ channel: 'chromium', executablePath: process.env.PERF_CHROMIUM });
	try {
		const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce', colorScheme: 'dark' });
		page.setDefaultTimeout(5000);
		let mediaRequests = 0;
		let ffmpegRequests = 0;
		page.on('request', (request) => {
			if (request.resourceType() === 'media') mediaRequests++;
			if (request.url().includes('ffmpeg-core.wasm')) ffmpegRequests++;
		});
		await page.goto(new URL('/agents/perf-task?turns=0&video', url).href);
		const cards = page.getByRole('list', { name: 'Files from this reply' });
		const openCard = (index) => cards.getByText(names[index], { exact: true }).click();
		await cards.waitFor();
		assert.equal(mediaRequests, 0, 'Thumbnails do not fetch videos');
		const [response] = await Promise.all([
			page.waitForResponse((result) => new URL(result.url()).searchParams.get('path') === viewerVideoPaths[0]),
			openCard(0),
		]);
		assert.equal(response.status(), 206);
		assert.equal(response.headers()['content-type'], 'video/webm');
		const viewer = page.getByRole('complementary', { name: `Viewing ${names[0]}` });
		const video = viewer.locator('video');
		await ready(video);
		assert.equal(await viewer.locator('xpath=ancestor::*[contains(@class, "sg-workspace-body")]').count(), 1);
		await toggle(video);
		await page.waitForFunction(() => document.querySelector('video')?.currentTime > 0.15);
		await toggle(video);
		assert(await video.evaluate((player) => player.paused));
		const { width, height } = await video.boundingBox();
		await video.click({ position: { x: width * 2 / 3, y: height - 23 } });
		const webm = await video.elementHandle();
		await page.waitForFunction((player) => !player.seeking && Math.abs(player.currentTime - 4) < 0.25, webm);
		if (process.argv[3]) await page.screenshot({ path: process.argv[3] });

		await viewer.getByRole('button', { name: 'Next file' }).click();
		const mp4 = page.getByRole('complementary', { name: `Viewing ${names[1]}` });
		await ready(mp4.locator('video'));
		await mp4.getByRole('button', { name: 'Close' }).click();
		const showWorkspace = page.getByRole('button', { name: 'Show workspace', exact: true });
		if (await showWorkspace.isVisible()) await showWorkspace.click();
		await page.getByRole('navigation', { name: 'Open a panel' }).getByRole('button', { name: 'Library', exact: true }).click();
		const workspace = page.locator('.sg-workspace-body');
		await workspace.getByText('videos', { exact: true }).click();
		await workspace.getByRole('button', { name: names[0], exact: true }).click();
		const libraryVideo = workspace.locator('video');
		await ready(libraryVideo);
		await toggle(libraryVideo);
		const playing = await libraryVideo.elementHandle();
		assert(!(await playing.evaluate((player) => player.paused)));
		await openCard(1);
		await ready(mp4.locator('video'));
		await page.waitForFunction((player) => player.paused, playing);

		await page.setViewportSize({ width: 320, height: 740 });
		await mp4.locator('video').waitFor({ state: 'visible' });
		const box = await mp4.locator('video').boundingBox();
		assert(box.x >= 0 && box.x + box.width <= 320 && box.y + box.height <= 740, 'The video and controls fit inside the mobile viewer');

		await page.setViewportSize({ width: 1440, height: 900 });
		await page.goto(new URL('/artifacts', url).href);
		await page.getByRole('link', { name: new RegExp(`${names[0]}, video from`) }).click();
		const videoSheet = page.getByRole('complementary', { name: `${names[0]}, picked` });
		await ready(videoSheet.locator('video'));
		await videoSheet.getByRole('button', { name: 'Close', exact: true }).click();
		const moduleCard = page.getByRole('link', { name: /^build\.mts, .* from / });
		await moduleCard.waitFor();
		assert.match(await moduleCard.getAttribute('aria-label'), /^build\.mts, code from /);
		await moduleCard.click();
		const moduleSheet = page.getByRole('complementary', { name: 'build.mts, picked' });
		await moduleSheet.waitFor();
		assert.equal(await moduleSheet.locator('video').count(), 0);
		assert.equal(await moduleSheet.getByRole('button', { name: 'Prepare video' }).count(), 0);
		await moduleSheet.getByRole('link', { name: 'Open', exact: true }).click();
		await page.locator('pre code').filter({ hasText: viewerModuleSource }).waitFor();
		assert.equal(await page.locator('video').count(), 0);
		await page.goto(new URL('/agents/perf-task?turns=0&video', url).href);
		await openCard(2);
		const avi = page.getByRole('complementary', { name: `Viewing ${names[2]}` });
		const prepare = avi.getByRole('button', { name: 'Prepare video' });
		await prepare.waitFor();
		assert.equal(ffmpegRequests, 0, 'The converter is never loaded before Prepare video');
		await prepare.click();
		page.setDefaultTimeout(30_000);
		const converted = avi.locator('video[src^="blob:"]');
		await ready(converted);
		await toggle(converted);
		const prepared = await converted.elementHandle();
		await page.waitForFunction((player) => player.currentTime > 0.15 && player.videoWidth > 0, prepared);
		console.log('Video playback passed: WebM and MP4 natively, AVI after preparation, play/pause and seeking, Library, Artifacts, 320px layout, and .mts kept as source.');
	} finally {
		await browser.close();
	}
}

check().catch((error) => {
	console.error(error);
	process.exitCode = 1;
});
