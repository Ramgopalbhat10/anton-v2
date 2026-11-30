import type { QueryClient } from '@tanstack/react-query';
import { useSyncExternalStore } from 'react';
import type { Reasoning } from '@/lib/api/plans';
import type { RunOn, Session } from '@/lib/api/sessions';

export type StartingAttachments = {
	pictures?: { src: string; name: string }[];
	files?: { name: string; size: number }[];
};

export type MadeSession = Session | { session: Session; opening?: string };

/** A task being made: listed and opened at once by an id the page chose; its page shows a skeleton until the server has made it, or says why it could not. */
export type Starting = {
	session: Session;
	/** What you asked, shown as your first message while it is made. */
	prompt: string;
	attachments?: StartingAttachments;
	error: string | null;
	retry: () => void;
	discard: () => void;
};

const starting = new Map<string, Starting>();
/** What you asked of each task or thread made in this page, which its page shows until its conversation lists it. */
const opened = new Map<string, string>();
const listeners = new Set<() => void>();

function changed() {
	for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
	listeners.add(listener);
	return () => void listeners.delete(listener);
}

/** The task or thread being made under this id; undefined once it is made, or for any other. */
export function useStarting(id: string): Starting | undefined {
	return useSyncExternalStore(subscribe, () => starting.get(id));
}

/** Whether this task or thread is being made, read once rather than followed. */
export function isStarting(id: string): boolean {
	return starting.has(id);
}

export function openingPrompt(id: string): string | undefined {
	return opened.get(id);
}

export function rememberOpeningPrompt(id: string, prompt: string): void {
	if (prompt) opened.set(id, prompt);
}

export function forgetOpeningPrompt(id: string): void {
	opened.delete(id);
}

/** Keeps a newly started thread's opening prompt and initial session data available until its first message settles in the conversation. */
export function rememberOpeningThread(queryClient: QueryClient, thread: Session): void {
	const opening = thread.handingBrief ?? thread.brief;
	if (opening) opened.set(thread.id, opening);
	if (!queryClient.getQueryData(['session', thread.id])) {
		// Stale timestamp ensures mount still fetches fresh server state if handover already settled.
		queryClient.setQueryData(['session', thread.id], thread, { updatedAt: 1 });
	}
}

/** A server's list of tasks with those still being made, which it does not list yet, first. */
export function withStarting(sessions: Session[]): Session[] {
	const listed = new Set(sessions.map((session) => session.id));
	const made = [...starting.values()].filter((entry) => !listed.has(entry.session.id) && !entry.error).map((entry) => entry.session);
	return made.length ? [...made.reverse(), ...sessions] : sessions;
}

