import { type FlueExecutionContext, type FlueExecutionOperation, instrument } from '@flue/runtime';
import { isAcpModel } from '../core/background-gateways.ts';
import { cutHeadAndTail, cutResult } from '../services/context/tool-results.ts';
import { skillFilesReady } from '../services/sandbox/skill-files.ts';
import { skillInParts } from '../services/context/skill-parts.ts';
import { skillFolder } from '../services/settings/plugins.ts';
import { digestResult, WEB_TOOLS } from '../services/context/web-digest.ts';
import { onMainCoder } from '../services/context/context-usage.ts';
import { takePinned } from '../services/replies/compaction-pin.ts';
import { withModelSession } from '../services/context/context-prune.ts';
import { elapsedNote } from '../services/replies/reply-clock.ts';
import { todoNudge } from '../services/replies/todos.ts';
import { jobNotice } from '../services/sandbox/background-jobs.ts';
import { checkNotice } from '../services/sandbox/repo-check.ts';
import { claimReviewerToolCall } from '../services/replies/reviewer-runs.ts';
import { modelFor } from '../services/tasks/sessions.ts';

/** A subagent's runs in a session of its own under a task id, a tool's harness in a scope of its own. */
const isOwnConversation = (ctx: FlueExecutionContext) =>
	Boolean(ctx.instanceId) && !ctx.taskId && (ctx.session === undefined || ctx.session === 'default') && (ctx.harness === undefined || ctx.harness === 'default');

const SKILL_TOOL = 'activate_skill';
const READ_SKILL_TOOL = 'read_skill_resource';
const SKILL_PATH_HINT =
	'Give the whole path from the skill\'s resource list (/.flue/packaged-skills/<skill>/<file>), or read the file in the sandbox, in the folder the skill\'s activation names.';
/** ACP maps `read` and `write` to raw file RPCs (`fs/read_text_file`, `fs/write_text_file`) that cannot carry sidecar notes. */
const ACP_RAW_FS_TOOLS = new Set(['read', 'write']);
/**
 * Flue bounds a tool call only when the tool declares `timeoutMs`, and MCP tools declare none, so a web call that never
 * settles holds the whole reply (its lease keeps renewing) until the submission's hours-long timeout. The slowest web
 * call seen in prod took 36s, the digest at most 8s more.
 */
export const WEB_CALL_MS = 120_000;

/** Settles a hung web call as the tool's error so the reply goes on; the abandoned call's late result is dropped. */
export function withinWebLimit<T>(toolName: string, call: Promise<T>, ms = WEB_CALL_MS): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const limit = new Promise<never>((_, reject) => {
		timer = setTimeout(() => reject(new Error(`${toolName} gave no result within ${ms / 1000} seconds and was given up on. Try again, or with fewer or narrower queries.`)), ms);
	});
	return Promise.race([call, limit]).finally(() => clearTimeout(timer));
}

/**
 * Every tool call passes through the runtime's execution interceptors, so this sees web fetches, connectors, scripts and
 * subagents' answers alike. A subagent has no `read_full_result`, so its long results keep their start and end.
 */
export function toolResultCutInterceptor<T>(operation: FlueExecutionOperation, ctx: FlueExecutionContext, next: () => Promise<T>): Promise<T> {
	if (operation.type === 'model' && ctx.instanceId) return withModelSession(ctx.instanceId, next);
	if (operation.type !== 'tool') return next();
	const { toolCallId, toolName } = operation;
	const subagent = Boolean(ctx.instanceId && ctx.taskId);
	if (!subagent && !isOwnConversation(ctx)) return next();
	const deliver = async (): Promise<T> => {
		if (!subagent && toolName === 'task' && !claimReviewerToolCall(ctx.instanceId!, toolCallId)) {
			return {
				content: [{ type: 'text', text: 'The reviewer already ran once in this reply; do not start it again. End your reply so Anton pushes your changes.' }],
				details: { agent: 'reviewer', skipped: true },
			} as T;
		}
		if (WEB_TOOLS.has(toolName)) return withinWebLimit(toolName, (async () => digestResult(ctx.instanceId!, toolCallId, toolName, await next(), subagent) as T)());
		// A skill comes whole but for its file list, or in sections to read on from; a subagent's is never cut.
		// Its files are copied into the sandbox in the background as it starts; a skill in use waits for them.
		if (toolName === SKILL_TOOL) {
			const result = await next();
			await skillFilesReady(ctx.instanceId!);
			const name = (result as { details?: { skill?: unknown } } | null)?.details?.skill;
			const folder = typeof name === 'string' && name ? skillFolder(ctx.instanceId!, name) : null;
			return skillInParts(result, toolCallId, subagent ? null : ctx.instanceId!, folder) as T;
		}
		// The runtime finds a skill's file only by the whole path its activation lists; a path relative to the skill is the likely slip.
		if (toolName === READ_SKILL_TOOL) {
			try {
				return await next();
			} catch (error: unknown) {
				throw error instanceof Error && error.message.includes('Packaged skill file not found') ? new Error(`${error.message}. ${SKILL_PATH_HINT}`) : error;
			}
		}
		if (subagent) return cutHeadAndTail(toolName, await next()) as T;
		return cutResult(ctx.instanceId!, toolCallId, toolName, await next()) as T;
	};
	return !subagent && onMainCoder(ctx) ? deliver().then((result) => withMainCoderNotes(ctx.instanceId!, toolName, result)) : deliver();
}

/** Rides after the result's own content, so a cut result's note stays where it points. */
async function withMainCoderNotes<T>(id: string, toolName: string, result: T): Promise<T> {
	const content = (result as { content?: unknown } | null)?.content;
	if (!Array.isArray(content)) return result;
	if (ACP_RAW_FS_TOOLS.has(toolName) && isAcpModel(modelFor(id).model)) return result;
	const notes: string[] = [];
	const pinned = await takePinned(id).catch(() => null);
	if (pinned) notes.push(pinned);
	const status = (elapsedNote(id) + jobNotice(id) + checkNotice(id)).trim();
	if (status) notes.push(status);
	const nudge = await todoNudge(id, toolName).catch(() => null);
	if (nudge) notes.push(nudge);
	if (!notes.length) return result;
	return { ...result, content: [...content, ...notes.map((text) => ({ type: 'text', text }))] };
}

const key = Symbol.for('anton.tool-result-cut');
const state = globalThis as typeof globalThis & { [key]?: () => Promise<void> };

/** Installs the interceptor once, across dev-server module reloads; Flue itself survives those reloads. */
export function installToolResultCut(): void {
	void state[key]?.();
	state[key] = instrument({ observe: () => undefined, interceptor: toolResultCutInterceptor, dispose: () => undefined });
}
