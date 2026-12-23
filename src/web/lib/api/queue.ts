import type { AttachedFile } from '../../../core/attachments';
import type { MessageQueue } from '../../../core/queued-messages';
import { json, post, request } from './http';

export type QueueInput = { text: string; message: string; context: string; files: AttachedFile[]; images: Array<{ data: string; mimeType: string; filename: string }> };
/** What of the message's own stays; `files` and `images` are added to it. */
export type QueueEdit = QueueInput & { keepFiles: string[]; keepImages: string[]; keepElement: boolean };

export const queuedImageUrl = (id: string, image: string) => `/api/sessions/${id}/queue/images/${image}`;

/** Only a task's composer uses these, so they stay out of `api`, which the home page loads whole. */
export const queueApi = {
	queue: (id: string) => json<MessageQueue>(`/api/sessions/${id}/queue`),
	queueMessage: (id: string, input: QueueInput) => post<MessageQueue>(`/api/sessions/${id}/queue`, input),
	editQueued: (id: string, message: string, edit: QueueEdit) => json<MessageQueue>(`/api/sessions/${id}/queue/${message}`, { method: 'PATCH', body: JSON.stringify(edit) }),
	removeQueued: (id: string, message: string) => json<MessageQueue>(`/api/sessions/${id}/queue/${message}`, { method: 'DELETE' }),
	orderQueue: (id: string, ids: string[]) => json<MessageQueue>(`/api/sessions/${id}/queue/order`, { method: 'PUT', body: JSON.stringify({ ids }) }),
	/** Sends one now: while the agent works it joins the reply in progress. */
	sendQueued: (id: string, message: string) => post<MessageQueue>(`/api/sessions/${id}/queue/${message}/send`),
	/** Keeps the message from going while it is being edited; asked again while the edit is open. */
	holdQueued: async (id: string, message: string, on: boolean) => void (await request(`/api/sessions/${id}/queue/${message}/editing`, { method: 'POST', body: JSON.stringify({ on }), keepalive: true })),
};
