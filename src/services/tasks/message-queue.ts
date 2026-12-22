import { randomUUID } from 'node:crypto';
import { type AttachedFile, withAttachments } from '../../core/attachments.ts';
import { announce } from '../../core/changes.ts';
import { ConflictError, NotFoundError } from '../../core/errors.ts';
import { logProblem } from '../../core/log.ts';
import type { MessageQueue, QueueHold } from '../../core/queued-messages.ts';
import {
	deleteQueued,
	flagInterruptedQueued,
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
const withIds = (images: NewImage[]): QueuedImage[] => images.map((image) => ({ ...image, id: randomUUID() }));

async function holdOn(id: string, first: QueuedRow | undefined): Promise<QueueHold | null> {
	const task = await getSessionRecord(id);
	if (!task || !first || isWorking(id)) return null;
	if (task.stoppedAt) return 'stopped';
	if (task.failed) return 'failed';
	if (task.asking || (task.planMode && task.plan)) return 'asked';
	return first.error ? 'unsent' : null;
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
			error: row.error,
			sending: claimed.has(row.id),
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
		await resetFollowUps(id);
		await markQueuedSending(row.id);
		await sendToAgent(id, text, 'coder', images, { fromPerson: true });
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
}

function letGo(row: QueuedRow): void {
	claimed.delete(row.id);
	changed(row.sessionId);
}

/** Sends one now, whatever holds the queue: while the agent works it joins the reply in progress. */
export async function sendQueued(id: string, messageId: string): Promise<void> {
	await deliver(await inTurn(id, async () => claim(await editable(id, messageId))));
}

function advanceSoon(id: string): void {
	void advanceQueue(id).catch((error: unknown) => logProblem('warn', 'Could not send the next queued message', error, id));
}

/** Sends the next message when the agent is free and nothing holds the queue. True when one went. */
export async function advanceQueue(id: string, { retry = false }: { retry?: boolean } = {}): Promise<boolean> {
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
	return free() && !editing.has(first.id) && !claimed.has(first.id) ? claim(first) : null;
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

/** At startup: a queue whose reply ended as the server stopped has no reply end left to send it. */
export async function resumeQueues(file?: string): Promise<void> {
	await flagInterruptedQueued('Anton restarted while sending this, so it may already be in the chat. Send it again or remove it.');
	const [waiting, running] = await Promise.all([sessionsWithQueued(), unsettledTasks(file)]);
	if (!running) return;
	for (const id of waiting) if (!running.has(id)) await replyJudged(id);
}
