import { randomUUID } from 'node:crypto';
import { type AttachedFile, base64Bytes, MAX_PICTURES_BYTES, PICTURES_NOTE, withAttachments, withSecretNames } from '../../core/attachments.ts';
import { announce } from '../../core/changes.ts';
import { ConflictError, InvalidInputError, NotFoundError } from '../../core/errors.ts';
import { logProblem } from '../../core/log.ts';
import type { MessageQueue, QueueHold } from '../../core/queued-messages.ts';
import {
	deleteQueued,
	getQueued,
	getQueuedImage,
	insertQueued,
	listQueued,
	markQueuedSending,
	orderQueued,
	type QueuedImage,
	type QueuedRow,
	queuedImageNames,
	queuedImages,
	refuseQueued,
	sessionsWithQueued,
	updateQueued,
} from '../../db/queued-messages.ts';
import { getSessionRecord } from '../../db/sessions.ts';
import { resetFollowUps } from '../git/follow-ups.ts';
import { outcomeSaving } from '../projects/thread-reports.ts';
import { chatSecretNames } from '../secrets/chat-secrets.ts';
import { isWorking, noteSending } from './activity.ts';
import { sendToAgent, unsettledTasks } from './agent-runner.ts';

/*
 * Messages written while the agent works, sent one at a time as each reply ends. Kept on the server, so they survive a
 * reload and go with no page open. A message sent mid-reply instead joins that reply and changes what it is doing.
 */

const MAX_QUEUED = 50;
/** An open edit holds its message this long; the page asks again well inside it, so a closed page lets go. */
const EDIT_HOLD_MS = 2 * 60_000;

/** Messages being handed to the agent, which can no longer change or go twice. */
const claimed = new Set<string>();
const editing = new Map<string, ReturnType<typeof setTimeout>>();
/** Tasks whose reply has settled but is still being judged: until it is, nobody knows whether it waits on the user. */
const judging = new Set<string>();
const turns = new Map<string, Promise<unknown>>();

/** One change to a task's queue at a time, so a message is never picked to go as it is edited, moved or removed. Handing it over happens outside, as that takes seconds. */
function inTurn<T>(id: string, work: () => Promise<T>): Promise<T> {
	const next = (turns.get(id) ?? Promise.resolve()).then(work, work);
	turns.set(id, next);
	const done = () => {
		if (turns.get(id) === next) turns.delete(id);
	};
	next.then(done, done);
	return next;
}

type NewImage = Omit<QueuedImage, 'id'>;
export type QueueInput = { text: string; message: string; context: string; files: AttachedFile[]; images: NewImage[] };
export type QueueEdit = QueueInput & { keepFiles: string[]; keepImages: string[]; keepElement: boolean };

const changed = (id: string) => announce({ kind: 'task', id, what: 'queue' });
/** Handed over, but nothing says whether the agent got it: the server stopped, or could not take it off the queue. */
const maybeSent = (row: QueuedRow) => row.unsure && !claimed.has(row.id);
const MAYBE_SENT = 'This may already be in the chat. Send it again only if it is not there, or remove it.';
const withIds = (images: NewImage[]): QueuedImage[] => images.map((image) => ({ ...image, id: randomUUID() }));

async function holdOn(id: string, first: QueuedRow | undefined): Promise<QueueHold | null> {
	const task = await getSessionRecord(id);
	if (!task || !first || isWorking(id)) return null;
	if (task.stoppedAt) return 'stopped';
	if (task.failed) return 'failed';
	if (task.asking || (task.planMode && task.plan)) return 'asked';
	return first.error || maybeSent(first) ? 'unsent' : null;
}

export async function messageQueue(id: string): Promise<MessageQueue> {
	const [rows, images] = await Promise.all([listQueued(id), queuedImageNames(id)]);
	return {
		messages: rows.map((row) => ({
			id: row.id,
			text: row.text,
			message: row.message,
			element: row.context !== '',
			files: row.files.map(({ name, path, size, kind }) => ({ name, path, size, kind, place: 'task' as const })),
			images: images.get(row.id) ?? [],
			error: maybeSent(row) ? MAYBE_SENT : row.error,
			sending: claimed.has(row.id),
			unsure: maybeSent(row),
			createdAt: row.createdAt,
		})),
		held: await holdOn(id, rows[0]),
	};
}

