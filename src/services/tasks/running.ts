import { announce } from '../../core/changes.ts';
import { runningOnAll } from './runners.ts';

/**
 * The sandbox provider is the source of truth for what is running; cached for a few seconds. Past that, a page's read is
 * answered from the last set while the provider is asked again in the background (with Modal, a round trip or more), and
 * pages are told if the set moved. Anton's own starts and stops clear it, so the read after one waits for a fresh set.
 */
type Known = { at: number; askedAt: number; keys: Set<string> };
let known: Known | undefined;
let asking: Promise<Set<string>> | undefined;
/** Moves on each start and stop: a listing asked for before one says nothing about after it. */
let generation = 0;

const FRESH_MS = 5_000;
/** A set older than this is not served while a new one is asked for: the read waits. */
const STALE_MAX_MS = 10 * 60_000;

const same = (a: Set<string>, b: Set<string>) => a.size === b.size && [...a].every((key) => b.has(key));

/** One listing at a time. One that a runner failed to answer is not kept over a set that was whole. */
function ask(): Promise<Set<string>> {
	if (asking) return asking;
	const asked = generation;
	const at = Date.now();
	const mine = runningOnAll()
		.then(({ keys, complete }) => {
			if (asked !== generation) return keys;
			const before = known;
			if (before && !complete) {
				before.askedAt = at;
				return keys;
			}
			// With nothing to fall back on, a partial set serves a few seconds and is then waited for again.
			known = { at: complete ? at : at - STALE_MAX_MS + FRESH_MS, askedAt: at, keys };
			if (before && !same(before.keys, keys)) announce({ kind: 'sessions' });
			return keys;
		})
		.finally(() => {
			if (asking === mine) asking = undefined;
		});
	asking = mine;
	return mine;
}

/** What is running, for a page: at most a few seconds old, or the last known set while a newer one is on its way. */
export async function runningKeys(): Promise<Set<string>> {
	const now = Date.now();
	if (!known || now - known.at > STALE_MAX_MS) return ask();
	if (now - known.askedAt > FRESH_MS) void ask().catch(() => undefined);
	return known.keys;
}

/** What is running, asked of the provider now: for what acts on the answer, such as stopping idle sandboxes. */
export const runningNow = (): Promise<Set<string>> => ask();

/** After a machine started or stopped, so the next read asks. The caller tells pages. */
export function forgetRunning(): void {
	generation++;
	known = undefined;
	asking = undefined;
}

export function invalidateRunning(): void {
	forgetRunning();
	announce({ kind: 'sessions' });
}
