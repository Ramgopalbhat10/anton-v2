import { defineTool, useTool, type ToolDefinition } from '@flue/runtime';
import { toJsonSchema } from '@valibot/to-json-schema';
import * as v from 'valibot';
import { CALL_TOOL, LOAD_TOOLS } from '../../../core/deferred-calls.ts';
import { logProblem } from '../../../core/log.ts';

/**
 * The lean harness (`ANTON_HARNESS=lean`) keeps rarely used tools out of the tool list: a render collects them here, and
 * the agent reads their arguments with load_tools and calls them through call_tool. The tool list then never changes
 * mid-task, so a prompt cache that starts with the tools (every provider's) is never rewritten to add one.
 */
let held: ToolDefinition[] | null = null;

/** Mounts the tool, or, while a lean render collects them, holds it for call_tool. */
export function mountTool(tool: ToolDefinition): void {
	if (held) held.push(tool);
	else useTool(tool);
}

/** From here to `stopDeferring`, `mountTool` holds tools instead of mounting them. Each render starts afresh. */
export function startDeferring(on: boolean): void {
	held = on ? [] : null;
}

export function stopDeferring(): ToolDefinition[] {
	const tools = held ?? [];
	held = null;
	return tools;
}

/**
 * How-tos the full harness's prompt carries for a tool held back; they come with its arguments instead, so they are
 * read only by an agent about to use it.
 */
export type ToolNotes = Partial<Record<string, string>>;

const SUMMARY_CHARS = 110;

/** A tool's description cut to its first sentence, for the catalog in call_tool's description. */
export function summaryOf(description: string): string {
	const first = description.match(/^.*?[.;](?=\s|$)/s)?.[0] ?? description;
	const text = first.replace(/\s+/g, ' ').trim().replace(/[.;]$/, '');
	if (text.length <= SUMMARY_CHARS) return text;
	const cut = text.slice(0, SUMMARY_CHARS);
	return `${cut.slice(0, cut.lastIndexOf(' ') > 60 ? cut.lastIndexOf(' ') : SUMMARY_CHARS)}…`;
}

function inputSchema(tool: ToolDefinition): unknown {
	if (!tool.input) return { type: 'object', properties: {} };
	const { $schema: _schema, ...schema } = toJsonSchema(tool.input as v.GenericSchema, { errorMode: 'ignore' }) as Record<string, unknown>;
	return schema;
}

/** One tool as load_tools shows it: its whole description, any note, and its arguments as JSON Schema. */
export function toolSpec(tool: ToolDefinition, notes: ToolNotes = {}): string {
	return [`## ${tool.name}`, tool.description, notes[tool.name] ?? '', `Arguments (JSON Schema): ${JSON.stringify(inputSchema(tool))}`].filter(Boolean).join('\n');
}

export function catalogText(tools: readonly ToolDefinition[]): string {
	return tools.map((tool) => `- ${tool.name}: ${summaryOf(tool.description)}`).join('\n');
}

type Called = { output?: unknown; terminate?: boolean } | string | void;

/** Runs a held tool as the runtime would run it: arguments parsed by its schema, its output and `terminate` passed on. */
export async function callHeld(
	tools: readonly ToolDefinition[],
	name: string,
	args: unknown,
	context: { toolCallId: string; signal?: AbortSignal; log: unknown },
	notes: ToolNotes = {},
): Promise<{ output?: unknown; terminate?: boolean }> {
	const tool = tools.find((candidate) => candidate.name === name);
	if (!tool) {
		const known = tools.map((candidate) => candidate.name).join(', ');
		return { output: `There is no tool "${name}" to call here. call_tool reaches only these: ${known || 'none'}. Call any other tool directly.` };
	}
	if (tool.harness || tool.durable) return { output: `${name} cannot run through call_tool.` };
	let data: unknown = args ?? {};
	if (tool.input) {
		const parsed = await v.safeParseAsync(tool.input as v.GenericSchema, data);
		if (!parsed.success) {
			const issues = parsed.issues.map((issue) => `${v.getDotPath(issue) ?? '(arguments)'}: ${issue.message}`).join('; ');
			return { output: `The arguments for ${name} do not fit its schema (${issues}). Call it again with arguments that fit:\n${toolSpec(tool, notes)}` };
		}
		data = parsed.output;
	}
	const run = tool.run as (context: Record<string, unknown>) => Called | Promise<Called>;
	const result = await run({ ...context, data });
	if (result === undefined || result === null) return {};
	if (typeof result === 'string') return { output: result };
	return result;
}

/** load_tools and call_tool over the tools this render held back, with what each held tool's notes add. */
export function useDeferredTools(tools: readonly ToolDefinition[], notes: ToolNotes = {}): void {
	if (!tools.length) return;
	const names = tools.map((tool) => tool.name);
	useTool(
		defineTool({
			name: LOAD_TOOLS,
			description: `Show the full description and arguments of tools you call through ${CALL_TOOL}, by name. Load a tool before its first call in a task; what it showed earlier still holds.`,
			input: v.object({ names: v.pipe(v.array(v.picklist(names)), v.minLength(1), v.description('Tool names from call_tool\'s list')) }),
			run: ({ data }) => ({ output: data.names.map((name) => toolSpec(tools.find((tool) => tool.name === name)!, notes)).join('\n\n') }),
		}),
	);
	useTool(
		defineTool({
			name: CALL_TOOL,
			description: `Call one of these tools by name with its arguments (read them first with ${LOAD_TOOLS}):\n${catalogText(tools)}`,
			input: v.object({
				name: v.pipe(v.picklist(names), v.description('The tool to call')),
				arguments: v.optional(v.record(v.string(), v.unknown()), {}),
			}),
			run: async ({ data, toolCallId, signal, log }) => {
				try {
					return (await callHeld(tools, data.name, data.arguments, { toolCallId, signal, log }, notes)) as { output?: string; terminate?: boolean };
				} catch (error) {
					logProblem('warn', `${data.name} failed through call_tool`, error);
					throw error;
				}
			},
		}),
	);
}
