import { useSyncExternalStore } from 'react';

/** When you were last in front of Anton, in any tab: a gap this long opens Home's recap of what happened since. */
export const AWAY_MS = 6 * 3_600_000;
const KEY = 'anton.seenAt';
const TICK_MS = 60_000;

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
 * Keeps the mark current while the page is in front of you. A tab left visible
 * through a laptop's sleep wakes to a late tick, which still sees the gap.
 */
export function trackPresence(): void {
	if (tracking || typeof document === 'undefined') return;
	tracking = true;
	const here = () => document.visibilityState === 'visible';
	if (here()) markSeen();
	document.addEventListener('visibilitychange', () => (here() ? markSeen() : writeSeen(Date.now())));
	// A tab closed while hidden was last seen when it was hidden; marking it now would erase the gap.
	window.addEventListener('pagehide', () => {
		if (here()) writeSeen(Date.now());
	});
	setInterval(() => {
		if (here()) markSeen();
	}, TICK_MS);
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
