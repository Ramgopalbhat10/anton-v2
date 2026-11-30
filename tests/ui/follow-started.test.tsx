import type { FlueConversationMessage } from '@flue/react';
import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useFollowOnceStarted } from '@/lib/working';

const said = { id: 'm1', role: 'user', display: 'visible', parts: [{ type: 'text', text: 'Hi', state: 'done' }] } as FlueConversationMessage;

type Props = { historyReady?: boolean; messages: FlueConversationMessage[]; changedAt: number; expectMessages?: boolean };

function follow(initial: Props) {
	const refresh = vi.fn();
	const hook = renderHook(
		({ historyReady = true, messages, changedAt, expectMessages = false }: Props) =>
			useFollowOnceStarted({ historyReady, messages, refresh }, changedAt, expectMessages),
		{ initialProps: initial },
	);
	return { refresh, ...hook };
}

describe('a conversation read before it started', () => {
	it('is read again each time the task is read again, and not before', () => {
		const { refresh, rerender } = follow({ messages: [], changedAt: 1 });
		expect(refresh).not.toHaveBeenCalled();
		rerender({ messages: [], changedAt: 1 });
		expect(refresh).not.toHaveBeenCalled();

		// The reply started: the server's state change read the task again.
		rerender({ messages: [], changedAt: 2 });
		expect(refresh).toHaveBeenCalledTimes(1);
	});

	it('is left alone once its messages arrive', () => {
		const { refresh, rerender } = follow({ messages: [], changedAt: 1 });
		rerender({ messages: [said], changedAt: 2 });
		rerender({ messages: [said], changedAt: 3 });
		expect(refresh).not.toHaveBeenCalled();
	});

	it('catches up if the task updated while history was still loading', () => {
		const { refresh, rerender } = follow({ historyReady: false, messages: [], changedAt: 1 });
		expect(refresh).not.toHaveBeenCalled();
		rerender({ historyReady: false, messages: [], changedAt: 2 });
		expect(refresh).not.toHaveBeenCalled();
		rerender({ historyReady: true, messages: [], changedAt: 2 });
		expect(refresh).toHaveBeenCalledTimes(1);
		rerender({ historyReady: true, messages: [], changedAt: 2 });
		expect(refresh).toHaveBeenCalledTimes(1);
	});

	it('retries once when the session expects messages but history settled absent', () => {
		const { refresh, rerender } = follow({ historyReady: false, messages: [], changedAt: 1, expectMessages: true });
		expect(refresh).not.toHaveBeenCalled();
		rerender({ historyReady: true, messages: [], changedAt: 1, expectMessages: true });
		expect(refresh).toHaveBeenCalledTimes(1);
		rerender({ historyReady: true, messages: [], changedAt: 1, expectMessages: true });
		expect(refresh).toHaveBeenCalledTimes(1);
	});

	it('resets tracking when switching to a different refresh callback', () => {
		const firstRefresh = vi.fn();
		const secondRefresh = vi.fn();
		const hook = renderHook(
			({ refresh, changedAt, expectMessages }: { refresh: () => void; changedAt: number; expectMessages: boolean }) =>
				useFollowOnceStarted({ historyReady: true, messages: [], refresh }, changedAt, expectMessages),
			{ initialProps: { refresh: firstRefresh, changedAt: 1, expectMessages: true } },
		);
		expect(firstRefresh).toHaveBeenCalledTimes(1);
		hook.rerender({ refresh: secondRefresh, changedAt: 1, expectMessages: true });
		expect(secondRefresh).toHaveBeenCalledTimes(1);
	});

	it('still refreshes when messages only hold an unadmitted local echo', () => {
		const localEcho = { id: 'local:1', role: 'user', display: 'visible', parts: [{ type: 'text', text: 'Follow up', state: 'done' }] } as FlueConversationMessage;
		const { refresh, rerender } = follow({ messages: [localEcho], changedAt: 1 });
		expect(refresh).not.toHaveBeenCalled();

		rerender({ messages: [localEcho], changedAt: 2 });
		expect(refresh).toHaveBeenCalledTimes(1);

		rerender({ messages: [{ ...localEcho, submissionId: 'sub-2' }], changedAt: 3 });
		expect(refresh).toHaveBeenCalledTimes(1);
	});
});
