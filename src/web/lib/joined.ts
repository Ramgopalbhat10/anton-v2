import type { FlueConversationMessage, FlueConversationPart } from '@flue/react';
import type { Join } from '@/lib/api/sessions';

/** The runtime lists a message sent while the agent worked after the whole reply it joined, so the reply is cut after the tool call where the agent read it (joins.ts). */

export type ThreadRow = {
	message: FlueConversationMessage;
	/** The stretch of a cut reply this row shows; its first carries the header, its last the footer. */
	segment?: { key: string; parts: FlueConversationPart[]; first: boolean; last: boolean };
	joined?: boolean;
};

/** The page compares as much of a message as the server keeps. */
const JOIN_TEXT = 500;

export const messageText = (message: FlueConversationMessage) => message.parts.map((part) => (part.type === 'text' ? part.text : '')).join('');

const isTool = (part: FlueConversationPart): part is Extract<FlueConversationPart, { type: 'dynamic-tool' }> => part.type === 'dynamic-tool';

function isVisiblePart(part: FlueConversationPart): boolean {
	if (part.type === 'text') return part.text.trim().length > 0;
	if (part.type === 'reasoning') return true;
	if (part.type === 'dynamic-tool') return part.toolName !== 'update_todos';
	return false;
}

/** Where in the reply's parts the message was read: after its tool call (or leading text/reasoning when none), and after the words that closed the reply when it came in last. */
function cutAt(parts: FlueConversationPart[], join: Join): number | null {
	let at: number;
	if (join.afterTool === null) {
		at = 0;
		while (at < parts.length && (parts[at].type === 'text' || parts[at].type === 'reasoning')) at += 1;
	} else {
		const index = parts.findIndex((part) => isTool(part) && part.toolCallId === join.afterTool);
		if (index === -1) return null;
		// The step's last call to start: the message is read once its calls are back.
		at = index + 1;
		if (join.final) while (at < parts.length && (parts[at].type === 'text' || parts[at].type === 'reasoning')) at += 1;
	}
	if (at <= 0 || !parts.slice(0, at).some(isVisiblePart)) return null;
	return at;
}

/** Segments kept per reply, so a reply that did not change keeps its rows and its memoized render. */
const segmentsCache = new WeakMap<FlueConversationPart[], Map<string, NonNullable<ThreadRow['segment']>>>();

function cachedSegment(parts: FlueConversationPart[], from: number, to: number, key: string, first: boolean, last: boolean): NonNullable<ThreadRow['segment']> {
	let kept = segmentsCache.get(parts);
	if (!kept) segmentsCache.set(parts, (kept = new Map()));
	const cacheKey = `${key}:${from}:${to}:${first}:${last}`;
	let segment = kept.get(cacheKey);
	if (!segment) {
		segment = { key, parts: parts.slice(from, to), first, last };
		kept.set(cacheKey, segment);
	}
	return segment;
}

/** Each message sent while the agent worked moved into the reply it joined; `answeredBy` is the reply that answered each message. */
export function placeJoined(messages: FlueConversationMessage[], joins: Join[], answeredBy: Map<string, string | undefined>, liveReply?: FlueConversationMessage): ThreadRow[] {
	if (!joins.length) return messages.map((message) => ({ message }));
	const unused = [...joins];
	const cuts = new Map<FlueConversationMessage, Array<{ at: number; message: FlueConversationMessage }>>();
	const moved = new Set<FlueConversationMessage>();
	messages.forEach((message, index) => {
		if (message.role !== 'user' || !message.submissionId || message.id.startsWith('waiting:')) return;
		const host = answeredBy.get(message.submissionId);
		// Answered by the reply it joined; or, before that reply settles, sent after the reply still being written.
		const reply =
			host && host !== message.submissionId
				? messages.find((other) => other.role === 'assistant' && other.submissionId === host)
				: !answeredBy.has(message.submissionId) && liveReply && messages.indexOf(liveReply) < index
					? liveReply
					: undefined;
		if (!reply) return;
		const replyIndex = messages.indexOf(reply);
		if (replyIndex === -1 || replyIndex > index) return;
		if (!host && messages.slice(replyIndex + 1, index).some((between) => Boolean(between.settlement))) return;
		const text = messageText(message).trim().slice(0, JOIN_TEXT);
		let at: number | null = null;
		const found = unused.findIndex((join) => {
			if (join.text !== text) return false;
			if (join.hostSubmissionId && reply.submissionId && join.hostSubmissionId !== reply.submissionId) return false;
			const cut = cutAt(reply.parts, join);
			if (cut === null) return false;
			at = cut;
			return true;
		});
		if (found === -1 || at === null) return;
		unused.splice(found, 1);
		cuts.set(reply, [...(cuts.get(reply) ?? []), { at, message }]);
		moved.add(message);
	});
	if (!moved.size) return messages.map((message) => ({ message }));
	const rows: ThreadRow[] = [];
	for (const message of messages) {
		if (moved.has(message)) continue;
		const at = cuts.get(message);
		if (!at) {
			rows.push({ message });
			continue;
		}
		const points = [...at].sort((a, b) => a.at - b.at);
		let from = 0;
		let segmentIndex = 0;
		for (const point of points) {
			if (segmentIndex === 0 || point.at > from) {
				// Keep message.id on the first segment so splitting a live reply preserves its mounted header and state.
				const key = segmentIndex === 0 ? message.id : `${message.id}~${segmentIndex}`;
				rows.push({ message, segment: cachedSegment(message.parts, from, point.at, key, segmentIndex === 0, false) });
				segmentIndex += 1;
				from = point.at;
			}
			rows.push({ message: point.message, joined: true });
		}
		rows.push({ message, segment: cachedSegment(message.parts, from, message.parts.length, `${message.id}~${segmentIndex}`, false, true) });
	}
	return rows;
}
