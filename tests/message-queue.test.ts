import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, beforeEach, test } from 'node:test';

const dir = mkdtempSync(path.join(os.tmpdir(), 'anton-queue-'));
process.env.ANTON_DATA_DIR = dir;
after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));

const { deleteSessionRecord, insertSession, updateSession } = await import('../src/db/sessions.ts');
const { markQueuedSending } = await import('../src/db/queued-messages.ts');
const { appDb } = await import('../src/db/client.ts');
const { onChange } = await import('../src/core/changes.ts');
const { recordAgentEvent, isWorking } = await import('../src/services/tasks/activity.ts');
const { noteReplyOutcome } = await import('../src/services/projects/thread-reports.ts');
const { setAgentDelivery } = await import('../src/services/tasks/agent-runner.ts');
const queue = await import('../src/services/tasks/message-queue.ts');
const { sessionRoutes } = await import('../src/routes/sessions.ts');

type Sent = { id: string; text: string; images: number };
let sent: Sent[] = [];
let refuse: string | null = null;
/** What happens before the runtime's answer to a delivery comes back. */
let meanwhile: ((id: string) => Promise<void>) | null = null;
let submission = 0;
/** As the runtime does: a delivered message starts a reply, or joins the one in progress. */
setAgentDelivery(async (id, text, images) => {
	if (refuse) throw new Error(refuse);
	sent.push({ id, text, images: images?.length ?? 0 });
	begin(id);
	await meanwhile?.(id);
});
const running = new Map<string, string[]>();
function begin(id: string) {
	const submissionId = `sub_${++submission}`;
	running.set(id, [...(running.get(id) ?? []), submissionId]);
	recordAgentEvent({ type: 'submission_running', instanceId: id, submissionId });
}
function settle(id: string) {
	for (const submissionId of running.get(id) ?? []) recordAgentEvent({ type: 'submission_settled', instanceId: id, submissionId });
	running.delete(id);
}
/** The runtime's events, heard in the order `src/app.ts` hears them. */
function emit(id: string, agentName: 'Coder' | 'Reviewer', type: 'submission_running' | 'submission_settled', submissionId: string, outcome = 'completed') {
	const event = { type, instanceId: id, agentName, submissionId, ...(type === 'submission_settled' ? { outcome } : {}) };
	recordAgentEvent(event);
	noteReplyOutcome(event);
	queue.noteReviewSettled(event);
}
/** A reply ending as the coder ends one: it settles, is judged, and what it asks is saved before the queue moves. */
async function end(id: string, asking: string | null = null) {
	queue.noteJudging(id);
	settle(id);
	if (asking) await updateSession(id, { asking });
	await queue.replyJudged(id);
}

let count = 0;
async function task() {
	const id = `task-${++count}`;
	await insertSession({ id, title: 'Task', projectId: null, model: 'x', reasoning: null, branch: 'b', baseBranch: 'main', baseSha: 'abc', planMode: false });
	begin(id);
	return id;
}
const add = (id: string, text: string, extra: Partial<Parameters<typeof queue.queueMessage>[1]> = {}) => queue.queueMessage(id, { text, message: text, context: '', files: [], images: [], ...extra });
const texts = async (id: string) => (await queue.messageQueue(id)).messages.map((message) => message.text);
const soon = () => new Promise((resolve) => setTimeout(resolve, 100));
const nothing = { context: '', files: [], images: [], keepFiles: [], keepImages: [], keepElement: false };

beforeEach(() => {
	sent = [];
	refuse = null;
	meanwhile = null;
});

test('messages wait while the agent works, then go one at a time as each reply ends', async () => {
	const id = await task();
	await add(id, 'first');
	await add(id, 'second');
	await soon();
	assert.equal(sent.length, 0);
	assert.deepEqual(await queue.messageQueue(id).then((view) => [view.messages.length, view.held]), [2, null]);

	await end(id);
	assert.deepEqual(sent.map((message) => message.text), ['first']);
	assert.deepEqual(await texts(id), ['second']);
	assert.equal(isWorking(id), true);
	await end(id);
	assert.deepEqual(sent.map((message) => message.text), ['first', 'second']);
	assert.deepEqual(await texts(id), []);
});

