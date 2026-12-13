const assert = require('node:assert/strict');
const { mkdtempSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { basename, join } = require('node:path');
const { unzipSync } = require('fflate');
const { chromium } = require('playwright-core');
const { readSkill } = require('../../src/core/plugins.ts');

async function check() {
	const url = process.argv[2];
	assert(url, 'Pass the running UI fixture URL');
	const browser = await chromium.launch({ channel: 'chromium', executablePath: process.env.PERF_CHROMIUM });
	const folder = mkdtempSync(join(tmpdir(), 'invalid-skill-'));
	try {
		const dir = basename(folder);
		const path = `${dir}.zip`;
		writeFileSync(join(folder, 'SKILL.md'), `---\nname: ${'invalid'.repeat(350)}\ndescription: Test skill\n---\n`);
		const page = await browser.newPage({ viewport: { width: 390, height: 700 }, reducedMotion: 'reduce' });
		let uploaded;
		await page.route('**/api/artifacts?name=*', async (route) => {
			assert.equal(new URL(route.request().url()).searchParams.get('name'), path);
			uploaded = unzipSync(route.request().postDataBuffer());
			await route.fulfill({ json: { path, sessionId: 'added-files' } });
		});
		const instructions = 'A skill file starts with ---, then name: and description: lines, then --- again.';
		await page.route('**/api/artifacts/skill', async (route) => {
			assert.deepEqual(route.request().postDataJSON(), { path });
			const why = await readSkill({ paths: Object.keys(uploaded), read: async (name) => uploaded[name] ?? null }, dir);
			assert.equal(typeof why, 'string');
			await route.fulfill({ status: 400, json: { error: `${path} cannot be installed as a skill: ${why}. ${instructions}` } });
		});
		await page.goto(new URL('/artifacts', url).href);
		const apps = page.getByRole('region', { name: 'Apps', exact: true });
		await apps.waitFor();
		const galleryHeight = () => apps.evaluate((section) => section.parentElement.clientHeight);
		const initialHeight = await galleryHeight();
		assert(initialHeight > 0);
		await page.locator('input[webkitdirectory]').setInputFiles(folder);
		const status = page.getByRole('status', { name: 'Artifact upload status' });
		await status.getByText(instructions, { exact: false }).waitFor();
		const height = await galleryHeight();
		assert(height >= initialHeight / 2, `Gallery has ${height}px left after the error (started at ${initialHeight}px)`);

		await status.focus();
		await page.keyboard.press('End');
		await page.waitForFunction((ending) => {
			const notice = document.querySelector('[aria-label="Artifact upload status"]');
			const text = notice.firstChild;
			const range = document.createRange();
			range.setStart(text, text.length - ending.length);
			range.setEnd(text, text.length);
			const rect = range.getBoundingClientRect();
			const visible = notice.getBoundingClientRect();
			return rect.top >= visible.top && rect.bottom <= Math.min(visible.bottom, window.innerHeight);
		}, instructions);
		console.log(`Long skill error scrolls to its instructions; the gallery retains ${height}px at 390×700.`);
	} finally {
		rmSync(folder, { recursive: true, force: true });
		await browser.close();
	}
}

check().catch((error) => {
	console.error(error);
	process.exitCode = 1;
});
