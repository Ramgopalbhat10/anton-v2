import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import type { Session } from '../src/core/types.ts';

const dir = mkdtempSync(path.join(os.tmpdir(), 'anton-mobile-list-'));
process.env.ANTON_DATA_DIR = dir;
after(() => rmSync(dir, { recursive: true, force: true }));

const { LIST_REPLY_CHARS, listRow } = await import('../src/routes/mobile.ts');

const session = (patch: Partial<Session>) => ({ id: 't1', title: 'Task', status: 'idle', working: false, createdAt: '2026-01-01T00:00:00.000Z', ...patch }) as Session;

test('the app task list leaves out the plan and sends only the start of a long last reply', () => {
	const long = 'line\n'.repeat(1_000);
	const row = listRow(session({ plan: '# Plan\n'.repeat(500), lastReply: long, asking: 'Which branch?' }));
	assert.equal('plan' in row, false);
	assert.equal(row.lastReply, long.slice(0, LIST_REPLY_CHARS));
	assert.equal(row.asking, 'Which branch?');
	assert.equal(row.title, 'Task');
});

test('a short or missing last reply is sent as it is', () => {
	assert.equal(listRow(session({ lastReply: 'Done.' })).lastReply, 'Done.');
	assert.equal(listRow(session({ lastReply: null as never })).lastReply, null);
});

test('mobile listSessionRows SQL projection preserves threadState and matches unprojected listRow bit-for-bit', async () => {
	const { appDb } = await import('../src/db/client.ts');
	const { upsertProject } = await import('../src/db/projects.ts');
	const { setProviders } = await import('../src/providers/index.ts');
	const { listSessionRows, listSessions } = await import('../src/services/tasks/sessions.ts');

	setProviders({ sandbox: { name: 'none', find: async () => null, running: async () => [] } as never, store: {} as never, git: {} as never, models: { name: 'x', list: async () => [] } });
	const project = await upsertProject('acme/demo', 'main');
	const db = await appDb();
	await db.execute({
		sql: `INSERT INTO sessions (id, project_id, flue_conversation_id, status, model, reasoning, title, branch, base_branch, base_sha, plan_mode, created_at, brief, plan, last_reply, asking)
			VALUES ('m1', ?, 'm1', 'stopped', 'x', 'off', 'Queued', 'b1', 'main', 'base', 1, '2026-11-01T00:00:00.000Z', ?, ?, ?, 'Which API?')`,
		args: [project.id, 'Brief '.repeat(200), 'Plan '.repeat(200), 'Reply '.repeat(500)],
	});
	await db.execute({
		sql: `INSERT INTO sessions (id, project_id, flue_conversation_id, status, model, reasoning, title, branch, base_branch, base_sha, plan_mode, created_at, brief, plan, last_reply)
			VALUES ('m2', ?, 'm2', 'stopped', 'x', 'off', 'Queued brief', 'b2', 'main', 'base', 0, '2026-11-02T00:00:00.000Z', ?, null, null)`,
		args: [project.id, 'Long queued brief '.repeat(50)],
	});

	const projected = (await listSessionRows({ replyChars: LIST_REPLY_CHARS, textChars: 1, wholeReplyThreads: 0 })).map(listRow);
	const full = (await listSessions()).map(listRow);
	assert.deepEqual(projected, full);
	assert.equal(JSON.stringify(projected), JSON.stringify(full));
	assert.equal(projected.find((item) => item.id === 'm2')?.threadState, 'queued');
});