test('a queue never answers what Anton asked, nor goes after a stop or a failure, until you say', async () => {
	const id = await task();
	await add(id, 'next job');
	await add(id, 'after it');
	await end(id, 'Postgres or SQLite?');
	assert.equal(sent.length, 0);
	assert.equal((await queue.messageQueue(id)).held, 'asked');

	const [first] = (await queue.messageQueue(id)).messages;
	await queue.sendQueued(id, first!.id);
	assert.deepEqual(sent.map((message) => message.text), ['next job']);

	await updateSession(id, { asking: null, stoppedAt: new Date().toISOString() });
	await end(id);
	assert.equal((await queue.messageQueue(id)).held, 'stopped');
	await updateSession(id, { stoppedAt: null, failure: 'reply', errorMessage: 'No credit' });
	assert.equal((await queue.messageQueue(id)).held, 'failed');
	assert.equal(await queue.advanceQueue(id), false);
	assert.equal(sent.length, 1);
});

test('one queued while the reply is being judged waits for the verdict; one queued once it is free goes at once', async () => {
	const id = await task();
	queue.noteJudging(id);
	settle(id);
	await add(id, 'do more');
	await soon();
	assert.equal(sent.length, 0, 'nobody knows yet whether the reply asks something');
	await updateSession(id, { asking: 'Which one?' });
	await queue.replyJudged(id);
	assert.equal(sent.length, 0);

	const free = await task();
	await end(free);
	await add(free, 'late');
	await soon();
	assert.deepEqual(sent.map((message) => message.text), ['late']);
});

test('send now joins the reply in progress, once however often it is pressed', async () => {
	const id = await task();
	await add(id, 'a');
	await add(id, 'b');
	const b = (await queue.messageQueue(id)).messages[1]!;
	const pressed = await Promise.allSettled([queue.sendQueued(id, b.id), queue.sendQueued(id, b.id)]);
	assert.equal(pressed.filter((press) => press.status === 'fulfilled').length, 1);
	assert.deepEqual(sent.map((message) => message.text), ['b']);
	assert.deepEqual(await texts(id), ['a']);
});

test('an open edit holds the next message, and saving sends what it now says', async () => {
	const id = await task();
	const file = { name: 'a.txt', path: 'uploads/a.txt', size: 1, kind: 'Text', text: 'hello', cut: null };
	const image = { data: Buffer.from('png').toString('base64'), mimeType: 'image/png', filename: 'a.png' };
	await add(id, 'draft', { context: '<selected_element>', files: [file, { ...file, name: 'b.txt', path: 'uploads/b.txt' }], images: [image, { ...image, filename: 'b.png' }] });
	const [queued] = (await queue.messageQueue(id)).messages;
	assert.deepEqual([queued!.files.length, queued!.images.length, queued!.element], [2, 2, true]);
	assert.equal('text' in queued!.files[0]!, false, "a file's text stays on the server");
	assert.equal(Buffer.from((await queue.queuedImage(id, queued!.images[0]!.id))!.data).toString(), 'png');

	await queue.holdForEdit(id, queued!.id, true);
	await end(id);
	assert.equal(sent.length, 0);
	await queue.editQueued(id, queued!.id, { ...nothing, text: 'final', message: 'final', keepFiles: ['uploads/b.txt'], keepImages: [queued!.images[1]!.id], keepElement: true, images: [{ ...image, filename: 'c.png' }] });
	await soon();
	assert.equal(sent.length, 1);
	assert.match(sent[0]!.text, /^final\n\n<selected_element>\n\n<attachment name="b\.txt"[^>]*>\nhello\n<\/attachment>$/);
	assert.equal(sent[0]!.images, 2);
	await assert.rejects(queue.editQueued(id, queued!.id, { ...nothing, text: 'x', message: 'x' }), /no longer in the queue/);
	assert.equal(Number((await (await appDb()).execute('SELECT COUNT(*) AS n FROM queued_message_images')).rows[0]!.n), 0, 'its pictures go with it');
});

