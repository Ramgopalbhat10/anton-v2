import type { FlueConversationMessage, FlueConversationSettlement } from '@flue/react';
import { describe, expect, it } from 'vitest';
import { matchesAction, progressTurns, webLinks } from '@/lib/progress';
import type { SubagentRun } from '@/lib/api/sessions';

const tool = (id: string, toolName: string, input: unknown, output?: unknown) => ({ type: 'dynamic-tool', toolCallId: id, toolName, input, output, state: output == null ? 'input-available' : 'output-available' });
const text = (text: string) => ({ type: 'text', text, state: 'done' });
const msg = (id: string, role: 'user' | 'assistant', submissionId: string, parts: unknown[], display = 'visible') => ({ id, role, display, submissionId, parts }) as FlueConversationMessage;
const settlement = (submissionId: string, outcome: FlueConversationSettlement['outcome'], answeredBySubmissionId?: string) => ({ submissionId, outcome, answeredBySubmissionId }) as FlueConversationSettlement;

describe('session progress', () => {
	it('groups all retained actions by their turn, including replies to joined messages, without reasoning or hidden messages', () => {
		const turns = progressTurns([
			msg('u1', 'user', 's1', [text('Inspect the gallery')]),
			msg('r1', 'assistant', 's1', [{ type: 'reasoning', text: 'Not a user-facing action' }, tool('call', 'read', { path: 'src/gallery.ts' }, 'gallery contents')]),
			msg('u2', 'user', 's2', [text('Also check Safari')]),
			msg('r2', 'assistant', 's2', [text('The gallery opens.')]),
			msg('u3', 'user', 's3', [text('Make the change')]),
			msg('r3', 'assistant', 's3', [tool('cmd', 'call_tool', { name: 'bash', arguments: { command: 'npm test' } }, 'failed\n\nCommand exited with code 2'), tool('edit', 'apply_patch', { input: 'patch' })]),
			msg('hidden', 'assistant', 's3', [text('Do not show')], 'hidden'),
		], [settlement('s1', 'completed'), settlement('s2', 'completed', 's1'), settlement('s3', 'aborted')], 'one', [], {});
		expect(turns.map(({ title, actions }) => [title, actions.map(({ category, status }) => [category, status])])).toEqual([
			['Inspect the gallery', [['Reads', 'Done'], ['Replies', 'Done']]],
			['Make the change', [['Shell', 'Failed'], ['Edits', 'Stopped']]],
		]);
		expect(matchesAction(turns[0].actions[0], 'gallery contents')).toBe(true);
		expect(matchesAction(turns[1].actions[0], 'npm test')).toBe(true);
	});

	it('shows retained browser, computer and script steps with usable screenshot references', () => {
		const runs = [{ agent: 'browser', toolCallId: 'delegate', status: 'done', steps: [{ id: 'browse', tool: 'browser', state: 'done', input: { action: 'screenshot' }, output: '{"screenshot":"../outputs/screenshots/page.png"}' }] }] as SubagentRun[];
		const turns = progressTurns([
			msg('r1', 'assistant', 's1', [tool('delegate', 'task', { agent: 'browser' }, 'Done'), tool('script', 'run_script', { code: 'return await tools.read(...)' }, 'done'),
				tool('computer', 'computer', { action: 'look' }, { content: [{ type: 'text', text: '{"screenshot":"screenshots/window.png"}' }] }),
				tool('read', 'read', { path: 'file.png' }, [{ type: 'image', data: 'att_picture', mimeType: 'image/png' }])]),
		], [], 'one', runs, { script: [{ tool: 'read', input: 'README.md', state: 'done', durationMs: 10 }] });
		expect(turns[0].actions.map(({ id }) => id)).toEqual(['delegate', 'browse', 'script', 'script:script:0', 'computer', 'read']);
		expect(turns[0].actions.flatMap(({ images }) => images)).toEqual([
			{ sessionId: 'one', path: 'screenshots/page.png' },
			{ sessionId: 'one', path: 'screenshots/window.png' },
			{ sessionId: 'one', path: 'file.png', src: '/api/agents/coder/one/attachments/att_picture' },
		]);
	});

	it('links only distinct HTTP sources from a web result, not embedded credentials or unsafe schemes', () => {
		expect(webLinks('[Example](https://example.test/page_(book)) and https://example.test/page_(book). https://user:secret@example.test/ javascript:alert(1)').map((url) => url.href)).toEqual(['https://example.test/page_(book)']);
	});

	it('marks input streaming as running and makes script call output searchable', () => {
		const turns = progressTurns([msg('r', 'assistant', 's', [
			{ ...tool('new', 'read', undefined), state: 'input-streaming' }, tool('script', 'run_script', {}, 'Printed only a summary'),
		])], [], 'one', [], { script: [{ tool: 'read', input: 'file', inputDetail: '{"path":"README.md"}', output: 'File contents', durationMs: 10, state: 'done' }] });
		expect(turns[0].actions[0].status).toBe('Running');
		expect(matchesAction(turns[0].actions[2], 'file contents')).toBe(true);
		expect(matchesAction(turns[0].actions[2], 'readme.md')).toBe(true);
	});

	it('skips a malformed screenshot reference and keeps the action', () => {
		const output = String.raw`log copied from JavaScript: "path":"screenshots/\x61.png" then "path":"screenshots/good.png"`;
		const [turn] = progressTurns([msg('r', 'assistant', 's', [tool('b', 'browser', { action: 'read' }, output)])], [], 'one', [], {});
		expect(turn.actions.map(({ status, images }) => [status, images])).toEqual([['Done', [{ sessionId: 'one', path: 'screenshots/good.png' }]]]);
	});

	it("reads a failure from the tool's own result, not from notes after it or text it read", () => {
		const exit = 'Tests failed\n\nCommand exited with code 1';
		const note = { type: 'text', text: 'A background job is still running.' };
		const [turn] = progressTurns([msg('r', 'assistant', 's', [
			tool('bash', 'bash', {}, [{ type: 'text', text: exit }, note]),
			tool('noted', 'bash', {}, [{ type: 'text', text: 'ok' }, { type: 'text', text: exit }]),
			tool('read', 'read', {}, exit),
			tool('script', 'run_script', {}, 'The program failed. Error: example'),
			tool('printed', 'run_script', {}, 'printed first\nThe program ran out of time. Timed out'),
			tool('quoted', 'run_script', {}, JSON.stringify({ log: 'x\nThe program failed. Error' })),
			tool('delegate', 'task', {}, 'Answer'),
		])], [], 'one', [{ agent: 'tester', toolCallId: 'delegate', status: 'done', steps: [
			{ id: 'sub-bash', tool: 'bash', state: 'done', durationMs: 5, output: exit },
			{ id: 'sub-script', tool: 'run_script', state: 'done', durationMs: 5, output: JSON.stringify('printed\nThe program failed. Error: example') },
		] }] as SubagentRun[], {});
		expect(turn.actions.map(({ id, status }) => [id, status])).toEqual([
			['bash', 'Failed'], ['noted', 'Done'], ['read', 'Done'], ['script', 'Failed'], ['printed', 'Failed'], ['quoted', 'Done'],
			['delegate', 'Done'], ['sub-bash', 'Failed'], ['sub-script', 'Failed'],
		]);
	});

	it('shows only the interrupted step of a stopped subagent as stopped', () => {
		const runs = [{ agent: 'tester', toolCallId: 'delegate', status: 'stopped', steps: [
			{ id: 'finished', tool: 'read', state: 'done', durationMs: 0 }, { id: 'open', tool: 'bash', state: 'done', durationMs: null },
		] }] as SubagentRun[];
		const [turn] = progressTurns([msg('r', 'assistant', 's', [tool('delegate', 'task', {}, 'Stopped')])], [], 'one', runs, {});
		expect(turn.actions.map(({ id, status }) => [id, status])).toEqual([['delegate', 'Done'], ['finished', 'Done'], ['open', 'Stopped']]);
	});
});
