import { getSupportedThinkingLevels, type ThinkingLevelMap } from '@earendil-works/pi-ai';
import { OPENCODE_GO_MODELS } from '@earendil-works/pi-ai/providers/opencode-go.models';
import { type KeyPlan, type PlanWindow, REASONING_LEVELS, type SubscriptionModel } from '../../core/ports.ts';

/** OpenCode Go (opencode.ai/docs/go) asks each client to name itself and send a session id per conversation. */
export type OpenCodeGoOptions = { apiUrl: string };

export const OPENCODE_GO_DEFAULTS: OpenCodeGoOptions = { apiUrl: 'https://opencode.ai/inference/go/v1' };

const GATEWAY = 'opencode-go';
const TIMEOUT_MS = 15_000;

type PiEntry = (typeof OPENCODE_GO_MODELS)[keyof typeof OPENCODE_GO_MODELS];
const catalog = Object.values(OPENCODE_GO_MODELS) as PiEntry[];

// The live Go catalog lists V4.1 Flash before bundled pi catalogs know its reasoning controls.
export const DEEPSEEK_V41_FLASH = 'deepseek-v4.1-flash';
export const DEEPSEEK_V41_EFFORT = { off: 'none', minimal: null, low: 'low', medium: null, high: 'high', max: 'max' } satisfies ThinkingLevelMap;

/** Gemini models are served only through Google's own API shape, which Anton does not route to OpenCode. */
const UNROUTED = /^gemini-/;

const WINDOWS: Record<string, string> = { rolling: '5 hours', weekly: 'Week', monthly: 'Month' };

export function nameOf(id: string): string {
	const upper = new Set(['glm', 'gpt', 'hy']);
	return id
		.split('-')
		.map((part) => (upper.has(part) ? part.toUpperCase() : /^\d/.test(part) ? part : part.charAt(0).toUpperCase() + part.slice(1)))
		.join(' ')
		.replace(/^(GLM|GPT|HY|Kimi|Qwen\S*|Grok|MiniMax|MiMo|DeepSeek) (\d)/, '$1-$2');
}

const vendorOf = (id: string): string =>
	[
		['claude', 'Anthropic'],
		['deepseek', 'DeepSeek'],
		['glm', 'Z.ai'],
		['gpt', 'OpenAI'],
		['grok', 'xAI'],
		['hy', 'Tencent'],
		['kimi', 'Moonshot AI'],
		['longcat', 'Meituan'],
		['mimo', 'Xiaomi'],
		['minimax', 'MiniMax'],
		['muse', 'Meta'],
		['qwen', 'Qwen'],
		['step', 'StepFun'],
	].find(([prefix]) => id.startsWith(prefix))?.[1] ?? 'OpenCode';

export function toSubscriptionModel(id: string): SubscriptionModel {
	const pi = catalog.find((model) => model.id === id);
	// Without known wire settings, avoid sending a reasoning field the model might refuse.
	const levels: string[] = id === DEEPSEEK_V41_FLASH
		? Object.entries(DEEPSEEK_V41_EFFORT).filter(([, value]) => value !== null).map(([level]) => level)
		: pi?.reasoning ? getSupportedThinkingLevels(pi) : [];
	const reasoning = REASONING_LEVELS.filter((level) => levels.includes(level));
	return {
		id: `${GATEWAY}/${id}`,
		name: pi?.name ?? nameOf(id),
		vendor: vendorOf(id),
		description: 'Runs on your OpenCode Go plan.',
		createdAt: 0,
		contextLength: pi?.contextWindow ?? 200_000,
		maxOutput: pi?.maxTokens ?? null,
		vision: pi?.input.includes('image') ?? false,
		reasoning,
		defaultReasoning: reasoning.includes('high') ? 'high' : (reasoning.findLast((level) => level !== 'off') ?? 'off'),
		listPrice: pi ? { input: pi.cost.input, output: pi.cost.output, cacheRead: pi.cost.cacheRead, cacheWrite: pi.cost.cacheWrite } : null,
	};
}

export function toWindows(body: unknown): PlanWindow[] {
	const usage = (body as { usage?: Record<string, { status?: unknown; percent?: unknown; resetsAt?: unknown }> } | null)?.usage ?? {};
	return Object.entries(WINDOWS).flatMap(([key, label]) => {
		const window = usage[key];
		if (!window || typeof window.percent !== 'number') return [];
		return [
			{
				label,
				usedPercent: Math.max(0, Math.min(100, window.percent)),
				resetsAt: typeof window.resetsAt === 'string' ? window.resetsAt : null,
				limited: window.status === 'rate-limited',
			},
		];
	});
}

export function openCodeGoPlan(options: OpenCodeGoOptions = OPENCODE_GO_DEFAULTS): KeyPlan {
	async function get(path: string, key: string): Promise<unknown> {
		const response = await fetch(`${options.apiUrl}${path}`, {
			headers: { Authorization: `Bearer ${key}`, 'User-Agent': 'anton', 'x-opencode-client': 'anton' },
			signal: AbortSignal.timeout(TIMEOUT_MS),
		});
		if (response.status === 401) throw new Error('OpenCode did not accept that key. Copy it again from the OpenCode Console.');
		if (response.status === 403) throw new Error('That key’s workspace has no OpenCode Go subscription.');
		if (!response.ok) throw new Error(`OpenCode answered ${response.status} for ${path}`);
		return response.json();
	}

	return {
		id: GATEWAY,
		name: 'OpenCode Go',
		gateway: GATEWAY,
		keyPage: 'https://opencode.ai/auth',
		// The usage call is the one that needs a Go plan: the model list answers any key, or none.
		check: async (key) => {
			await get('/usage', key);
			return { email: null };
		},
		listModels: async (key) => {
			const body = (await get('/models', key)) as { data?: Array<{ id?: unknown }> };
			const ids = (body.data ?? []).map((model) => model.id).filter((id): id is string => typeof id === 'string' && !UNROUTED.test(id));
			return [...new Set(ids)].map(toSubscriptionModel);
		},
		windows: async (key) => toWindows(await get('/usage', key)),
	};
}