test('an edit whose kept and added pictures are too large together is refused, and the message stays as it was', async () => {
	const id = await task();
	const photo = (name: string) => ({ data: 'A'.repeat(6 * 1024 * 1024), mimeType: 'image/png', filename: name });
	await add(id, 'look', { images: ['a', 'b', 'c', 'd'].map(photo) });
	const before = (await queue.messageQueue(id)).messages[0]!;
	assert.deepEqual(before.images.map((image) => image.size), Array(4).fill(4.5 * 1024 * 1024), 'the composer checks an edit before it uploads');
	const keep = before.images.map((image) => image.id);
	const edit = { ...nothing, text: 'look again', message: 'look again' };
	await assert.rejects(queue.editQueued(id, before.id, { ...edit, keepImages: keep, images: ['e', 'f', 'g', 'h'].map(photo) }), /up to 20 MB of images per message/);
	assert.deepEqual((await queue.messageQueue(id)).messages[0], before);
	await queue.editQueued(id, before.id, { ...edit, keepImages: keep.slice(0, 3), images: [photo('e')] });
	assert.deepEqual((await queue.messageQueue(id)).messages[0]!.images.map((image) => image.filename), ['a', 'b', 'c', 'e']);
});

test('cancelling an edit, or removing the message, lets the queue move', async () => {
	const id = await task();
	await add(id, 'a');
	await add(id, 'b');
	const [a] = (await queue.messageQueue(id)).messages;
	await queue.holdForEdit(id, a!.id, true);
	await end(id);
	await queue.removeQueued(id, a!.id);
	await soon();
	assert.deepEqual(sent.map((message) => message.text), ['b']);
});

test('a refused message stays, says why, and is tried again when the next reply ends', async () => {
	const id = await task();
	await add(id, 'a');
	refuse = "Today's spending cap of $1 is reached.";
	await end(id);
	const view = await queue.messageQueue(id);
	assert.deepEqual([view.held, view.messages[0]!.error, view.messages[0]!.sending], ['unsent', `Not sent: ${refuse}`, false]);
	assert.equal(isWorking(id), false);
	assert.equal(await queue.advanceQueue(id), false, 'it is not tried over and over');
	refuse = null;
	await queue.resumeQueues(path.join(dir, 'no-flue.db'));
	assert.deepEqual(sent.map((message) => message.text), ['a'], 'a restart picks up a queue with no reply left to end');
});

test('one removed or moved as it is about to go is not sent in its old place', async () => {
	const id = await task();
	await add(id, 'a');
	await add(id, 'b');
	await add(id, 'c');
	const [a, b, c] = (await queue.messageQueue(id)).messages;
	queue.noteJudging(id);
	settle(id);
	await Promise.all([queue.removeQueued(id, a!.id), queue.orderQueue(id, [c!.id, b!.id]), queue.replyJudged(id)]);
	await soon();
	assert.deepEqual(sent.map((message) => message.text), ['c']);
	assert.deepEqual(await texts(id), ['b']);
});

test('one the server was handing over as it stopped waits for you, rather than going twice', async () => {
	const id = await task();
	await add(id, 'a');
	settle(id);
	const [a] = (await queue.messageQueue(id)).messages;
	await markQueuedSending(a!.id);
	await queue.resumeQueues(path.join(dir, 'no-flue.db'));
	const view = await queue.messageQueue(id);
	assert.equal(sent.length, 0);
	assert.equal(view.held, 'unsent');
	assert.match(view.messages[0]!.error!, /may already be in the chat/);
	await queue.sendQueued(id, a!.id);
	assert.deepEqual(sent.map((message) => message.text), ['a']);
	assert.deepEqual(await texts(id), []);
});

test('editing one that may already have gone keeps it waiting until you send it again', async () => {
	const id = await task();
	await add(id, 'message');
	await add(id, 'later');
	const [first] = (await queue.messageQueue(id)).messages;
	await markQueuedSending(first!.id);
	await end(id);
	assert.equal((await queue.messageQueue(id)).messages[0]!.unsure, true);
	await queue.holdForEdit(id, first!.id, true);
	await queue.editQueued(id, first!.id, { ...nothing, text: 'message revised', message: 'message revised' });
	await soon();
	const view = await queue.messageQueue(id);
	assert.equal(sent.length, 0);
	assert.deepEqual([view.held, view.messages[0]!.text, view.messages[0]!.unsure], ['unsent', 'message revised', true]);
	assert.match(view.messages[0]!.error!, /may already be in the chat/);
	await queue.sendQueued(id, first!.id);
	await soon();
	assert.deepEqual(sent.map((message) => message.text), ['message revised']);
	assert.deepEqual(await texts(id), ['later']);
});

