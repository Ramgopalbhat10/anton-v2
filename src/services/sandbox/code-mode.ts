import { CodemodeSandbox, type CodemodeJsonSchema, type CodemodeResult, type CodemodeTool, renderDeclarations, renderToolSample } from '@earendil-works/pi-codemode';
import type { Question } from '../../core/ports.ts';
import { readMachineFile } from '../../core/machine-fs.ts';
import { redactToolText } from '../../core/redact.ts';
import type { McpServer } from '../../core/types.ts';
import { connectorsFor, isWebServer, mcpServersFor, sealedSecretsFor } from '../tasks/agent-runner.ts';
import { mcpToolName } from '../connectors/connector-tools.ts';
import { ask, hasDecisionModel } from '../models/decisions.ts';
import { httpRequest } from '../secrets/http-request.ts';
import { logProblem } from '../../core/log.ts';
import { repoDir } from '../git/git.ts';
import { enabledMcpServers } from '../connectors/mcp-servers.ts';
import { callServerTool, type McpCallResult, type McpTool, serverTools } from '../connectors/mcp-tools.ts';
import { repoPaths, repoText, searchRepo } from './repo-snapshot.ts';
import { shortInput, type ScriptCall } from '../tasks/script-runs.ts';
import { secretsToHide } from '../secrets/secrets.ts';
import { grepTask, taskPaths, taskText } from './task-files.ts';
import { liveMachine } from './workspace.ts';

/*
 * Code mode: the agent writes one short JavaScript program that calls tools, and only what it prints or returns comes back.
 * Programs run in a fresh QuickJS VM on Anton's side that reaches only the functions handed to it. Connector servers are
 * read as each program starts and found with `connector_tools` or `search_tools()`, never in run_script's description,
 * so turning one on or off keeps the cached prompt.
 */

const TIMEOUT_MS = 60_000;
/** A runaway program fails inside its VM instead of growing Anton. */
const MEMORY_BYTES = 64 * 1024 * 1024;
const MAX_RESULT_CHARS = 20_000;
const DECISIONS_AT_ONCE = 4;
const SEARCH_RESULTS = 8;

/** `repo: true` reads the repo's snapshot (a chat, or a plan before its workspace); `'task'` reads wherever read, grep and glob read now. */
export type ScriptScope = { repo: boolean | 'task'; mcp: boolean };

const REPO = { type: 'string', description: 'Other repo: owner/name[@ref]' };
const FILTER = {
	path: { type: 'string', description: 'Folder prefix' },
	glob: { type: 'string', description: 'Path glob, e.g. **/*.ts' },
	repo: REPO,
};

function repoTools(id: string): CodemodeTool[] {
	return [
		{
			name: 'list_files',
			description: 'List repo paths.',
			inputSchema: { type: 'object', properties: FILTER },
			outputSchema: { type: 'array', items: { type: 'string' } },
			execute: (args) => repoPaths(id, (args ?? {}) as { path?: string; glob?: string; repo?: string }),
		},
		{
			name: 'read_file',
			description: 'Read whole file text.',
			inputSchema: { type: 'object', properties: { path: { type: 'string' }, repo: REPO }, required: ['path'] },
			outputSchema: { type: 'string' },
			execute: (args) => repoText(id, (args as { path: string }).path, (args as { repo?: string }).repo),
		},
		{
			name: 'search_code',
			description: 'Regex search returning path:line: text.',
			inputSchema: { type: 'object', properties: { pattern: { type: 'string' }, ignoreCase: { type: 'boolean' }, ...FILTER }, required: ['pattern'] },
			outputSchema: { type: 'string' },
			execute: (args) => searchRepo(id, args as { pattern: string; ignoreCase?: boolean; path?: string; glob?: string; repo?: string }),
		},
	];
}

