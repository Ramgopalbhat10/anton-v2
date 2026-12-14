// Every step's answer is read again on each later call, so a page seen before comes back as "unchanged" or as its changed lines.

const PAGES_PER_BROWSER = 12;
const BROWSERS = 200;
const CONTEXT = 2;
/** Past this the diff is no saving; the page comes back whole. */
const MAX_DIFF_SHARE = 0.6;
/** The comparison is quadratic. */
const MAX_DIFF_LINES = 1500;

type Seen = { snapshot: string; step: number };
type Browser = { pages: Map<string, Seen>; steps: number };
const browsers = new Map<string, Browser>();

function browserOf(key: string): Browser {
	let browser = browsers.get(key);
	if (browser) {
		browsers.delete(key);
	} else {
		browser = { pages: new Map(), steps: 0 };
	}
	browsers.set(key, browser);
	for (const stale of [...browsers.keys()].slice(0, Math.max(0, browsers.size - BROWSERS))) browsers.delete(stale);
	return browser;
}

/** The fragment never changes what is shown. */
const pageOf = (url: string) => url.replace(/#.*$/, '');

function diffLines(before: string[], after: string[]): { added: boolean[]; removed: Array<{ at: number; line: string }> } {
	const n = before.length;
	const m = after.length;
	let prefix = 0;
	while (prefix < n && prefix < m && before[prefix] === after[prefix]) prefix++;
	let suffix = 0;
	while (suffix < n - prefix && suffix < m - prefix && before[n - 1 - suffix] === after[m - 1 - suffix]) suffix++;
	const midN = n - prefix - suffix;
	const midM = m - prefix - suffix;
	const added = new Array<boolean>(m).fill(false);
	const removed: Array<{ at: number; line: string }> = [];
	if (midN === 0) {
		for (let j = 0; j < midM; j++) added[prefix + j] = true;
		return { added, removed };
	}
	if (midM === 0) {
		for (let i = 0; i < midN; i++) removed.push({ at: prefix, line: before[prefix + i]! });
		return { added, removed };
	}
	// Longest common subsequence lengths over the changed middle only, from the end, in one flat array.
	const stride = midM + 1;
	const table = new Uint32Array((midN + 1) * stride);
	for (let i = midN - 1; i >= 0; i--) {
		const line = before[prefix + i];
		const row = i * stride;
		const nextRow = (i + 1) * stride;
		for (let j = midM - 1; j >= 0; j--) {
			table[row + j] = line === after[prefix + j] ? table[nextRow + j + 1]! + 1 : Math.max(table[nextRow + j]!, table[row + j + 1]!);
		}
	}
	let i = 0;
	let j = 0;
	while (i < midN && j < midM) {
		if (before[prefix + i] === after[prefix + j]) {
			i++;
			j++;
		} else if (table[(i + 1) * stride + j]! >= table[i * stride + j + 1]!) {
			removed.push({ at: prefix + j, line: before[prefix + i++]! });
		} else {
			added[prefix + j++] = true;
		}
	}
	while (i < midN) removed.push({ at: prefix + j, line: before[prefix + i++]! });
	while (j < midM) added[prefix + j++] = true;
	return { added, removed };
}

function hunks(before: string[], after: string[]): { text: string; changed: number } {
	const { added, removed } = diffLines(before, after);
	const changed = added.filter(Boolean).length + removed.length;
	const keep = new Array<boolean>(after.length).fill(false);
	const mark = (at: number) => {
		for (let k = Math.max(0, at - CONTEXT); k <= Math.min(after.length - 1, at + CONTEXT); k++) keep[k] = true;
	};
	added.forEach((isNew, index) => isNew && mark(index));
	for (const gone of removed) mark(Math.min(gone.at, after.length - 1));
	const out: string[] = [];
	let skipped = false;
	let rem = 0;
	for (let index = 0; index <= after.length; index++) {
		while (rem < removed.length && removed[rem]!.at === index) out.push(`- ${removed[rem++]!.line}`);
		if (index === after.length) break;
		if (keep[index]) {
			if (skipped) out.push('  …');
			skipped = false;
			out.push(`${added[index] ? '+' : ' '} ${after[index]}`);
		} else {
			skipped = true;
		}
	}
	return { text: out.join('\n'), changed };
}

export function pageForAgent(key: string, url: string, snapshot: string, full = false): string {
	const browser = browserOf(key);
	const step = ++browser.steps;
	const page = pageOf(url);
	const seen = browser.pages.get(page);
	browser.pages.delete(page);
	browser.pages.set(page, { snapshot, step });
	for (const stale of [...browser.pages.keys()].slice(0, Math.max(0, browser.pages.size - PAGES_PER_BROWSER))) browser.pages.delete(stale);
	if (full || !seen || !snapshot) return snapshot;
	const ago = step - seen.step === 1 ? 'the last step' : `${step - seen.step} steps ago`;
	if (seen.snapshot === snapshot) return `(This page is unchanged since ${ago}; its description is above. Use look to have it again in full.)`;
	const before = seen.snapshot.split('\n');
	const after = snapshot.split('\n');
	if (before.length > MAX_DIFF_LINES || after.length > MAX_DIFF_LINES) return snapshot;
	const { text, changed } = hunks(before, after);
	if (changed > after.length * MAX_DIFF_SHARE) return snapshot;
	return `(Changes since ${ago}, as a diff of the page description: + new, - gone, unchanged lines for context. Use look for the whole page.)\n${text}`;
}

export function forgetPages(key: string): void {
	browsers.delete(key);
}
