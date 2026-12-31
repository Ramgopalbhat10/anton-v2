import { logProblem } from '../../core/log.ts';
import { saveLiveTrace } from '../../db/traces.ts';
import { openTraceIds, snapshotTrace } from '../context/response-trace.ts';

type CheckpointEvent = { type: string; instanceId?: string; isError?: boolean; response?: { error?: unknown; finishReason?: string } };

/**
 * A reply's trace lives in memory until the reply ends, so a server that stops mid-reply (a deploy, a crash, the host
 * stopping the machine) takes it along; the runtime later settles that reply as failed in a new process that never saw
 * it. So the trace is saved as the reply runs: after its first call, after a call that failed (a server stopping aborts
 * the call in flight), then at most every CHECKPOINT_MS, and once more on SIGTERM. `keepSettledReply` finds the copy.
 */
export const CHECKPOINT_MS = 20_000;

const ENDS = new Set(['turn', 'tool', 'task', 'compaction']);
// On globalThis so a vite reload mid-reply cannot split the throttle across module generations.
const stateKey = Symbol.for('anton.trace-checkpoint');
const globalState = globalThis as typeof globalThis & { [stateKey]?: { saved: Map<string, number>; timers: Map<string, ReturnType<typeof setTimeout>> } };
const state = (globalState[stateKey] ??= { saved: new Map(), timers: new Map() });

/** Runs in the event observer after `recordTraceEvent`, so the copy holds the event. */
export function checkpointTrace(event: CheckpointEvent): void {
	if (!event.instanceId || !ENDS.has(event.type)) return;
	const id = event.instanceId;
	const failed = event.type === 'turn' && (event.isError || Boolean(event.response?.error) || event.response?.finishReason === 'aborted' || event.response?.finishReason === 'error');
	const wait = failed ? 0 : Math.max(0, (state.saved.get(id) ?? 0) + CHECKPOINT_MS - Date.now());
	if (wait === 0) {
		save(id);
		return;
	}
	if (state.timers.has(id)) return;
	const timer = setTimeout(() => save(id), wait);
	timer.unref?.();
	state.timers.set(id, timer);
}

function save(id: string): Promise<void> {
	clearTimeout(state.timers.get(id));
	state.timers.delete(id);
	const trace = snapshotTrace(id);
	if (!trace) {
		state.saved.delete(id);
		return Promise.resolve();
	}
	state.saved.set(id, Date.now());
	return saveLiveTrace(trace).catch((error: unknown) => logProblem('warn', 'Trace copy not kept', error, id));
}

/** Every running reply's trace, now. */
export async function checkpointOpenTraces(): Promise<void> {
	await Promise.all(openTraceIds().map(save));
}

const hookedKey = Symbol.for('anton.trace-checkpoint-hooked');
const hooked = globalThis as typeof globalThis & { [hookedKey]?: boolean };
if (!hooked[hookedKey]) {
	hooked[hookedKey] = true;
	for (const signal of ['SIGTERM', 'SIGINT'] as const) {
		process.once(signal, () => {
			// A listener takes over the signal's default exit: with no other listener to stop the process, it is sent again.
			const alone = process.listenerCount(signal) === 0;
			void checkpointOpenTraces().finally(() => alone && process.kill(process.pid, signal));
		});
	}
}
