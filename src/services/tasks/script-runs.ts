import { announce } from '../../core/changes.ts';
import { getSetting, setSetting } from '../../db/settings.ts';
import { logProblem } from '../../core/log.ts';
import { isWorking } from './activity.ts';

/** The runtime shows only a run_script program and its result, so Anton keeps each call it made, keyed by the run_script call's id. */

export type ScriptCall = { tool: string; input: string; inputDetail?: string; output?: string; state: 'running' | 'done' | 'failed'; durationMs: number | null };

const MAX_SCRIPTS = 40;
const MAX_CALLS = 100;
const MAX_INPUT = 160;
const DETAIL_BUDGET = 12_000;
const MAX_CACHED_TASKS = 24;

const key = (id: string) => `scripts.${id}`;
const scripts = new Map<string, Record<string, ScriptCall[]>>();
const loading = new Map<string, Promise<Record<string, ScriptCall[]>>>();

function pruneScripts(keepId?: string): void {
	if (scripts.size <= MAX_CACHED_TASKS) return;
	for (const entryId of scripts.keys()) {
		if (scripts.size <= MAX_CACHED_TASKS) break;
		if (entryId === keepId || saving.has(entryId) || announcing.has(entryId) || isWorking(entryId)) continue;
		scripts.delete(entryId);
	}
}

function touchScripts(id: string, kept: Record<string, ScriptCall[]>): void {
	scripts.delete(id);
	scripts.set(id, kept);
	pruneScripts(id);
}

function scriptsOf(id: string): Promise<Record<string, ScriptCall[]>> {
	const known = scripts.get(id);
	if (known) {
		touchScripts(id, known);
		return Promise.resolve(known);
	}
	let pending = loading.get(id);
	if (!pending) {
		pending = getSetting<Record<string, ScriptCall[]>>(key(id), {})
			.catch(() => ({}))
			.then((stored) => {
				const kept = scripts.get(id) ?? stored ?? {};
				touchScripts(id, kept);
				loading.delete(id);
				return kept;
			});
		loading.set(id, pending);
	}
	return pending;
}

export function shortInput(input: unknown): string {
	let text: string;
	try {
		text = typeof input === 'string' ? input : (JSON.stringify(input) ?? '');
	} catch {
		text = '';
	}
	text = text.replace(/\s+/g, ' ').trim();
	return text.length > MAX_INPUT ? `${text.slice(0, MAX_INPUT - 1)}…` : text;
}

// Open pages hear of changes, and they are saved, at most this often per task while a program runs.
const SETTLE_MS = 300;
const SAVE_MS = 2000;
const announcing = new Map<string, ReturnType<typeof setTimeout>>();
const saving = new Map<string, ReturnType<typeof setTimeout>>();

function changed(id: string) {
	if (!announcing.has(id)) {
		announcing.set(
			id,
			setTimeout(() => {
				announcing.delete(id);
				announce({ kind: 'task', id, what: 'scripts' });
			}, SETTLE_MS),
		);
	}
	clearTimeout(saving.get(id));
	saving.set(
		id,
		setTimeout(() => {
			saving.delete(id);
			const kept = scripts.get(id);
			if (kept) {
				void setSetting(key(id), kept)
					.catch((error: unknown) => logProblem('warn', 'Could not save script calls', error, id))
					.finally(() => pruneScripts());
			} else {
				pruneScripts();
			}
		}, SAVE_MS),
	);
}

export async function noteScriptCalls(id: string, toolCallId: string, calls: ScriptCall[]): Promise<void> {
	const kept = await scriptsOf(id);
	if (!(toolCallId in kept)) {
		const ids = Object.keys(kept);
		for (const stale of ids.slice(0, Math.max(0, ids.length - MAX_SCRIPTS + 1))) delete kept[stale];
	}
	let room = DETAIL_BUDGET;
	kept[toolCallId] = calls.slice(0, MAX_CALLS).map(({ inputDetail, output, ...call }) => {
		const size = (inputDetail?.length ?? 0) + (output?.length ?? 0);
		const details = size <= room ? { inputDetail, output } : {};
		if (size <= room) room -= size;
		return { ...call, input: shortInput(call.input), ...details };
	});
	touchScripts(id, kept);
	changed(id);
}

export function scriptCalls(id: string): Promise<Record<string, ScriptCall[]>> {
	return scriptsOf(id);
}

export async function forgetScriptCalls(id: string): Promise<void> {
	scripts.delete(id);
	clearTimeout(saving.get(id));
	saving.delete(id);
	clearTimeout(announcing.get(id));
	announcing.delete(id);
	await setSetting(key(id), null);
}

export function scriptCacheSizeForTests(): number {
	return scripts.size;
}

export function resetScriptRunsForTests(): void {
	for (const timer of saving.values()) clearTimeout(timer);
	for (const timer of announcing.values()) clearTimeout(timer);
	scripts.clear();
	loading.clear();
	saving.clear();
	announcing.clear();
}
