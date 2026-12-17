import { announce } from '../../core/changes.ts';
import { innerCall } from '../../core/deferred-calls.ts';
import type { Join } from '../../core/joins.ts';
import { getSessionJoins, setSessionJoins } from '../../db/sessions.ts';
import { logProblem } from '../../core/log.ts';

export type { Join };

/** The page compares the same length. */
export const JOIN_TEXT = 500;
const MAX_JOINS = 50;
/** Hidden tools do not render in the thread, so a cut after one would leave an invisible first reply segment. */
const HIDDEN_TOOLS = new Set(['update_todos']);

type JoinEvent = {
	type: string;
	instanceId?: string;
	submissionId?: string;
	session?: string;
	agentName?: string;
	taskId?: string;
	toolCallId?: string;
	toolName?: string;
	message?: { role?: string; content?: unknown };
};

type ReplyAnchor = {
	submissionId?: string;
	tool: string | null;
	final: boolean;
	progressed: boolean;
	/** Tool call IDs from the latest assistant step in canonical order, so parallel or hidden-tool tool_start events never overwrite the cut point. */
	stepTools: string[] | null;
};

const replies = new Map<string, ReplyAnchor>();

const isMain = (event: JoinEvent) =>
	Boolean(event.instanceId) && !event.taskId && (event.session === undefined || event.session === 'default') && (!event.agentName || /^coder$/i.test(event.agentName));

const isToolBlock = (block: unknown): block is { type?: unknown; id?: unknown; name?: unknown; arguments?: unknown } =>
	Boolean(block && typeof block === 'object' && /tool/i.test(String((block as { type?: unknown }).type)));

const callsTools = (content: unknown) => Array.isArray(content) && content.some(isToolBlock);

function allToolIds(content: unknown): string[] {
	if (!Array.isArray(content)) return [];
	const ids: string[] = [];
	for (const block of content) {
		if (isToolBlock(block) && typeof block.id === 'string') ids.push(block.id);
	}
	return ids;
}

function visibleToolIds(content: unknown): string[] {
	if (!Array.isArray(content)) return [];
	const ids: string[] = [];
	for (const block of content) {
		if (!isToolBlock(block)) continue;
		const raw = typeof block.name === 'string' ? block.name : '';
		const name = innerCall(raw, block.arguments)?.toolName ?? raw;
		if (HIDDEN_TOOLS.has(name)) continue;
		if (typeof block.id === 'string') ids.push(block.id);
	}
	return ids;
}

function hasVisibleTextOrThinking(content: unknown): boolean {
	if (typeof content === 'string') return content.trim().length > 0;
	if (!Array.isArray(content)) return false;
	return content.some((block) => {
		if (!block || typeof block !== 'object') return false;
		const record = block as { type?: unknown; text?: unknown; thinking?: unknown };
		return (
			(record.type === 'text' && typeof record.text === 'string' && record.text.trim().length > 0) ||
			(record.type === 'thinking' && typeof record.thinking === 'string' && record.thinking.trim().length > 0)
		);
	});
}

/** Resets a task's join anchor when a new reply begins, so its opening message is never recorded as a join. */
export function startReplyJoins(id: string): void {
	const current = replies.get(id);
	replies.set(id, { submissionId: current?.submissionId, tool: null, final: false, progressed: false, stepTools: null });
}

export function recordJoinEvent(event: JoinEvent): void {
	// Filter to the main Coder conversation first so a Reviewer or subagent settling never clears Coder's anchor.
	if (!isMain(event)) return;
	const id = event.instanceId!;
	if (event.type === 'submission_running') {
		replies.set(id, { submissionId: event.submissionId, tool: null, final: false, progressed: false, stepTools: null });
		return;
	}
	if (event.type === 'submission_settled') {
		const current = replies.get(id);
		if (!event.submissionId || !current?.submissionId || current.submissionId === event.submissionId) replies.delete(id);
		return;
	}
	if (event.type === 'tool_start' && event.toolCallId) {
		if (event.toolName && HIDDEN_TOOLS.has(event.toolName)) return;
		const current = replies.get(id);
		if (current?.stepTools?.includes(event.toolCallId)) return;
		replies.set(id, { submissionId: current?.submissionId ?? event.submissionId, tool: event.toolCallId, final: false, progressed: true, stepTools: null });
	} else if (event.type === 'message_end' && event.message?.role === 'assistant') {
		const content = event.message.content;
		const current = replies.get(id);
		const all = allToolIds(content);
		const visible = visibleToolIds(content);
		if (visible.length > 0) {
			replies.set(id, { submissionId: current?.submissionId ?? event.submissionId, tool: visible[visible.length - 1]!, final: false, progressed: true, stepTools: all });
		} else if (callsTools(content)) {
			if (hasVisibleTextOrThinking(content)) {
				replies.set(id, { submissionId: current?.submissionId ?? event.submissionId, tool: current?.tool ?? null, final: true, progressed: true, stepTools: all });
			} else {
				replies.set(id, { submissionId: current?.submissionId ?? event.submissionId, tool: current?.tool ?? null, final: current?.final ?? false, progressed: current?.progressed ?? false, stepTools: all });
			}
		} else if (hasVisibleTextOrThinking(content) || current?.progressed) {
			replies.set(id, { submissionId: current?.submissionId ?? event.submissionId, tool: current?.tool ?? null, final: true, progressed: true, stepTools: null });
		}
	}
}

export async function joinsFor(id: string): Promise<Join[]> {
	const saved = await getSessionJoins(id);
	if (!saved) return [];
	try {
		const joins = JSON.parse(saved) as unknown;
		return Array.isArray(joins) ? (joins as Join[]) : [];
	} catch {
		return [];
	}
}

/** The next write waits for this one, so two messages never read and write the list at once. */
const writing = new Map<string, Promise<void>>();

export function noteDelivery(id: string, text: string, at = new Date()): Promise<void> {
	const reply = replies.get(id);
	if (!reply || !reply.progressed) return Promise.resolve();
	const join: Join = {
		text: text.trim().slice(0, JOIN_TEXT),
		afterTool: reply.tool,
		final: reply.final,
		at: at.toISOString(),
		...(reply.submissionId ? { hostSubmissionId: reply.submissionId } : {}),
	};
	announce({ kind: 'join', id, join });
	const next = (writing.get(id) ?? Promise.resolve()).then(async () => {
		try {
			await setSessionJoins(id, JSON.stringify([...(await joinsFor(id)), join].slice(-MAX_JOINS)));
		} catch (error) {
			logProblem('warn', 'Could not note where a message joined the reply', error, id);
		}
	});
	writing.set(id, next);
	void next.then(() => {
		if (writing.get(id) === next) writing.delete(id);
	});
	return next;
}
