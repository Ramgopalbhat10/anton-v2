import { type DiffsTheme, type FileDiffContentsLoader, type FileDiffMetadata, parsePatchFiles, registerCustomTheme } from '@pierre/diffs';
import { WorkerPoolContextProvider, useWorkerPool } from '@pierre/diffs/react';
import { createElement, Fragment, type ReactNode, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import type { DiffFileContents } from '@/lib/api/workspace';
import type { FileDiff } from '@/lib/diff';
import { createAuraZedTheme, hashText } from '@/lib/highlight';

export const AURA_DIFF_THEMES = { dark: 'aura-dark', light: 'aura-light' } as const;

let themesRegistered = false;

function makeDiffsTheme(appearance: 'dark' | 'light'): DiffsTheme {
	return {
		name: appearance === 'light' ? 'aura-light' : 'aura-dark',
		type: appearance,
		fg: 'var(--syntax-variable)',
		bg: 'var(--bg-surface)',
		colors: {
			'editor.foreground': 'var(--syntax-variable)',
			'editor.background': 'var(--bg-surface)',
		},
		zed: createAuraZedTheme(appearance),
	};
}

/** Registers Aura dark and light Zed-backed themes once on the main thread before workers initialize. */
export function ensureAuraDiffThemes(): void {
	if (themesRegistered) return;
	themesRegistered = true;
	for (const appearance of ['dark', 'light'] as const) {
		const theme = makeDiffsTheme(appearance);
		registerCustomTheme(theme.name, () => Promise.resolve(theme), 'diffs');
	}
}

export const ANTON_DIFF_UNSAFE_CSS = `
/* The diff's horizontal scroll lives in the shadow root, which document scrollbar rules never reach;
   mirror the app's own thin-scrollbar treatment so both axes match. */
* {
	scrollbar-color: var(--line-strong) transparent;
	scrollbar-width: thin;
}
::-webkit-scrollbar {
	width: 10px;
	height: 10px;
}
::-webkit-scrollbar-thumb {
	background: var(--bg-active);
	border-radius: 999px;
	border: 3px solid transparent;
	background-clip: content-box;
}
::-webkit-scrollbar-track {
	background: transparent;
}
[data-separator='line-info'] {
	font-size: var(--fs-11);
	font-variant-numeric: tabular-nums;
}
[data-separator='line-info'][data-expand-index] {
	--diffs-bg-separator: var(--diff-context-bg);
}
[data-separator='line-info'] [data-separator-wrapper] {
	background-color: var(--diffs-bg-separator);
}
[data-separator='line-info'] [data-separator-content],
[data-separator='line-info'] [data-separator-wrapper] {
	border-radius: 0;
}
[data-separator='line-info'] [data-separator-content] {
	color: var(--text-3);
	padding-inline: 10px;
}
[data-separator='line-info'] [data-anton-context] {
	box-sizing: border-box;
	display: flex;
	gap: 2px;
	padding-inline: 4px;
	container-type: inline-size;
}
/* Wrapped split diffs use a shared grid, so the left gutter's absolute wrapper needs the half-pane width. */
[data-diff-type='split'][data-overflow='wrap'] {
	container-type: inline-size;
}
[data-diff-type='split'][data-overflow='wrap'] [data-deletions] [data-gutter] [data-separator='line-info'] [data-separator-wrapper] {
	width: 50cqi;
}
[data-diff-type='split'][data-overflow='scroll'] [data-deletions] [data-gutter] [data-separator='line-info'] [data-separator-wrapper] {
	width: 100cqi;
}
[data-anton-context] button[data-expand-button] {
	appearance: none;
	display: flex;
	align-items: center;
	align-self: center;
	justify-content: center;
	gap: 4px;
	min-width: var(--h-sm);
	height: var(--h-sm);
	box-sizing: border-box;
	padding-inline: 5px;
	border: 0;
	border-radius: var(--r-4);
	background: transparent;
	color: var(--diff-context-text);
	font: inherit;
	white-space: nowrap;
}
[data-anton-context] button[data-expand-button]:hover {
	background: var(--diff-context-hover);
}
[data-anton-context] button[data-expand-button]:focus-visible {
	outline: none;
	box-shadow: var(--focus-inset);
}
[data-anton-context] [data-icon] {
	width: 14px;
	height: 14px;
	flex: none;
}
@container (max-width: 246px) {
	[data-anton-context] [data-context-step] { display: none; }
}
/* Pierre normally mixes solid hues into the base. Aura's diff tokens are already tinted. */
[data-background] :is([data-line], [data-no-newline], [data-column-number], [data-gutter-buffer]):is([data-line-type='change-addition'], [data-line-type='change-deletion']) {
	--mix-light: 0%;
	--mix-dark: 0%;
}
[data-indicators='bars'] [data-column-number]:is([data-line-type='change-addition'], [data-line-type='change-deletion'])::before {
	width: 3px;
}
[data-indicators='bars'] [data-column-number][data-line-type='change-deletion']::before {
	background-image: linear-gradient(to bottom, var(--diffs-deletion-base) 75%, transparent 75%);
	background-size: 100% 5px;
}
[data-diff]:not([data-indicators='classic']) :is([data-line], [data-no-newline]) {
	padding-inline-start: 1.5ch;
}
[data-diff-span] {
	border-radius: var(--r-2);
}
[data-line][tabindex='-1']:focus-visible {
	outline: none;
	box-shadow: var(--focus-inset);
}
[data-diff-type='split'] [data-additions] {
	border-left: 1px solid var(--line);
}
[data-diff-type='split'] [data-deletions] {
	border-right: 0;
}
[data-gutter-utility-slot] {
	align-items: center;
}
`;

/** DiffList draws the code's sideways scrollbar itself (StickyScrollbar), at the bottom of the view rather than the end of the file. */
export const ANTON_DIFF_LIST_UNSAFE_CSS = `${ANTON_DIFF_UNSAFE_CSS}
[data-code] {
	scrollbar-width: none;
}
[data-code]::-webkit-scrollbar {
	display: none;
}
`;

export const DIFF_CONTEXT_STEP = 5;

const contextFocus = new WeakMap<HTMLElement, { button: HTMLButtonElement; gap: string; line: number; hunkLine: number }>();
const CONTEXT_ROW = '[data-gutter]:not([data-additions] *) [data-separator="line-info"][data-expand-index] [data-separator-wrapper]';

/** Keep Pierre's delegated expansion, but give its shadow DOM controls real keyboard buttons and horizontal labels. */
export function prepareDiffContextControls(host: HTMLElement, onFocusRestored: (target: HTMLElement) => void): void {
	const root = host.shadowRoot;
	if (!root) return;
	for (const row of root.querySelectorAll<HTMLElement>(`${CONTEXT_ROW}:not([data-anton-context])`)) {
		const gap = row.parentElement!;
		const triggers = [...row.querySelectorAll<HTMLElement>('[data-expand-button]')];
		if (!triggers.length) continue;
		const whole = triggers.find((trigger) => trigger.hasAttribute('data-expand-all-button'));
		const count = row.querySelector('[data-unmodified-lines]')?.textContent?.match(/^([\d,]+) unmodified (lines?)$/);
		const remaining = count ? Number(count[1]!.replaceAll(',', '')) : undefined;
		const icon = row.querySelector('svg');
		const order = !whole ? triggers : remaining !== undefined && remaining <= DIFF_CONTEXT_STEP ? [whole] : [
			triggers.find((trigger) => trigger.hasAttribute('data-expand-up')),
			whole,
			triggers.find((trigger) => trigger.hasAttribute('data-expand-down')),
		];
		const controls = order
			.filter((trigger) => trigger !== undefined)
			.map((trigger) => {
				const button = document.createElement('button');
				button.type = 'button';
				for (const { name, value } of trigger.attributes) if (name.startsWith('data-')) button.setAttribute(name, value);
				const step = whole !== undefined && trigger !== whole;
				const direction = trigger.hasAttribute('data-expand-up') ? 'top' : 'bottom';
				const lines = `${DIFF_CONTEXT_STEP} lines`;
				const label = count ? `All ${count[1]} ${count[2]}` : whole ? 'Show all context' : 'Show more context';
				const accessibleLabel = step ? `Show ${lines} from the ${direction} of this gap` : count ? `Show all ${count[1]} unchanged ${count[2]}` : label;
				button.setAttribute('aria-label', accessibleLabel);
				button.title = accessibleLabel;
				if (!step && count) {
					button.removeAttribute('data-expand-down');
					button.removeAttribute('data-expand-up');
					button.setAttribute('data-expand-all-button', '');
				}
				if (icon) {
					const glyph = icon.cloneNode(true) as SVGElement;
					glyph.setAttribute('aria-hidden', 'true');
					glyph.querySelector('use')?.setAttribute('href', step ? '#diffs-icon-expand' : '#diffs-icon-expand-all');
					button.append(glyph);
				}
				const text = document.createElement('span');
				if (step) text.setAttribute('data-context-step', '');
				text.textContent = step ? lines : label;
				button.append(text);
				button.addEventListener('click', (event) => {
					if (event.detail !== 0 || root.activeElement !== button) return;
					// With leading context, Pierre anchors the viewport to the hunk below the gap, not the top of the file.
					const leading = gap.hasAttribute('data-separator-first');
					const sibling = leading ? 'nextElementSibling' : 'previousElementSibling';
					let adjacent = gap[sibling];
					while (adjacent && !adjacent.hasAttribute('data-column-number')) adjacent = adjacent[sibling];
					const hunkLine = Number(adjacent?.getAttribute('data-column-number') ?? 0);
					contextFocus.set(host, { button, gap: gap.dataset.expandIndex!, line: leading ? hunkLine - 1 : hunkLine + 1, hunkLine });
				});
				button.addEventListener('blur', (event) => {
					if (event.relatedTarget && contextFocus.get(host)?.button === button) contextFocus.delete(host);
				});
				return button;
			});
		row.setAttribute('data-anton-context', '');
		row.replaceChildren(...controls);
	}
	const previous = contextFocus.get(host);
	if (!previous || previous.button.isConnected) return;
	contextFocus.delete(host);
	// A rebuilt gap loses native focus; keep it on the same action or the revealed line nearest the hunk.
	if (document.activeElement !== document.body) return;
	const gap = root.querySelector(`[data-expand-index="${previous.gap}"] [data-anton-context]`);
	const action = previous.button.hasAttribute('data-expand-up') ? 'data-expand-up' : previous.button.hasAttribute('data-expand-down') ? 'data-expand-down' : 'data-expand-all-button';
	const replacement = gap?.querySelector<HTMLButtonElement>(`button[${action}]`) ?? gap?.querySelector<HTMLButtonElement>('button');
	if (replacement) {
		replacement.focus({ preventScroll: true });
		contextFocus.set(host, { ...previous, button: replacement });
		onFocusRestored(replacement);
		return;
	}
	const line = root.querySelector<HTMLElement>(`[data-line="${previous.line}"][data-line-type="context-expanded"]`)
		?? root.querySelector<HTMLElement>(`[data-line="${previous.hunkLine}"]`);
	if (line) {
		line.tabIndex = -1;
		line.focus({ preventScroll: true });
		onFocusRestored(line);
	}
}

export type DiffViewPrefs = {
	diffStyle: 'split' | 'unified';
	diffIndicators: 'bars' | 'classic' | 'none';
	lineDiffType: 'word-alt' | 'word' | 'char' | 'none';
	disableBackground: boolean;
	overflow: 'scroll' | 'wrap';
	disableLineNumbers: boolean;
};

const PREFS_KEY = 'anton.diff.prefs';

export const DEFAULT_DIFF_PREFS: DiffViewPrefs = {
	diffStyle: 'split',
	diffIndicators: 'bars',
	lineDiffType: 'word-alt',
	disableBackground: false,
	overflow: 'scroll',
	disableLineNumbers: false,
};

function sanitizePrefs(raw: unknown): DiffViewPrefs {
	if (!raw || typeof raw !== 'object') return DEFAULT_DIFF_PREFS;
	const value = raw as Partial<DiffViewPrefs>;
	return {
		diffStyle: value.diffStyle === 'unified' || value.diffStyle === 'split' ? value.diffStyle : DEFAULT_DIFF_PREFS.diffStyle,
		diffIndicators:
			value.diffIndicators === 'bars' || value.diffIndicators === 'classic' || value.diffIndicators === 'none'
				? value.diffIndicators
				: DEFAULT_DIFF_PREFS.diffIndicators,
		lineDiffType:
			value.lineDiffType === 'word-alt' ||
			value.lineDiffType === 'word' ||
			value.lineDiffType === 'char' ||
			value.lineDiffType === 'none'
				? value.lineDiffType
				: DEFAULT_DIFF_PREFS.lineDiffType,
		disableBackground: typeof value.disableBackground === 'boolean' ? value.disableBackground : DEFAULT_DIFF_PREFS.disableBackground,
		overflow: value.overflow === 'wrap' || value.overflow === 'scroll' ? value.overflow : DEFAULT_DIFF_PREFS.overflow,
		disableLineNumbers: typeof value.disableLineNumbers === 'boolean' ? value.disableLineNumbers : DEFAULT_DIFF_PREFS.disableLineNumbers,
	};
}

function readPrefs(): DiffViewPrefs {
	try {
		const raw = localStorage.getItem(PREFS_KEY);
		return raw === null ? DEFAULT_DIFF_PREFS : sanitizePrefs(JSON.parse(raw));
	} catch {
		return DEFAULT_DIFF_PREFS;
	}
}

let currentPrefs: DiffViewPrefs = readPrefs();
const prefsListeners = new Set<() => void>();

export function getDiffViewPrefs(): DiffViewPrefs {
	return currentPrefs;
}

export function setDiffViewPrefs(patch: Partial<DiffViewPrefs>): void {
	currentPrefs = sanitizePrefs({ ...currentPrefs, ...patch });
	try {
		localStorage.setItem(PREFS_KEY, JSON.stringify(currentPrefs));
	} catch {
		// Persistence is optional when storage is restricted.
	}
	for (const listener of prefsListeners) listener();
}

function subscribeDiffViewPrefs(listener: () => void) {
	prefsListeners.add(listener);
	return () => {
		prefsListeners.delete(listener);
	};
}

const getDiffViewPrefsServerSnapshot = () => DEFAULT_DIFF_PREFS;

export function useDiffViewPrefs(): DiffViewPrefs {
	return useSyncExternalStore(subscribeDiffViewPrefs, getDiffViewPrefs, getDiffViewPrefsServerSnapshot);
}

const MAX_DIFF_CACHE = 500;
const parsedDiffCache = new Map<string, FileDiffMetadata>();

/**
 * Reuses the exact `FileDiffMetadata` reference when a file's patch text has not changed
 * across live polling updates, keeping expanded state and worker caches intact.
 */
export function getCachedFileDiffMetadata(file: Pick<FileDiff, 'path'>, rawPatch: string): FileDiffMetadata | null {
	if (!rawPatch.trim()) return null;
	const hash = hashText(rawPatch);
	const key = `${file.path}\0${rawPatch.length}\0${hash}`;
	const existing = parsedDiffCache.get(key);
	if (existing) {
		// Refresh insertion order for simple LRU eviction.
		parsedDiffCache.delete(key);
		parsedDiffCache.set(key, existing);
		return existing;
	}
	const parsed = parsePatchFiles(rawPatch, { cacheKeyPrefix: `anton:${file.path}:${hash}` });
	const metadata = parsed[0]?.files[0] ?? null;
	if (!metadata) return null;
	if (parsedDiffCache.size >= MAX_DIFF_CACHE) {
		const oldest = parsedDiffCache.keys().next().value;
		if (oldest !== undefined) parsedDiffCache.delete(oldest);
	}
	parsedDiffCache.set(key, metadata);
	return metadata;
}

export const normalizeDiffLine = (text: string): string => text.replace(/\r?\n?$/, '');

/** Reads the single-line text at a 1-based line number on either side of a `FileDiffMetadata`. */
export function getLineTextFromDiff(fileDiff: FileDiffMetadata, side: 'deletions' | 'additions', lineNumber: number): string | null {
	if (lineNumber <= 0) return null;
	if (!fileDiff.isPartial) {
		const raw = (side === 'deletions' ? fileDiff.deletionLines : fileDiff.additionLines)[lineNumber - 1];
		return raw === undefined ? null : normalizeDiffLine(raw);
	}
	for (const hunk of fileDiff.hunks) {
		let delLine = hunk.deletionStart;
		let addLine = hunk.additionStart;
		for (const content of hunk.hunkContent) {
			if (content.type === 'context') {
				if (side === 'deletions' && lineNumber >= delLine && lineNumber < delLine + content.lines) {
					const raw = fileDiff.deletionLines[content.deletionLineIndex + (lineNumber - delLine)];
					return raw === undefined ? null : normalizeDiffLine(raw);
				}
				if (side === 'additions' && lineNumber >= addLine && lineNumber < addLine + content.lines) {
					const raw = fileDiff.additionLines[content.additionLineIndex + (lineNumber - addLine)];
					return raw === undefined ? null : normalizeDiffLine(raw);
				}
				delLine += content.lines;
				addLine += content.lines;
			} else {
				if (side === 'deletions' && lineNumber >= delLine && lineNumber < delLine + content.deletions) {
					const raw = fileDiff.deletionLines[content.deletionLineIndex + (lineNumber - delLine)];
					return raw === undefined ? null : normalizeDiffLine(raw);
				}
				if (side === 'additions' && lineNumber >= addLine && lineNumber < addLine + content.additions) {
					const raw = fileDiff.additionLines[content.additionLineIndex + (lineNumber - addLine)];
					return raw === undefined ? null : normalizeDiffLine(raw);
				}
				delLine += content.deletions;
				addLine += content.additions;
			}
		}
	}
	return null;
}

/** Checks that fetched old/new files still match the displayed patch hunks before hydrating collapsed context. */
export function filesMatchDiffMetadata(fileDiff: FileDiffMetadata, oldText: string, newText: string): boolean {
	const oldLines = oldText === '' ? [] : oldText.split(/(?<=\n)/);
	const newLines = newText === '' ? [] : newText.split(/(?<=\n)/);
	let delCursor = 0;
	let addCursor = 0;

	for (const hunk of fileDiff.hunks) {
		const delStart = hunk.deletionCount === 0 ? hunk.deletionStart : Math.max(hunk.deletionStart - 1, 0);
		const addStart = hunk.additionCount === 0 ? hunk.additionStart : Math.max(hunk.additionStart - 1, 0);
		const delGap = delStart - delCursor;
		const addGap = addStart - addCursor;
		if (delGap < 0 || delGap !== addGap) return false;
		if (delCursor + delGap > oldLines.length || addCursor + addGap > newLines.length) return false;
		for (let i = 0; i < delGap; i++) {
			if (normalizeDiffLine(oldLines[delCursor + i]!) !== normalizeDiffLine(newLines[addCursor + i]!)) return false;
		}
		delCursor = delStart;
		addCursor = addStart;

		for (const content of hunk.hunkContent) {
			if (content.type === 'context') {
				if (delCursor + content.lines > oldLines.length || addCursor + content.lines > newLines.length) return false;
				for (let i = 0; i < content.lines; i++) {
					const expectedDel = fileDiff.deletionLines[content.deletionLineIndex + i];
					const expectedAdd = fileDiff.additionLines[content.additionLineIndex + i];
					if (expectedDel === undefined || expectedAdd === undefined) return false;
					if (normalizeDiffLine(oldLines[delCursor + i]!) !== normalizeDiffLine(expectedDel)) return false;
					if (normalizeDiffLine(newLines[addCursor + i]!) !== normalizeDiffLine(expectedAdd)) return false;
				}
				delCursor += content.lines;
				addCursor += content.lines;
			} else {
				if (delCursor + content.deletions > oldLines.length || addCursor + content.additions > newLines.length) return false;
				for (let i = 0; i < content.deletions; i++) {
					const expectedDel = fileDiff.deletionLines[content.deletionLineIndex + i];
					if (expectedDel === undefined) return false;
					if (normalizeDiffLine(oldLines[delCursor + i]!) !== normalizeDiffLine(expectedDel)) return false;
				}
				for (let i = 0; i < content.additions; i++) {
					const expectedAdd = fileDiff.additionLines[content.additionLineIndex + i];
					if (expectedAdd === undefined) return false;
					if (normalizeDiffLine(newLines[addCursor + i]!) !== normalizeDiffLine(expectedAdd)) return false;
				}
				delCursor += content.deletions;
				addCursor += content.additions;
			}
		}
	}

	const delTail = oldLines.length - delCursor;
	const addTail = newLines.length - addCursor;
	if (delTail !== addTail) return false;
	for (let i = 0; i < delTail; i++) {
		if (normalizeDiffLine(oldLines[delCursor + i]!) !== normalizeDiffLine(newLines[addCursor + i]!)) return false;
	}
	return true;
}

/** Adapts Anton's `{ oldText, newText }` endpoint to `@pierre/diffs`'s `loadDiffFiles` loader. */
export function createDiffFilesLoader(
	fetchFiles: (input: { path: string; prevPath?: string }) => Promise<DiffFileContents>,
	options?: { onStale?: () => void },
): FileDiffContentsLoader {
	return async (fileDiff) => {
		const { oldText, newText } = await fetchFiles({ path: fileDiff.name, prevPath: fileDiff.prevName });
		if (fileDiff.type === 'rename-pure') {
			if (newText === null) throw new Error(`Could not load full file contents for ${fileDiff.name}`);
			return {
				oldFile: null,
				newFile: {
					name: fileDiff.name,
					contents: newText,
					cacheKey: `anton-file:${fileDiff.name}:${newText.length}:${hashText(newText)}`,
				},
			};
		}
		if (oldText === null || newText === null) {
			throw new Error(`Could not load full file contents for ${fileDiff.name}`);
		}
		if (!filesMatchDiffMetadata(fileDiff, oldText, newText)) {
			options?.onStale?.();
			throw new Error(options?.onStale ? 'File changed since this diff loaded. Refreshing diff…' : 'File changed since this diff loaded; refresh to expand context.');
		}
		const oldName = fileDiff.prevName ?? fileDiff.name;
		return {
			oldFile: {
				name: oldName,
				contents: oldText,
				cacheKey: `anton-file:${oldName}:${oldText.length}:${hashText(oldText)}`,
			},
			newFile: {
				name: fileDiff.name,
				contents: newText,
				cacheKey: `anton-file:${fileDiff.name}:${newText.length}:${hashText(newText)}`,
			},
		};
	};
}

/** Each line the diff's hunks show on one side, with its text. */
function shownLines(fileDiff: FileDiffMetadata, side: 'deletions' | 'additions'): Map<number, string> {
	const shown = new Map<number, string>();
	for (const hunk of fileDiff.hunks) {
		let delLine = hunk.deletionStart;
		let addLine = hunk.additionStart;
		for (const content of hunk.hunkContent) {
			const count = content.type === 'context' ? content.lines : side === 'deletions' ? content.deletions : content.additions;
			const start = side === 'deletions' ? delLine : addLine;
			const lines = side === 'deletions' ? fileDiff.deletionLines : fileDiff.additionLines;
			const index = side === 'deletions' ? content.deletionLineIndex : content.additionLineIndex;
			for (let at = 0; at < count; at++) {
				const raw = lines[index + at];
				if (raw !== undefined) shown.set(start + at, normalizeDiffLine(raw));
			}
			delLine += content.type === 'context' ? content.lines : content.deletions;
			addLine += content.type === 'context' ? content.lines : content.additions;
		}
	}
	return shown;
}

/**
 * Where a host comment whose line has since changed sits in today's diff: the shown line nearest its old number that still reads
 * `code` (the line it was left on), else its old number while the diff still shows it, else null for the top of the file.
 */
export function placeOutdatedComment(fileDiff: FileDiffMetadata, side: 'deletions' | 'additions', line: number, code?: string): number | null {
	const shown = shownLines(fileDiff, side);
	const wanted = code?.trim();
	if (wanted) {
		let best: number | null = null;
		for (const [number, text] of shown) {
			if (text.trim() === wanted && (best === null || Math.abs(number - line) < Math.abs(best - line))) best = number;
		}
		if (best !== null) return best;
	}
	return shown.has(line) ? line : null;
}

/** Maps a hovered diff line to a canonical review comment target (`old` only for removed lines or deleted files). */
/** The range's lines joined with newlines, or null when any line in it is not present in the diff. */
export function getRangeTextFromDiff(fileDiff: FileDiffMetadata, side: 'deletions' | 'additions', start: number, end: number): string | null {
	const lines: string[] = [];
	for (let line = start; line <= end; line++) {
		const text = getLineTextFromDiff(fileDiff, side, line);
		if (text === null) return null;
		lines.push(text);
	}
	return lines.join('\n');
}

export function resolveCommentTarget(
	fileDiff: FileDiffMetadata,
	side: 'deletions' | 'additions',
	lineNumber: number,
): { side: 'old' | 'new'; line: number } {
	if (side === 'additions') return { side: 'new', line: lineNumber };
	if (fileDiff.type === 'deleted') return { side: 'old', line: lineNumber };
	let delta = 0;
	for (const hunk of fileDiff.hunks) {
		if (!fileDiff.isPartial && lineNumber < hunk.deletionStart) {
			return { side: 'new', line: lineNumber + (hunk.additionStart - hunk.deletionStart) };
		}
		let delLine = hunk.deletionStart;
		let addLine = hunk.additionStart;
		for (const content of hunk.hunkContent) {
			if (content.type === 'context') {
				if (lineNumber >= delLine && lineNumber < delLine + content.lines) {
					return { side: 'new', line: addLine + (lineNumber - delLine) };
				}
				delLine += content.lines;
				addLine += content.lines;
			} else {
				if (lineNumber >= delLine && lineNumber < delLine + content.deletions) {
					return { side: 'old', line: lineNumber };
				}
				delLine += content.deletions;
				addLine += content.additions;
			}
		}
		delta = addLine - delLine;
	}
	if (!fileDiff.isPartial) return { side: 'new', line: lineNumber + delta };
	return { side: 'old', line: lineNumber };
}

export type DiffCommentTarget = {
	side: 'deletions' | 'additions';
	lineNumber: number;
};

/** Ordered list of visible diff lines that can receive inline review comments. */
export function getDiffCommentTargets(fileDiff: FileDiffMetadata): DiffCommentTarget[] {
	const targets: DiffCommentTarget[] = [];
	for (const hunk of fileDiff.hunks) {
		let delLine = hunk.deletionStart;
		let addLine = hunk.additionStart;
		for (const content of hunk.hunkContent) {
			if (content.type === 'context') {
				for (let offset = 0; offset < content.lines; offset++) {
					targets.push({ side: 'additions', lineNumber: addLine + offset });
				}
				delLine += content.lines;
				addLine += content.lines;
			} else {
				for (let offset = 0; offset < content.deletions; offset++) {
					targets.push({ side: 'deletions', lineNumber: delLine + offset });
				}
				for (let offset = 0; offset < content.additions; offset++) {
					targets.push({ side: 'additions', lineNumber: addLine + offset });
				}
				delLine += content.deletions;
				addLine += content.additions;
			}
		}
	}
	return targets;
}

function WorkerPoolOptionsSync({ lineDiffType }: { lineDiffType: DiffViewPrefs['lineDiffType'] }) {
	const workerPool = useWorkerPool();
	useEffect(() => {
		if (!workerPool) return;
		if (workerPool.getDiffRenderOptions().lineDiffType === lineDiffType) return;
		void workerPool.setRenderOptions({ lineDiffType });
	}, [workerPool, lineDiffType]);
	return null;
}

const DIFF_WORKER_POOL_OPTIONS = {
	workerFactory: () => new Worker(new URL('@pierre/diffs/worker/worker.js', import.meta.url), { type: 'module' }),
	poolSize: 2,
	totalASTLRUCacheSize: 120,
};

export function DiffWorkerProvider({ children }: { children: ReactNode }) {
	const prefs = useDiffViewPrefs();
	const [initialLineDiffType] = useState(() => prefs.lineDiffType);
	const highlighterOptions = useMemo(
		() => ({
			theme: AURA_DIFF_THEMES,
			preferredHighlighter: 'highlights' as const,
			preferredDiffLib: '@pierre/patches' as const,
			lineDiffType: initialLineDiffType,
			tokenizeMaxLineLength: 4_000,
		}),
		[initialLineDiffType],
	);
	ensureAuraDiffThemes();

	if (typeof window === 'undefined' || typeof Worker === 'undefined') {
		return createElement(Fragment, null, children);
	}

	return createElement(WorkerPoolContextProvider, {
		poolOptions: DIFF_WORKER_POOL_OPTIONS,
		highlighterOptions,
		children: createElement(Fragment, null, createElement(WorkerPoolOptionsSync, { lineDiffType: prefs.lineDiffType }), children),
	});
}