test('one queued during a review goes once the review ends', async () => {
	const id = await task();
	await end(id);
	emit(id, 'Reviewer', 'submission_running', 'review-1');
	emit(id, 'Reviewer', 'submission_running', 'review-2');
	await add(id, 'after the review');
	await soon();
	emit(id, 'Reviewer', 'submission_settled', 'review-1');
	await soon();
	assert.equal(sent.length, 0);
	emit(id, 'Reviewer', 'submission_settled', 'review-2');
	await soon();
	assert.deepEqual(sent.map((message) => message.text), ['after the review']);
	assert.deepEqual(await texts(id), []);
});

test('a review ending never sends past a question, a stop, a failure or a verdict still to come', async () => {
	const review = async (id: string, during: () => Promise<void> | void) => {
		emit(id, 'Reviewer', 'submission_running', `review-${id}`);
		await add(id, 'next');
		await during();
		emit(id, 'Reviewer', 'submission_settled', `review-${id}`);
		await soon();
		return (await queue.messageQueue(id)).held;
	};
	const asked = await task();
	assert.equal(await review(asked, () => { settle(asked); return updateSession(asked, { asking: 'Which one?' }); }), 'asked');
	const stopped = await task();
	assert.equal(await review(stopped, () => { settle(stopped); return updateSession(stopped, { stoppedAt: new Date().toISOString() }); }), 'stopped');
	const failed = await task();
	settle(failed);
	emit(failed, 'Coder', 'submission_running', 'fails');
	// The failure is still being saved as the review ends.
	assert.equal(await review(failed, () => emit(failed, 'Coder', 'submission_settled', 'fails', 'failed')), 'failed');
	const judged = await task();
	await review(judged, () => { queue.noteJudging(judged); settle(judged); });
	assert.equal(sent.length, 0);
	await queue.replyJudged(judged);
	assert.equal(sent.length, 1);
});

test('a reply that ends before its message is off the queue still lets the next one go', async () => {
	const id = await task();
	await add(id, 'first');
	await add(id, 'second');
	meanwhile = async () => {
		meanwhile = null;
		await end(id);
	};
	await end(id);
	await soon();
	assert.deepEqual(sent.map((message) => message.text), ['first', 'second']);
	assert.deepEqual(await texts(id), []);
	assert.equal(isWorking(id), true);
});

test('one the agent has that cannot be taken off the queue says so, and never goes again by itself', async () => {
	const id = await task();
	await add(id, 'first');
	await add(id, 'second');
	const db = await appDb();
	await db.execute("CREATE TRIGGER keep_queued BEFORE DELETE ON queued_messages BEGIN SELECT RAISE(ABORT, 'disk full'); END");
	await end(id);
	await db.execute('DROP TRIGGER keep_queued');
	await end(id);
	await soon();
	const view = await queue.messageQueue(id);
	assert.deepEqual(sent.map((message) => message.text), ['first']);
	assert.deepEqual([view.held, view.messages[0]!.sending, view.messages[0]!.unsure], ['unsent', false, true]);
	assert.match(view.messages[0]!.error ?? '', /may already be in the chat/);
	await queue.removeQueued(id, view.messages[0]!.id);
	await soon();
	assert.deepEqual(sent.map((message) => message.text), ['first', 'second']);
});

