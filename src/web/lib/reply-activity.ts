import type { FlueConversationMessage, UseFlueAgentResult } from '@flue/react';
import { useDeferredValue, useMemo } from 'react';

const isInFlightPart = (part: FlueConversationMessage['parts'][number]) =>
	((part.type === 'text' || part.type === 'reasoning') && part.state === 'streaming') ||
	(part.type === 'dynamic-tool' && part.state === 'input-available');

export function useReplyActivity(agent: UseFlueAgentResult, stoppedReplyId: string | null = null) {
	const busy = agent.status === 'submitted' || agent.status === 'streaming';
	// Defer the finish with the words, so the mark cannot stop while React is still drawing the final chunk.
	const snapshot = useMemo(
		() => ({ messages: agent.messages, status: agent.status, settlements: agent.settlements, busy, stoppedReplyId }),
		[agent.messages, agent.status, agent.settlements, busy, stoppedReplyId],
	);
	const rendered = useDeferredValue(snapshot);
	const working = busy || rendered.busy;
	const messageIndex = rendered.messages.findLastIndex((entry) => entry.role === 'assistant' && entry.display === 'visible' && !entry.settlement);
	const message = messageIndex >= 0 ? rendered.messages[messageIndex] : undefined;
	const settlementForMessage = message?.submissionId ? rendered.settlements.find((settlement) => settlement.submissionId === message.submissionId) : undefined;
	const settled = Boolean(settlementForMessage);
	const settlementAfter = message !== undefined && rendered.messages.slice(messageIndex + 1).some((entry) => Boolean(entry.settlement));
	const wasStopped = Boolean(rendered.stoppedReplyId && message && (message.submissionId === rendered.stoppedReplyId || message.id === rendered.stoppedReplyId));
	const terminated = settlementAfter || wasStopped || (settlementForMessage !== undefined && settlementForMessage.outcome !== 'completed');
	const hasUsage = Boolean(message?.metadata?.usage);
	const trailingUsers = message !== undefined ? rendered.messages.slice(messageIndex + 1).filter((next) => next.role === 'user') : [];
	const unsettledUsers = trailingUsers.filter(
		(next) => !(message?.submissionId && next.submissionId && rendered.settlements.some((settlement) => settlement.submissionId === next.submissionId && settlement.answeredBySubmissionId === message.submissionId)),
	);
	const nextUser = unsettledUsers.length > 0;
	const hasUnadmittedUser = unsettledUsers.some((next) => !next.submissionId);
	const inFlightPart = Boolean(message?.parts.some(isInFlightPart));
	const replyUnfinished = Boolean(message && !settled && !terminated && !hasUsage && (message.submissionId || rendered.status !== 'submitted' || !nextUser || inFlightPart));
	const liveReply = working && rendered.busy && replyUnfinished ? message : undefined;
	// Keep joinHost through the brief transition after usage lands until its settlement arrives, so already-joined messages stay placed in it.
	const joinHost = working && rendered.busy && message && !settled && !terminated && (replyUnfinished || (Boolean(message.submissionId) && !hasUnadmittedUser)) ? message : undefined;
	// A new send must not wake a settled, stopped, or completed reply; a message joining unfinished work (including while a tool or subagent runs) must not drop it.
	const awaitingReply =
		terminated ||
		(settled && (nextUser || rendered.status === 'submitted')) ||
		(hasUsage && (rendered.status === 'submitted' || (nextUser && (!message?.submissionId || hasUnadmittedUser)))) ||
		(!message?.submissionId && rendered.status === 'submitted' && nextUser && !inFlightPart);
	const reply = working && rendered.busy && message && !awaitingReply ? message : undefined;
	return { conversation: rendered.messages, settlements: rendered.settlements, busy: rendered.busy, working, reply, liveReply, joinHost };
}
