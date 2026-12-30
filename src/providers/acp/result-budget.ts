import type { RuntimeToolOutput } from '../../core/ports.ts';
import { LINE_MARK } from '../../core/tool-profile.ts';

/*
 * agy (1.4.7 on) hands an on-demand MCP tool's result to its model only up to 10 KB; a larger one is saved to a file in
 * its container that the model must read back in a step of its own. In prod (15 to 29 Dec 2026) 209 of Antigravity's
 * 397 calls to Anton's tools were such read-backs: 17 of 20 results of 12 to 16 KB went to a file, and 22 of 31 over
 * 40 KB. A result over the agent's budget is cut here at a line, whole files first, and ends on a line naming what to
 * ask for next, which costs the same step as the read-back but keeps the answer in the model's context.
 */

const NUMBERED = new RegExp(`^(\\d+)${LINE_MARK}`);
const SECTION = /^==> (.+) <==$/;
const bytes = (text: string) => Buffer.byteLength(text, 'utf8');

/** The note's own room, so the cut result with it stays under the budget. */
const NOTE_ROOM = 400;

type Section = { path: string | null; text: string };

function sectionsOf(text: string): Section[] {
	const sections: Section[] = [];
	let current: Section = { path: null, text: '' };
	for (const line of text.split('\n')) {
		const head = SECTION.exec(line);
		if (head) {
			if (current.text.trim() || current.path) sections.push(current);
			current = { path: head[1]!, text: line };
		} else current.text = current.text ? `${current.text}\n${line}` : line;
	}
	sections.push(current);
	return sections;
}

/** As many whole lines of `text` as fit in `room` bytes. */
function linesWithin(text: string, room: number): string {
	let kept = '';
	for (const line of text.split('\n')) {
		const next = kept ? `${kept}\n${line}` : line;
		if (bytes(next) > room) break;
		kept = next;
	}
	return kept;
}

/** The last numbered line in `text`, so the next read starts after it. */
function lastLine(text: string): number | null {
	const lines = text.split('\n');
	for (let i = lines.length - 1; i >= 0; i--) {
		const match = NUMBERED.exec(lines[i]!);
		if (match) return Number(match[1]);
	}
	return null;
}

/**
 * The output cut to `budget` bytes of text, with a closing line on what was left out: for a read, the file to go on
 * from (path and offset) and the files it never reached; otherwise, that the call should ask for less.
 */
export function fitResult(output: RuntimeToolOutput, budget: number, args: Record<string, unknown> = {}, tool = ''): RuntimeToolOutput {
	const only = output.content.length === 1 ? output.content[0] : undefined;
	if (only?.type !== 'text' || bytes(only.text) <= budget) return output;
	const room = Math.max(budget - NOTE_ROOM, 1_000);
	const why = `to keep this result under about ${Math.round(budget / 1024)} KB, past which it would go to a file you must read back`;
	const isRead = tool === 'read' && typeof args.path === 'string';
	if (!isRead) {
		const kept = linesWithin(only.text, room);
		const note = `(Cut at ${Math.round(bytes(kept) / 1024)} of ${Math.round(bytes(only.text) / 1024)} KB ${why}. Ask for less to see the rest: a narrower pattern or path, or a smaller limit.)`;
		return { ...output, content: [{ type: 'text', text: `${kept}\n${note}` }] };
	}
	const sections = sectionsOf(only.text);
	const firstPath = args.path as string;
	let kept = '';
	let i = 0;
	for (; i < sections.length; i++) {
		const next = kept ? `${kept}\n${sections[i]!.text}` : sections[i]!.text;
		if (bytes(next) > room) break;
		kept = next;
	}
	const next: string[] = [];
	if (i < sections.length) {
		const section = sections[i]!;
		const part = linesWithin(section.text, room - bytes(kept) - 1);
		const shown = lastLine(part);
		if (shown !== null && part.trim()) {
			kept = kept ? `${kept}\n${part}` : part;
			next.push(`${section.path ?? firstPath} from offset ${shown + 1}`);
		} else next.push(section.path ?? firstPath);
		for (const rest of sections.slice(i + 1)) next.push(rest.path ?? firstPath);
	}
	const note = `(Cut here ${why}. Read next: ${next.join(', ')}.)`;
	return { ...output, content: [{ type: 'text', text: `${kept}\n${note}` }] };
}
