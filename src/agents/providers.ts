import { config } from '../config.ts';
import { registerProvider as setProvider } from '../flue/background-models.ts';
import { claudeCodeProvider, cursorProvider, runtimeProvider } from '../flue/claude-code-models.ts';
import { liveFireworksProvider } from '../flue/fireworks-models.ts';
import { customProvider } from '../flue/custom-models.ts';
import { liveGoogleProvider } from '../flue/google-models.ts';
import { liveOpenRouterProvider, liveVercelProvider } from '../flue/live-models.ts';
import { openCodeGoProvider } from '../flue/opencode-go-models.ts';
import { withPruning } from '../flue/pruned-models.ts';
import { chatGptPlanProvider } from '../flue/subscription-models.ts';
import { loadedModels } from '../services/models/models.ts';
import { routedModels } from '../services/tasks/sessions.ts';
import { gatewayKey, gatewayKeyOf, gatewayToken, planKey, planRuntime, runtimeFor, runtimeHooks } from '../services/models/subscriptions.ts';

// Registered once at load; each agent imports this file for its side effect. No `'use agent'`: it defines no agent.
// Each goes to Flue for the agents and to the background models' registry for one-off calls.

/** An ACP agent's conversation holds a Modal container and no prompt cache worth keeping, unlike Claude Code's hour. */
const ACP_IDLE_MS = 5 * 60_000;

// Any model in OpenRouter's live list resolves, not only those pi knew when it was published.
setProvider(withPruning(liveOpenRouterProvider(loadedModels, gatewayKey, routedModels)));
setProvider(withPruning(customProvider(loadedModels)));
setProvider(withPruning(liveVercelProvider(loadedModels, () => gatewayKeyOf('vercel'), routedModels)));
setProvider(withPruning(liveGoogleProvider(loadedModels, () => gatewayKeyOf('gemini'), config.gemini.apiUrl)));
setProvider(withPruning(liveFireworksProvider(loadedModels, () => gatewayKeyOf('fireworks'), config.fireworks.inferenceUrl)));
setProvider(withPruning(chatGptPlanProvider(loadedModels, () => gatewayToken('openai'))));
setProvider(claudeCodeProvider(loadedModels, () => runtimeFor('claude-code'), runtimeHooks('claude-code')));
setProvider(withPruning(openCodeGoProvider(loadedModels, () => planKey('opencode-go'))));
setProvider(cursorProvider(loadedModels, () => planRuntime('cursor'), runtimeHooks('cursor')));
setProvider(
	runtimeProvider(
		{ gateway: 'devin', name: 'Devin (Devin CLI)', program: 'Devin CLI', plan: 'Devin', turnUsage: true, keepsContext: true, idleMs: ACP_IDLE_MS },
		loadedModels,
		() => planRuntime('devin'),
		runtimeHooks('devin'),
	),
);
setProvider(
	runtimeProvider(
		{ gateway: 'antigravity', name: 'Antigravity (Antigravity CLI)', program: 'Antigravity CLI', plan: 'Google Antigravity', turnUsage: true, keepsContext: true, idleMs: ACP_IDLE_MS },
		loadedModels,
		() => planRuntime('antigravity'),
		runtimeHooks('antigravity'),
	),
);
