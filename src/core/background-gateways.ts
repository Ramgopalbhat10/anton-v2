/*
 * Which models a background task (web results, screen reading, reply check, pull request briefs, second opinion) can run
 * on. OpenRouter's are called on its chat API; the gateways and plans below through the agents' own providers. Devin and
 * Antigravity are left out: each call would open an agent in a Modal container that keeps its own context, minutes and a
 * session for a few hundred words.
 */
export const BACKGROUND_GATEWAYS = ['openrouter', 'vercel', 'google', 'fireworks', 'openai', 'opencode-go', 'claude-code', 'cursor', 'custom'] as const;

/** Gateways whose calls go to the vendor's agent program: slower to start, plan-limited, and reading words only. */
export const AGENT_PROGRAMS = ['claude-code', 'cursor'] as const;
export const ACP_GATEWAYS = ['devin', 'antigravity'] as const;

const gatewayOf = (model: string) => model.slice(0, Math.max(0, model.indexOf('/')));

export const runsInBackground = (model: string): boolean => (BACKGROUND_GATEWAYS as readonly string[]).includes(gatewayOf(model));
export const isAgentProgram = (model: string): boolean => (AGENT_PROGRAMS as readonly string[]).includes(gatewayOf(model));
export const isAcpModel = (model: string): boolean => (ACP_GATEWAYS as readonly string[]).includes(gatewayOf(model));
