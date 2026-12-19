import type { SkillEvent, UsageTick } from '../../db/skill-events.ts';

/*
 * Window spend, Uber's cost delta: what the task spent on model calls while a skill was active, from its activation to
 * the compaction that dropped it (a subagent's skills end with the reply). A call made while several skills were active
 * is split equally between them; calls outside every window are the task's own and go to skill ''.
 */

export type SkillSpend = { spend: number; ms: number; windows: number };

type Window = { skill: string; start: string; end: string | null };

function windowsOf(events: SkillEvent[]): Window[] {
	const open = new Map<string, Map<string, string>>();
	const done: Window[] = [];
	for (const event of events) {
		if (event.kind === 'activated' && event.skill) {
			const lane = open.get(event.lane) ?? new Map<string, string>();
			if (!lane.has(event.skill)) lane.set(event.skill, event.at);
			open.set(event.lane, lane);
		}
		if (event.kind === 'window_closed') {
			for (const [skill, start] of open.get(event.lane) ?? []) done.push({ skill, start, end: event.at });
			open.delete(event.lane);
		}
	}
	for (const lane of open.values()) for (const [skill, start] of lane) done.push({ skill, start, end: null });
	return done;
}

const add = (map: Map<string, SkillSpend>, skill: string, change: Partial<SkillSpend>) => {
	const entry = map.get(skill) ?? { spend: 0, ms: 0, windows: 0 };
	entry.spend += change.spend ?? 0;
	entry.ms += change.ms ?? 0;
	entry.windows += change.windows ?? 0;
	map.set(skill, entry);
};

/** One task's events, in order, and its model calls. A window still open ends at the task's last call. */
export function taskWindowSpend(events: SkillEvent[], usage: UsageTick[]): Map<string, SkillSpend> {
	const windows = windowsOf(events);
	const out = new Map<string, SkillSpend>();
	const last = [usage.at(-1)?.at, events.at(-1)?.at].filter(Boolean).sort().at(-1) ?? '';
	for (const window of windows) {
		const end = window.end ?? last;
		add(out, window.skill, { windows: 1, ms: Math.max(0, Date.parse(end) - Date.parse(window.start)) || 0 });
	}
	for (const tick of usage) {
		const active = new Set(windows.filter((window) => window.start <= tick.at && (window.end === null || tick.at < window.end)).map((window) => window.skill));
		if (!active.size) add(out, '', { spend: tick.cost });
		for (const skill of active) add(out, skill, { spend: tick.cost / active.size });
	}
	return out;
}

/** Summed across tasks. */
export function windowSpend(events: SkillEvent[], usage: UsageTick[]): Map<string, SkillSpend> {
	const eventsOf = new Map<string, SkillEvent[]>();
	for (const event of events) eventsOf.set(event.sessionId, [...(eventsOf.get(event.sessionId) ?? []), event]);
	const usageOf = new Map<string, UsageTick[]>();
	for (const tick of usage) usageOf.set(tick.sessionId, [...(usageOf.get(tick.sessionId) ?? []), tick]);
	const out = new Map<string, SkillSpend>();
	for (const [session, list] of eventsOf) {
		if (!list.some((event) => event.kind === 'activated')) continue;
		for (const [skill, entry] of taskWindowSpend(list, usageOf.get(session) ?? [])) if (skill) add(out, skill, entry);
	}
	return out;
}
