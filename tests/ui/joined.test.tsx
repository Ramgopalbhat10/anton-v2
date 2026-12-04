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
	});
});
