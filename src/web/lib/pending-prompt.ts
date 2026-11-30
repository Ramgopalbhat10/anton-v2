import type { ImageAttachment } from '@/lib/attachments';

/** The text is kept in sessionStorage so a reload before the thread loads keeps it; images, too large for that, only in memory. */
const key = (sessionId: string) => `anton.pending.${sessionId}`;
const pendingImages = new Map<string, ImageAttachment[]>();

export function setPendingPrompt(sessionId: string, prompt: string, images: ImageAttachment[] = []) {
	if (images.length) pendingImages.set(sessionId, images);
	try {
		sessionStorage.setItem(key(sessionId), prompt);
	} catch {}
}

export function takePendingPrompt(sessionId: string): { prompt: string; images: ImageAttachment[] } | undefined {
	const images = pendingImages.get(sessionId) ?? [];
	pendingImages.delete(sessionId);
	try {
		const prompt = sessionStorage.getItem(key(sessionId)) ?? undefined;
		sessionStorage.removeItem(key(sessionId));
		return prompt ? { prompt, images } : undefined;
	} catch {
		return undefined;
	}
}

/** The prompt waiting for the thread to send it, left in place: the thread shows it while its history loads. */
export function peekPendingPrompt(sessionId: string): string | undefined {
	try {
		return sessionStorage.getItem(key(sessionId)) ?? undefined;
	} catch {
		return undefined;
	}
}

/** Images waiting for the thread to send its initial message, kept in memory until takePendingPrompt runs. */
export function peekPendingImages(sessionId: string): ImageAttachment[] | undefined {
	return pendingImages.get(sessionId);
}
