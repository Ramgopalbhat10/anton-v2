import type { QueryClient } from '@tanstack/react-query';

const MAX_KNOWN_THREADS = 1024;
const EMPTY: ReadonlySet<string> = new Set();
const known = new WeakMap<QueryClient, ReadonlySet<string>>();

/** What this tab has already accounted for, even if the coordinator dock was unmounted. */
export const knownThreadIds = (client: QueryClient): ReadonlySet<string> => known.get(client) ?? EMPTY;

export function rememberKnownThreads(client: QueryClient, ids: string[]): void {
	const recent = new Set(knownThreadIds(client));
	for (const id of ids) {
		recent.delete(id);
		recent.add(id);
	}
	known.set(client, recent.size <= MAX_KNOWN_THREADS ? recent : new Set([...recent].slice(-MAX_KNOWN_THREADS)));
}
