const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');

function luminance(rgb) {
	return rgb.reduce((total, channel, index) => {
		const srgb = channel / 255;
		return total + [0.2126, 0.7152, 0.0722][index] * (srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4);
	}, 0);
}

function contrast(a, b) {
	const [dark, light] = [luminance(a), luminance(b)].sort((first, second) => first - second);
	return (light + 0.05) / (dark + 0.05);
}

async function checkDrag(page, slider, changes) {
	const { x, y, width, height } = await slider.boundingBox();
	const thumb = slider.locator('..').locator('.model-effort-thumb');
	const halfThumb = (await thumb.boundingBox()).width / 2;
	const at = (part) => x + halfThumb + part * (width - 2 * halfThumb);
	const center = (box) => box.x + box.width / 2;
	await page.emulateMedia({ reducedMotion: 'no-preference' });
	await slider.evaluate((input) => {
		input.parentElement.addEventListener('transitionrun', (event) => {
			if (event.propertyName === 'transform') input.dataset.thumbAnimated = 'true';
		});
	});
	await page.mouse.move(at(0), y + height / 2);
	await page.mouse.down();
	for (const part of [0.15, 0.42, 0.32]) {
		await page.mouse.move(at(part), y + height / 2);
		assert(Math.abs(center(await thumb.boundingBox()) - at(part)) < 2, 'The thumb follows the pointer between ticks, including on reversal');
		const fill = slider.locator('..').locator('.model-effort-fill');
		const fillPart = await fill.evaluate((node) => Number(node.style.getPropertyValue('--effort-drag-position')));
		assert(Math.abs(at(fillPart) - at(part)) < 2, 'The fill moves with the thumb');
		const preview = part < 0.25 ? 'Off' : 'Low';
		assert.equal(await slider.getAttribute('aria-valuetext'), preview);
		assert((await slider.locator('../..').innerText()).includes(preview), 'Thinking previews the nearest level');
		assert.equal(changes.length, 0, 'Dragging does not persist intermediate values');
	}
	const saved = page.waitForResponse((response) => response.request().method() === 'PATCH' && response.url().endsWith('/api/sessions/perf-task'));
	await page.mouse.up();
	await page.waitForFunction(() => document.querySelector('input[data-thumb-animated="true"][aria-valuetext="Low"]'));
	await page.waitForFunction(() => document.querySelector('.model-effort-thumb-motion').getAnimations().length === 0);
	assert(Math.abs(center(await thumb.boundingBox()) - at(0.5)) < 2, 'The thumb animates to the center tick');
	await saved;
	assert.deepEqual(changes, ['low']);

	await page.emulateMedia({ reducedMotion: 'reduce' });
	await page.mouse.click(at(1), y + height / 2);
	await page.waitForFunction(() => document.querySelector('input[type="range"][aria-valuetext="High"]'));
	assert.equal(await thumb.evaluate((node) => getComputedStyle(node.parentElement).transitionDuration), '0s');
	assert(Math.abs(center(await thumb.boundingBox()) - at(1)) < 2, 'Reduced motion lands directly on the tick');
	await page.keyboard.press('ArrowDown');
	await page.waitForFunction(() => document.querySelector('input[type="range"][aria-valuetext="Low"]'));
	await page.keyboard.press('ArrowUp');
	await page.waitForFunction(() => document.querySelector('input[type="range"][aria-valuetext="High"]'));
}

async function checkEscapeCancelsDrag(page, slider, changes) {
	await page.emulateMedia({ reducedMotion: 'no-preference' });
	const thumb = slider.locator('..').locator('.model-effort-thumb');
	const hitArea = slider.locator('..').locator('.model-effort-hit');
	const track = await slider.boundingBox();
	const handle = await thumb.boundingBox();
	const y = track.y + track.height / 2;
	await hitArea.evaluate((node) => {
		node.addEventListener('pointerdown', (event) => { node.dataset.testPointer = String(event.pointerId); }, { once: true });
	});
	const hasCapture = () => hitArea.evaluate((node) => node.hasPointerCapture(Number(node.dataset.testPointer)));
	await page.mouse.move(handle.x + handle.width / 2, y);
	await page.mouse.down();
	await page.mouse.move(track.x + track.width - handle.width / 2, y);
	assert(await hasCapture(), 'The active drag captures the pointer');
	const trigger = page.getByRole('button', { name: /^Model and reasoning/ });
	await page.keyboard.press('Escape');
	const stillCaptured = await hasCapture();
	await page.mouse.up();
	await slider.waitFor({ state: 'detached' });
	assert.deepEqual(changes, [], 'Releasing during the exit animation does not persist the previewed effort');
	assert.equal(stillCaptured, false, 'Closing releases capture before the pointer is lifted');
	assert.equal(await trigger.getAttribute('aria-expanded'), 'false');
	assert(await trigger.evaluate((node) => node === document.activeElement), 'Escape restores focus to the model picker trigger');
	await trigger.click();
	await slider.waitFor();
	assert.equal(await slider.getAttribute('aria-valuetext'), 'Off', 'Reopening shows the unchanged effort');
	await slider.evaluate(async (node) => {
		const picker = node.closest('[role="dialog"]');
		await Promise.all(picker.getAnimations().map((animation) => animation.finished));
	});
}

