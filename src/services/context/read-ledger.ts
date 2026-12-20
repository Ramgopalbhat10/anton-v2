import { createHash } from 'node:crypto';
import { LINE_MARK } from '../../core/tool-profile.ts';

/*
 * Every line a reply's agents read, by path, line number and text, so the reply can say how much of its reading was a
 * repeat: the writer reading again what it already read, or what a subagent read for it. A line whose file changed reads
 * as new, since its text differs, and a write to a file forgets what was read of it. Measures only; it changes no result.
 */

type ToolEvent = { type: string; instanceId?: string; taskId?: string; toolName?: string; toolCallId?: string; args?: unknown; result?: unknown; isError?: boolean };

const READS = new Set(['read', 'read_file']);
const SHELLS = new Set(['bash']);
/** A shell command that prints files: cat, sed -n, head, tail or nl, and nothing that writes or runs code. */
const PRINTS = /(?:^|&&|;|\|)\s*(?:cat|sed\s+-n|head|tail|nl)\s/;
const NOT_A_READ = /<<|>\s*[\w/.]|\bnode\b|\bpython3?\b|\bsed\s+-i\b|\btee\b/;
/** Shorter lines (braces, blank lines, `else:`) repeat in any code, so they say nothing about reading twice. */
const MIN_SHELL_LINE = 12;

export const printsFiles = (command: string): boolean => PRINTS.test(command) && !NOT_A_READ.test(command);
const WRITES = new Set(['edit', 'write', 'apply_patch', 'multi_edit']);

export type ReadTally = { lines: number; repeated: number; fromHelpers: number };
export type ReadLedgerSummary = { main: ReadTally; helpers: ReadTally };

type Ledger = { seen: Map<string, Map<string, 'main' | 'helper'>>; pending: Map<string, string[]>; main: ReadTally; helpers: ReadTally };

const ledgers = new Map<string, Ledger>();
const empty = (): ReadTally => ({ lines: 0, repeated: 0, fromHelpers: 0 });

export function startReadLedger(id: string): void {
	ledgers.set(id, { seen: new Map(), pending: new Map(), main: empty(), helpers: empty() });
}

export function finishReadLedger(id: string): ReadLedgerSummary | null {
	const ledger = ledgers.get(id);
	ledgers.delete(id);
	if (!ledger || ledger.main.lines + ledger.helpers.lines === 0) return null;
	return { main: ledger.main, helpers: ledger.helpers };
}

