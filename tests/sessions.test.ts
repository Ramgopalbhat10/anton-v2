import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { onChange } from '../src/core/changes.ts';

const dir = mkdtempSync(path.join(os.tmpdir(), 'anton-sessions-test-'));
process.env.ANTON_DATA_DIR = dir;
after(() => rmSync(dir, { recursive: true, force: true }));

const { appDb } = await import('../src/db/client.ts');
const { insertSession, updateSession } = await import('../src/db/sessions.ts');

test('migration 59 indexes exist and metadata-only updateSession emits task meta rather than state', async () => {
	const db = await appDb();
	const expectedIndexes = [
		'usage_log_session_at',
		'usage_log_space_at',
		'issue_tasks_automation',
		'review_findings_source_created',
		'sessions_created',
		'sessions_space_created',
		'sessions_project',
		'sessions_pr',
		'review_runs_session_started',
		'automations_project',
		'automations_space',
		'space_todo_handoffs_todo',
		'space_repos_project',
	];
	const rows = await db.execute(`SELECT name FROM sqlite_master WHERE type = 'index'`);
	const present = new Set(rows.rows.map((row) => String(row.name)));
	for (const name of expectedIndexes) assert.ok(present.has(name), `missing index ${name}`);

	await insertSession({
		id: 'sess-meta',
		projectId: '',
		title: 'Initial',
		model: 'm1',
		reasoning: null,
		branch: '',
		baseBranch: '',
		baseSha: '',
		planMode: false,
	});

	const seen: unknown[] = [];
	const stop = onChange((change) => change.kind === 'task' && change.id === 'sess-meta' && seen.push(change));
	await updateSession('sess-meta', { title: 'Renamed', pinnedAt: '2026-10-16T00:00:00.000Z' });
	await updateSession('sess-meta', { stoppedAt: '2026-10-16T00:01:00.000Z' });
	stop();

	assert.deepEqual(seen, [
		{ kind: 'task', id: 'sess-meta', what: 'meta' },
		{ kind: 'task', id: 'sess-meta', what: 'state' },
	]);
});
