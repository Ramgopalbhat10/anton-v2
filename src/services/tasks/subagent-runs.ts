import { announce } from '../../core/changes.ts';
import { noteReviewerRun, noteReviewerToolCall } from '../replies/reviewer-runs.ts';
import { unrouted } from '../../core/model-route.ts';
import { getSetting, setSetting } from '../../db/settings.ts';
import { logProblem } from '../../core/log.ts';
import { toUsage } from '../models/usage.ts';
import { isWorking } from './activity.ts';
import { resultText } from '../context/tool-results.ts';
import { redactToolText } from '../../core/redact.ts';
import { secretsToHide } from '../secrets/secrets.ts';

/** The runtime never shows a subagent's conversation to the client, so Anton records it from the runtime's events; saved per task. */

export type SubagentStep = {
	id: string;
	tool: string;
	input: unknown;
	output?: string;
	state: 'running' | 'done' | 'failed';
	at: string;
	durationMs: number | null;
	detail?: StepDetail;
};

export type StepDetail = {
	outcome: string | null;
	actions: Array<{ what: string; p: number | null; failed?: boolean }>;
	decisions: number;
	cost: number;
	script?: boolean;
};

export type SubagentRun = {
	id: string;
	agent: string;
	prompt: string;
	description: string | null;
	toolCallId: string | null;
	/** Stopped: the user stopped it, alone or with the whole reply. */
	status: 'running' | 'done' | 'failed' | 'stopped';
	startedAt: string;
	durationMs: number | null;
	model: string | null;
	tokens: number;
	calls: number;
	steps: SubagentStep[];
	stepCount?: number;
	writing: string | null;
	result: string | null;
};

type Event = {
	type: string;
	instanceId?: string;
	taskId?: string;
	agent?: string;
	prompt?: string;
	toolName?: string;
	toolCallId?: string;
	args?: unknown;
	isError?: boolean;
	result?: unknown;
	durationMs?: number;
	timestamp?: string;
	message?: { role?: string; content?: unknown };
	request?: { requestedModel?: string };
	response?: { usage?: Parameters<typeof toUsage>[0] };
};

const MAX_RUNS = 40;
const MAX_STEPS = 200;
const MAX_STRING = 1000;
const MAX_RESULT = 8000;
const MAX_STEP_OUTPUT_CHARS = 512_000;
const MAX_CACHED_TASKS = 24;

const key = (id: string) => `subagents.${id}`;
const runs = new Map<string, SubagentRun[]>();
const loading = new Map<string, Promise<SubagentRun[]>>();

function pruneRuns(keepId?: string): void {
	if (runs.size <= MAX_CACHED_TASKS) return;
	for (const [entryId, list] of runs) {
		if (runs.size <= MAX_CACHED_TASKS) break;
		if (entryId === keepId || saving.has(entryId) || announcing.has(entryId) || isWorking(entryId) || list.some((run) => run.status === 'running' || stoppers.has(run.id))) {
			continue;
		}
		runs.delete(entryId);
	}
}

function touchRun(id: string, list: SubagentRun[]): void {
	runs.delete(id);
	runs.set(id, list);
	pruneRuns(id);
}

function runsOf(id: string): Promise<SubagentRun[]> {
	const known = runs.get(id);
	if (known) {
		touchRun(id, known);
		return Promise.resolve(known);
	}
	let pending = loading.get(id);
	if (!pending) {
		pending = getSetting<SubagentRun[]>(key(id), [])
			.catch(() => [])
			.then((stored) => {
				const list = runs.get(id) ?? stored;
				touchRun(id, list);
				loading.delete(id);
				return list;
			});
		loading.set(id, pending);
	}
	return pending;
}

function trimmed(value: unknown, depth = 0): unknown {
	if (typeof value === 'string') return value.length > MAX_STRING ? `${value.slice(0, MAX_STRING)}…` : value;
	if (depth > 4 || value === null || typeof value !== 'object') return value;
	if (Array.isArray(value)) return value.slice(0, 50).map((item) => trimmed(item, depth + 1));
	return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, trimmed(item, depth + 1)]));
}

