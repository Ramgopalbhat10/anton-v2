/** How a task's open thread sends a message, so a panel beside it (the Bugs list) can send one as you. */
const senders = new Map<string, (text: string) => void>();

export function registerThreadSend(sessionId: string, send: (text: string) => void): () => void {
	senders.set(sessionId, send);
	return () => {
		if (senders.get(sessionId) === send) senders.delete(sessionId);
	};
}

/** False when the task's thread is not open here: the caller puts the text in its composer instead. */
export function sendToThread(sessionId: string, text: string): boolean {
	const send = senders.get(sessionId);
	if (!send) return false;
	send(text);
	return true;
}
