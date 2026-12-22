/** Turns a conversation opens with, and fetched per page as you scroll up. */
export const WINDOW_TURNS = 10;

// Kept apart from `conversation-window`, so a route loader can start a read without loading Flue's client.

/** A window read started before its page mounted, taken by that page's first read while it is this fresh. */
const EARLY_MS = 10_000;
const early = new Map<string, { at: number; response: Promise<Response | null> }>();
/** When each conversation's page last read its window itself: a loader that comes later would only read it twice. */
const readByPage = new Map<string, number>();

/**
 * Starts a conversation's first window read as its route loads, alongside the page's scripts, instead of after the
 * page has mounted and its client asked. The first history read of that conversation within `EARLY_MS` takes it.
 */
export function prefetchWindow(path: string, base: typeof fetch = (...args) => fetch(...args)): void {
	const current = early.get(path);
	if (current && Date.now() - current.at < EARLY_MS) return;
	if (Date.now() - (readByPage.get(path) ?? 0) < EARLY_MS) return;
	const response = base(`${path}?view=history&turns=${WINDOW_TURNS}`).catch(() => null);
	const entry = { at: Date.now(), response };
	early.set(path, entry);
	// A page left before it read this one: its unread body would hold a connection and its memory.
	setTimeout(() => {
		if (early.get(path) !== entry) return;
		early.delete(path);
		void response.then((unread) => unread?.body?.cancel()).catch(() => undefined);
	}, EARLY_MS);
}

/** The early read of this conversation, once: a stale or failed one is left for an ordinary read. */
export async function takeEarly(path: string): Promise<Response | null> {
	const entry = early.get(path);
	if (!entry) {
		readByPage.set(path, Date.now());
		return null;
	}
	early.delete(path);
	if (Date.now() - entry.at >= EARLY_MS) return null;
	const response = await entry.response;
	if (!response?.ok) readByPage.set(path, Date.now());
	return response?.ok ? response : null;
}