const hash = (text: string) => createHash('sha1').update(text).digest('base64url').slice(0, 12);
const norm = (path: string) => path.replace(/^\.\//, '').replace(/^\/workspace\/[^/]+\//, '');

function readPaths(args: unknown): string[] {
	const input = (args ?? {}) as { path?: unknown; more?: Array<{ path?: unknown }> };
	const paths = typeof input.path === 'string' ? [input.path] : [];
	for (const entry of Array.isArray(input.more) ? input.more : []) if (typeof entry?.path === 'string') paths.push(entry.path);
	return paths.map(norm);
}

function writtenPaths(args: unknown): string[] {
	const input = (args ?? {}) as { path?: unknown; patch?: unknown; input?: unknown };
	const paths = typeof input.path === 'string' ? [input.path] : [];
	const patch = typeof input.patch === 'string' ? input.patch : typeof input.input === 'string' ? input.input : '';
	for (const match of patch.matchAll(/^\*\*\* (?:Update|Add|Delete) File: (.+)$/gm)) paths.push(match[1].trim());
	return paths.map(norm);
}

function resultText(result: unknown): string {
	const content = (result as { content?: unknown } | null)?.content;
	if (typeof result === 'string') return result;
	if (!Array.isArray(content)) return '';
	return content.map((part) => (part && typeof part === 'object' && (part as { type?: unknown }).type === 'text' ? String((part as { text?: unknown }).text ?? '') : '')).join('\n');
}

/** Numbered lines of a read's result, split by file where one read took several. */
export function readLines(text: string, paths: readonly string[]): Array<{ path: string; line: number; text: string }> {
	const out: Array<{ path: string; line: number; text: string }> = [];
	let path = paths[0] ?? '';
	const numbered = new RegExp(`^\\s*(\\d+)${LINE_MARK}(.*)$`);
	for (const raw of text.split('\n')) {
		const header = /^==> (.+) <==$/.exec(raw);
		if (header) {
			path = norm(header[1]);
			continue;
		}
		const match = numbered.exec(raw);
		if (match) out.push({ path, line: Number(match[1]), text: match[2] });
	}
	return out;
}

function tallyLines(ledger: Ledger, who: 'main' | 'helper', lines: Array<{ key: string; text: string }>): void {
	const tally = who === 'main' ? ledger.main : ledger.helpers;
	for (const line of lines) {
		const digest = hash(line.text);
		const before = ledger.seen.get(line.key);
		const by = before?.get(digest);
		tally.lines += 1;
		if (by === who) tally.repeated += 1;
		else if (by === 'helper' && who === 'main') tally.fromHelpers += 1;
		const entry = before ?? new Map<string, 'main' | 'helper'>();
		// The main agent's read counts as its own from now on; a helper's stays the helper's until the main agent reads it.
		if (!by || who === 'main') entry.set(digest, who);
		ledger.seen.set(line.key, entry);
	}
}

function recordShellText(ledger: Ledger, who: 'main' | 'helper', texts: string[]): void {
	const entry = ledger.seen.get('$shell') ?? new Map<string, 'main' | 'helper'>();
	for (const text of texts) {
		const digest = hash(text);
		if (!entry.has(digest) || who === 'main') entry.set(digest, who);
	}
	ledger.seen.set('$shell', entry);
}

/** Runs in the event observer; never throws. */
export function noteReadEvent(event: ToolEvent): void {
	if (!event.instanceId || !event.toolCallId) return;
	const ledger = ledgers.get(event.instanceId);
	if (!ledger) return;
	const name = event.toolName ?? '';
	try {
		if (event.type === 'tool_start' && READS.has(name)) {
			ledger.pending.set(event.toolCallId, readPaths(event.args));
			return;
		}
		if (event.type === 'tool_start' && SHELLS.has(name)) {
			const command = (event.args as { command?: unknown } | null)?.command;
			if (typeof command === 'string' && printsFiles(command)) ledger.pending.set(event.toolCallId, ['$shell']);
			return;
		}
		if (event.type === 'tool' && SHELLS.has(name)) {
			const printed = ledger.pending.get(event.toolCallId);
			ledger.pending.delete(event.toolCallId);
			if (!printed || event.isError) return;
			// A shell read has no line numbers or file names, so a line is known by its text alone.
			const lines = resultText(event.result).split('\n').map((line) => line.trim()).filter((line) => line.length >= MIN_SHELL_LINE);
			tallyLines(ledger, event.taskId ? 'helper' : 'main', lines.map((text) => ({ key: '$shell', text })));
			return;
		}
		if (event.type === 'tool_start' && WRITES.has(name)) {
			for (const path of writtenPaths(event.args)) for (const key of [...ledger.seen.keys()]) if (key.startsWith(`${path}:`)) ledger.seen.delete(key);
			return;
		}
		if (event.type !== 'tool' || !READS.has(name)) return;
		const paths = ledger.pending.get(event.toolCallId) ?? readPaths(event.args);
		ledger.pending.delete(event.toolCallId);
		if (event.isError) return;
		const numbered = readLines(resultText(event.result), paths);
		tallyLines(ledger, event.taskId ? 'helper' : 'main', numbered.map((line) => ({ key: `${line.path}:${line.line}`, text: line.text })));
		// The same lines as a shell read would print them, so reading a file one way and then the other counts too.
		recordShellText(ledger, event.taskId ? 'helper' : 'main', numbered.map((line) => line.text.trim()).filter((text) => text.length >= MIN_SHELL_LINE));
	} catch {
		// A reply's numbers are worth less than its tool events.
	}
}
