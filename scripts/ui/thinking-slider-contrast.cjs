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

// Run against ui:fixture: node scripts/ui/thinking-slider-contrast.cjs <url>.
async function check() {
	const url = process.argv[2];
	assert(url, 'Pass the running UI fixture URL');
	const browser = await chromium.launch({ executablePath: process.env.PERF_CHROMIUM });
	try {
		const failures = [];
		for (const colorScheme of ['dark', 'light']) {
			const page = await browser.newPage({ viewport: { width: 320, height: 720 }, colorScheme, reducedMotion: 'reduce' });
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
			const { x, y, width, height } = await slider.boundingBox();
			const sampleX = Math.round(x + width / 2);
			const sampleTop = Math.round(y);
			const sampleBottom = Math.round(y + height);
			async function pixels() {
				const strip = await page.screenshot({ clip: { x: sampleX, y: sampleTop - 6, width: 1, height: sampleBottom - sampleTop + 13 }, scale: 'css' });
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
			const rail = contrast(resting[6], popover);
			const railInterior = contrast(resting[6], resting[9]);
			for (let tab = 0; tab < 8 && !(await slider.evaluate((node) => node === document.activeElement)); tab++) await page.keyboard.press('Tab');
			assert(await slider.evaluate((node) => node.matches(':focus-visible')), 'Tab gives the slider keyboard focus');
			const focused = await pixels();
			const focus = Math.max(...focused.slice(0, 6).map((pixel) => contrast(pixel, popover)));
			console.log(`${colorScheme}: rail ${rail.toFixed(2)}:1, focus ${focus.toFixed(2)}:1`);
			if (rail < 3) failures.push(`${colorScheme} rail below 3:1`);
			if (railInterior < 3) failures.push(`${colorScheme} rail below 3:1 against its interior`);
			if (focus < 3) failures.push(`${colorScheme} focus below 3:1`);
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
