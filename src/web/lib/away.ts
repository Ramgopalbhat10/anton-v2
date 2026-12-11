import { useSyncExternalStore } from 'react';

/** When you were last in front of Anton, in any tab: a gap this long opens Home's recap of what happened since. */
export const AWAY_MS = 6 * 3_600_000;
const KEY = 'anton.seenAt';
/** Input marks you as here at most this often per tab; the first input after a gap always marks, so it still opens the recap. */
const MARK_EVERY_MS = 60_000;

/** The stretch you were away: from the last mark before the gap to the mark that ended it. */
export type Away = { since: string; until: string };

let away: Away | null = null;
const listeners = new Set<() => void>();
const emit = () => {
	for (const listener of listeners) listener();
};

function readSeen(): number | null {
	try {
		const at = Number(localStorage.getItem(KEY));
		return Number.isFinite(at) && at > 0 ? at : null;
	} catch {
		return null;
	}
}

function writeSeen(at: number): void {
	try {
		localStorage.setItem(KEY, String(at));
	} catch {
		// Storage is a convenience: without it there is no recap.
	}
}

/** Marks you as here now. A gap of `AWAY_MS` since the last mark opens a recap of that gap; a recap still showing stretches back to its own start. */
export function markSeen(now = Date.now()): void {
	const last = readSeen();
	if (last !== null && now - last >= AWAY_MS) {
		const from = new Date(last).toISOString();
		away = { since: away && away.since < from ? away.since : from, until: new Date(now).toISOString() };
		emit();
	}
	writeSeen(now);
}

/** The recap's stretch as it stands, outside React. */
export const awayStretch = (): Away | null => away;

export function dismissAway(): void {
	if (away === null) return;
	away = null;
	emit();
}

let tracking = false;

/**
 * Keeps the mark current while you use the page. Being visible is not being
 * here: a window left open on a desktop overnight, or behind others, stays
 * visible, so only input, focus and coming back to the tab mark you as here.
 */
export function trackPresence(): void {
	if (tracking || typeof document === 'undefined') return;
	tracking = true;
	const here = () => document.visibilityState === 'visible';
	let marked = 0;
	const mark = () => {
		marked = Date.now();
		markSeen(marked);
	};
	const used = () => {
		if (here() && Date.now() - marked >= MARK_EVERY_MS) mark();
	};
	if (here()) mark();
	// Hiding or closing a tab marks nothing: input already marked when you were last here, and a window
	// minimised or closed by the system hours after you left would otherwise erase the gap.
	document.addEventListener('visibilitychange', () => {
		if (here()) mark();
	});
	for (const type of ['pointerdown', 'pointermove', 'keydown', 'wheel', 'focus'] as const) window.addEventListener(type, used, { passive: true, capture: true });
}

function subscribe(listener: () => void) {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

/** The stretch a recap covers, or null when you have not been away. */
export function useAway(): Away | null {
	return useSyncExternalStore(
		subscribe,
		() => away,
		() => null,
	);
}

/** "Since 09:12", "Since yesterday, 18:40", "Since Mon 18:40", then "Since Oct 13". */
export function sinceLabel(iso: string, now = new Date()): string {
	const at = new Date(iso);
	const time = at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
	const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
	const day = 86_400_000;
	if (at.getTime() >= midnight) return `Since ${time}`;
	if (at.getTime() >= midnight - day) return `Since yesterday, ${time}`;
	if (at.getTime() >= midnight - 6 * day) return `Since ${at.toLocaleDateString('en-US', { weekday: 'short' })} ${time}`;
	return `Since ${at.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`;
}