function textOf(content: unknown): string {
	if (typeof content === 'string') return content;
	if (!Array.isArray(content)) return '';
	return content.map((block) => (block && typeof block === 'object' && 'text' in block ? String((block as { text: unknown }).text) : '')).join('');
}

// Changes are told to open pages, and saved, at most this often per task while runs go on.
const SETTLE_MS = 400;
const SAVE_MS = 2000;
const announcing = new Map<string, ReturnType<typeof setTimeout>>();
const saving = new Map<string, ReturnType<typeof setTimeout>>();

function changed(id: string, now = false) {
	// A run's end is told at once: a page still showing it running reads as a Stop that did nothing.
	if (now) {
		clearTimeout(announcing.get(id));
		announcing.delete(id);
		announce({ kind: 'task', id, what: 'subagents' });
	} else if (!announcing.has(id)) {
		announcing.set(
			id,
			setTimeout(() => {
				announcing.delete(id);
				announce({ kind: 'task', id, what: 'subagents' });
			}, SETTLE_MS),
		);
	}
	clearTimeout(saving.get(id));
	saving.set(
		id,
		setTimeout(() => void save(id), now ? 0 : SAVE_MS),
	);
}

async function save(id: string) {
	saving.delete(id);
	const list = runs.get(id);
	if (list) await setSetting(key(id), list).catch((error: unknown) => logProblem('warn', 'Could not keep the subagents record', error, id));
	pruneRuns();
}

/** The runtime's start event names neither the `task` call nor its label, so they are matched here by task and brief. */
const delegating = new Map<string, { toolCallId: string; description: string | null }>();
const delegation = (instanceId: string, prompt: string) => `${instanceId}\n${prompt}`;

const HANDLED_EVENTS = new Set(['task_start', 'turn_request', 'turn', 'tool_start', 'tool', 'message_end', 'task']);

/** Runs in the event observer; never throws. */
export function recordSubagentEvent(event: Event): void {
	if (!event.instanceId) return;
	if (event.type === 'task_start' && event.agent === 'reviewer') noteReviewerRun(event.instanceId);
	if (event.type === 'tool_start' && event.toolName === 'task' && event.toolCallId) {
		const args = (event.args ?? {}) as { agent?: unknown; prompt?: unknown; description?: unknown };
		if (args.agent === 'reviewer') noteReviewerToolCall(event.instanceId, event.toolCallId);
		if (typeof args.prompt === 'string') {
			delegating.set(delegation(event.instanceId, args.prompt), { toolCallId: event.toolCallId, description: typeof args.description === 'string' ? args.description : null });
			// A call that never starts a run (an agent not on offer) is not kept for long.
			for (const stale of [...delegating.keys()].slice(0, Math.max(0, delegating.size - 50))) delegating.delete(stale);
		}
		return;
	}
	if (!event.taskId || !HANDLED_EVENTS.has(event.type)) return;
	const id = event.instanceId;
	void runsOf(id)
		.then((list) => apply(id, list, event))
		.catch((error: unknown) => logProblem('warn', 'Could not record a subagent step', error, id));
}

