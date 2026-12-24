import { innerCall } from './deferred-calls.ts';
import { imageLabelPath, TOOL_IMAGE_MIME } from './tool-images.ts';

/**
 * A conversation's latest turns, and older ones a page at a time, cut from Flue's history snapshot. A turn starts at a
 * message you sent; a message that joined a reply already under way belongs to that reply's turn, so it never starts one.
 */

export type HistoryMessage = { id: string; role: string; submissionId?: string; joined?: boolean };
type HistorySettlement = { submissionId: string; answeredBySubmissionId?: string };
export type HistorySnapshot = { messages: HistoryMessage[]; settlements?: HistorySettlement[]; incarnation?: string };

/** Turns sent when a conversation opens and per older page. */
export const WINDOW_TURNS = 10;
export const MAX_WINDOW_TURNS = 50;

/** `before`: the first message sent, to ask for what precedes it; null when nothing does. */
export type WindowInfo = { before: string | null; total: number };
export type OlderPage = { messages: HistoryMessage[]; before: string | null; incarnation: string | null };

function joinedHosts(history: HistorySnapshot): Map<string, string> {
	const hosts = new Map<string, string>();
	for (const { submissionId, answeredBySubmissionId } of history.settlements ?? []) {
		if (answeredBySubmissionId && answeredBySubmissionId !== submissionId) hosts.set(submissionId, answeredBySubmissionId);
	}
	return hosts;
}

/** Where the `turns`-th last turn before `end` starts; 0 when there are no more turns than that. */
function turnStart(history: HistorySnapshot, end: number, turns: number): number {
	const hosts = joinedHosts(history);
	let seen = 0;
	let start = 0;
	for (let index = end - 1; index >= 0; index--) {
		const message = history.messages[index];
		if (message.role !== 'user' || message.joined === true || (message.submissionId && hosts.has(message.submissionId))) continue;
		if (seen === turns) return start;
		seen += 1;
		start = index;
	}
	return 0;
}

/** The snapshot with only its latest `turns` turns, and where the rest begins. Everything else in it, settlements included, is kept whole. */
export function latestTurns<T extends HistorySnapshot>(history: T, turns: number): T & { window: WindowInfo } {
	const start = turnStart(history, history.messages.length, turns);
	return { ...history, messages: history.messages.slice(start), window: { before: start > 0 ? history.messages[start].id : null, total: history.messages.length } };
}

/**
 * The snapshot from the message `from` on, so a conversation read again (after a dropped connection) starts where it
 * started before and what you scrolled to stays joined up. If that input has since settled as a join, include its
 * host turn too. When the message is gone, take the latest `turns` turns.
 */
export function turnsFrom<T extends HistorySnapshot>(history: T, from: string, turns: number): T & { window: WindowInfo } {
	let start = history.messages.findIndex((message) => message.id === from);
	if (start < 0) return latestTurns(history, turns);
	const anchor = history.messages[start];
	if (anchor.role === 'user' && anchor.submissionId) {
		const host = joinedHosts(history).get(anchor.submissionId);
		if (host) {
			const hostStart = history.messages.findIndex((message) => message.submissionId === host && (message.role === 'user' || message.role === 'assistant'));
			if (hostStart >= 0) start = Math.min(start, hostStart);
		}
	}
	return { ...history, messages: history.messages.slice(start), window: { before: start > 0 ? history.messages[start].id : null, total: history.messages.length } };
}

/** The `turns` turns before the message `before`, or null when that message is gone (the conversation was rewound or compacted since). */
export function turnsBefore(history: HistorySnapshot, before: string, turns: number): OlderPage | null {
	const end = history.messages.findIndex((message) => message.id === before);
	if (end < 0) return null;
	const start = turnStart(history, end, turns);
	return { messages: history.messages.slice(start, end), before: start > 0 ? history.messages[start].id : null, incarnation: history.incarnation ?? null };
}

/**
 * Tools whose output neither the web nor the Android app draws: a step shows only what was read, searched or looked up,
 * from the call's input. Their outputs are most of a long conversation's bytes.
 */
export const UNSHOWN_OUTPUT_TOOLS: ReadonlySet<string> = new Set([
	'read',
	'read_file',
	'grep',
	'search_code',
	'glob',
	'list_files',
	'mcp__web__web_search',
	'mcp__web__web_fetch',
	'activate_skill',
	'read_skill_resource',
	'connector_tools',
	'check_job',
	'read_full_result',
]);
/** Outputs this short go as they are: cutting them saves nothing. */
const KEPT_OUTPUT_CHARS = 256;

/** Keeps only attachment-backed raster image blocks and their preceding path labels, dropping surrounding text. */
function imageBlocksOnly(output: unknown[]): unknown[] | null {
	const kept: unknown[] = [];
	let pendingPath = '';
	let hasImage = false;
	for (const block of output) {
		if (!block || typeof block !== 'object') continue;
		const record = block as Record<string, unknown>;
		if (record.type === 'text' && typeof record.text === 'string') {
			const path = imageLabelPath(record.text);
			if (path) pendingPath = path;
			continue;
		}
		if (record.type !== 'image' || typeof record.data !== 'string' || !record.data.startsWith('att_')) continue;
		if (typeof record.mimeType !== 'string' || !TOOL_IMAGE_MIME.test(record.mimeType)) continue;
		hasImage = true;
		if (pendingPath) {
			kept.push({ type: 'text', text: `${pendingPath}, an image:` });
			pendingPath = '';
		}
		kept.push({ type: 'image', data: record.data, mimeType: record.mimeType });
	}
	return hasImage ? kept : null;
}

type ToolPart = { type?: string; toolName?: string; state?: string; input?: unknown; output?: unknown };

/** A settled call's output as a page needs it: itself, its image refs and labels, or a short note where no page draws it. */
function shownOutput(part: ToolPart): unknown {
	const { output } = part;
	if (part.type !== 'dynamic-tool' || part.state !== 'output-available') return output;
	const name = innerCall(part.toolName, part.input)?.toolName ?? part.toolName ?? '';
	if (!UNSHOWN_OUTPUT_TOOLS.has(name)) return output;
	const size = typeof output === 'string' ? output.length : (JSON.stringify(output ?? null)?.length ?? 0);
	if (size <= KEPT_OUTPUT_CHARS) return output;
	if (Array.isArray(output)) {
		const images = imageBlocksOnly(output);
		if (images) return images;
	}
	return `[${size} characters not sent]`;
}

/**
 * The messages with the outputs of `UNSHOWN_OUTPUT_TOOLS` left out of their settled calls, for the pages that read a
 * conversation to draw it. Messages without such an output are passed through as they are.
 */
export function withoutUnshownOutputs<T extends HistoryMessage>(messages: T[]): T[] {
	return messages.map((message) => {
		const parts = (message as { parts?: unknown }).parts;
		if (!Array.isArray(parts)) return message;
		let changed = false;
		const kept = parts.map((part: ToolPart) => {
			if (!part) return part;
			const output = shownOutput(part);
			if (output === part.output) return part;
			changed = true;
			return { ...part, output };
		});
		return changed ? { ...message, parts: kept } : message;
	});
}

/** A count of turns from a query: a whole number from 1 to the cap, or null. */
export function turnsParam(value: string | undefined): number | null {
	if (!value || !/^\d+$/.test(value)) return null;
	const turns = Number(value);
	return turns >= 1 ? Math.min(turns, MAX_WINDOW_TURNS) : null;
}
