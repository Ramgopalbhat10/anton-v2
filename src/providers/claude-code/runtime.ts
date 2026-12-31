import { type ChildProcessWithoutNullStreams, execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import type { ModelInfo as ClaudeModel, Options, Query, SDKMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
const loadSdk = () => import('@anthropic-ai/claude-agent-sdk');
import { ANTHROPIC_MODELS } from '@earendil-works/pi-ai/providers/anthropic.models';
import { linkVariants, parseVariant, sizeOf, variantId, variantName, withVariants } from '../../core/model-variants.ts';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import {
	type AgentRuntime,
	type AgentRuntimeStatus,
	type PlanWindow,
	REASONING_LEVELS,
	type Reasoning,
	type RuntimeContent,
	type RuntimeConversation,
	type RuntimeConversationOptions,
	type RuntimeEvent,
	type RuntimeSignIn,
	type RuntimeUsage,
	type SubscriptionModel,
} from '../../core/ports.ts';
import { channel } from '../../core/channel.ts';

/**
 * Claude Code runs with its built-in tools off: it can only call Anton's tools, over an in-process MCP server. It signs
 * in through its own flow into its own config directory, and Anton never reads its token. The only file that imports the SDK.
 */
export type ClaudeCodeOptions = {
	/** `CLAUDE_CONFIG_DIR`, where its sign-in lives. */
	configDir: string;
	executable?: string;
};

const GATEWAY = 'claude-code';
/** Claude Code names Anton's tools `mcp__anton__<tool>`. */
const SERVER = 'anton';
const TOOL_PREFIX = `mcp__${SERVER}__`;
/** Anton's tools that only read: Flue has run every call of a step by the time Claude Code asks for their results. */
export const READ_ONLY_TOOLS = new Set([
	'read',
	'grep',
	'glob',
	'read_file',
	'search_code',
	'list_files',
	'read_full_result',
	'read_attachment',
	'read_review_comments',
	'read_ci_log',
	'read_project_file',
	'agent_runs',
	'connector_tools',
	'web_search',
	'web_fetch',
	'check_preview',
	'read_skill_resource',
	'load_tools',
]);
/** Claude Code stamps each tools/call with the tool_use block it came from, which pairs the call with its result. */
const TOOL_USE_ID_META = 'claudecode/toolUseId';
const STATUS_TTL_MS = 5 * 60_000;
/** How old a probe may be for listing the models: the status read that just came before it is reused. */
const LIST_REUSE_MS = 60_000;
/** How long the status probe waits for the plan's limits before going on without them. */
const USAGE_TIMEOUT_MS = 10_000;

/** Usage-limit wording from the SDK's USAGE_LIMIT_ERROR_PREFIXES, and the notices it gives when a plan spills into paid extra usage. */
const LIMIT_PREFIXES = ["You've hit your", "You've reached your", "You're out of usage credits", "You're out of extra usage", 'Fable 5 requires usage credits'];
const EXTRA_USAGE_PREFIXES = ["You're now using extra usage", 'Now using extra usage', "You're now using usage credits", 'Now using usage credits'];

/** Only what Claude Code needs to start and reach Anthropic; none of Anton's own keys or tokens. */
const PASSED_ENV = ['PATH', 'LANG', 'LC_ALL', 'TZ', 'TMPDIR', 'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY', 'https_proxy', 'http_proxy', 'no_proxy', 'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'SSL_CERT_DIR'];

/**
 * The API-key and token variables are never passed, so calls bill only the plan Claude Code signed in to; auto-compaction
 * is off because Flue compacts the conversation itself.
 */
export function childEnv(configDir: string, from: NodeJS.ProcessEnv = process.env): Record<string, string> {
	const env: Record<string, string> = {};
	for (const name of PASSED_ENV) if (from[name]) env[name] = from[name];
	return {
		...env,
		HOME: configDir,
		CLAUDE_CONFIG_DIR: configDir,
		CLAUDE_AGENT_SDK_CLIENT_APP: 'anton',
		DISABLE_AUTOUPDATER: '1',
		DISABLE_AUTO_COMPACT: '1',
		CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
		ENABLE_CLAUDEAI_MCP_SERVERS: '0',
		ENABLE_TOOL_SEARCH: 'false',
	};
}

function bundledExecutable(): string | null {
	const require = createRequire(import.meta.url);
	const arch = `${process.platform}-${process.arch}`;
	for (const name of [`@anthropic-ai/claude-agent-sdk-${arch}`, `@anthropic-ai/claude-agent-sdk-${arch}-musl`]) {
		try {
			return path.join(path.dirname(require.resolve(`${name}/package.json`)), process.platform === 'win32' ? 'claude.exe' : 'claude');
		} catch {
			// Not installed for this platform.
		}
	}
	return null;
}

/** The address `claude auth login` prints for signing in with no browser on its machine. */
const SIGN_IN_URL = /https:\/\/\S+\/oauth\/authorize\?\S+/;
/** How long Claude Code may take to print that address, and to trade the code once it has it. */
const SIGN_IN_START_MS = 30_000;
const SIGN_IN_FINISH_MS = 60_000;

const plainText = (text: string) => text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');

function lastLine(output: string): string {
	const lines = plainText(output)
		.split(/[\r\n]+/)
		.map((line) => line.replace(/^.*Paste code here if prompted >\s*/, '').trim())
		.filter(Boolean);
	return lines.at(-1) ?? 'Claude Code stopped without saying why.';
}

/** With no terminal: it prints the address for a machine with no browser, then reads the code from stdin. `BROWSER` is a no-op, so nothing opens on the server. */
export function startSignIn(
	executable: string,
	configDir: string,
	start: (command: string, args: string[], env: Record<string, string>) => ChildProcessWithoutNullStreams = (command, args, env) =>
		spawn(command, args, { env, stdio: 'pipe' }),
): Promise<RuntimeSignIn> {
	const child = start(executable, ['auth', 'login', '--claudeai'], { ...childEnv(configDir), BROWSER: 'true' });
	let output = '';
	const exited = new Promise<number | null>((resolve) => {
		child.once('exit', (code) => resolve(code));
		child.once('error', (error) => {
			output += `\n${error.message}`;
			resolve(-1);
		});
	});
	let done = false;
	void exited.then(() => (done = true));
	const read = (chunk: Buffer) => (output += chunk.toString());
	child.stdout.on('data', read);
	child.stderr.on('data', read);
	const stop = () => {
		if (!done) child.kill();
	};
	return new Promise<RuntimeSignIn>((resolve, reject) => {
		const fail = (message: string) => {
			stop();
			reject(new Error(message));
		};
		const timer = setTimeout(() => fail('Claude Code did not give a sign-in address in time.'), SIGN_IN_START_MS);
		const look = () => {
			const url = plainText(output).match(SIGN_IN_URL)?.[0];
			if (!url) return;
			clearTimeout(timer);
			child.stdout.off('data', look);
			resolve({
				url,
				cancel: stop,
				complete: async (code) => {
					if (done) throw new Error('This sign-in has ended.');
					child.stdin.end(`${code.trim()}\n`);
					const late = new Promise<'late'>((settle) => setTimeout(settle, SIGN_IN_FINISH_MS, 'late').unref());
					const result = await Promise.race([exited, late]);
					if (result === 'late') {
						stop();
						throw new Error('Claude Code did not finish signing in in time.');
					}
					if (result !== 0) throw new Error(lastLine(output));
				},
			});
		};
		child.stdout.on('data', look);
		void exited.then(() => {
			clearTimeout(timer);
			reject(new Error(lastLine(output)));
		});
	});
}

const usageOf = (usage: Record<string, unknown> | undefined): RuntimeUsage => ({
	input: Number(usage?.input_tokens ?? 0),
	output: Number(usage?.output_tokens ?? 0),
	cacheRead: Number(usage?.cache_read_input_tokens ?? 0),
	cacheWrite: Number(usage?.cache_creation_input_tokens ?? 0),
});

const textOf = (content: unknown): string =>
	Array.isArray(content)
		? content
				.filter((block): block is { type: 'text'; text: string } => block?.type === 'text' && typeof block.text === 'string')
				.map((block) => block.text)
				.join('\n')
		: typeof content === 'string'
			? content
			: '';

const isLimit = (text: string) => LIMIT_PREFIXES.some((prefix) => text.includes(prefix));

/** Subagent messages never occur: Claude Code has no Task tool here. */
export function toRuntimeEvents(message: SDKMessage, state: { limited: boolean; failed: boolean }): RuntimeEvent[] {
	if ('parent_tool_use_id' in message && message.parent_tool_use_id) return [];
	switch (message.type) {
		case 'stream_event': {
			const event = message.event;
			switch (event.type) {
				case 'message_start':
					state.failed = false;
					return [{ type: 'message_start', id: event.message.id, usage: usageOf(event.message.usage as unknown as Record<string, unknown>) }];
				case 'content_block_start': {
					const block = event.content_block;
					if (block.type === 'text') return [{ type: 'block_start', index: event.index, block: { type: 'text' } }];
					if (block.type === 'thinking') return [{ type: 'block_start', index: event.index, block: { type: 'thinking' } }];
					if (block.type === 'tool_use') {
						const name = block.name.startsWith(TOOL_PREFIX) ? block.name.slice(TOOL_PREFIX.length) : block.name;
						return [{ type: 'block_start', index: event.index, block: { type: 'tool_use', id: block.id, name } }];
					}
					return [];
				}
				case 'content_block_delta': {
					const delta = event.delta;
					if (delta.type === 'text_delta') return [{ type: 'block_delta', index: event.index, text: delta.text }];
					if (delta.type === 'thinking_delta') return [{ type: 'block_delta', index: event.index, thinking: delta.thinking }];
					if (delta.type === 'signature_delta') return [{ type: 'block_delta', index: event.index, signature: delta.signature }];
					if (delta.type === 'input_json_delta') return [{ type: 'block_delta', index: event.index, json: delta.partial_json }];
					return [];
				}
				case 'content_block_stop':
					return [{ type: 'block_stop', index: event.index }];
				case 'message_delta': {
					const usage = event.usage as unknown as Record<string, unknown> | undefined;
					return [
						{
							type: 'message_delta',
							stopReason: event.delta.stop_reason ?? null,
							usage: {
								output: Number(usage?.output_tokens ?? 0),
								...(usage?.input_tokens ? { input: Number(usage.input_tokens) } : {}),
								...(usage?.cache_read_input_tokens ? { cacheRead: Number(usage.cache_read_input_tokens) } : {}),
								...(usage?.cache_creation_input_tokens ? { cacheWrite: Number(usage.cache_creation_input_tokens) } : {}),
							},
						},
					];
				}
				case 'message_stop':
					return [{ type: 'message_stop' }];
				default:
					return [];
			}
		}
		case 'assistant': {
			// A model call Claude Code gave up on arrives as a whole message with `error` set, and no stream events.
			if (!message.error) return [];
			const text = textOf(message.message.content) || `Claude Code could not reach Claude (${message.error}).`;
			state.failed = true;
			return [{ type: 'error', message: text, limit: state.limited || message.error === 'rate_limit' || isLimit(text) }];
		}
		case 'rate_limit_event': {
			const info = message.rate_limit_info;
			if (info.status === 'rejected') state.limited = true;
			return [];
		}
		case 'result': {
			const events: RuntimeEvent[] = [];
			if (message.is_error && !state.failed) {
				const text = message.subtype === 'success' ? message.result : message.errors.join('\n') || `Claude Code stopped: ${message.subtype}`;
				events.push({ type: 'error', message: text, limit: state.limited || isLimit(text) });
			}
			state.failed = false;
			state.limited = false;
			events.push({ type: 'turn_end' });
			return events;
		}
		default:
			return [];
	}
}

export function isExtraUsageNotice(message: SDKMessage): boolean {
	if (message.type === 'rate_limit_event') return Boolean(message.rate_limit_info.isUsingOverage || message.rate_limit_info.overageInUse);
	if (message.type === 'system' && message.subtype === 'informational') return EXTRA_USAGE_PREFIXES.some((prefix) => message.content.startsWith(prefix));
	if (message.type === 'system' && message.subtype === 'notification') return EXTRA_USAGE_PREFIXES.some((prefix) => message.text.startsWith(prefix));
	return false;
}

type PiAnthropic = (typeof ANTHROPIC_MODELS)[keyof typeof ANTHROPIC_MODELS];
const piModels = Object.values(ANTHROPIC_MODELS) as PiAnthropic[];

/** Else the newest entry of its family, for a model pi does not know yet. */
function piEntry(id: string): PiAnthropic | undefined {
	const exact = piModels.find((model) => model.id === id);
	if (exact) return exact;
	const family = id.match(/^claude-[a-z]+-/)?.[0];
	return family ? piModels.filter((model) => model.id.startsWith(family) && !/\d{8}$/.test(model.id)).at(-1) : undefined;
}

/** Claude Code serves 1M only on some plans, and a conversation that outgrows what the plan serves fails. */
const PLAN_CONTEXT = 200_000;
/** How long the status probe waits for the models' contexts before listing them without. */
const CONTEXTS_TIMEOUT_MS = 10_000;

export function nameOf(id: string): string {
	const [, family = '', ...version] = id.replace(/-\d{8}$/, '').split('-');
	return `Claude ${family.charAt(0).toUpperCase()}${family.slice(1)} ${version.join('.')}`.trim();
}

/** `[fast]` bills paid extra usage rather than the plan. Aliases such as `default` are left out. */
export function toSubscriptionModels(listed: ClaudeModel, gateway = GATEWAY, window?: number): SubscriptionModel[] {
	const resolved = parseVariant(listed.resolvedModel ?? listed.value);
	// The wire id an alias resolves to can drop the 1M its name asks for (`sonnet[1m]` → `claude-sonnet-5`).
	const context = resolved.context ?? parseVariant(listed.value).context;
	const { base } = resolved;
	if (!base.startsWith('claude-')) return [];
	const id = variantId(base, { context });
	const pi = piEntry(base);
	// Claude Code describes a model as "Opus 4.7 · Best for everyday tasks", or with the second part only.
	const parts = listed.description.split(' · ');
	const description = parts.length > 1 ? parts.slice(1).join(' · ') : listed.description;
	const efforts = (listed.supportedEffortLevels ?? []) as Reasoning[];
	const levels: Reasoning[] = listed.supportsAdaptiveThinking || efforts.length ? ['off', ...efforts] : [];
	const reasoning = REASONING_LEVELS.filter((level) => levels.includes(level));
	const model: SubscriptionModel = {
		id: `${gateway}/${id}`,
		name: variantName(nameOf(base), { context }),
		vendor: 'Anthropic',
		description: description || 'Runs on your Claude plan through Claude Code.',
		createdAt: 0,
		contextLength: window || (context && sizeOf(context)) || Math.min(PLAN_CONTEXT, pi?.contextWindow ?? PLAN_CONTEXT),
		maxOutput: pi?.maxTokens ?? null,
		vision: pi?.input.includes('image') ?? true,
		reasoning,
		defaultReasoning: reasoning.includes('high') ? 'high' : (reasoning.findLast((level) => level !== 'off') ?? 'off'),
		listPrice: pi ? { input: pi.cost.input, output: pi.cost.output, cacheRead: pi.cost.cacheRead, cacheWrite: pi.cost.cacheWrite } : null,
	};
	if (!listed.supportsFastMode) return [model];
	// Anthropic prices fast mode at six times the standard rate.
	const listPrice = model.listPrice && {
		input: model.listPrice.input * 6,
		output: model.listPrice.output * 6,
		cacheRead: model.listPrice.cacheRead * 6,
		cacheWrite: model.listPrice.cacheWrite * 6,
	};
	return withVariants(model, { fast: { description: 'Fast mode answers sooner, billed as paid extra usage rather than your plan’s limits.', change: { listPrice } } });
}

export function toModels(listed: ClaudeModel[], gateway = GATEWAY, contexts: ReadonlyMap<string, number> = new Map()): SubscriptionModel[] {
	const models = new Map<string, SubscriptionModel>();
	for (const entry of listed) {
		for (const model of toSubscriptionModels(entry, gateway, contexts.get(entry.value))) if (!models.has(model.id)) models.set(model.id, model);
	}
	// A dated snapshot listed beside its undated name is the same model twice.
	const undated = (id: string) => id.replace(/-\d{8}(?=\[|$)/, '');
	return linkVariants([...models.values()].filter((model) => undated(model.id) === model.id || !models.has(undated(model.id))));
}

/** The window Claude Code measures a context against; the SDK's types name it in snake case, its answers in camel case. */
export function windowOf(usage: unknown): number | undefined {
	const answer = (usage ?? {}) as { raw_max_tokens?: unknown; rawMaxTokens?: unknown };
	const tokens = answer.raw_max_tokens ?? answer.rawMaxTokens;
	return typeof tokens === 'number' && tokens > 0 ? tokens : undefined;
}

/**
 * As `/context` measures it: the session is switched to each model in turn, which makes no model call. Auto-compaction is
 * off in the child, so this is the whole window. A model it will not say for keeps the 200K default.
 */
async function contextsOf(session: Query, listed: ClaudeModel[]): Promise<Map<string, number>> {
	const windows = new Map<string, number>();
	let late = false;
	const read = async () => {
		for (const entry of listed) {
			if (late) return;
			if (!parseVariant(entry.resolvedModel ?? entry.value).base.startsWith('claude-')) continue;
			try {
				await session.setModel(entry.value);
				const window = windowOf(await session.getContextUsage({ detail: 'summary' }));
				if (window) windows.set(entry.value, window);
			} catch {
				// An older Claude Code without the call, or a model it will not switch to.
			}
		}
	};
	await Promise.race([read(), new Promise((resolve) => setTimeout(resolve, CONTEXTS_TIMEOUT_MS).unref())]);
	late = true;
	return new Map(windows);
}

type Usage = Awaited<ReturnType<Query['usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET']>>;
type UsageWindow = { utilization: number | null; resets_at: string | null } | null | undefined;

const WINDOWS: Array<[keyof NonNullable<Usage['rate_limits']>, string]> = [
	['five_hour', '5 hours'],
	['seven_day', 'Week'],
	['seven_day_opus', 'Week · Opus'],
	['seven_day_sonnet', 'Week · Sonnet'],
	['seven_day_oauth_apps', 'Week · apps'],
];

export function toWindows(usage: Pick<Usage, 'rate_limits_available' | 'rate_limits'>): PlanWindow[] | null {
	const limits = usage.rate_limits;
	if (!usage.rate_limits_available || !limits) return null;
	const window = (label: string, entry: UsageWindow): PlanWindow[] =>
		typeof entry?.utilization === 'number'
			? [{ label, usedPercent: Math.max(0, Math.min(100, entry.utilization)), resetsAt: entry.resets_at ?? null, limited: entry.utilization >= 100 }]
			: [];
	return [
		...WINDOWS.flatMap(([key, label]) => window(label, limits[key] as UsageWindow)),
		...(limits.model_scoped ?? []).flatMap((entry) => window(`Week · ${entry.display_name}`, entry)),
		...(limits.extra_usage?.is_enabled ? window('Extra usage', { utilization: limits.extra_usage.utilization, resets_at: null }) : []),
	];
}

type Account = { email?: string; subscriptionType?: string; tokenSource?: string; apiKeySource?: string; apiProvider?: string };

/** An API key or a cloud provider would bill something other than the plan. */
export function statusFrom(account: Account, version: string | null): AgentRuntimeStatus {
	const plan = account.subscriptionType && account.subscriptionType !== 'Claude API' ? account.subscriptionType : null;
	const base = { email: account.email ?? null, plan, version };
	if (account.apiProvider && account.apiProvider !== 'firstParty') {
		return { ...base, signedIn: false, problem: `Claude Code is set up for ${account.apiProvider}, not a Claude plan.` };
	}
	if (account.apiKeySource && account.apiKeySource !== 'none') {
		return { ...base, signedIn: false, problem: `Claude Code is using an API key (${account.apiKeySource}), which bills per token instead of your plan.` };
	}
	const signedIn = Boolean(account.email || plan || (account.tokenSource && account.tokenSource !== 'none'));
	return { ...base, signedIn, problem: null };
}

export function mcpToolDefinitions(tools: RuntimeConversationOptions['tools']) {
	return tools.map((tool) => ({
		name: tool.name,
		description: tool.description,
		inputSchema: { ...tool.inputSchema, type: 'object' as const },
		// Every tool up front: Claude Code has no tool search here to find a deferred one.
		_meta: { 'anthropic/alwaysLoad': true },
		// Claude Code calls an MCP tool alongside others only when it is marked read-only; the rest wait on each other.
		...(READ_ONLY_TOOLS.has(tool.name) ? { annotations: { readOnlyHint: true } } : {}),
	}));
}

function toolServer(options: RuntimeConversationOptions) {
	const server = new McpServer({ name: SERVER, version: '1.0.0' }, { capabilities: { tools: {} } });
	const names = new Set(options.tools.map((tool) => tool.name));
	server.server.setRequestHandler(ListToolsRequestSchema, () => ({
		tools: mcpToolDefinitions(options.tools),
	}));
	server.server.setRequestHandler(CallToolRequestSchema, async (request) => {
		const name = request.params.name;
		if (!names.has(name)) throw new Error(`Unknown tool: ${name}`);
		const toolUseId = request.params._meta?.[TOOL_USE_ID_META];
		if (typeof toolUseId !== 'string') throw new Error(`${name}: the call carries no tool_use id, so its result cannot be paired with it`);
		const output = await options.callTool(toolUseId, name);
		return { content: output.content, isError: output.isError };
	});
	return {
		mcp: { type: 'sdk' as const, name: SERVER, instance: server },
		setTools: (tools: RuntimeConversationOptions['tools']) => {
			options.tools = tools;
			names.clear();
			for (const tool of tools) names.add(tool.name);
			server.sendToolListChanged();
		},
	};
}

const userMessage = (content: RuntimeContent[]): SDKUserMessage => ({
	type: 'user',
	parent_tool_use_id: null,
	message: {
		role: 'user',
		content: content.map((part) =>
			part.type === 'text'
				? { type: 'text' as const, text: part.text }
				: { type: 'image' as const, source: { type: 'base64' as const, media_type: part.mimeType as 'image/png', data: part.data } },
		),
	},
});

/**
 * Claude Code saves each conversation under `projects/<folder>/<id>.jsonl` in its config folder, so a closed one can be
 * resumed (`resume`). Kept a day: a resume after that would find the plan's cache long gone anyway.
 */
const SAVED_FOR_MS = 24 * 60 * 60_000;
const SWEEP_EVERY_MS = 60 * 60_000;

/** The saved conversations' files, by id. */
function savedFiles(configDir: string): Map<string, string> {
	const files = new Map<string, string>();
	const projects = path.join(configDir, 'projects');
	let folders: string[] = [];
	try {
		folders = readdirSync(projects);
	} catch {
		return files;
	}
	for (const folder of folders) {
		let names: string[] = [];
		try {
			names = readdirSync(path.join(projects, folder));
		} catch {
			continue;
		}
		for (const name of names) if (name.endsWith('.jsonl')) files.set(name.slice(0, -'.jsonl'.length), path.join(projects, folder, name));
	}
	return files;
}

export function sweepSavedConversations(configDir: string, now = Date.now()): number {
	let removed = 0;
	for (const file of savedFiles(configDir).values()) {
		try {
			if (now - statSync(file).mtimeMs > SAVED_FOR_MS) {
				rmSync(file, { force: true });
				removed++;
			}
		} catch {
			// Removed meanwhile.
		}
	}
	return removed;
}

export function claudeCodeRuntime(options: ClaudeCodeOptions): AgentRuntime {
	// An empty folder outside any repository: Claude Code has no tools to touch it, and no project to read.
	const workDir = path.join(options.configDir, 'work');
	const executable = options.executable || bundledExecutable();

	function baseOptions(): Options {
		mkdirSync(workDir, { recursive: true });
		return {
			cwd: workDir,
			env: childEnv(options.configDir),
			tools: [],
			settingSources: [],
			strictMcpConfig: true,
			// Saved, so a conversation closed while idle is resumed rather than replayed (src/flue/claude-code-models.ts).
			persistSession: true,
			settings: { includeGitInstructions: false, autoMemoryEnabled: false },
			...(options.executable ? { pathToClaudeCodeExecutable: options.executable } : {}),
		};
	}

	let swept = 0;
	const sweepSoon = () => {
		if (Date.now() - swept < SWEEP_EVERY_MS) return;
		swept = Date.now();
		setImmediate(() => sweepSavedConversations(options.configDir));
	};

	/** `windows` comes after the rest: the usage call can take seconds, and nothing that needs the sign-in waits for it. */
	type Probe = { status: AgentRuntimeStatus; models: SubscriptionModel[]; windows: Promise<PlanWindow[] | null> };
	let probed: { at: number; result: Promise<Probe>; settled: boolean } | null = null;

	/** Through a call the SDK marks experimental; null when it will not say. */
	async function usageOf(session: Query): Promise<PlanWindow[] | null> {
		const read = session.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET?.bind(session);
		if (!read) return null;
		const late = new Promise<null>((resolve) => setTimeout(resolve, USAGE_TIMEOUT_MS, null).unref());
		return Promise.race([read({ skipBehaviors: true }).then(toWindows, () => null), late]);
	}

	/** No model call is made. It closes once the limits are read, which the sign-in and models do not wait for. */
	async function probe(): Promise<Probe> {
		const { query } = await loadSdk();
		const idle = channel<SDKUserMessage>();
		const session = query({ prompt: idle, options: baseOptions() });
		const close = () => {
			idle.close();
			session.close();
		};
		try {
			const [account, init] = await Promise.all([session.accountInfo(), session.initializationResult()]);
			const status = statusFrom(account, init.claude_code_version ?? null);
			if (!status.signedIn) {
				close();
				return { status, models: [], windows: Promise.resolve(null) };
			}
			const listed = await session.supportedModels();
			const models = toModels(listed, GATEWAY, await contextsOf(session, listed));
			// The plan's limits are read once the session has stopped switching models.
			const windows = usageOf(session).catch(() => null);
			void windows.finally(close);
			return { status, models, windows };
		} catch (error) {
			close();
			throw error;
		}
	}

	/** A stale probe is still served at once while the next runs behind it, so a task's first message never waits for Claude Code to start; `fresh` waits. */
	function probeCached(fresh = false): Promise<Probe> {
		const current = probed;
		if (!fresh && current && Date.now() - current.at <= STATUS_TTL_MS) return current.result;
		if (!fresh && current?.settled) {
			// Marked fresh while the next probe runs, so one starts; a failed one leaves this answer for another few minutes.
			current.at = Date.now();
			const result = probe();
			result.then(
				() => probed === current && (probed = { at: Date.now(), result, settled: true }),
				() => undefined,
			);
			return current.result;
		}
		const result = probe();
		const entry = { at: Date.now(), result, settled: false };
		probed = entry;
		result.then(
			() => (entry.settled = true),
			() => probed === entry && (probed = null),
		);
		return result;
	}

	return {
		id: 'claude',
		name: 'Claude',
		gateway: GATEWAY,
		signInCommand: `CLAUDE_CONFIG_DIR=${options.configDir} ${executable ?? 'claude'} auth login`,
		signIn: async () => {
			const started = await startSignIn(executable ?? 'claude', options.configDir);
			return {
				...started,
				complete: async (code) => {
					await started.complete(code);
					probed = null;
				},
			};
		},
		signOut: () =>
			new Promise<void>((resolve, reject) => {
				execFile(executable ?? 'claude', ['auth', 'logout'], { env: childEnv(options.configDir), timeout: SIGN_IN_START_MS }, (error, stdout, stderr) => {
					probed = null;
					if (error) reject(new Error(lastLine(`${stdout}${stderr}`) || error.message));
					else resolve();
				});
			}),
		status: async (fresh) => {
			try {
				return (await probeCached(fresh)).status;
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				return { signedIn: false, email: null, plan: null, version: null, problem: `Claude Code did not start: ${message}` };
			}
		},
		// The status read just before already listed them: reused when it is under a minute old.
		listModels: async () => (await probeCached(probed !== null && Date.now() - probed.at > LIST_REUSE_MS)).models,
		windows: async () => (await (await probeCached().catch(() => null))?.windows) ?? null,
		canResume: (resumeId) => {
			const file = savedFiles(options.configDir).get(resumeId);
			return Boolean(file && existsSync(file));
		},
		open(conversation: RuntimeConversationOptions): RuntimeConversation {
			sweepSoon();
			const input = channel<SDKUserMessage>();
			const resumeId = conversation.resume ?? randomUUID();
			const effort = conversation.effort && conversation.effort !== 'off' ? (conversation.effort as Options['effort']) : undefined;
			// Claude Code takes a 1M model by its `[1m]` name; fast mode is a setting of its own.
			const { base, context, fast } = parseVariant(conversation.model);
			const defaults = baseOptions();
			const tools = toolServer(conversation);
			let session: Query | null = null;
			let closed = false;
			const sessionReady = loadSdk().then(({ query }) => {
				if (closed) return null;
				session = query({
					prompt: input,
					options: {
						...defaults,
						...(conversation.resume ? { resume: conversation.resume } : { sessionId: resumeId }),
						model: variantId(base, { context }),
						...(fast ? { settings: { ...(defaults.settings as object), fastMode: true } } : {}),
						// Claude Code's own prompt stays; Anton's instructions follow it.
						systemPrompt: { type: 'preset', preset: 'claude_code', append: conversation.instructions },
						mcpServers: { [SERVER]: tools.mcp },
						allowedTools: [`mcp__${SERVER}`],
						// Anything else Claude Code might ask to run is refused without asking.
						permissionMode: 'dontAsk',
						includePartialMessages: true,
						thinking: conversation.effort === 'off' ? { type: 'disabled' } : { type: 'adaptive', display: 'summarized' },
						...(effort ? { effort } : {}),
					},
				});
				return session;
			});
			const state = { limited: false, failed: false };
			async function* events(): AsyncGenerator<RuntimeEvent> {
				try {
					const active = await sessionReady;
					if (!active) return;
					for await (const message of active) {
						if (isExtraUsageNotice(message)) yield { type: 'extra_usage' };
						yield* toRuntimeEvents(message, state);
					}
				} finally {
					input.close();
				}
			}
			return {
				send: (content) => input.push(userMessage(content)),
				events: events(),
				close: () => {
					closed = true;
					input.close();
					if (session) session.close();
					else void sessionReady.then((active) => active?.close());
				},
				setTools: tools.setTools,
				resumeId,
			};
		},
	};
}
