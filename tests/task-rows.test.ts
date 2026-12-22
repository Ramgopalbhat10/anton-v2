import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { ROW_TEXT_CHARS, taskRows, WHOLE_REPLY_THREADS } from '../src/core/task-rows.ts';
import type { Session } from '../src/core/types.ts';

const dir = mkdtempSync(path.join(os.tmpdir(), 'anton-task-rows-'));
process.env.ANTON_DATA_DIR = dir;
after(() => rmSync(dir, { recursive: true, force: true }));

const long = (word: string) => `${word} `.repeat(600);
const task = (patch: Partial<Session>): Session =>
	({ id: 't', projectId: 'p', repo: 'a/b', title: 'T', spaceId: null, lastReply: null, lastInput: null, brief: null, handingBrief: null, plan: null, asking: null, ...patch }) as Session;

test('a row cuts long texts to a row’s length and names them', () => {
	const [row] = taskRows([task({ lastReply: long('reply'), lastInput: long('input'), brief: long('brief'), handingBrief: long('handing'), plan: long('plan'), asking: long('asking') })]);
	assert.equal(row.lastReply!.length, ROW_TEXT_CHARS.lastReply);
	assert.equal(row.lastInput!.length, ROW_TEXT_CHARS.lastInput);
	assert.equal(row.brief!.length, ROW_TEXT_CHARS.brief);
	assert.equal(row.handingBrief!.length, ROW_TEXT_CHARS.handingBrief);
	assert.equal(row.plan!.length, ROW_TEXT_CHARS.plan);
	assert.ok(long('reply').startsWith(row.lastReply!));
	assert.ok(long('handing').startsWith(row.handingBrief!));
	// A question is shown and notified whole.
	assert.equal(row.asking, long('asking'));
	assert.deepEqual(row.cut, ['lastReply', 'lastInput', 'brief', 'handingBrief', 'plan']);
});

test('a row with short texts is the task as it is', () => {
	const session = task({ lastReply: 'Done.', plan: '1. Fix it', brief: null });
	const [row] = taskRows([session]);
	assert.deepEqual(row, session);
	assert.equal('cut' in row, false);
});

test('a project’s threads cut their last reply like every other row; the project page reads them whole on its own', () => {
	const threads = Array.from({ length: 3 }, (_, i) => task({ id: `t${i}`, spaceId: 's1', lastReply: long('reply') }));
	const chat = task({ id: 'chat', lastReply: long('reply') });
	for (const row of taskRows([...threads, chat])) assert.deepEqual(row.cut, ['lastReply']);
});

test('a cut never splits a character in two', () => {
	const chars = ROW_TEXT_CHARS.lastInput;
	const text = `${'a'.repeat(chars - 1)}😀 and more`;
	const [row] = taskRows([task({ lastInput: text })]);
	assert.equal(row.lastInput, 'a'.repeat(chars - 1));
});

test('rows leave the tasks they were made from untouched', () => {
	const session = task({ lastReply: long('reply') });
	taskRows([session]);
	assert.equal(session.lastReply, long('reply'));
});

test('listSessionRows SQL substr projection matches listSessions + taskRows bit-for-bit across spaces, ties, and surrogates', async () => {
	const { appDb } = await import('../src/db/client.ts');
	const { upsertProject } = await import('../src/db/projects.ts');
	const { setProviders } = await import('../src/providers/index.ts');
	const { listSessionRows, listSessions } = await import('../src/services/tasks/sessions.ts');

	setProviders({ sandbox: { name: 'none', find: async () => null, running: async () => [] } as never, store: {} as never, git: {} as never, models: { name: 'x', list: async () => [] } });
	const project = await upsertProject('acme/demo', 'main');
	const db = await appDb();
	const surrogateBoundary = `${'a'.repeat(ROW_TEXT_CHARS.lastInput - 1)}😀 trailing`;
	const bigPlan = 'P'.repeat(1200);
	const bigBrief = 'B'.repeat(900);
	const bigHand = 'H'.repeat(800);
	const bigReply = 'R'.repeat(2000);
	const tiedAt = '2026-11-01T12:00:00.000Z';

	const inserts: Array<{ id: string; spaceId: string | null; at: string }> = [];
	for (let i = 0; i < WHOLE_REPLY_THREADS + 6; i++) {
		inserts.push({ id: `sp1-${String(i).padStart(2, '0')}`, spaceId: 'sp1', at: i < 5 ? tiedAt : new Date(1700000000000 + i * 1000).toISOString() });
	}
	for (let i = 0; i < 4; i++) inserts.push({ id: `sp2-${i}`, spaceId: 'sp2', at: new Date(1700000100000 + i * 1000).toISOString() });
	inserts.push({ id: 'loose-1', spaceId: null, at: '2026-11-02T00:00:00.000Z' });
	inserts.push({ id: 'short-1', spaceId: 'sp2', at: '2026-11-03T00:00:00.000Z' });

	await db.batch(
		inserts.map((entry) => ({
			sql: `INSERT INTO sessions (id, project_id, flue_conversation_id, status, model, reasoning, title, branch, base_branch, base_sha, plan_mode, created_at, space_id, last_reply, last_input, brief, handing_brief, plan, asking)
				VALUES (?, ?, ?, 'stopped', 'x', 'off', ?, ?, 'main', 'base', 0, ?, ?, ?, ?, ?, ?, ?, ?)`,
			args: [
				entry.id,
				project.id,
				entry.id,
				entry.id,
				`b/${entry.id}`,
				entry.at,
				entry.spaceId,
				entry.id === 'short-1' ? 'short reply' : bigReply,
				entry.id === 'short-1' ? 'short' : surrogateBoundary,
				entry.id === 'short-1' ? null : bigBrief,
				entry.id === 'short-1' ? null : bigHand,
				entry.id === 'short-1' ? null : bigPlan,
				entry.id === 'loose-1' ? 'Full question stays whole?' : null,
			],
		})),
		'write',
	);

	const projected = taskRows(await listSessionRows());
	const full = taskRows(await listSessions());
	assert.equal(projected.length, inserts.length);
	assert.deepEqual(projected, full);
	assert.equal(JSON.stringify(projected), JSON.stringify(full));
	const sp1 = projected.filter((row) => row.spaceId === 'sp1');
	assert.ok(sp1.every((row) => row.cut?.includes('lastReply') && row.lastReply === bigReply.slice(0, ROW_TEXT_CHARS.lastReply)));
	assert.equal(sp1[0]!.lastInput, 'a'.repeat(ROW_TEXT_CHARS.lastInput - 1));

	// The project page reads its newest threads' replies whole, in the list's order.
	const { listThreadReplies } = await import('../src/db/sessions.ts');
	const replies = await listThreadReplies('sp1');
	assert.equal(replies.length, WHOLE_REPLY_THREADS);
	assert.deepEqual(replies.map((reply) => reply.id), full.filter((row) => row.spaceId === 'sp1').slice(0, WHOLE_REPLY_THREADS).map((row) => row.id));
	assert.ok(replies.every((reply) => reply.lastReply === bigReply));
	assert.deepEqual(await listThreadReplies('sp2'), [...full.filter((row) => row.spaceId === 'sp2')].map((row) => ({ id: row.id, lastReply: row.id === 'short-1' ? 'short reply' : bigReply })));
});
