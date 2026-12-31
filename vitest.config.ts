import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

const UI_TEST_DIR = path.resolve(import.meta.dirname, 'tests/ui');
const NEEDS_ISOLATION = /\bvi\.mock\s*\(|\bvi\.stubGlobal\s*\(|\bObject\.defineProperty\s*\(\s*(?:window|globalThis|document|navigator)\b/;
/** Pure files that still mutate module-level state and cannot safely share a worker. */
const FORCE_ISOLATED = new Set<string>([]);

function listUiTests(dir: string, root = import.meta.dirname): string[] {
	const found: string[] = [];
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) found.push(...listUiTests(full, root));
		else if (entry.name.endsWith('.test.tsx')) found.push(path.relative(root, full).split(path.sep).join('/'));
	}
	return found.sort();
}

const allUiTests = listUiTests(UI_TEST_DIR);
const isolatedTests: string[] = [];
const sharedTests: string[] = [];
for (const file of allUiTests) {
	if (FORCE_ISOLATED.has(file) || NEEDS_ISOLATION.test(readFileSync(path.resolve(import.meta.dirname, file), 'utf8'))) {
		isolatedTests.push(file);
	} else {
		sharedTests.push(file);
	}
}

/** React component tests, in a simulated DOM. Server tests run with `npm test`. */
export default defineConfig({
	plugins: [react()],
	resolve: { alias: { '@': new URL('./src/web', import.meta.url).pathname } },
	test: {
		environment: 'happy-dom',
		// Threads start faster than the default child processes: 39 s against 43 s for the suite on 4 cores.
		pool: 'threads',
		// Frames (an agent's page, live) stay empty: there is no server behind them here.
		environmentOptions: { happyDOM: { settings: { disableIframePageLoading: true } } },
		setupFiles: ['tests/ui/setup.ts'],
		projects: [
			{ extends: true, test: { name: 'ui-shared', isolate: false, include: sharedTests } },
			{ extends: true, test: { name: 'ui-isolated', isolate: true, include: isolatedTests } },
		],
	},
});