export async function queueMessage(id: string, { images, ...input }: QueueInput): Promise<void> {
	await inTurn(id, async () => {
		if ((await listQueued(id)).length >= MAX_QUEUED) throw new ConflictError(`Up to ${MAX_QUEUED} messages can wait. Remove one, or send it now.`);
		await insertQueued({ ...input, id: randomUUID(), sessionId: id, createdAt: new Date().toISOString() }, withIds(images));
	});
	changed(id);
	// The reply may have ended while the message was on its way here.
	advanceSoon(id);
}

async function editable(id: string, messageId: string): Promise<QueuedRow> {
	const row = await getQueued(id, messageId);
	if (!row) throw new NotFoundError('That message is no longer in the queue.');
	if (claimed.has(messageId)) throw new ConflictError('That message is already on its way to Anton.');
	return row;
}

export async function editQueued(id: string, messageId: string, edit: QueueEdit): Promise<void> {
	await inTurn(id, async () => {
		const row = await editable(id, messageId);
		// One that adds none is never refused for what it already had.
		if (edit.images.length) {
			const kept = ((await queuedImageNames(id)).get(messageId) ?? []).filter((image) => edit.keepImages.includes(image.id));
			const sizes = [...kept.map((image) => image.size), ...edit.images.map((image) => base64Bytes(image.data.length))];
			if (sizes.reduce((sum, size) => sum + size, 0) > MAX_PICTURES_BYTES) throw new InvalidInputError(`Remove images to save (${PICTURES_NOTE}).`);
		}
		const files = [...row.files.filter((file) => edit.keepFiles.includes(file.path)), ...edit.files];
		const context = [edit.keepElement ? row.context : '', edit.context].filter(Boolean).join('\n\n');
		await updateQueued({ id: messageId, sessionId: id, text: edit.text, message: edit.message, context, files }, edit.keepImages, withIds(edit.images));
	});
	releaseEdit(messageId);
	changed(id);
	advanceSoon(id);
}

export async function removeQueued(id: string, messageId: string): Promise<void> {
	await inTurn(id, async () => {
		await editable(id, messageId);
		await deleteQueued(messageId);
	});
	releaseEdit(messageId);
	changed(id);
	advanceSoon(id);
}

export async function orderQueue(id: string, ids: string[]): Promise<void> {
	await inTurn(id, () => orderQueued(id, ids));
	changed(id);
	advanceSoon(id);
}

export async function queuedImage(id: string, imageId: string): Promise<{ mimeType: string; data: Uint8Array } | null> {
	const image = await getQueuedImage(id, imageId);
	return image && { mimeType: image.mimeType, data: Buffer.from(image.data, 'base64') };
}

function releaseEdit(messageId: string): void {
	clearTimeout(editing.get(messageId));
	editing.delete(messageId);
}

/** A message open in a composer is not sent from under it: while it is next, the queue waits. */
export async function holdForEdit(id: string, messageId: string, on: boolean): Promise<void> {
	if (!on) {
		releaseEdit(messageId);
		return advanceSoon(id);
	}
	await inTurn(id, async () => {
		await editable(id, messageId);
		keepEdit(id, messageId);
	});
}

function keepEdit(id: string, messageId: string): void {
	releaseEdit(messageId);
	const timer = setTimeout(() => {
		editing.delete(messageId);
		advanceSoon(id);
	}, EDIT_HOLD_MS);
	timer.unref?.();
	editing.set(messageId, timer);
}

type Claim = { row: QueuedRow; turnedAway: () => void };

/** From here the message can no longer change, and the task counts as working. */
function claim(row: QueuedRow): Claim {
	claimed.add(row.id);
	return { row, turnedAway: noteSending(row.sessionId) };
}