function taskRepoTools(id: string): CodemodeTool[] {
	return [
		{
			name: 'glob',
			description: 'List repo paths matching glob.',
			inputSchema: { type: 'object', properties: { pattern: { type: 'string' }, path: { type: 'string', description: 'Folder prefix' }, repo: REPO }, required: ['pattern'] },
			outputSchema: { type: 'array', items: { type: 'string' } },
			execute: (args) => taskPaths(id, args as { pattern: string; path?: string; repo?: string }),
		},
		{
			name: 'read',
			description: 'Read whole file text.',
			inputSchema: { type: 'object', properties: { path: { type: 'string' }, repo: REPO }, required: ['path'] },
			outputSchema: { type: 'string' },
			execute: (args) => taskText(id, (args as { path: string }).path, (args as { repo?: string }).repo),
		},
		{
			name: 'grep',
			description: 'Regex search returning path:line: text.',
			inputSchema: {
				type: 'object',
				properties: { pattern: { type: 'string' }, ignoreCase: { type: 'boolean' }, context: { type: 'number' }, filesOnly: { type: 'boolean' }, ...FILTER },
				required: ['pattern'],
			},
			outputSchema: { type: 'string' },
			execute: (args) => grepTask(id, args as { pattern: string; ignoreCase?: boolean; context?: number; filesOnly?: boolean; path?: string; glob?: string; repo?: string }),
		},
	];
}

const repoToolsIn = (id: string, scope: ScriptScope['repo']): CodemodeTool[] => (scope === 'task' ? taskRepoTools(id) : scope ? repoTools(id) : []);