function apply(id: string, list: SubagentRun[], event: Event) {
	touchRun(id, list);
	const at = event.timestamp ?? new Date().toISOString();
	if (event.type === 'task_start') {
		if (list.some((run) => run.id === event.taskId)) return;
		const call = delegating.get(delegation(id, event.prompt ?? ''));
		delegating.delete(delegation(id, event.prompt ?? ''));
		list.push({
			id: event.taskId!,
			agent: event.agent ?? 'flue-general',
			prompt: event.prompt ?? '',
			description: call?.description ?? null,
			toolCallId: call?.toolCallId ?? event.toolCallId ?? null,
			status: 'running',
			startedAt: at,
			durationMs: null,
			model: null,
			tokens: 0,
			calls: 0,
			steps: [],
			writing: null,
			result: null,
		});
		list.splice(0, Math.max(0, list.length - MAX_RUNS));
		return changed(id);
	}
	const run = list.find((entry) => entry.id === event.taskId);
	if (!run) return;
	switch (event.type) {
		case 'turn_request':
			run.model = event.request?.requestedModel ? unrouted(event.request.requestedModel) : run.model;
			break;
		case 'turn':
			if (event.response?.usage) {
				const usage = toUsage(event.response.usage);
				run.tokens += usage.inputTokens + usage.outputTokens;
				run.calls += 1;
			}
			break;
		case 'tool_start': {
			if (!event.toolCallId || run.steps.some((step) => step.id === event.toolCallId)) return;
			const detail = notes.get(event.toolCallId);
			notes.delete(event.toolCallId);
			run.steps.push({ id: event.toolCallId, tool: event.toolName ?? 'tool', input: trimmed(event.args), state: 'running', at, durationMs: null, ...(detail ? { detail } : {}) });
			run.steps.splice(0, Math.max(0, run.steps.length - MAX_STEPS));
			run.writing = null;
			break;
		}
		case 'tool': {
			const step = run.steps.find((entry) => entry.id === event.toolCallId);
			// The abort's own error, after the run was stopped, is not the step's failure.
			if (!step || (event.isError && run.status === 'stopped')) return;
			step.state = event.isError ? 'failed' : 'done';
			step.durationMs = event.durationMs ?? null;
			if (event.result != null) void keepStepOutput(id, run, step, event.result).catch((error: unknown) => logProblem('warn', 'Could not record a subagent step output', error, id));
			break;
		}
		case 'message_end':
			if (event.message?.role !== 'assistant') return;
			run.writing = textOf(event.message.content).trim().slice(-400) || run.writing;
			break;
		case 'task': {
			const stopped = stopping.delete(run.id);
			run.status = stopped ? 'stopped' : event.isError ? 'failed' : 'done';
			run.durationMs = event.durationMs ?? Date.now() - Date.parse(run.startedAt);
			const result = typeof event.result === 'string' ? event.result : event.result == null ? '' : JSON.stringify(event.result);
			// Stopped alone, the result is what the agent was told; stopped with the reply, only the abort's own error.
			run.result = stopped && event.isError ? STOPPED_WITH_REPLY : result.slice(0, MAX_RESULT) || null;
			run.writing = null;
			// Steps the runtime never closed (an interrupted batch) end with the run.
			for (const step of run.steps) if (step.state === 'running') step.state = run.status === 'failed' ? 'failed' : 'done';
			return changed(id, true);
		}
		default:
			return;
	}
	changed(id);
}

async function keepStepOutput(id: string, run: SubagentRun, step: SubagentStep, result: unknown) {
	const redactor = redactToolText(await secretsToHide(id));
	const list = runs.get(id);
	if (!list?.includes(run) || !run.steps.includes(step)) return;
	const output = redactor(resultText(result) ?? (typeof result === 'string' ? result : JSON.stringify(result) ?? ''));
	if (!output) return;
	step.output = output.length > MAX_RESULT ? `${output.slice(0, MAX_RESULT / 2)}\n[Output shortened]\n${output.slice(-MAX_RESULT / 2)}` : output;
	// Bound the added payload of a task's persisted runs. Older steps still have their inputs and status.
	let kept = 0;
	for (let i = list.length - 1; i >= 0; i--) {
		const steps = list[i].steps;
		for (let j = steps.length - 1; j >= 0; j--) {
			const previous = steps[j];
			kept += previous.output?.length ?? 0;
			if (kept > MAX_STEP_OUTPUT_CHARS) delete previous.output;
		}
	}
	changed(id, run.status !== 'running');
}

/** Details a tool gave before the runtime's start event was recorded. */
const notes = new Map<string, StepDetail>();
const MAX_ACTIONS_KEPT = 40;

export async function noteStep(id: string, toolCallId: string, detail: StepDetail): Promise<void> {
	const kept: StepDetail = { ...detail, actions: detail.actions.slice(-MAX_ACTIONS_KEPT).map((action) => ({ ...action, what: action.what.slice(0, 300) })) };
	const list = await runsOf(id).catch(() => null);
	const step = list?.flatMap((run) => run.steps).find((entry) => entry.id === toolCallId);
	if (!step) {
		notes.set(toolCallId, kept);
		for (const stale of [...notes.keys()].slice(0, Math.max(0, notes.size - 50))) notes.delete(stale);
		return;
	}
	step.detail = kept;
	changed(id);
}

