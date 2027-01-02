import type { AttachmentRef } from './attachments.ts';

/** Why the next queued message does not go by itself: the task waits on you, its reply was stopped or failed, the last try to send was refused, or it may already have gone. */
export type QueueHold = 'asked' | 'stopped' | 'failed' | 'unsent';

/** A message written while Anton worked, sent once his reply ends. `text` is as typed; `message` is what goes when nothing was typed or a command was. */
export type QueuedMessage = {
	id: string;
	text: string;
	message: string;
	/** It carries an element picked on a page. */
	element: boolean;
	files: AttachmentRef[];
	images: Array<{ id: string; filename: string; mimeType: string; size: number }>;
	/** Why it did not go, or may have. */
	error: string | null;
	/** On its way to the agent, so it can no longer change. */
	sending: boolean;
	/** The agent may have it already, so it never goes by itself and sending it is sending it again. */
	unsure: boolean;
	createdAt: string;
};

export type MessageQueue = { messages: QueuedMessage[]; held: QueueHold | null };