function httpTools(id: string): CodemodeTool[] {
	if (!sealedSecretsFor(id).length) return [];
	return [
		{
			name: 'http_request',
			description: 'Send HTTP request with {{secret:NAME}}/{{totp:NAME}} substituted on Anton; resolves to response text (status, headers, body, secrets hidden).',
			inputSchema: {
				type: 'object',
				properties: {
					url: { type: 'string' },
					method: { type: 'string', enum: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'] },
					headers: { type: 'object', additionalProperties: { type: 'string' } },
					body: { type: 'string' },
					to_file: { type: 'string', description: 'Write body to this Library path instead of returning it' },
					save: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' }, from: { type: 'string' } }, required: ['name', 'from'] } },
				},
				required: ['url'],
			},
			outputSchema: { type: 'string' },
			execute: (args, { signal }) => {
				const { to_file: toFile, ...rest } = args as { url: string; method?: string; headers?: Record<string, string>; body?: string; to_file?: string; save?: Array<{ name: string; from: string }> };
				return httpRequest(id, { ...rest, toFile }, { signal });
			},
		},
	];
}

const QUESTIONS_TYPE = 'Record<string, { type: "yes-no"; instructions: string } | { type: "choice"; instructions: string; options: Record<string, string> }>';
const ANSWERS_TYPE = 'Promise<Record<string, { yes: number } | { choice: string; probabilities: Record<string, number> }>>';

function decideGlobal(id: string): CodemodeTool {
	let running = 0;
	const waiting: Array<() => void> = [];
	return {
		name: 'decide',
		description:
			'Fast classifier (~0.2s) returning probabilities for semantic checks regex cannot handle. Keep state <100k chars and questions specific (`yes` is probability; weak at math/dates).',
		signature: `(state: Record<string, unknown>, questions: ${QUESTIONS_TYPE}): ${ANSWERS_TYPE}`,
		spread: true,
		async execute(args, { signal }) {
			const [state, questions] = args as [Record<string, unknown>, Record<string, Question>];
			if (running >= DECISIONS_AT_ONCE) await new Promise<void>((resolve) => waiting.push(resolve));
			running += 1;
			try {
				return await ask(id, state, questions, signal);
			} finally {
				running -= 1;
				waiting.shift()?.();
			}
		},
	};
}

function reachesServers(id: string): boolean {
	return mcpServersFor(id).length > 0 || connectorsFor(id).some((connector) => connector.kind === 'mcp' && connector.codeMode);
}

export async function scriptServers(id: string): Promise<McpServer[]> {
	const connected = connectorsFor(id).some((connector) => connector.kind === 'mcp') ? await enabledMcpServers() : [];
	return [...mcpServersFor(id), ...connected].filter((server) => server.codeMode !== false);
}

/** With code mode on, only web search and servers that opted out of code mode are direct; the rest go through run_script. */
export function directServer(server: McpServer, scripts: boolean): boolean {
	return !scripts || server.codeMode === false || isWebServer(server);
}

function mcpValue(result: McpCallResult, tool: string): unknown {
	const text = (result.content ?? [])
		.map((part) => {
			if (part.type === 'text') return String(part.text ?? '');
			if (part.type === 'image' || part.type === 'audio') return `[${String(part.mimeType ?? part.type)} ${part.type} left out: a program cannot pass it on]`;
			if (part.type === 'resource') {
				const resource = (part.resource ?? {}) as { uri?: string; text?: string };
				return resource.text ?? `[resource ${resource.uri ?? ''} left out]`;
			}
			if (part.type === 'resource_link') return `[${String(part.name ?? 'link')}: ${String(part.uri ?? '')}]`;
			return `[${part.type} left out]`;
		})
		.join('\n');
	if (result.isError) throw new Error(text || `${tool} failed`);
	return result.structuredContent ?? text;
}

function mcpTool(server: McpServer, tool: McpTool): CodemodeTool {
	return {
		name: mcpToolName(server.name, tool.name),
		description: tool.description,
		inputSchema: (tool.inputSchema ?? { type: 'object' }) as CodemodeJsonSchema,
		outputSchema: (tool.outputSchema ?? { type: 'string' }) as CodemodeJsonSchema,
		execute: async (args, { signal }) => mcpValue(await callServerTool(server, tool.name, (args ?? {}) as Record<string, unknown>, signal), tool.name),
	};
}

async function mcpTools(id: string): Promise<CodemodeTool[]> {
	const lists = await Promise.all(
		(await scriptServers(id)).map(async (server) => {
			try {
				return (await serverTools(server)).map((tool) => mcpTool(server, tool));
			} catch (error) {
				logProblem('warn', `run_script could not reach the ${server.name} MCP server`, error, id);
				return [];
			}
		}),
	);
	return lists.flat();
}

function searchGlobal(tools: () => CodemodeTool[]): CodemodeTool {
	return {
		name: 'search_tools',
		description: 'Search available tools by name/description/args, returning full declarations.',
		signature: '(query: string, limit?: number): Promise<Array<{ name: string; declaration: string }>>',
		spread: true,
		execute(args) {
			const [query, limit] = args as [string, number | undefined];
			const words = String(query ?? '')
				.toLowerCase()
				.split(/[^a-z0-9]+/)
				.filter(Boolean);
			const scored = tools().map((tool) => {
				const name = tool.name.toLowerCase();
				const text = `${tool.description ?? ''} ${JSON.stringify(tool.inputSchema ?? {})}`.toLowerCase();
				const score = words.reduce((total, word) => total + (name.includes(word) ? 3 : 0) + (text.includes(word) ? 1 : 0), 0);
				return { tool, score };
			});
			return scored
				.filter((entry) => entry.score > 0 || words.length === 0)
				.sort((a, b) => b.score - a.score || a.tool.name.localeCompare(b.tool.name))
				.slice(0, Math.max(1, Math.min(50, Number(limit) || SEARCH_RESULTS)))
				.map(({ tool }) => ({ name: tool.name, declaration: renderToolSample(tool) }));
		},
	};
}

export function hasScriptTools(id: string, scope: ScriptScope): boolean {
	return Boolean(scope.repo) || hasDecisionModel() || (scope.mcp && reachesServers(id)) || httpTools(id).length > 0;
}

/** Names no connector's tools, so turning one on or off keeps the cached prompt. */
export function scriptToolDescription(id: string, scope: ScriptScope): string {
	const globals = [...(hasDecisionModel() ? [decideGlobal(id)] : []), ...(scope.mcp ? [searchGlobal(() => [])] : [])];
	const declared = renderDeclarations({ tools: [...repoToolsIn(id, scope.repo), ...httpTools(id)], globals });
	const web = scope.mcp && mcpServersFor(id).some(isWebServer) ? ['Direct web tools (`mcp__web__…`) are callable as `tools.<name>(args)`.'] : [];
	const connected = scope.mcp && connectorsFor(id).some((connector) => connector.kind === 'mcp' && connector.codeMode);
	const connectors = connected
		? ["Active connector MCP tools are callable as `tools.mcp__<server>__<tool>(args)` (use `connector_tools` or `search_tools()` to discover)."]
		: [];
	return [
		'Run an async JS function body (`await`, `return`, `Promise.all`) in a sandboxed VM (no fs/network/require/fetch/timers) using declared tools; return small summaries or `text()`/`console.log()` output instead of many sequential tool calls.',
		'For workspace script files (`../skills/<name>/scripts/x.js`), pass `file` and optional `args` (exposed as global `args`) instead of inline `code`.',
		...web,
		...connectors,
		declared,
	].join('\n\n');
}

function resultText(result: CodemodeResult): string {
	const printed = result.output.flatMap((item) => (item.type === 'text' ? [item.text] : [`[${item.mimeType} image left out]`]));
	const value = result.ok ? (result.value === undefined ? [] : [typeof result.value === 'string' ? result.value : JSON.stringify(result.value, null, 1)]) : [];
	const failure = result.ok ? [] : [`${result.error.kind === 'timeout' ? 'The program ran out of time.' : 'The program failed.'} ${result.error.stack ?? result.error.message}`];
	const text = [...printed, ...value, ...failure].join('\n') || '(The program printed and returned nothing.)';
	if (text.length <= MAX_RESULT_CHARS) return text;
	const half = MAX_RESULT_CHARS / 2;
	return `${text.slice(0, half)}\n… ${text.length - MAX_RESULT_CHARS} characters left out; return less …\n${text.slice(-half)}`;
}

function stepText(value: unknown, mask: (text: string) => string, spaces = 2): string {
	try {
		const text = mask(typeof value === 'string' ? value : (JSON.stringify(value, null, spaces) ?? ''));
		return text.length > 2400 ? `${text.slice(0, 2400)}\n[Value shortened]` : text;
	} catch {
		return '';
	}
}

function watched(tool: CodemodeTool, calls: ScriptCall[], told: () => void, mask: (text: string) => string): CodemodeTool {
	return {
		...tool,
		async execute(args, context) {
			const inputDetail = stepText(args, mask);
			const call: ScriptCall = { tool: tool.name, input: shortInput(stepText(args, mask, 0)), inputDetail, state: 'running', durationMs: null };
			calls.push(call);
			told();
			const started = Date.now();
			try {
				const value = await tool.execute(args, context);
				call.state = 'done';
				call.output = stepText(value, mask);
				return value;
			} catch (error) {
				call.state = 'failed';
				call.output = stepText(error instanceof Error ? error.message : error, mask);
				throw error;
			} finally {
				call.durationMs = Date.now() - started;
				told();
			}
		},
	};
}

/** `args` are declared ahead of it, so a long program runs without the model writing it out again. Only files inside the workspace. */
export async function scriptFromFile(id: string, file: string, args: Record<string, unknown> = {}): Promise<string> {
	const machine = await liveMachine(id);
	if (!machine) throw new Error('A file runs only in a running workspace. Start it first (any command does, or start_workspace in a chat), or pass the program as code.');
	const path = workspacePath(machine.root, repoDir(machine), file);
	const text = new TextDecoder().decode(await readMachineFile(machine, path));
	return `const args = ${JSON.stringify(args)};\n${text}`;
}

/** `file` as bash in the repo folder would reach it, kept inside the workspace root. */
export function workspacePath(root: string, cwd: string, file: string): string {
	const parts: string[] = [];
	for (const part of `${file.startsWith('/') ? '' : `${cwd}/`}${file}`.split('/')) {
		if (part === '' || part === '.') continue;
		if (part === '..') parts.pop();
		else parts.push(part);
	}
	const path = `/${parts.join('/')}`;
	if (!path.startsWith(`${root.replace(/\/+$/, '')}/`)) throw new Error(`${file} is outside the workspace`);
	return path;
}

type RunOptions = ScriptScope & { signal?: AbortSignal; onCalls?: (calls: ScriptCall[]) => void };

export async function runScript(id: string, code: string, { repo, mcp, signal, onCalls }: RunOptions): Promise<string> {
	const calls: ScriptCall[] = [];
	const told = () => onCalls?.(calls.map((call) => ({ ...call })));
	const mask = onCalls ? redactToolText(await secretsToHide(id)) : (text: string) => text;
	// Listing MCP tools may mean connecting, so only for programs that name one or search for one.
	const reachesMcp = mcp && /mcp__|search_tools/.test(code);
	const tools = [...repoToolsIn(id, repo), ...httpTools(id), ...(reachesMcp ? await mcpTools(id) : [])];
	const sandbox = new CodemodeSandbox({
		tools: onCalls ? tools.map((tool) => watched(tool, calls, told, mask)) : tools,
		globals: [...(hasDecisionModel() ? [onCalls ? watched(decideGlobal(id), calls, told, mask) : decideGlobal(id)] : []), ...(mcp ? [searchGlobal(() => tools)] : [])],
		timeoutMs: TIMEOUT_MS,
		memoryLimitBytes: MEMORY_BYTES,
	});
	try {
		const result = await sandbox.execute(code, { signal });
		return redactToolText(await secretsToHide(id))(resultText(result));
	} finally {
		await sandbox.close();
	}
}