/**
 * A subagent runs inside its reply, so one still marked running once no reply of its task is in flight was cut off (a
 * restart the runtime did not resume it from). It ends stopped when next read; a resumed run's own end still wins.
 */
function endOrphans(id: string, list: SubagentRun[]): void {
	if (isWorking(id)) return;
	for (const run of list) if (run.status === 'running') endStopped(id, run, ENDED_WITHOUT_REPLY);
}

const ENDED_WITHOUT_REPLY = 'Ended without its reply: Anton restarted or the reply stopped before this subagent finished.';

export async function currentBrief(id: string, agent: string): Promise<string | null> {
	const list = await runsOf(id);
	endOrphans(id, list);
	for (let index = list.length - 1; index >= 0; index--) if (list[index].agent === agent && list[index].status === 'running') return list[index].prompt;
	return null;
}

/** The newest run of `agent` still going in this task: the one whose tool call is running. */
export async function currentRunId(id: string, agent: string): Promise<string | null> {
	const list = await runsOf(id);
	for (let index = list.length - 1; index >= 0; index--) if (list[index].agent === agent && list[index].status === 'running') return list[index].id;
	return null;
}

export async function subagentRuns(id: string, outputs = false): Promise<SubagentRun[]> {
	const list = await runsOf(id);
	endOrphans(id, list);
	return [...list].reverse().map((run) => outputs ? run : { ...run, steps: run.steps.map(({ output: _output, ...step }) => step) });
}

const SUMMARY_PROMPT_CHARS = 200;
const SUMMARY_RESULT_CHARS = 600;

/** Shrinks a run to what thread cards and waiting banners read: latest step without action trace, step total, and capped answer. */
export function summarizeSubagentRun(run: SubagentRun): SubagentRun {
	const last = run.steps[run.steps.length - 1];
	const prompt = run.toolCallId && run.prompt.length > SUMMARY_PROMPT_CHARS ? `${run.prompt.slice(0, SUMMARY_PROMPT_CHARS)}…` : run.prompt;
	const result = run.result && run.result.length > SUMMARY_RESULT_CHARS ? `${run.result.slice(0, SUMMARY_RESULT_CHARS)}…` : run.result;
	return {
		id: run.id,
		agent: run.agent,
		prompt,
		description: run.description,
		toolCallId: run.toolCallId,
		status: run.status,
		startedAt: run.startedAt,
		durationMs: run.durationMs,
		model: run.model,
		tokens: run.tokens,
		calls: run.calls,
		stepCount: run.steps.length,
		steps: last ? [{ id: last.id, tool: last.tool, input: last.input, state: last.state, at: last.at, durationMs: last.durationMs }] : [],
		writing: run.writing,
		result,
	};
}

export async function subagentRunSummaries(id: string): Promise<SubagentRun[]> {
	return (await subagentRuns(id, true)).map(summarizeSubagentRun);
}

export async function forgetSubagentRuns(id: string): Promise<void> {
	runs.delete(id);
	clearTimeout(saving.get(id));
	saving.delete(id);
	clearTimeout(announcing.get(id));
	announcing.delete(id);
	await setSetting(key(id), null);
}

/** The runtime keeps no handle to a running subagent, so the call that runs one (`src/flue/subagent-stop.ts`) registers how to end it here. */
const stoppers = new Map<string, (note: string) => void>();
const stopping = new Set<string>();

export function onSubagentStop(runId: string, stop: (note: string) => void): () => void {
	stoppers.set(runId, stop);
	return () => {
		if (stoppers.get(runId) === stop) stoppers.delete(runId);
	};
}

const STOPPED_WITH_REPLY = 'Stopped with the reply.';

/**
 * Recorded as stopped the moment it is stopped. The runtime's own end of the run comes only once the subagent's
 * current step lets go of its abort, and until then every open page showed it running and the reply waiting on it.
 */
