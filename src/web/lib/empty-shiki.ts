/**
 * Empty stub for unused `shiki` subpaths dynamically referenced by `@pierre/diffs`.
 * Anton always configures `preferredHighlighter: 'highlights'`, so Shiki is never invoked at runtime.
 */
export const bundledLanguages: Record<string, unknown> = {};
export const bundledThemes: Record<string, unknown> = {};
export const INITIAL = {};
export const EncodedTokenMetadata = {};

export function createCssVariablesTheme() {
	return { name: 'css-variables', type: 'dark', settings: [] };
}

export async function createHighlighterCore() {
	throw new Error('Shiki highlighter is disabled in this build (Anton uses @pierre/highlights).');
}

export function createJavaScriptRegexEngine() {
	return {};
}

export async function createOnigurumaEngine() {
	return {};
}

export default {};
