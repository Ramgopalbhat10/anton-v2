import type { Trace, ToolSpan } from '../../core/trace.ts';
import type { SkillEvent, SkillTrigger } from '../../db/skill-events.ts';
import { innerCall } from '../../core/deferred-calls.ts';

/*
 * Skill events recovered from the reply traces Anton kept before it recorded them (the latest 100 replies a task). A trace
 * keeps each call's input cut short, so file changes come without line hashes: they count by file, marked `backfill`.
 */

const NAMED = /(?:^|\s)\/([A-Za-z0-9][\w.:-]*)/g;
const CHANGE_TOOLS = new Set(['edit', 'write', 'apply_patch']);

function inputOf(span: ToolSpan): { tool: string; input: Record<string, unknown>; raw: string } {
	let input: Record<string, unknown> = {};
	try {
		const parsed: unknown = JSON.parse(span.input);
		if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) input = parsed as Record<string, unknown>;
	} catch {
		// Cut mid-way: the fields are read from the text below.
	}
	const inner = innerCall('call_tool', input);
	return inner && span.tool === inner.toolName ? { tool: inner.toolName, input: inner.input, raw: span.input } : { tool: span.tool, input, raw: span.input };
}

const field = (raw: string, name: string) => new RegExp(`"${name}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`).exec(raw)?.[1] ?? null;

export function skillOfPath(path: string): string | null {
	return /\/packaged-skills\/([^/]+)\//.exec(path)?.[1] ?? /(?:^|\/)(?:\.agents\/|\.claude\/)?skills\/([^/]+)\//.exec(path)?.[1] ?? null;
}

function changedPaths(tool: string, input: Record<string, unknown>, raw: string): string[] {
	if (tool === 'apply_patch') {
		const patch = typeof input.input === 'string' ? input.input : raw;
		return [...patch.matchAll(/\*\*\* (?:Add|Update) File: ([^\n\\]+)/g)].map((match) => match[1]!.trim());
	}
	const path = typeof input.path === 'string' ? input.path : field(raw, 'path');
	return path ? [path] : [];
}

/** A task's traces, oldest first. Skills stay active across replies until a compaction of the main conversation. */
export function skillEventsFromTraces(traces: Trace[]): SkillEvent[] {
	const events: SkillEvent[] = [];
	const main = new Set<string>();
	for (const trace of traces) {
		const lanes = new Map<string, Set<string>>();
		const named = new Set<string>();
		const startedAt = Date.parse(trace.startedAt) || 0;
		const at = (offset: number) => new Date(startedAt + offset).toISOString();
		const base = (span: { id: string; lane: string; start: number }) => ({
			id: `backfill:${trace.id}:${span.id}`,
			sessionId: trace.sessionId,
			submissionId: null,
			lane: span.lane,
			toolCallId: span.id,
			at: at(span.start),
		});
		const event = (fields: Partial<SkillEvent> & Pick<SkillEvent, 'id' | 'sessionId' | 'lane' | 'kind' | 'at'>): SkillEvent => ({
			submissionId: null,
			skill: null,
			version: null,
			trigger: null,
			toolCallId: null,
			path: null,
			added: null,
			removed: null,
			ok: null,
			...fields,
			detail: { ...fields.detail, backfill: true },
		});
		const spans = [...trace.spans].sort((a, b) => a.start - b.start);
		for (const span of spans) {
			if (span.kind === 'model' && span.lane === 'main') {
				for (const message of span.added) if (message.role === 'user') for (const match of message.text.matchAll(NAMED)) named.add(match[1]!);
				continue;
			}
			if (span.kind === 'compaction' && span.lane === 'main' && !span.error) {
				if (main.size) events.push(event({ ...base(span), kind: 'window_closed', toolCallId: null, detail: { skills: [...main] } }));
				main.clear();
				continue;
			}
			if (span.kind !== 'tool') continue;
			const { tool, input, raw } = inputOf(span);
			const active = span.lane === 'main' ? main : new Set([...main, ...(lanes.get(span.lane) ?? [])]);
			if (tool === 'activate_skill') {
				const skill = typeof input.name === 'string' ? input.name : field(raw, 'name');
				if (!skill || span.error) continue;
				const trigger: SkillTrigger = span.lane !== 'main' ? 'subagent' : named.has(skill) ? 'user_named' : 'agent_chose';
				if (trigger === 'user_named') events.push(event({ ...base(span), id: `${base(span).id}:requested`, kind: 'requested', skill, trigger, toolCallId: null }));
				if (span.lane === 'main') main.add(skill);
				else lanes.set(span.lane, (lanes.get(span.lane) ?? new Set()).add(skill));
				events.push(event({ ...base(span), kind: 'activated', skill, trigger }));
				continue;
			}
			if (tool === 'read_skill_resource' || tool === 'run_script') {
				const path = typeof (tool === 'run_script' ? input.file : input.path) === 'string' ? String(tool === 'run_script' ? input.file : input.path) : field(raw, tool === 'run_script' ? 'file' : 'path');
				const skill = path ? skillOfPath(path) : null;
				if (skill) events.push(event({ ...base(span), kind: tool === 'run_script' ? 'script_run' : 'resource_read', skill, path, ok: !span.error }));
				continue;
			}
			if (CHANGE_TOOLS.has(tool) && active.size && !span.error) {
				const paths = changedPaths(tool, input, raw);
				paths.forEach((path, index) => events.push(event({ ...base(span), id: `${base(span).id}:${index}`, kind: 'file_change', path, ok: true, detail: { skills: [...active] } })));
			}
		}
	}
	return events;
}
