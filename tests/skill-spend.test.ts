import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SkillEvent } from '../src/db/skill-events.ts';
import { taskWindowSpend, windowSpend } from '../src/services/insights/skill-spend.ts';

let seq = 0;
const event = (fields: Partial<SkillEvent>): SkillEvent => ({
	id: `e${seq++}`,
	sessionId: 't1',
	submissionId: null,
	lane: 'main',
	kind: 'activated',
	skill: null,
	version: null,
	trigger: null,
	toolCallId: null,
	path: null,
	added: null,
	removed: null,
	ok: null,
	detail: null,
	at: '',
	...fields,
});
const at = (minute: number) => new Date(Date.UTC(2026, 11, 15, 10, minute)).toISOString();
const tick = (minute: number, cost: number, sessionId = 't1') => ({ sessionId, at: at(minute), cost });

test('window spend splits each call between the skills active then, and the rest is the task’s own', () => {
	const events = [
		event({ kind: 'activated', skill: 'tdd', at: at(1) }),
		event({ kind: 'activated', skill: 'tdd', at: at(2) }),
		event({ kind: 'activated', skill: 'pdf', lane: 'explorer-1', at: at(3) }),
		event({ kind: 'window_closed', lane: 'explorer-1', at: at(5), detail: { skills: ['pdf'] } }),
		event({ kind: 'window_closed', lane: 'main', at: at(8), detail: { skills: ['tdd'] } }),
		event({ kind: 'activated', skill: 'tdd', at: at(10) }),
	];
	const usage = [tick(0, 1), tick(2, 1), tick(4, 2), tick(6, 1), tick(9, 5), tick(12, 3)];
	const spend = taskWindowSpend(events, usage);
	assert.deepEqual(Object.fromEntries([...spend].map(([skill, entry]) => [skill, entry.spend])), { '': 6, tdd: 1 + 1 + 1 + 3, pdf: 1 });
	assert.equal(spend.get('tdd')!.windows, 2, 'activating again in an open window opens no second one');
	assert.equal(spend.get('tdd')!.ms, (7 + 2) * 60_000, 'a window still open ends at the last call');
	assert.equal(spend.get('pdf')!.ms, 2 * 60_000);
});

test('summed across tasks, tasks that activated nothing are left out', () => {
	const events = [event({ sessionId: 'a', skill: 'tdd', at: at(0) }), event({ sessionId: 'b', kind: 'offered', skill: 'tdd', at: at(0) })];
	const spend = windowSpend(events, [tick(1, 2, 'a'), tick(1, 9, 'b')]);
	assert.deepEqual([...spend].map(([skill, entry]) => [skill, entry.spend]), [['tdd', 2]]);
});
