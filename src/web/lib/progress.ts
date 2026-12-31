import type { FlueConversationMessage, FlueConversationSettlement } from '@flue/react';
import { innerCall } from '../../core/deferred-calls.ts';
import { isImagePath, outputLinkPath, outputLinksIn } from '../../core/outputs.ts';
import { outputImages, outputText, type ToolPart } from '@/components/thread/blocks';
import type { ScriptCall, SubagentRun } from '@/lib/api/sessions';
import type { ViewerItem } from '@/lib/viewer';

export const categories = ['Reads', 'Edits', 'Shell', 'Browser', 'Computer', 'Web', 'Plans', 'Agents', 'Connectors', 'Replies', 'Other'] as const;
type Category = (typeof categories)[number];
export const statuses = ['Running', 'Failed', 'Stopped', 'Done'] as const;
export type ActionStatus = (typeof statuses)[number];
export type Action = {
	id: string;
	category: Category;
	status: ActionStatus;
	tool: string;
	input: unknown;
	output: string;
	images: ViewerItem[];
	at?: string;
	agent?: string;
};
export type ProgressTurn = { id: string; title: string; actions: Action[] };

const tools: Partial<Record<string, Category>> = {
	read: 'Reads', read_file: 'Reads', grep: 'Reads', search_code: 'Reads', glob: 'Reads', list_files: 'Reads', read_full_result: 'Reads',
	apply_patch: 'Edits', edit: 'Edits', write: 'Edits',
	bash: 'Shell', run_in_background: 'Shell', check_job: 'Shell', run_script: 'Shell',
	browser: 'Browser', screenshot: 'Browser', computer: 'Computer',
	web_search: 'Web', web_fetch: 'Web', mcp__web__web_search: 'Web', mcp__web__web_fetch: 'Web',
	propose_plan: 'Plans', update_todos: 'Plans', task: 'Agents', connector_tools: 'Connectors', connector_call: 'Connectors',
};
const categoryOf = (tool: string): Category => tools[tool] ?? (tool.startsWith('mcp__') ? 'Connectors' : 'Other');

export function progressText(value: unknown): string {
	if (Array.isArray(value) && value.every((part) => part?.type === 'text' || part?.type === 'image')) {
		return value.flatMap((part) => part.type === 'text' && typeof part.text === 'string' ? [part.text] : []).join('\n\n');
	}
	return outputText(value) || (value == null ? '' : JSON.stringify(value, null, 2) ?? '');
}

