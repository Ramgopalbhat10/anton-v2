/**
 * A step whose usage holds more than its own model call (an ACP turn's total, booked on its last step so the plan
 * counts every call) names its real context here, by response id: the context meter and a reply's peak read it
 * instead of the usage, which Flue's `turn` event carries without any field of Anton's.
 */

const KEPT = 256;
// On globalThis so a vite reload cannot split the bridge that notes it from the services that read it.
const mapKey = Symbol.for('anton.call-context');
const state = globalThis as typeof globalThis & { [mapKey]?: Map<string, number> };
const contexts = (state[mapKey] ??= new Map<string, number>());

export function noteCallContext(responseId: string | undefined, tokens: number): void {
	if (!responseId || !(tokens >= 0)) return;
	contexts.set(responseId, tokens);
	// Subagents' and other agents' calls are noted too and nobody reads them, so only the newest few are kept.
	if (contexts.size > KEPT) contexts.delete(contexts.keys().next().value!);
}

/** 0 when the step's usage is a bill with no context measured: it is no reading of the window at all. */
export const callContext = (responseId: string | undefined): number | undefined => (responseId ? contexts.get(responseId) : undefined);
