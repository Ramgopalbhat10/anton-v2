/*
 * The reviewer subagent runs at most once a reply. Offered freely, a model called it four times in one reply (Nov 2026):
 * each review found something new in the last round's fix, the agent built more to answer it, and the reply ran 40
 * minutes and 18M tokens past a change finished in 16. The Coder keeps `reviewer` mounted so removing it never mutates
 * the tool schema and busts the prompt cache (`useTaskSubagents`), and `tool-result-cut.ts` refuses a second call.
 */

const ran = new Set<string>();
const pendingCalls = new Map<string, string>();
const MAX_PENDING_CALLS = 200;

export const reviewerRan = (id: string): boolean => ran.has(id);

export function noteReviewerRun(id: string): void {
	ran.add(id);
}

/** Remember an incoming `task` call targeting `reviewer` before Flue's tool execution interceptor runs. */
export function noteReviewerToolCall(id: string, toolCallId: string): void {
	if (pendingCalls.size >= MAX_PENDING_CALLS) pendingCalls.delete(pendingCalls.keys().next().value!);
	pendingCalls.set(toolCallId, id);
}

/** True unless this `task` call targets `reviewer` and a reviewer run was already claimed or completed this reply. */
export function claimReviewerToolCall(id: string, toolCallId: string): boolean {
	if (pendingCalls.get(toolCallId) !== id) return true;
	pendingCalls.delete(toolCallId);
	if (ran.has(id)) return false;
	ran.add(id);
	return true;
}

/** At each reply's start, with the other checks. */
export function startReviewerRuns(id: string): void {
	ran.delete(id);
	for (const [callId, owner] of pendingCalls) {
		if (owner === id) pendingCalls.delete(callId);
	}
}
