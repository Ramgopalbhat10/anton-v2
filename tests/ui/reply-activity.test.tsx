import type { UseFlueAgentResult } from '@flue/react';
import { Suspense } from 'react';
import { act, render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { useReplyActivity } from '@/lib/reply-activity';
import { WorkingLogo } from '@/components/marks/working-logo';

it('keeps animating until the deferred final response commits, not merely until the agent becomes idle', async () => {
	let finish!: () => void;
	let blocked = true;
	const ready = new Promise<void>((resolve) => { finish = () => { blocked = false; resolve(); }; });
	function Reply({ agent }: { agent: UseFlueAgentResult }) {
		const { conversation, working } = useReplyActivity(agent);
		const text = conversation[0]?.parts[0];
		const value = text?.type === 'text' ? text.text : '';
		if (value === 'Entire final response' && blocked) throw ready;
		return <><WorkingLogo active={working} /><p>{value}</p></>;
	}
	const agent = (value: string, status: string) => ({ messages: [{ id: 'a', role: 'assistant', display: 'visible', parts: [{ type: 'text', text: value }] }], settlements: [], status }) as unknown as UseFlueAgentResult;
	const ui = (value: string, status: string) => <Suspense fallback="Drawing"><Reply agent={agent(value, status)} /></Suspense>;
	const view = render(ui('Partial response', 'streaming'));
	view.rerender(ui('Entire final response', 'idle'));
	expect(screen.getByText('Partial response')).toBeTruthy();
	expect(screen.getByRole('status', { name: 'Anton is working' })).toBeTruthy();
	expect(screen.queryByText('Drawing')).toBeNull();
	await act(async () => finish());
	expect(screen.getByText('Entire final response')).toBeTruthy();
	expect(screen.queryByRole('status', { name: 'Anton is working' })).toBeNull();
});

it('keeps the active reply as reply/liveReply/joinHost when submitting mid-reply while a command or subagent runs', () => {
	let result!: ReturnType<typeof useReplyActivity>;
	function Probe({ agent, stoppedReplyId = null }: { agent: UseFlueAgentResult; stoppedReplyId?: string | null }) {
		result = useReplyActivity(agent, stoppedReplyId);
		return null;
	}
	const a1 = {
		id: 'a1',
		role: 'assistant',
		display: 'visible',
		submissionId: 'sub-1',
		parts: [{ type: 'dynamic-tool', toolCallId: 'task-1', toolName: 'task', state: 'input-available', input: { agent: 'browser' } }],
	};
	const u2 = { id: 'local:1', role: 'user', display: 'visible', parts: [{ type: 'text', text: 'Any luck?' }] };
	render(<Probe agent={{ messages: [a1, u2], settlements: [], status: 'submitted' } as unknown as UseFlueAgentResult} />);
	expect(result.reply).toBe(a1);
	expect(result.liveReply).toBe(a1);
	expect(result.joinHost).toBe(a1);
});

it('never revives a stopped or PR-reviewed reply as liveReply or joinHost on a new send', () => {
	let result!: ReturnType<typeof useReplyActivity>;
	function Probe({ agent, stoppedReplyId = null }: { agent: UseFlueAgentResult; stoppedReplyId?: string | null }) {
		result = useReplyActivity(agent, stoppedReplyId);
		return null;
	}
	const stoppedWithoutUsage = {
		id: 'a1',
		role: 'assistant',
		display: 'visible',
		submissionId: 'sub-1',
		parts: [{ type: 'text', text: 'Partial before stop', state: 'done' }],
	};
	const u2 = { id: 'local:2', role: 'user', display: 'visible', submissionId: 'sub-2', parts: [{ type: 'text', text: 'Continue' }] };

	// Stopped before settlement arrived: stoppedReplyId prevents reviving a1 when a new message sends.
	const view = render(<Probe agent={{ messages: [stoppedWithoutUsage, u2], settlements: [], status: 'streaming' } as unknown as UseFlueAgentResult} stoppedReplyId="sub-1" />);
	expect(result.reply).toBeUndefined();
	expect(result.liveReply).toBeUndefined();
	expect(result.joinHost).toBeUndefined();

	// Once aborted settlement notice arrives, stoppedReplyId is no longer even needed.
	const abortedNotice = { id: 'aborted-1', role: 'system', display: 'visible', parts: [], settlement: { outcome: 'aborted' } };
	view.rerender(<Probe agent={{ messages: [stoppedWithoutUsage, abortedNotice, u2], settlements: [], status: 'streaming' } as unknown as UseFlueAgentResult} />);
	expect(result.reply).toBeUndefined();
	expect(result.liveReply).toBeUndefined();
	expect(result.joinHost).toBeUndefined();

	// PR review keeping status 'streaming' after a completed reply must not revive it when a user sends a message.
	const finished = {
		id: 'a-done',
		role: 'assistant',
		display: 'visible',
		submissionId: 'sub-done',
		parts: [{ type: 'text', text: 'Opened PR #1' }],
		metadata: { usage: { inputTokens: 10, outputTokens: 5, cost: 0 } },
	};
	view.rerender(
		<Probe
			agent={{
				messages: [finished, u2],
				settlements: [{ submissionId: 'sub-done', outcome: 'completed' }],
				status: 'streaming',
			} as unknown as UseFlueAgentResult}
		/>,
	);
	expect(result.reply).toBeUndefined();
	expect(result.liveReply).toBeUndefined();
	expect(result.joinHost).toBeUndefined();
});