// Run against ui:fixture: node scripts/ui/thinking-slider-contrast.cjs <url>.
async function check() {
	const url = process.argv[2];
	assert(url, 'Pass the running UI fixture URL');
	const browser = await chromium.launch({ executablePath: process.env.PERF_CHROMIUM });
	try {
		const failures = [];
		for (const colorScheme of ['dark', 'light']) {
			const page = await browser.newPage({ viewport: { width: 320, height: 720 }, colorScheme, reducedMotion: 'reduce' });
			const changes = [];
			await page.route('**/api/sessions/perf-task', async (route) => {
				if (route.request().method() !== 'PATCH') return route.continue();
				const change = route.request().postDataJSON();
				changes.push(change.reasoning);
				const response = await route.fetch();
				await route.fulfill({ response, json: { ...await response.json(), ...change } });
			});
			await page.route('**/api/models', async (route) => {
				const response = await route.fetch();
				const catalog = await response.json();
				catalog.models.find((model) => model.id === catalog.default).defaultReasoning = 'off';
				await route.fulfill({ response, json: catalog });
			});
			await page.goto(new URL('/agents/perf-task?turns=0', url).href);
			await page.getByRole('button', { name: /^Model and reasoning: .+, reasoning Off$/ }).click();
			const slider = page.getByRole('slider', { name: 'Thinking' });
			await slider.waitFor();
			assert.equal(await slider.getAttribute('aria-valuetext'), 'Off');
			const section = await slider.locator('../..').boundingBox();
			// The same picker fixture measured 60px with the pre-redesign effort bars.
			assert(section.height <= 57, `The Thinking section, including its label and padding, is at most 57px tall (was ${section.height}px)`);
			const { x, y, width, height } = await slider.locator('..').locator('.model-effort-rail').boundingBox();
			assert(height < 28 && (await slider.boundingBox()).height >= 24, 'Shorter visual rail retains a 24px hit target');
			const sampleX = Math.round(x + width / 2);
			const sampleTop = Math.round(y);
			const sampleBottom = Math.round(y + height);
			async function pixels() {
				const strip = await page.screenshot({ clip: { x: sampleX, y: sampleTop - 8, width: 1, height: sampleBottom - sampleTop + 17 }, scale: 'css' });
				return page.evaluate(async (base64) => {
					const image = new Image();
					image.src = `data:image/png;base64,${base64}`;
					await image.decode();
					const canvas = document.createElement('canvas');
					canvas.height = image.height;
					const context = canvas.getContext('2d');
					context.drawImage(image, 0, 0);
					return Array.from({ length: image.height }, (_, row) => Array.from(context.getImageData(0, row, 1, 1).data).slice(0, 3));
				}, strip.toString('base64'));
			}
			const resting = await pixels();
			const popover = resting.at(-1);
			const rail = contrast(resting[8], popover);
			const railInterior = contrast(resting[8], resting[10]);
			for (let tab = 0; tab < 8 && !(await slider.evaluate((node) => node === document.activeElement)); tab++) await page.keyboard.press('Tab');
			assert(await slider.evaluate((node) => node.matches(':focus-visible')), 'Tab gives the slider keyboard focus');
			const focused = await pixels();
			const focus = Math.max(...focused.slice(0, 8).map((pixel) => contrast(pixel, popover)));
			console.log(`${colorScheme}: section ${section.height}px, rail ${rail.toFixed(2)}:1, focus ${focus.toFixed(2)}:1`);
			if (rail < 3) failures.push(`${colorScheme} rail below 3:1`);
			if (railInterior < 3) failures.push(`${colorScheme} rail below 3:1 against its interior`);
			if (focus < 3) failures.push(`${colorScheme} focus below 3:1`);
			if (colorScheme === 'dark') {
				await checkEscapeCancelsDrag(page, slider, changes);
				await checkDrag(page, slider, changes);
			}
			await page.close();
		}
		assert.deepEqual(failures, []);
	} finally {
		await browser.close();
	}
}

check().catch((error) => {
	console.error(error);
	process.exitCode = 1;
});
