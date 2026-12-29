import { unrouted } from '../../core/model-route.ts';
import * as v from 'valibot';
import type { VisionMessage } from '../../core/ports.ts';
import { SCREEN } from '../../core/desktop.ts';
import { getProviders } from '../../providers/index.ts';
import { helperModelFor } from '../tasks/agent-runner.ts';
import { loadedModels } from './models.ts';
import { backgroundModel, backgroundReasoning, textEffort } from './general.ts';
import { modelFor, onSessionDeleted } from '../tasks/sessions.ts';
import { recordUsage } from './usage.ts';

// Asked about screenshots with no tools; multi-turn sessions fold older images to text so KV prefix caches stay warm.

const MAX_VISION_SESSIONS = 24;
const MAX_SESSION_TURNS = 4;

type VisionTurn = { userText: string; assistantText: string; image?: Uint8Array; mimeType?: string };
const visionSessions = new Map<string, VisionTurn[]>();

export function forgetVisionSession(id: string): void {
	visionSessions.delete(id);
}

onSessionDeleted(forgetVisionSession);

function touchSession(id: string): VisionTurn[] {
	let turns = visionSessions.get(id);
	if (turns) {
		visionSessions.delete(id);
	} else {
		turns = [];
	}
	visionSessions.set(id, turns);
	while (visionSessions.size > MAX_VISION_SESSIONS) {
		const oldest = visionSessions.keys().next().value;
		if (oldest === undefined) break;
		visionSessions.delete(oldest);
	}
	return turns;
}

/** Keeps at most the latest image in history so prompt caches stay warm without exploding image tokens. */
export function buildSessionMessages(turns: readonly VisionTurn[], prompt: string, image: Uint8Array, mimeType: string): VisionMessage[] {
	const messages: VisionMessage[] = [];
	for (const turn of turns) {
		messages.push({ role: 'user', text: turn.userText });
		messages.push({ role: 'assistant', text: turn.assistantText });
	}
	messages.push({ role: 'user', text: prompt, image, mimeType });
	return messages;
}

/** The computer subagent's own model when the vision port runs it and it reads images, else the task's, else the background vision model, else ANTON_VISION_MODEL. */
export function visionModelFor(id: string): string {
	const vision = getProviders().vision;
	const models = loadedModels();
	const sees = (model: string | undefined): model is string => Boolean(model && vision?.runs(model) && models.find((info) => info.id === unrouted(model))?.vision);
	const own = helperModelFor(id, 'computer')?.model;
	if (sees(own)) return own;
	const task = modelFor(id).model;
	return sees(task) ? task : backgroundModel('vision')!;
}

const ON_SCREEN = `This is a screenshot of a computer's screen, ${SCREEN.width}×${SCREEN.height} pixels. Answer from the image alone.`;

async function look(id: string, prompt: string, image: Uint8Array, signal?: AbortSignal, mimeType = 'image/png', useSession = false): Promise<{ text: string; cost: number }> {
	const vision = getProviders().vision;
	if (!vision) throw new Error('Seeing the screen needs an OpenRouter key. Add one under Settings › Subscriptions.');
	const model = visionModelFor(id);
	// The effort chosen in Settings › General goes with the model chosen there, not the agent's own.
	const effort = model === backgroundModel('vision') ? textEffort(backgroundReasoning('vision')) : undefined;
	let answer: { text: string; inputTokens: number; outputTokens: number; cost: number };
	if (useSession && vision.lookSession) {
		const turns = touchSession(id);
		const messages = buildSessionMessages(turns, prompt, image, mimeType);
		answer = await vision.lookSession({ model, messages, ...(effort ? { reasoning: effort } : {}) }, signal);
		// Older images are dropped after completion; only the compact text summary remains in history.
		turns.push({ userText: prompt.slice(0, 600), assistantText: answer.text.slice(0, 800) });
		if (turns.length > MAX_SESSION_TURNS) turns.splice(0, turns.length - MAX_SESSION_TURNS);
	} else {
		answer = await vision.look({ model, prompt, image, mimeType, ...(effort ? { reasoning: effort } : {}) }, signal);
	}
	await recordUsage(id, { inputTokens: answer.inputTokens, outputTokens: answer.outputTokens, cost: answer.cost }, model);
	return { text: answer.text, cost: answer.cost };
}

const Located = v.object({ found: v.boolean(), x: v.optional(v.nullable(v.number())), y: v.optional(v.nullable(v.number())), note: v.optional(v.string(), '') });

export function jsonIn(text: string): unknown {
	const start = text.indexOf('{');
	const end = text.lastIndexOf('}');
	if (start < 0 || end < start) return null;
	try {
		return JSON.parse(text.slice(start, end + 1));
	} catch {
		return null;
	}
}

export async function locateTarget(
	id: string,
	what: string,
	image: Uint8Array,
	mimeType: 'image/png' | 'image/jpeg' = 'image/png',
	signal?: AbortSignal,
): Promise<{ at: { x: number; y: number } | null; note: string; cost: number }> {
	const { text, cost } = await look(
		id,
		`${ON_SCREEN} Find ${what}. Reply with JSON only: {"found": true, "x": <pixels from the left>, "y": <pixels from the top>, "note": "<what is there>"} for the centre of it, ` +
			'or {"found": false, "note": "<what the screen shows instead>"}.',
		image,
		signal,
		mimeType,
		true,
	);
	const parsed = v.safeParse(Located, jsonIn(text));
	if (!parsed.success) return { at: null, note: `The screen could not be read for ${what}.`, cost };
	const { found, x, y, note } = parsed.output;
	const inside = found && typeof x === 'number' && typeof y === 'number' && x >= 0 && y >= 0 && x < SCREEN.width && y < SCREEN.height;
	return { at: inside ? { x, y } : null, note, cost };
}

export async function locate(id: string, what: string, png: Uint8Array, signal?: AbortSignal): Promise<{ at: { x: number; y: number } | null; note: string; cost: number }> {
	return locateTarget(id, what, png, 'image/png', signal);
}

export async function describeScreen(
	id: string,
	image: Uint8Array,
	mimeType: 'image/png' | 'image/jpeg',
	focus: string | null,
	signal?: AbortSignal,
): Promise<{ screen: string; cost: number }> {
	const { text, cost } = await look(
		id,
		`${ON_SCREEN} In under 120 words, say what it shows: the focused window, any dialog, error or text that matters, and the controls that matter, each with the centre of it as (x, y) in pixels.` +
			(focus ? ` Focus on what bears on this: ${focus}` : ''),
		image,
		signal,
		mimeType,
		true,
	);
	return { screen: text, cost };
}

export async function describe(id: string, png: Uint8Array, focus: string | null, signal?: AbortSignal): Promise<{ screen: string; cost: number }> {
	return describeScreen(id, png, 'image/png', focus, signal);
}

/** For a task whose own model cannot see: a picture attached to a project thread's brief reaches it as this. */
export async function describeImage(id: string, image: Uint8Array, mimeType: string, signal?: AbortSignal): Promise<string> {
	const { text } = await look(
		id,
		'Describe this image for someone who will work from it without seeing it, in under 250 words: what it is, its layout from top to bottom, every piece of text in it word for word, the colours, and any detail that matters.',
		image,
		signal,
		mimeType,
		false,
	);
	return text.trim();
}
