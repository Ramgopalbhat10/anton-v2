import type { AgentNow } from '../../core/agent-now.ts';
import { announce } from '../../core/changes.ts';
import { CALL_TOOL, innerCall } from '../../core/deferred-calls.ts';
import { callToolName } from '../../core/ui-spec.ts';
import { clearShowPreview } from './show-preview.ts';

// The runtime's live events (model calls, thinking, streaming tool input) are never replayed, so the latest is kept in memory and announced whole.

export type { AgentNow };

type NowEvent = {
	type: string;
	instanceId?: string;
	session?: string;
	agentName?: string;
	taskId?: string;
	purpose?: string;
	toolName?: string;
	toolCallId?: string;
	args?: unknown;
	argumentTextDelta?: string;
	timestamp?: string;
};

type Live = {
	id: string;
	who: Who;
	now: AgentNow | null;
	running: Map<string, { tool: string; detail: string | null; since: string }>;
	writing: Map<string, { tool: string; head: string; chars: number }>;
	timer: { handle: ReturnType<typeof setTimeout>; settling: boolean } | null;
	said: string;
	/** Until then the line says Stopping, whatever the runtime still reports of the steps it is abandoning. */
	stoppingUntil: number;
};

const tasks = new Map<string, Live>();

/** So a step that ends as the next begins is said once. */
const SETTLE_MS = 200;
const GROWTH_MS = 1000;
const HEAD_CHARS = 2000;

/** The runtime's name for an agent's main conversation; a subagent's task gets a session of its own. */
const MAIN_SESSION = 'default';

/** The coding agent, or the Reviewer, which runs on the task's own instance after its pull request opens or updates. */
type Who = 'coder' | 'reviewer';

function whoOf(event: NowEvent): Who | null {
	if (!event.instanceId || event.taskId || (event.session !== undefined && event.session !== MAIN_SESSION)) return null;
	if (!event.agentName || /^coder$/i.test(event.agentName)) return 'coder';
	return /^reviewer$/i.test(event.agentName) ? 'reviewer' : null;
}

const keyOf = (id: string, who: Who) => (who === 'coder' ? id : `${id}\n${who}`);

/** The coding agent's step when it has one, else the Reviewer's. */
export function agentNow(id: string): AgentNow | null {
	const coder = tasks.get(id)?.now;
	if (coder) return coder;
	const reviewer = tasks.get(keyOf(id, 'reviewer'))?.now;
	return reviewer ? { ...reviewer, by: 'reviewer' } : null;
}

const fieldRegexes = new Map<string, RegExp>();

function inputField(input: unknown, head: string, key: string): string | null {
	if (input && typeof input === 'object' && typeof (input as Record<string, unknown>)[key] === 'string') return (input as Record<string, string>)[key];
	let regex = fieldRegexes.get(key);
	if (!regex) {
		regex = new RegExp(`"${key}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)`);
		fieldRegexes.set(key, regex);
	}
	const match = regex.exec(head);
	if (!match) return null;
	try {
		return JSON.parse(`"${match[1].replace(/\\$/, '')}"`) as string;
	} catch {
		return match[1];
	}
}

const PATCHED_FILE = /\*\*\* (?:Add|Update|Delete) File: ([^\n]+)\n/;