test('only Anton’s own pages can change the queue', async () => {
	const id = await task();
	await add(id, 'first');
	await add(id, 'second');
	const before = await queue.messageQueue(id);
	const [first, second] = before.messages;
	const at = `https://anton.example.test/api/sessions/${id}/queue`;
	const writes: Array<[string, string, unknown?]> = [
		['POST', '', { text: 'x', message: 'x' }],
		['PUT', '/order', { ids: [second!.id, first!.id] }],
		['PATCH', `/${first!.id}`, { text: 'x', message: 'x', keepFiles: [], keepImages: [], keepElement: false }],
		['POST', `/${first!.id}/editing`, { on: true }],
		['POST', `/${first!.id}/send`],
		['DELETE', `/${first!.id}`],
	];
	const foreign: Array<Record<string, string>> = [
		{ Origin: 'https://evil.example', 'Sec-Fetch-Site': 'cross-site', 'Content-Type': 'text/plain' },
		{ Origin: 'https://preview.example.test', 'Sec-Fetch-Site': 'same-site', 'Content-Type': 'application/json' },
		{ Origin: 'https://evil.example', 'Content-Type': 'text/plain' },
	];
	for (const headers of foreign) {
		for (const [method, path, input] of writes) {
			const response = await sessionRoutes.request(`${at}${path}`, { method, headers, ...(input ? { body: JSON.stringify(input) } : {}) });
			assert.equal(response.status, 403, `${method} ${path} ${headers['Sec-Fetch-Site']}`);
			assert.doesNotMatch(((await response.json()) as { error: string }).error, /settings/i);
		}
	}
	assert.deepEqual(await queue.messageQueue(id), before);
	assert.equal((await sessionRoutes.request(at, { headers: foreign[0] })).status, 200);

	// What a browser sends from Anton's page, `send` included, whose body is `{}`.
	const own = { Origin: 'https://anton.example.test', 'Sec-Fetch-Site': 'same-origin', 'Content-Type': 'application/json' };
	for (const [method, path, input] of writes.slice(0, 5)) {
		assert.equal((await sessionRoutes.request(`${at}${path}`, { method, headers: own, body: JSON.stringify(input ?? {}) })).status, 200, `${method} ${path}`);
	}
	assert.equal((await sessionRoutes.request(`${at}/${second!.id}`, { method: 'DELETE', headers: own })).status, 200);
});

test('the routes add, order, edit and remove, announce it, and a deleted task keeps nothing', async () => {
	const id = await task();
	const changes: unknown[] = [];
	const stop = onChange((change) => changes.push(change));
	const call = async (method: string, at: string, body?: unknown) => {
		const response = await sessionRoutes.request(`/api/sessions/${id}/queue${at}`, { method, headers: { 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
		return { status: response.status, view: (await response.json()) as Awaited<ReturnType<typeof queue.messageQueue>> };
	};
	await call('POST', '', { text: 'a', message: 'a' });
	const { view } = await call('POST', '', { text: 'b', message: 'b', images: [{ data: 'cG5n', mimeType: 'image/png', filename: 'b.png' }] });
	assert.deepEqual(view.messages.map((message) => message.text), ['a', 'b']);
	assert.ok(changes.some((change) => JSON.stringify(change) === JSON.stringify({ kind: 'task', id, what: 'queue' })));
	const [a, b] = view.messages;
	assert.deepEqual((await call('PUT', '/order', { ids: [b!.id, a!.id] })).view.messages.map((message) => message.text), ['b', 'a']);
	assert.deepEqual((await call('PATCH', `/${a!.id}`, { text: 'a2', message: 'a2', keepFiles: [], keepImages: [], keepElement: false })).view.messages.map((message) => message.text), ['b', 'a2']);
	const image = await sessionRoutes.request(`/api/sessions/${id}/queue/images/${b!.images[0]!.id}`);
	assert.deepEqual([image.headers.get('content-type'), await image.text()], ['image/png', 'png']);
	assert.deepEqual((await call('DELETE', `/${a!.id}`)).view.messages.map((message) => message.text), ['b']);
	stop();

	await deleteSessionRecord(id);
	await add(id, 'too late');
	const db = await appDb();
	for (const table of ['queued_messages', 'queued_message_images']) assert.equal(Number((await db.execute({ sql: `SELECT COUNT(*) AS n FROM ${table} WHERE session_id = ?`, args: [id] })).rows[0]!.n), 0);
});

test("a queued message names the chat's secrets as they are when it goes, never their values", async () => {
	const { deleteChatSecret, saveChatSecrets } = await import('../src/services/secrets/chat-secrets.ts');
	const { withoutAgentNote } = await import('../src/core/attachments.ts');
	const id = await task();
	await saveChatSecrets(id, { OLD_KEY: 'old-value-123456' });
	await add(id, 'Call the API');
	await saveChatSecrets(id, { STRIPE_KEY: 'stripe-value-123456' });
	await deleteChatSecret(id, 'OLD_KEY');
	await end(id);
	const [message] = sent;
	assert.equal(withoutAgentNote(message!.text), 'Call the API');
	assert.match(message!.text, /<for-agent>[\s\S]*STRIPE_KEY/);
	assert.doesNotMatch(message!.text, /OLD_KEY|value-123456/);
});
