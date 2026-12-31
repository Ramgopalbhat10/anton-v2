import { useAgentStart, usePersistentState } from '@flue/runtime';
import type { ListingPin } from './workspace-discovery.ts';

/**
 * One system prompt from a conversation's first model call to its last, on every provider and runtime: a changed prompt
 * is a full cache miss everywhere, and a new session for a plan runtime (Claude Code, ACP). What changes goes in the
 * conversation instead.
 */

/**
 * Today's date, kept out of the system prompt. Flue put a `Date:` line in every agent's prompt (patched out in
 * scripts/patch-flue.ts), so the first message after midnight changed the prompt and every provider read the whole
 * conversation again uncached: 10 of December's 50 prompt changes in prod, and a fresh session for a plan runtime.
 * A root agent is told the date in its conversation instead, as a signal after the message, whenever it changes.
 */
export const TODAY_SIGNAL = 'date';
/** Sent again after this many messages even unchanged, so a compaction's summary never leaves the agent without it. */
const TODAY_EVERY = 10;

/** As Flue wrote it, in the server's time zone. */
export const dateText = (now: Date = new Date()): string => now.toLocaleDateString('en-US', { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric' });

export type ShownDate = { date: string; since: number };

/** The next state, and the signal's body when one is due. */
export function nextDate(shown: ShownDate | null, now: Date = new Date()): { shown: ShownDate; body: string | null } {
	const date = dateText(now);
	if (shown?.date === date && shown.since < TODAY_EVERY) return { shown: { date, since: shown.since + 1 }, body: null };
	return { shown: { date, since: 1 }, body: `Today is ${date}.` };
}

/** For a root agent: a subagent's conversation lasts one brief, so it takes `dateLine` in its instructions. */
export function useToday(now: () => Date = () => new Date()): void {
	const [, setShown] = usePersistentState<ShownDate | null>('today', null);
	useAgentStart(({ append }) => {
		setShown((shown) => {
			const next = nextDate(shown, now());
			if (next.body) append({ kind: 'signal', type: TODAY_SIGNAL, body: next.body });
			return next.shown;
		});
	});
}

/** A subagent's: it runs for one brief, so the date in its instructions does not change under it. */
export const dateLine = (now: Date = new Date()): string => ` Date: ${dateText(now)}.`;

/** The working folder's listing, kept for the agent instance from its first reply (`ListingPin`). */
export function useListingPin(): ListingPin {
	const [listing, setListing] = usePersistentState<string[] | null>('workspace-listing', null);
	let kept = listing;
	return {
		pinned: () => kept,
		keep: (entries) => {
			kept = entries;
			setListing(entries);
		},
	};
}