function endStopped(id: string, run: SubagentRun, result: string): void {
	run.status = 'stopped';
	run.durationMs = Date.now() - Date.parse(run.startedAt);
	run.result = result.slice(0, MAX_RESULT);
	run.writing = null;
	for (const step of run.steps) if (step.state === 'running') step.state = 'done';
	changed(id, true);
}

export async function stopSubagent(id: string, runId: string): Promise<boolean> {
	const run = (await runsOf(id)).find((entry) => entry.id === runId);
	const stop = stoppers.get(runId);
	if (!run || run.status !== 'running' || !stop) return false;
	stoppers.delete(runId);
	stopping.add(runId);
	const note = stoppedNote(run);
	stop(note);
	endStopped(id, run, note);
	return true;
}

export async function endOverTime(id: string, runId: string, budgetMs: number): Promise<boolean> {
	const run = (await runsOf(id)).find((entry) => entry.id === runId);
	const stop = stoppers.get(runId);
	if (!run || run.status !== 'running' || !stop) return false;
	stoppers.delete(runId);
	stopping.add(runId);
	const note = [
		`This subagent ran past its ${Math.round(budgetMs / 60_000)} minutes and was ended. Use what it found; if more is needed, brief a narrower job, or read pages yourself with web_fetch.`,
		runReport(run, Date.now(), 'ended'),
	].join('\n');
	stop(note);
	endStopped(id, run, note);
	return true;
}

/** The whole reply is stopping: its running subagents end with it, as stopped, from this moment. */
export function noteRepliesStopping(id: string): void {
	for (const run of runs.get(id) ?? []) {
		if (run.status !== 'running') continue;
		stopping.add(run.id);
		endStopped(id, run, STOPPED_WITH_REPLY);
	}
}

const MAX_NOTE_STEPS = 12;

export function stepLine(step: SubagentStep): string {
	const input = (step.input ?? {}) as Record<string, unknown>;
	const named = ['command', 'path', 'url', 'goal', 'action', 'query', 'pattern', 'code'].map((name) => input[name]).find((value) => typeof value === 'string' && value.trim());
	const what = typeof named === 'string' ? named : step.input === undefined ? '' : JSON.stringify(step.input);
	const line = `${step.tool} ${what.replace(/\s+/g, ' ').trim()}`.trim();
	const cut = line.length > 160 ? `${line.slice(0, 160)}…` : line;
	return `${cut}${step.state === 'failed' ? ' (failed)' : step.state === 'running' ? ' (running)' : ''}`;
}

export const minutes = (ms: number) => (ms < 60_000 ? `${Math.max(1, Math.round(ms / 1000))}s` : `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s`);

export function runReport(run: SubagentRun, now = Date.now(), status: string = run.status): string {
	const took = run.durationMs ?? Math.max(0, now - Date.parse(run.startedAt));
	const lines = [`${run.agent} subagent, ${status}: "${(run.description ?? run.prompt.split('\n')[0] ?? '').slice(0, 120)}". ${run.steps.length} steps over ${minutes(took)}.`];
	const shown = run.steps.slice(-MAX_NOTE_STEPS);
	if (shown.length) {
		lines.push(run.steps.length > shown.length ? `Its last ${shown.length} steps:` : 'Its steps:');
		for (const step of shown) lines.push(`- ${stepLine(step)}`);
	}
	if (run.status === 'running' && run.writing) lines.push(`What it last wrote: ${run.writing}`);
	if (run.status !== 'running' && run.result) lines.push(`${run.status === 'done' ? 'Its answer' : 'How it ended'}: ${run.result.slice(0, 1500)}`);
	return lines.join('\n');
}

function stoppedNote(run: SubagentRun): string {
	return [
		'The user stopped this subagent before it finished. Do not start it again unless they ask; carry on with what you have and their latest message.',
		runReport(run, Date.now(), 'stopped'),
	].join('\n');
}

export function subagentCacheSizeForTests(): number {
	return runs.size;
}

export function resetSubagentRunsForTests(): void {
	for (const timer of saving.values()) clearTimeout(timer);
	for (const timer of announcing.values()) clearTimeout(timer);
	runs.clear();
	loading.clear();
	saving.clear();
	announcing.clear();
	stoppers.clear();
	stopping.clear();
}