export function detailOf(tool: string, input: unknown, head = ''): string | null {
	const path = inputField(input, head, 'path') ?? (tool === 'apply_patch' ? (PATCHED_FILE.exec(inputField(input, head, 'input') ?? '')?.[1]?.trim() ?? null) : null);
	if (path) return path.replace(/^\.\//, '');
	if (tool === 'task') return inputField(input, head, 'agent') ?? inputField(input, head, 'description');
	const command = inputField(input, head, 'command');
	if (command) {
		const line = command.trim().split('\n')[0];
		return line.length > 80 ? `${line.slice(0, 79)}…` : line;
	}
	const url = inputField(input, head, 'url');
	return url ?? null;
}

function liveOf(id: string, who: Who): Live {
	const key = keyOf(id, who);
	let live = tasks.get(key);
	if (!live) {
		live = { id, who, now: null, running: new Map(), writing: new Map(), timer: null, said: '', stoppingUntil: 0 };
		tasks.set(key, live);
	}
	return live;
}

function set(live: Live, next: Omit<AgentNow, 'since'>, at: string): void {
	const same = live.now && live.now.what === next.what && live.now.tool === next.tool && live.now.detail === next.detail;
	live.now = { ...next, since: same ? live.now!.since : at };
}

function afterTool(live: Live, at: string): void {
	const last = [...live.running.values()].pop();
	if (last) live.now = { what: 'running', tool: last.tool, detail: last.detail, chars: 0, since: last.since };
	else set(live, { what: 'thinking', tool: null, detail: null, chars: 0 }, at);
}

const said = (now: AgentNow | null) => (now ? `${now.by}\n${now.what}\n${now.tool}\n${now.detail}\n${now.since}` : '');

/** What is announced is the task's whole line, so either agent's change sends it. */
function say(live: Live): void {
	const { id } = live;
	const changed = said(agentNow(id)) !== live.said;
	if (live.timer) {
		// A change already waiting goes out with whatever is latest by then; growth gives way to a change.
		if (live.timer.settling || !changed) return;
		clearTimeout(live.timer.handle);
	}
	const handle = setTimeout(
		() => {
			live.timer = null;
			const now = agentNow(id);
			live.said = said(now);
			announce({ kind: 'now', id, now });
			const key = keyOf(id, live.who);
			if (!live.now && tasks.get(key) === live) tasks.delete(key);
		},
		changed ? SETTLE_MS : GROWTH_MS,
	);
	live.timer = { handle, settling: changed };
}

/** A stop that has not settled by then let the line go back to what the runtime reports, so a stop that failed hides nothing for long. */
const STOPPING_MS = 60_000;

/**
 * Said at once when Stop is pressed, on every open page. Without it the line kept saying what the agent was doing
 * ("Waiting on the browser agent") until the runtime's last events about the abandoned steps had come and gone.
 */
export function noteAgentStopping(id: string): void {
	clearShowPreview(id);
	const live = liveOf(id, 'coder');
	live.stoppingUntil = Date.now() + STOPPING_MS;
	live.running.clear();
	live.writing.clear();
	set(live, { what: 'stopping', tool: null, detail: null, chars: 0 }, new Date().toISOString());
	say(live);
}

/** Runs in the event observer; never throws. */
export function recordAgentNow(event: NowEvent): void {
	const who = whoOf(event);
	if (!who) return;
	const at = event.timestamp ?? new Date().toISOString();
	const live = liveOf(event.instanceId!, who);
	const stopping = live.stoppingUntil > Date.now();
	if (event.type === 'submission_settled' || event.type === 'submission_running') {
		live.stoppingUntil = 0;
		// A reply starting after the stop is said from its own events.
		if (event.type === 'submission_running') {
			if (!stopping) return;
			live.now = null;
			return say(live);
		}
	} else if (stopping) return;
	switch (event.type) {
		case 'turn_request':
			live.writing.clear();
			set(live, { what: event.purpose && event.purpose !== 'agent' ? 'compacting' : 'thinking', tool: null, detail: null, chars: 0 }, at);
			break;
		case 'compaction_start':
			set(live, { what: 'compacting', tool: null, detail: null, chars: 0 }, at);
			break;
		case 'thinking_start':
		case 'thinking_delta':
			if (live.now?.what === 'thinking') return;
			set(live, { what: 'thinking', tool: null, detail: null, chars: 0 }, at);
			break;
		case 'text_delta':
			if (live.now?.what === 'replying') return;
			set(live, { what: 'replying', tool: null, detail: null, chars: 0 }, at);
			break;
		case 'toolcall_delta': {
			if (!event.toolCallId || !event.toolName) return;
			let call = live.writing.get(event.toolCallId) as ({ tool: string; head: string; chars: number; detail?: string | null }) | undefined;
			if (!call) call = { tool: event.toolName, head: '', chars: 0, detail: undefined };
			const delta = event.argumentTextDelta ?? '';
			const grew = call.head.length < HEAD_CHARS && delta.length > 0;
			if (grew) call.head += delta.slice(0, HEAD_CHARS - call.head.length);
			call.chars += delta.length;
			const effectiveTool = (call.tool === CALL_TOOL ? callToolName(call.head) : null) ?? call.tool;
			if (grew || call.detail === undefined) call.detail = detailOf(effectiveTool, undefined, call.head);
			live.writing.set(event.toolCallId, call);
			set(live, { what: 'writing', tool: effectiveTool, detail: call.detail, chars: call.chars }, at);
			break;
		}
		case 'tool_start':
			if (!event.toolCallId || !event.toolName) return;
			live.writing.delete(event.toolCallId);
			const called = innerCall(event.toolName, event.args) ?? { toolName: event.toolName, input: event.args };
			live.running.set(event.toolCallId, { tool: called.toolName, detail: detailOf(called.toolName, called.input), since: at });
			afterTool(live, at);
			break;
		case 'tool':
			if (!event.toolCallId) return;
			live.running.delete(event.toolCallId);
			afterTool(live, at);
			break;
		case 'turn':
			live.writing.clear();
			// Compaction's summaries are model calls too, one or two at once: the conversation is still being compacted until it says it is done.
			if (event.purpose && event.purpose !== 'agent') return;
			if (!live.running.size) set(live, { what: 'finishing', tool: null, detail: null, chars: 0 }, at);
			break;
		case 'compaction':
			if (!live.running.size) set(live, { what: 'finishing', tool: null, detail: null, chars: 0 }, at);
			break;
		case 'submission_settled':
			live.running.clear();
			live.writing.clear();
			live.now = null;
			break;
		default:
			return;
	}
	say(live);
}