async function deliver({ row, turnedAway }: Claim): Promise<void> {
	const id = row.sessionId;
	changed(id);
	try {
		const text = withAttachments(row.context ? `${row.message}\n\n${row.context}` : row.message, row.files, 'task');
		const images = (await queuedImages(row.id)).map(({ data, mimeType, filename }) => ({ type: 'image' as const, data, mimeType, filename }));
		const names = await chatSecretNames(id);
		await resetFollowUps(id);
		await markQueuedSending(row.id);
		await sendToAgent(id, withSecretNames(text, names), 'coder', images, { fromPerson: true });
	} catch (error) {
		turnedAway();
		await refuseQueued(row.id, `Not sent: ${error instanceof Error ? error.message : String(error)}`).catch(() => undefined);
		letGo(row);
		throw error;
	}
	// The agent has it: one that cannot be taken off the list stays marked, so it never goes again by itself.
	await deleteQueued(row.id).catch((error: unknown) => logProblem('warn', 'Could not take a sent message off the queue', error, id));
	releaseEdit(row.id);
	letGo(row);
	// Its reply may have ended before the message was off the queue, when the next could not be picked.
	advanceSoon(id, { retry: true });
}

function letGo(row: QueuedRow): void {
	claimed.delete(row.id);
	changed(row.sessionId);
}

/** Sends one now, whatever holds the queue: while the agent works it joins the reply in progress. */
export async function sendQueued(id: string, messageId: string): Promise<void> {
	await deliver(await inTurn(id, async () => claim(await editable(id, messageId))));
}

type Advance = { retry?: boolean };

function advanceSoon(id: string, how?: Advance): void {
	void advanceQueue(id, how).catch((error: unknown) => logProblem('warn', 'Could not send the next queued message', error, id));
}

/** Sends the next message when the agent is free and nothing holds the queue. True when one went. */
export async function advanceQueue(id: string, { retry = false }: Advance = {}): Promise<boolean> {
	const saving = outcomeSaving(id);
	if (saving) await saving;
	const next = await inTurn(id, () => claimNext(id, retry));
	if (next) await deliver(next);
	return next !== null;
}

async function claimNext(id: string, retry: boolean): Promise<Claim | null> {
	// Before the task is read, so what it asks is on record by then; and again after, with nothing awaited before it counts as working.
	const free = () => !judging.has(id) && !isWorking(id);
	if (!free()) return null;
	const [first] = await listQueued(id);
	if (!first || first.unsure) return null;
	const held = await holdOn(id, first);
	if (held && !(retry && held === 'unsent')) return null;
	// A reply that failed meanwhile is not on record yet.
	return free() && !outcomeSaving(id) && !editing.has(first.id) && !claimed.has(first.id) ? claim(first) : null;
}

/** From the moment a reply settles until it is judged, a message queued meanwhile waits rather than answering what it asks. */
export function noteJudging(id: string): void {
	judging.add(id);
}

/** The reply is judged, so what it asks is on record. One refused before (a spending cap, say) is tried again. */
export async function replyJudged(id: string): Promise<void> {
	judging.delete(id);
	await advanceQueue(id, { retry: true }).catch((error: unknown) => logProblem('warn', 'Could not send the next queued message', error, id));
}

/**
 * A review runs on the task too, so the queue waits for it, but it ends with no verdict to send the next message.
 * Heard after `recordAgentEvent`. The coder's own replies go through `replyJudged` instead.
 */
export function noteReviewSettled(event: { type: string; instanceId?: string; agentName?: string }): void {
	if (event.type === 'submission_settled' && event.instanceId && /^reviewer$/i.test(event.agentName ?? '')) advanceSoon(event.instanceId, { retry: true });
}

/** At startup: a queue whose reply ended as the server stopped has no reply end left to send it. */
export async function resumeQueues(file?: string): Promise<void> {
	const [waiting, running] = await Promise.all([sessionsWithQueued(), unsettledTasks(file)]);
	if (!running) return;
	for (const id of waiting) if (!running.has(id)) await replyJudged(id);
}
