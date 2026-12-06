import { readFileSync, realpathSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';

export interface BundleBudget {
	maxJsFiles: number;
	maxJsGzipKb: number;
	maxCssGzipKb: number;
	forbiddenChunks: readonly string[];
}

export interface MeasuredAsset {
	path: string;
	rawBytes: number;
	gzipBytes: number;
}

export interface BudgetEvaluation {
	ok: boolean;
	jsFiles: MeasuredAsset[];
	cssFiles: MeasuredAsset[];
	totalJsRawKb: number;
	totalJsGzipKb: number;
	totalCssRawKb: number;
	totalCssGzipKb: number;
	errors: string[];
}

export const DEFAULT_BUNDLE_BUDGET: BundleBudget = {
	maxJsFiles: 6,
	maxJsGzipKb: 270,
	maxCssGzipKb: 40,
	forbiddenChunks: [
		'markdown',
		'pierre-diffs',
		'terminal-tab',
		'computer-tab',
		'katex',
		'cytoscape',
		'provider-logos',
		'file-view',
		'FileDiff',
		'highlights',
		'wasm',
		'project-sidebar-body',
		'project-icon-picker',
	],
};

const ASSET_REF = /(?:src|href)="(\/assets\/[^"]+\.(?:js|css))"/g;

export function extractEntryAssets(html: string): { js: string[]; css: string[] } {
	const seen = new Set<string>();
	const js: string[] = [];
	const css: string[] = [];
	for (const match of html.matchAll(ASSET_REF)) {
		const ref = match[1];
		if (!ref || seen.has(ref)) continue;
		seen.add(ref);
		if (ref.endsWith('.js')) js.push(ref);
		else css.push(ref);
	}
	return { js, css };
}

export function evaluateBundleBudget(
	html: string,
	readAsset: (assetPath: string) => Uint8Array,
	budget: BundleBudget = DEFAULT_BUNDLE_BUDGET,
): BudgetEvaluation {
	const refs = extractEntryAssets(html);
	const measure = (assetPath: string): MeasuredAsset => {
		const bytes = readAsset(assetPath);
		return {
			path: assetPath,
			rawBytes: bytes.byteLength,
			gzipBytes: gzipSync(bytes, { level: 9 }).byteLength,
		};
	};
	const jsFiles = refs.js.map(measure);
	const cssFiles = refs.css.map(measure);

	const totalJsRawKb = jsFiles.reduce((sum, file) => sum + file.rawBytes, 0) / 1024;
	const totalJsGzipKb = jsFiles.reduce((sum, file) => sum + file.gzipBytes, 0) / 1024;
	const totalCssRawKb = cssFiles.reduce((sum, file) => sum + file.rawBytes, 0) / 1024;
	const totalCssGzipKb = cssFiles.reduce((sum, file) => sum + file.gzipBytes, 0) / 1024;

	const errors: string[] = [];
	if (jsFiles.length === 0) {
		errors.push('No Home entry JS assets were found in dist/client/index.html.');
	}
	if (jsFiles.length > budget.maxJsFiles) {
		errors.push(`Home entry JS file count (${jsFiles.length}) exceeds budget (${budget.maxJsFiles}).`);
	}
	if (totalJsGzipKb > budget.maxJsGzipKb) {
		errors.push(`Home entry JS gzip (${totalJsGzipKb.toFixed(2)} KB) exceeds budget (${budget.maxJsGzipKb} KB).`);
	}
	if (totalCssGzipKb > budget.maxCssGzipKb) {
		errors.push(`Home entry CSS gzip (${totalCssGzipKb.toFixed(2)} KB) exceeds budget (${budget.maxCssGzipKb} KB).`);
	}

	for (const file of jsFiles) {
		const name = basename(file.path).toLowerCase();
		for (const token of budget.forbiddenChunks) {
			if (name.includes(token.toLowerCase())) {
				errors.push(`Forbidden heavy chunk loaded in Home entry: ${file.path} (matched "${token}").`);
			}
		}
	}

	return {
		ok: errors.length === 0,
		jsFiles,
		cssFiles,
		totalJsRawKb,
		totalJsGzipKb,
		totalCssRawKb,
		totalCssGzipKb,
		errors,
	};
}

export function checkDistBundleBudget(distDir = resolve(process.cwd(), 'dist/client'), budget: BundleBudget = DEFAULT_BUNDLE_BUDGET): BudgetEvaluation {
	const html = readFileSync(join(distDir, 'index.html'), 'utf8');
	return evaluateBundleBudget(
		html,
		(assetPath) => readFileSync(join(distDir, assetPath.replace(/^\/+/, ''))),
		budget,
	);
}

function isMainModule(): boolean {
	if (!process.argv[1]) return false;
	try {
		return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
	} catch {
		return false;
	}
}

if (isMainModule()) {
	const result = checkDistBundleBudget();
	console.log(`Bundle budget check: ${result.jsFiles.length} JS files (${result.totalJsRawKb.toFixed(2)} KB raw, ${result.totalJsGzipKb.toFixed(2)} KB gzip), ${result.cssFiles.length} CSS file(s) (${result.totalCssGzipKb.toFixed(2)} KB gzip).`);
	for (const file of result.jsFiles) {
		console.log(`  JS  ${file.path} — ${(file.rawBytes / 1024).toFixed(2)} KB raw / ${(file.gzipBytes / 1024).toFixed(2)} KB gzip`);
	}
	for (const file of result.cssFiles) {
		console.log(`  CSS ${file.path} — ${(file.rawBytes / 1024).toFixed(2)} KB raw / ${(file.gzipBytes / 1024).toFixed(2)} KB gzip`);
	}
	if (!result.ok) {
		for (const error of result.errors) console.error(`ERROR: ${error}`);
		process.exitCode = 1;
	}
}
