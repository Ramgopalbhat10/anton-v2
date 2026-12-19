import { RESERVED_NAMES } from '../../core/ui-spec';

export type SavedShowState = {
	values: Record<string, unknown>;
	tabs: Record<string, number>;
	details: Record<string, boolean>;
};

const PREFIX = 'anton.show-state:';
const INDEX_KEY = 'anton.show-state.index';
const MAX_ENTRIES = 80;
const MAX_BYTES = 16_384;

const memory = new Map<string, SavedShowState>();

export function emptyShowState(): SavedShowState {
	return { values: {}, tabs: {}, details: {} };
}

function keyOf(sessionId: string, cardId: string): string {
	return `${PREFIX}${sessionId}:${cardId}`;
}

function cleanRecord<T>(raw: unknown, keep: (value: unknown) => value is T): Record<string, T> {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
	const out: Record<string, T> = {};
	for (const [key, value] of Object.entries(raw)) {
		if (RESERVED_NAMES.has(key)) continue;
		if (keep(value)) out[key] = value;
	}
	return out;
}

function isAllowedValue(value: unknown): value is unknown {
	if (value === null || value === undefined) return true;
	if (typeof value === 'string' || typeof value === 'boolean') return true;
	if (typeof value === 'number') return Number.isFinite(value);
	if (Array.isArray(value)) return value.every((item) => typeof item === 'string');
	return false;
}

function sanitizeState(raw: unknown): SavedShowState {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return emptyShowState();
	const record = raw as Record<string, unknown>;
	return {
		values: cleanRecord(record.values, isAllowedValue),
		tabs: cleanRecord(record.tabs, (value): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0),
		details: cleanRecord(record.details, (value): value is boolean => typeof value === 'boolean'),
	};
}

function readIndex(): string[] {
	try {
		const raw = localStorage.getItem(INDEX_KEY);
		const parsed = raw ? JSON.parse(raw) : [];
		return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
	} catch {
		return [];
	}
}

function touchIndex(key: string): void {
	try {
		const next = [...readIndex().filter((entry) => entry !== key), key];
		while (next.length > MAX_ENTRIES) {
			const evicted = next.shift();
			if (evicted) {
				localStorage.removeItem(evicted);
				memory.delete(evicted);
			}
		}
		localStorage.setItem(INDEX_KEY, JSON.stringify(next));
	} catch {
		// Storage is a convenience; state still lives in memory.
	}
}

export function loadShowState(sessionId: string, cardId?: string): SavedShowState {
	if (!cardId) return emptyShowState();
	const key = keyOf(sessionId, cardId);
	const cached = memory.get(key);
	if (cached) return { values: { ...cached.values }, tabs: { ...cached.tabs }, details: { ...cached.details } };
	try {
		const raw = localStorage.getItem(key);
		if (!raw) return emptyShowState();
		const parsed = sanitizeState(JSON.parse(raw));
		memory.set(key, parsed);
		return { values: { ...parsed.values }, tabs: { ...parsed.tabs }, details: { ...parsed.details } };
	} catch {
		return emptyShowState();
	}
}

function removeStored(key: string): void {
	try {
		localStorage.removeItem(key);
		const next = readIndex().filter((entry) => entry !== key);
		if (next.length) localStorage.setItem(INDEX_KEY, JSON.stringify(next));
		else localStorage.removeItem(INDEX_KEY);
	} catch {
		// Ignore unavailable storage.
	}
}

export function saveShowState(sessionId: string, cardId: string | undefined, state: SavedShowState): void {
	if (!cardId) return;
	const key = keyOf(sessionId, cardId);
	const clean = sanitizeState(state);
	memory.set(key, clean);
	try {
		const encoded = JSON.stringify(clean);
		if (encoded.length > MAX_BYTES) {
			removeStored(key);
			return;
		}
		localStorage.setItem(key, encoded);
		touchIndex(key);
	} catch {
		// Remove any superseded snapshot so reloads never silently restore stale input.
		removeStored(key);
	}
}

export function clearShowStateMemoryForTest(): void {
	memory.clear();
}

export function clearShowStateForTest(): void {
	memory.clear();
	try {
		for (const key of readIndex()) localStorage.removeItem(key);
		localStorage.removeItem(INDEX_KEY);
	} catch {
		// Ignore unavailable storage.
	}
}
