import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import * as v from 'valibot';

const dir = mkdtempSync(path.join(os.tmpdir(), 'anton-chat-secrets-'));
process.env.ANTON_DATA_DIR = dir;
after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));

const { appDb } = await import('../src/db/client.ts');
const { chatSecretRows, putChatSecrets } = await import('../src/db/chat-secrets.ts');
const { deleteSessionRecord, insertSession } = await import('../src/db/sessions.ts');
const { chatSecretNames, saveChatSecrets } = await import('../src/services/secrets/chat-secrets.ts');
const { CHAT_SECRETS } = await import('../src/routes/shared.ts');

const task = (id: string) => insertSession({ id, title: 'Task', projectId: null, model: 'x', reasoning: null, branch: 'b', baseBranch: 'main', baseSha: 'abc', planMode: false });

test('a save that lands after its task was deleted keeps nothing', async () => {
	await task('gone');
	await putChatSecrets('gone', { TOKEN: 'sealed-1' });
	await deleteSessionRecord('gone');
	// What a save that read the task just before the delete does next.
	assert.equal(await putChatSecrets('gone', { TOKEN: 'sealed-2' }), false);
	assert.deepEqual(await chatSecretRows('gone'), []);
});

test("a server from before chat secrets, which deletes only the task's own row, leaves none behind", async () => {
	await task('rolled-back');
	await task('kept');
	await saveChatSecrets('rolled-back', { TOKEN: 'value-123456' });
	await saveChatSecrets('kept', { TOKEN: 'value-123456' });
	await (await appDb()).execute("DELETE FROM sessions WHERE id = 'rolled-back'");
	assert.deepEqual(await chatSecretRows('rolled-back'), []);
	assert.deepEqual(await chatSecretNames('kept'), ['TOKEN']);
});

test('a value no command could be started with is refused before it is saved, without repeating it', async () => {
	const secrets = { EXAMPLE: 'fixture\0value' };
	const parsed = v.safeParse(CHAT_SECRETS, secrets);
	assert.equal(parsed.success, false);
	assert.doesNotMatch(parsed.issues!.map((issue) => issue.message).join(), /fixture/);
	await task('nul');
	await assert.rejects(saveChatSecrets('nul', secrets), (error: Error) => /EXAMPLE/.test(error.message) && !error.message.includes('fixture'));
	assert.deepEqual(await chatSecretNames('nul'), []);
	assert.equal(v.safeParse(CHAT_SECRETS, { PEM: 'line one\nline two' }).success, true);
	for (const bad of [{ '1A': 'x' }, { A: '' }, { A: 'x'.repeat(16_385) }, { ['A'.repeat(101)]: 'x' }]) assert.equal(v.safeParse(CHAT_SECRETS, bad).success, false);
});

test('a chat holds up to 50, counting those it has', async () => {
	await task('full');
	const some = (from: number, count: number) => Object.fromEntries(Array.from({ length: count }, (_, i) => [`S${from + i}`, 'value']));
	await saveChatSecrets('full', some(0, 49));
	await assert.rejects(saveChatSecrets('full', some(49, 2)), /up to 50 secrets/);
	assert.equal((await saveChatSecrets('full', some(48, 2))).length, 50, 'one replaced, one new');
});