export function webLinks(output: string): URL[] {
	const found = new Map<string, URL>();
	for (const match of output.matchAll(/https?:\/\/[^\s<>"'`\\]+/gi)) {
		try {
			let url = match[0].replace(/[.,;\]]+$/, '');
			while (url.endsWith(')') && url.split(')').length > url.split('(').length) url = url.slice(0, -1);
			const link = new URL(url);
			if (link.username || link.password) continue;
			found.set(link.href, link);
		} catch {
			// A cut result can end inside a URL.
		}
	}
	return [...found.values()];
}

function screenshots(part: ToolPart, sessionId: string, conversationUrl: string, text: string): ViewerItem[] {
	const images: ViewerItem[] = outputImages(part, conversationUrl).map(({ src, path }) => ({ sessionId, src, path }));
	if (part.toolName !== 'browser' && part.toolName !== 'computer' && part.toolName !== 'screenshot') return images;
	const raw = part.output;
	const output = typeof raw === 'object' && raw && !Array.isArray(raw) ? `${text}\n${JSON.stringify(raw)}` : text;
	const paths = new Set(outputLinksIn(output));
	// Both the typed result and the text block emitted by Flue can carry a saved screenshot path.
	for (const match of output.matchAll(/"(?:screenshot|path)"\s*:\s*("(?:[^"\\]|\\.)*")/g)) {
		let raw: string;
		try {
			raw = JSON.parse(match[1]) as string;
		} catch {
			// The text may be a log or source code rather than JSON.
			continue;
		}
		const path = outputLinkPath(raw) ?? (/^screenshots\//.test(raw) ? outputLinkPath(`outputs/${raw}`) : null);
		if (path) paths.add(path);
	}
	for (const path of paths) if (isImagePath(path)) images.push({ sessionId, path });
	return images;
}

/** Commands and programs that fail still return a normal result; Anton's notes follow it in text blocks of their own. */
function reportsFailure(toolName: string, raw: unknown): boolean {
	if (toolName !== 'bash' && toolName !== 'run_script') return false;
	const blocks = Array.isArray(raw) ? raw : (raw as { content?: unknown } | null | undefined)?.content;
	const text: string = Array.isArray(blocks) ? (blocks.find((block) => block?.type === 'text')?.text ?? '') : outputText(raw);
	if (toolName === 'bash') return /\nCommand exited with code [1-9]\d*\s*$/.test(text);
	// A subagent's step keeps the program's answer as the JSON string its model read.
	const answer = text.startsWith('"') ? text.slice(1).replace(/\\(.)/g, (_, char: string) => (char === 'n' ? '\n' : char)) : text;
	return /(?:^|\n)The program (?:failed|ran out of time)\. /.test(answer);
}

function toolAction(part: ToolPart, sessionId: string, url: string, at?: string, outcome?: string): Action {
	const inner = innerCall(part.toolName, part.input);
	if (inner) part = { ...part, ...inner };
	const raw = part.state === 'output-error' ? part.errorText : part.output;
	const output = progressText(raw);
	const pending = part.state !== 'output-available' && part.state !== 'output-error';
	const failed = part.state === 'output-error' || reportsFailure(part.toolName, raw);
	return {
		id: part.toolCallId, tool: part.toolName, category: categoryOf(part.toolName), input: part.input, output, at,
		status: failed || (pending && outcome === 'failed') ? 'Failed' : pending ? (outcome ? 'Stopped' : 'Running') : 'Done',
		images: screenshots(part, sessionId, url, output),
	};
}

export function progressTurns(
	messages: readonly FlueConversationMessage[], settlements: readonly FlueConversationSettlement[], sessionId: string,
	runs: readonly SubagentRun[], scripts: Record<string, ScriptCall[]>, fallback = 'Opening request',
): ProgressTurn[] {
	const outcomes = new Map(settlements.map((s) => [s.submissionId, s]));
	const bySubmission = new Map<string, ProgressTurn>();
	const byCall = new Map<string, SubagentRun[]>();
	for (const run of runs) {
		if (!run.toolCallId) continue;
		const matching = byCall.get(run.toolCallId) ?? [];
		matching.push(run);
		byCall.set(run.toolCallId, matching);
	}
	const url = `/api/agents/coder/${sessionId}`;
	const turns: ProgressTurn[] = [];
	const newTurn = (id: string, title: string) => {
		const turn: ProgressTurn = { id, title, actions: [] };
		turns.push(turn);
		return turn;
	};
	function append(turn: ProgressTurn, action: Action, agent?: string) {
		turn.actions.push(agent ? { ...action, agent } : action);
		for (const [index, step] of (scripts[action.id] ?? []).entries()) {
			turn.actions.push({ id: `${action.id}:script:${index}`, tool: step.tool, category: categoryOf(step.tool), input: step.inputDetail ?? step.input, output: step.output ?? '', images: [], at: action.at,
				status: step.state === 'failed' ? 'Failed' : step.state === 'running' ? action.status === 'Running' ? 'Running' : 'Stopped' : 'Done', agent: agent ?? 'Script' });
		}
		for (const run of byCall.get(action.id) ?? []) {
			byCall.delete(action.id);
			for (const step of run.steps) {
				const part = { type: 'dynamic-tool', toolName: step.tool, toolCallId: step.id, input: step.input, state: step.state === 'running' ? 'input-available' : 'output-available', output: step.output } as ToolPart;
				const child = toolAction(part, sessionId, url, step.at, run.status === 'running' ? undefined : run.status);
				if (step.state === 'failed') child.status = 'Failed';
				// A step the runtime closed has a duration; one its run's end closed has none.
				else if (step.state === 'done' && step.durationMs === null) child.status = 'Stopped';
				child.output ||= step.detail?.actions.map((item) => item.what).join('\n') ?? '';
				append(turn, child, run.agent);
			}
		}
	}
	for (const message of messages) {
		const sid = message.submissionId;
		const settled = sid ? outcomes.get(sid) : undefined;
		const host = settled?.answeredBySubmissionId ?? sid;
		if (message.role === 'user' && message.display === 'visible' && (!host || host === sid) && !message.id.startsWith('local:')) {
			const prompt = message.parts.flatMap((part) => part.type === 'text' ? [part.text] : []).join(' ').trim().replace(/\s+/g, ' ');
			const turn = newTurn(message.id, prompt ? `${prompt.slice(0, 180)}${prompt.length > 180 ? '…' : ''}` : 'Message with attachments');
			if (sid) bySubmission.set(sid, turn);
			continue;
		}
		if (message.role !== 'assistant' || message.display !== 'visible') continue;
		const turn = (host && bySubmission.get(host)) || turns.at(-1) || newTurn(message.id, fallback);
		if (host) bySubmission.set(host, turn);
		const stamp = message.metadata?.timestamp;
		const at = typeof stamp === 'string' && Number.isFinite(Date.parse(stamp)) ? stamp : undefined;
		for (const [index, part] of message.parts.entries()) {
			if (part.type === 'dynamic-tool') append(turn, toolAction(part, sessionId, url, at, settled?.outcome));
			else if (part.type === 'text' && part.text.trim()) turn.actions.push({ id: `${message.id}:text:${index}`, category: 'Replies', tool: '', input: null, output: part.text, images: [], at,
				status: part.state === 'streaming' ? settled?.outcome === 'failed' ? 'Failed' : settled ? 'Stopped' : 'Running' : 'Done' });
		}
	}
	return turns;
}

export function matchesAction(action: Action, needle: string): boolean {
	return !needle || [action.tool, action.category, action.status, action.agent, action.output, ...action.images.map((item) => item.path)].some((value) => value?.toLowerCase().includes(needle))
		|| progressText(action.input).toLowerCase().includes(needle);
}