/** An id for a new task: random, and made where `crypto.randomUUID` is missing too (a page served over plain http). */
export function newTaskId(): string {
	if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
	const bytes = crypto.getRandomValues(new Uint8Array(16));
	bytes[6] = (bytes[6] & 0x0f) | 0x40;
	bytes[8] = (bytes[8] & 0x3f) | 0x80;
	const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** A task's name from what you asked, as the server names it until a fast model gives it a short title. */
export function titleFrom(prompt: string): string {
	const line = prompt.trim().split('\n')[0] ?? '';
	return line.length > 60 ? `${line.slice(0, 57).trimEnd()}…` : line;
}

export function draftSession(draft: {
	id: string;
	title: string;
	prompt: string;
	projectId?: string | null;
	repo?: string;
	branch?: string;
	model: string;
	reasoning?: Reasoning | null;
	planMode?: boolean;
	spaceId?: string | null;
	runOn?: RunOn;
}): Session {
	const now = new Date().toISOString();
	return {
		id: draft.id,
		projectId: draft.projectId ?? null,
		repo: draft.repo ?? '',
		title: draft.title,
		model: draft.model,
		reasoning: draft.reasoning ?? null,
		route: null,
		branch: '',
		baseBranch: draft.branch ?? '',
		baseSha: '',
		status: 'stopped',
		working: true,
		workspace: false,
		planMode: Boolean(draft.projectId) && Boolean(draft.planMode),
		runOn: draft.runOn ?? 'sandbox',
		prUrl: null,
		errorMessage: null,
		checkpointAt: null,
		createdAt: now,
		pinnedAt: null,
		pullRequest: null,
		usage: { inputTokens: 0, outputTokens: 0, cost: 0 },
		lastInput: draft.prompt,
		lastInputAt: now,
		asking: null,
		plan: null,
		spaceId: draft.spaceId ?? null,
		threadState: 'working',
		resolvedAt: null,
		stoppedAt: null,
		brief: null,
		handingBrief: null,
		lastReply: null,
		review: null,
		automationId: null,
	};
}

type List = { sessions: Session[] };

/** Starts making a task by `session.id` and lists it at once; `make` asks the server for it, and trying again runs it with the same id. */
export function startInBackground(queryClient: QueryClient, session: Session, prompt: string, make: () => Promise<MadeSession>, attachments?: StartingAttachments): void {
	const { id } = session;
	const preview = attachments && (attachments.pictures?.length || attachments.files?.length) ? attachments : undefined;
	const discard = () => {
		starting.delete(id);
		queryClient.setQueryData<List>(['sessions'], (data) => (data ? { ...data, sessions: data.sessions.filter((item) => item.id !== id) } : data));
		changed();
	};
	const attempt = () => {
		starting.set(id, { session, prompt, attachments: preview, error: null, retry: attempt, discard });
		changed();
		// The lists take it a frame later: the page you are going to draws first, and the sidebar's row slides in after.
		let listed = false;
		const list = () => {
			if (listed) return;
			listed = true;
			queryClient.setQueryData<List>(['sessions'], (data) => (data ? { ...data, sessions: withStarting(data.sessions.filter((item) => item.id !== id)) } : data));
		};
		afterPaint(list);
		make().then(
			(result) => {
				list();
				const made = 'session' in result ? result.session : result;
				const assembled = 'session' in result ? result.opening : undefined;
				// It reads as working while its first message is on its way, unless it waits for a slot.
				const shown: Session = made.threadState === 'queued' ? made : { ...made, working: true, threadState: 'working' };
				queryClient.setQueryData(['session', id], shown);
				queryClient.setQueryData<List>(['sessions'], (data) => (data ? { ...data, sessions: data.sessions.map((item) => (item.id === id ? shown : item)) } : data));
				const serverOpening =
					(made.handingBrief && !made.cut?.includes('handingBrief') ? made.handingBrief : undefined) ??
					(made.brief && !made.cut?.includes('brief') ? made.brief : undefined);
				const opening = serverOpening ?? assembled ?? made.handingBrief ?? made.brief ?? prompt;
				if (opening) opened.set(id, opening);
				starting.delete(id);
				changed();
			},
			(error: unknown) => {
				listed = true;
				starting.set(id, { session, prompt, attachments: preview, error: error instanceof Error ? error.message : String(error), retry: attempt, discard });
				changed();
				queryClient.setQueryData<List>(['sessions'], (data) => (data ? { ...data, sessions: data.sessions.filter((item) => item.id !== id) } : data));
			},
		);
	};
	attempt();
}

/** Runs once the next frame is on screen, so work that can wait does not hold up the one you asked for. */
function afterPaint(run: () => void): void {
	if (typeof requestAnimationFrame !== 'function' || document.visibilityState !== 'visible') return void setTimeout(run, 0);
	requestAnimationFrame(() => setTimeout(run, 0));
}

/** Whatever a failed attempt left on the server under this id: made after all, when only its answer was lost. */
export async function madeAlready(id: string, error: unknown, read: (id: string) => Promise<Session>): Promise<Session> {
	const existing = await read(id).catch(() => null);
	if (existing) return existing;
	throw error;
}
