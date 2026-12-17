import type { FlueConversationMessage } from '@flue/react';
import { describe, expect, it } from 'vitest';
import type { Join } from '@/lib/api/sessions';
import { placeJoined } from '@/lib/joined';

describe('placeJoined segment cache', () => {
	it('reuses referentially identical segment objects across repeated calls when parts are unchanged', () => {
		const assistant = {
			id: 'a1',
			role: 'assistant',
			submissionId: 'sub-main',
			parts: [
				{ type: 'dynamic-tool', toolCallId: 'tool-1', toolName: 'read', state: 'output-available', input: {}, output: 'ok' },
				{ type: 'text', text: 'Answer text' },
			],
		} as unknown as FlueConversationMessage;
		const joined = {
			id: 'u2',
			role: 'user',
			submissionId: 'sub-join',
			parts: [{ type: 'text', text: 'Check this too' }],
		} as unknown as FlueConversationMessage;
		const joins: Join[] = [{ text: 'Check this too', afterTool: 'tool-1', final: false, at: '2026-10-16T14:00:00.000Z' }];
		const answeredBy = new Map<string, string | undefined>([['sub-join', 'sub-main']]);

		const first = placeJoined([assistant, joined], joins, answeredBy);
		const second = placeJoined([assistant, joined], joins, answeredBy);

		expect(first[0].segment).toBeDefined();
		expect(second[0].segment).toBe(first[0].segment);
		expect(second[2].segment).toBe(first[2].segment);
		expect(first[0].segment?.key).toBe('a1');
		expect(first[2].segment?.key).toBe('a1~1');
	});

	it('skips earlier unmatched joins with the same text and checks hostSubmissionId', () => {
		const assistant = {
			id: 'a2',
			role: 'assistant',
			submissionId: 'sub-2',
			parts: [
				{ type: 'dynamic-tool', toolCallId: 'tool-new', toolName: 'bash', state: 'output-available', input: {}, output: 'ok' },
				{ type: 'text', text: 'Continued.' },
			],
		} as unknown as FlueConversationMessage;
		const joined = {
			id: 'u-retry',
			role: 'user',
			submissionId: 'sub-u',
			parts: [{ type: 'text', text: 'Status?' }],
		} as unknown as FlueConversationMessage;
		const joins: Join[] = [
			{ text: 'Status?', afterTool: 'scrolled-off-tool', final: false, at: '2026-10-16T13:00:00.000Z', hostSubmissionId: 'sub-1' },
			{ text: 'Status?', afterTool: 'tool-new', final: false, at: '2026-10-16T14:00:00.000Z', hostSubmissionId: 'sub-other' },
			{ text: 'Status?', afterTool: 'tool-new', final: false, at: '2026-10-16T14:05:00.000Z', hostSubmissionId: 'sub-2' },
		];
		const answeredBy = new Map<string, string | undefined>([['sub-u', 'sub-2']]);

		const rows = placeJoined([assistant, joined], joins, answeredBy);
		expect(rows).toHaveLength(3);
		expect(rows[1].joined).toBe(true);
		expect(rows[1].message.id).toBe('u-retry');
	});

	it('never moves waiting placeholders or messages after a settlement notice into liveReply', () => {
		const liveReply = {
			id: 'a1',
			role: 'assistant',
			submissionId: 'sub-1',
			parts: [
				{ type: 'dynamic-tool', toolCallId: 'tool-1', toolName: 'bash', state: 'output-available', input: {}, output: 'ok' },
			],
		} as unknown as FlueConversationMessage;
		const aborted = {
			id: 'settle-1',
			role: 'system',
			display: 'visible',
			parts: [{ type: 'text', text: 'Aborted' }],
			settlement: { outcome: 'aborted' },
		} as unknown as FlueConversationMessage;
		const waiting = {
			id: 'waiting:sub-w',
			role: 'user',
			submissionId: 'sub-w',
			parts: [{ type: 'text', text: 'Retry' }],
		} as unknown as FlueConversationMessage;
		const afterAbort = {
			id: 'u-after',
			role: 'user',
			submissionId: 'sub-after',
			parts: [{ type: 'text', text: 'Retry' }],
		} as unknown as FlueConversationMessage;
		const joins: Join[] = [{ text: 'Retry', afterTool: 'tool-1', final: false, at: '2026-10-16T14:00:00.000Z' }];

		const rows = placeJoined([liveReply, aborted, waiting, afterAbort], joins, new Map(), liveReply);
		expect(rows.some((row) => row.joined)).toBe(false);
		expect(rows.map((row) => row.message.id)).toEqual(['a1', 'settle-1', 'waiting:sub-w', 'u-after']);
	});

	it('supports text-only joins, ignores invisible update_todos-only cuts, and avoids empty segments on shared cut points', () => {
		const textOnly = {
			id: 'a-text',
			role: 'assistant',
			submissionId: 'sub-text',
			parts: [
				{ type: 'text', text: 'First answer' },
				{ type: 'text', text: 'Second answer' },
			],
		} as unknown as FlueConversationMessage;
		const u1 = { id: 'u1', role: 'user', submissionId: 'sub-j1', parts: [{ type: 'text', text: 'One' }] } as unknown as FlueConversationMessage;
		const u2 = { id: 'u2', role: 'user', submissionId: 'sub-j2', parts: [{ type: 'text', text: 'Two' }] } as unknown as FlueConversationMessage;
		const textRows = placeJoined(
			[textOnly, u1, u2],
			[
				{ text: 'One', afterTool: null, final: true, at: '2026-10-16T14:00:00.000Z' },
				{ text: 'Two', afterTool: null, final: true, at: '2026-10-16T14:00:01.000Z' },
			],
			new Map([['sub-j1', 'sub-text'], ['sub-j2', 'sub-text']]),
		);
		expect(textRows.map((row) => (row.segment ? `${row.segment.key}:${row.segment.parts.length}` : row.message.id))).toEqual([
			'a-text:2',
			'u1',
			'u2',
			'a-text~1:0',
		]);

		const todoFirst = {
			id: 'a-todo',
			role: 'assistant',
			submissionId: 'sub-todo',
			parts: [
				{ type: 'dynamic-tool', toolCallId: 'todo-1', toolName: 'update_todos', state: 'output-available', input: {}, output: 'ok' },
				{ type: 'text', text: 'Actual reply' },
			],
		} as unknown as FlueConversationMessage;
		const todoUser = { id: 'u-todo', role: 'user', submissionId: 'sub-jt', parts: [{ type: 'text', text: 'Ping' }] } as unknown as FlueConversationMessage;
		const todoRows = placeJoined(
			[todoFirst, todoUser],
			[{ text: 'Ping', afterTool: 'todo-1', final: false, at: '2026-10-16T14:00:00.000Z' }],
			new Map([['sub-jt', 'sub-todo']]),
		);
		expect(todoRows.some((row) => row.joined)).toBe(false);
	});
});
