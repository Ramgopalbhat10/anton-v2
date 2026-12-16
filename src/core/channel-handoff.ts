/**
 * Work the project's coordinator passes to a channel's coordinator, delivered as a message in the channel's conversation.
 * The request stays unescaped: the channel's coordinator quotes the user's words from it, as from the user's own message.
 */
const OPEN = '<handoff from="project">';
const CLOSE = '</handoff>';
const ASKED = 'The user asked, in the project conversation:';
const CONTEXT = 'Context from the project coordinator:';

export type ChannelHandoff = { request: string; context: string };

/** The project feed follows a stable recipient, even if the channel name is later reused. */
export function handoffReceipt(channel: { id: string; name: string }): string {
	return `[channel:${channel.id}] Handed to #${channel.name}; its coordinator takes it from here and reports in its channel.`;
}

export function handoffRecipient(receipt: string, ref: string): string {
	// Earlier results contain only a name. The input can still be an exact id, never guess from today's names.
	return /^\[channel:([\w-]+)\] /.exec(receipt)?.[1] ?? ref.trim().replace(/^\[|\]$/g, '');
}

export function handoffMessage({ request, context }: { request: string; context?: string }): string {
	return [OPEN, ASKED, request.trim(), ...(context?.trim() ? ['', CONTEXT, context.trim()] : []), CLOSE].join('\n');
}

/** The handoff in a delivered message, without the attachment blocks that follow it. */
export function parseHandoff(text: string): ChannelHandoff | null {
	const start = text.indexOf(`${OPEN}\n${ASKED}\n`);
	const end = text.lastIndexOf(`\n${CLOSE}`);
	if (start !== 0 || end < 0) return null;
	const inner = text.slice(OPEN.length + ASKED.length + 2, end);
	const split = inner.lastIndexOf(`\n\n${CONTEXT}\n`);
	return split < 0 ? { request: inner, context: '' } : { request: inner.slice(0, split), context: inner.slice(split + CONTEXT.length + 3) };
}
