import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

const dir = mkdtempSync(path.join(os.tmpdir(), 'anton-joins-'));
process.env.ANTON_DATA_DIR = dir;
after(() => rmSync(dir, { recursive: true, force: true }));

import { onChange } from '../src/core/changes.ts';
const { joinsFor, noteDelivery, recordJoinEvent, startReplyJoins } = await import('../src/services/tasks/joins.ts');
const { upsertProject } = await import('../src/db/projects.ts');
const { insertSession } = await import('../src/db/sessions.ts');

const project = await upsertProject('acme/demo', 'main');
const addTask = (id: string) =>
	insertSession({ id, projectId: project.id, title: id, model: 'x', reasoning: null, branch: 'main', baseBranch: 'main', baseSha: 'abc', planMode: false });
await addTask('t');

test('a message that starts a reply is not a join', async () => {
	await noteDelivery('t', 'Build it');
	assert.deepEqual(await joinsFor('t'), []);
});

test('a message given mid-reply is noted after the tool call the agent last started, and after its last words when it had said them', async () => {
	recordJoinEvent({ type: 'tool_start', instanceId: 't', toolCallId: 'call-1' });
	// A subagent's own calls are not the reply's.
	recordJoinEvent({ type: 'tool_start', instanceId: 't', taskId: 'sub', toolCallId: 'sub-call' });
	await noteDelivery('t', '  Why is it taking so long?  ', new Date('2026-10-16T14:00:00Z'));
	recordJoinEvent({ type: 'message_end', instanceId: 't', message: { role: 'assistant', content: [{ type: 'text', text: 'Done.' }] } });
	await noteDelivery('t', 'And the docs?', new Date('2026-10-16T14:01:00Z'));
	assert.deepEqual(await joinsFor('t'), [
		{ text: 'Why is it taking so long?', afterTool: 'call-1', final: false, at: '2026-10-16T14:00:00.000Z' },
		{ text: 'And the docs?', afterTool: 'call-1', final: true, at: '2026-10-16T14:01:00.000Z' },
	]);
	// Once the reply settles, the next message starts a reply of its own.
	recordJoinEvent({ type: 'submission_settled', instanceId: 't' });
	await noteDelivery('t', 'Next');
	assert.equal((await joinsFor('t')).length, 2);
});

test('Reviewer or joined settlements do not clear an active Coder join anchor', async () => {
	await addTask('t-rev');
	recordJoinEvent({ type: 'submission_running', instanceId: 't-rev', submissionId: 'host-1', agentName: 'Coder' });
	recordJoinEvent({ type: 'tool_start', instanceId: 't-rev', toolCallId: 'call-a', toolName: 'read', agentName: 'Coder' });
	// Reviewer or another submission settling on the same task id must leave Coder's anchor intact.
	recordJoinEvent({ type: 'submission_settled', instanceId: 't-rev', submissionId: 'rev-1', agentName: 'Reviewer' });
	recordJoinEvent({ type: 'submission_settled', instanceId: 't-rev', submissionId: 'joined-1', agentName: 'Coder' });
	await noteDelivery('t-rev', 'Keep going', new Date('2026-10-16T14:02:00Z'));
	assert.deepEqual(await joinsFor('t-rev'), [
		{ text: 'Keep going', afterTool: 'call-a', final: false, at: '2026-10-16T14:02:00.000Z', hostSubmissionId: 'host-1' },
	]);
});

test('hidden update_todos calls (including via call_tool) are ignored and parallel tool batches anchor at the last visible tool', async () => {
	await addTask('t-tools');
	recordJoinEvent({ type: 'submission_running', instanceId: 't-tools', submissionId: 'host-2' });
	recordJoinEvent({ type: 'tool_start', instanceId: 't-tools', toolCallId: 'todo-1', toolName: 'update_todos' });
	recordJoinEvent({
		type: 'message_end',
		instanceId: 't-tools',
		message: {
			role: 'assistant',
			content: [{ type: 'toolCall', id: 'ct-todo-0', name: 'call_tool', arguments: { name: 'update_todos', arguments: {} } }],
		},
	});
	recordJoinEvent({ type: 'tool_start', instanceId: 't-tools', toolCallId: 'ct-todo-0', toolName: 'call_tool' });
	await noteDelivery('t-tools', 'Before visible work');
	assert.deepEqual(await joinsFor('t-tools'), []);

	recordJoinEvent({
		type: 'message_end',
		instanceId: 't-tools',
		message: {
			role: 'assistant',
			content: [
				{ type: 'toolCall', id: 'call-1', name: 'read' },
				{ type: 'toolCall', id: 'call-2', name: 'grep' },
				{ type: 'toolCall', id: 'todo-2', name: 'update_todos' },
				{ type: 'toolCall', id: 'ct-todo-1', name: 'call_tool', arguments: { name: 'update_todos', arguments: {} } },
			],
		},
	});
	// Parallel tool_start arriving out of order must not regress the anchor back to call-1 or hidden todo calls.
	recordJoinEvent({ type: 'tool_start', instanceId: 't-tools', toolCallId: 'call-1', toolName: 'read' });
	recordJoinEvent({ type: 'tool_start', instanceId: 't-tools', toolCallId: 'todo-2', toolName: 'update_todos' });
	recordJoinEvent({ type: 'tool_start', instanceId: 't-tools', toolCallId: 'ct-todo-1', toolName: 'call_tool' });
	await noteDelivery('t-tools', 'Also check tests', new Date('2026-10-16T14:03:00Z'));
	assert.deepEqual(await joinsFor('t-tools'), [
		{ text: 'Also check tests', afterTool: 'call-2', final: false, at: '2026-10-16T14:03:00.000Z', hostSubmissionId: 'host-2' },
	]);
});

test('text-only reply records afterTool null, startReplyJoins resets progress, and noteDelivery announces live join and invalidation', async () => {
	await addTask('t-text');
	const announced: unknown[] = [];
	const stop = onChange((change) => {
		if ((change.kind === 'join' || (change.kind === 'task' && change.what === 'joins')) && change.id === 't-text') announced.push(change);
	});
	try {
		recordJoinEvent({ type: 'submission_running', instanceId: 't-text', submissionId: 'host-3' });
		recordJoinEvent({ type: 'message_end', instanceId: 't-text', message: { role: 'assistant', content: [{ type: 'text', text: 'First answer.' }] } });
		const at = new Date('2026-10-16T14:04:00Z');
		const expected = { text: 'Follow up', afterTool: null, final: true, at: '2026-10-16T14:04:00.000Z', hostSubmissionId: 'host-3' };
		const saved = noteDelivery('t-text', 'Follow up', at);
		assert.deepEqual(announced, [{ kind: 'join', id: 't-text', join: expected }]);
		await saved;
		assert.deepEqual(await joinsFor('t-text'), [expected]);
		assert.deepEqual(announced, [
			{ kind: 'join', id: 't-text', join: expected },
			{ kind: 'task', id: 't-text', what: 'joins' },
		]);

		// Starting a new reply clears stale anchor progress even without a fresh submission_running event.
		startReplyJoins('t-text');
		await noteDelivery('t-text', 'Fresh opening');
		assert.equal((await joinsFor('t-text')).length, 1);
	} finally {
		stop();
	}
});
