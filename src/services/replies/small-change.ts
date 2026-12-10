import type { Answer } from '../../core/ports.ts';
import { decide, yesOf } from '../models/decisions.ts';

/*
 * Prod, Nov 2026: a one-class padding change took 72 agent steps and 5.35M tokens, about 1.3M of them on the reply-end
 * self-check and the pre-push reviewer, and neither found anything. A small diff the decision model is sure of skips the
 * round that would not change it; anything larger, or anything it is unsure of, is checked as before.
 * Dec 2026: the pull request's review then read the same two lines again (#428). One decision per push now sizes both: the
 * pre-push check is a small model's quick pass, and the pull request's reviewer, the strong one, reads only what is risky.
 */

/** Added and removed lines, about what one screen of diff shows. */
export const SMALL_CHANGE_LINES = 20;
/** Its probability of the answer that would have kept the check. */
const UNSURE = 0.1;
/** Well inside the decision model's 32k-token window. */
const MAX_REQUEST_CHARS = 8_000;

/** Lines added or removed inside the hunks, so file headers do not count. */
export function changedLines(patch: string): number {
	let count = 0;
	let inHunk = false;
	for (const line of patch.split('\n')) {
		if (line.startsWith('diff --git ')) inHunk = false;
		else if (line.startsWith('@@')) inHunk = true;
		else if (inHunk && (line.startsWith('+') || line.startsWith('-'))) count += 1;
	}
	return count;
}

export const isSmallChange = (patch: string) => changedLines(patch) <= SMALL_CHANGE_LINES;

/** Documentation alone: no model is asked, and neither review reads it. */
const PROSE = /(?:^|\/)docs?\/|\.(?:md|mdx|markdown|txt|rst|adoc)$/i;
/** Past this many changed lines a change is reviewed without asking: it is no longer small, and its diff outgrows the model's window. */
export const LARGE_CHANGE_LINES = 400;
/** The chance of Risky at which a change is reviewed on the pull request: a miss there is a bug in main, a needless review costs about 0.4M tokens. */
const RISKY_AT = 0.1;
/** How sure of Trivial the model must be to skip the pre-push check as well; as `cosmeticChange` before it. */
const TRIVIAL_AT = 0.9;
const MAX_DIFF_CHARS = 60_000;

export const CHANGE_CLASSES = ['trivial', 'contained', 'risky'] as const;
export type ChangeClass = (typeof CHANGE_CLASSES)[number];
/** `by`: what settled it. `size` is the fallback without a decision model, which Anton says on the skip it shows. */
export type Classified = { class: ChangeClass; by: 'docs' | 'model' | 'size'; risky: number | null };

const OPTIONS: Record<ChangeClass, string> = {
	trivial: 'Changes nothing but styling (CSS, class names, layout values), copy, comments or documentation, and tests that check only those.',
	contained: 'Changes logic, but in a small, local way: one area, nothing that the risky option lists.',
	risky:
		'Touches authentication, authorization, permissions or secrets; stored data, schemas or migrations; payments or billing; concurrency, ordering, caching or retries; input from users, files, the network or other services; ' +
		'an interface, API or type other code relies on; dependencies, build or CI; or deletes behaviour or tests.',
};

const CLASS_QUESTION =
	'Which describes this change best? Judge what the diff does, not the names of its files. When it could be two of them, pick the riskier.';

/** The paths a patch changes, from its `diff --git` headers. */
export function patchPaths(patch: string): string[] {
	return [...patch.matchAll(/^diff --git a\/(.+?) b\/(.+)$/gm)].map((match) => match[2]);
}

/**
 * How much review a change needs: Trivial skips both reviews, Contained gets the pre-push check alone, Risky gets the pull
 * request's review as well. Unsure leans to Risky. Without a decision model, or when it fails, size decides: at most
 * `SMALL_CHANGE_LINES` is Contained, more is Risky.
 */
export async function classifyChange(id: string, patch: string, request?: string, signal?: AbortSignal): Promise<Classified> {
	const paths = patchPaths(patch);
	if (paths.length && paths.every((file) => PROSE.test(file))) return { class: 'trivial', by: 'docs', risky: 0 };
	const lines = changedLines(patch);
	const bySize: Classified = { class: lines <= SMALL_CHANGE_LINES ? 'contained' : 'risky', by: 'size', risky: null };
	if (lines > LARGE_CHANGE_LINES || patch.length > MAX_DIFF_CHARS) return { class: 'risky', by: 'size', risky: null };
	const state: Record<string, unknown> = { diff: patch, ...(request ? { request: request.slice(0, MAX_REQUEST_CHARS) } : {}) };
	const answer = choiceAnswer((await decide(id, state, { change: { type: 'choice', instructions: CLASS_QUESTION, options: OPTIONS } }, undefined, signal))?.change);
	if (!answer) return bySize;
	const risky = answer.risky ?? 0;
	if (risky >= RISKY_AT) return { class: 'risky', by: 'model', risky };
	return { class: (answer.trivial ?? 0) >= TRIVIAL_AT ? 'trivial' : 'contained', by: 'model', risky };
}

/** Each option's probability, or null without a choice answer. */
function choiceAnswer(answer: Answer | undefined): Partial<Record<ChangeClass, number>> | null {
	if (!answer || !('choice' in answer)) return null;
	const probabilities = { ...answer.probabilities };
	// A model that names its pick with no probabilities is taken as sure of it.
	if (!Object.keys(probabilities).length) probabilities[answer.choice] = 1;
	return probabilities;
}

/** What a skip says, in the chat and on the pull request. */
export function skipReason(classified: Classified): string {
	if (classified.by === 'docs') return 'documentation only';
	if (classified.by === 'size') return 'a small change; the decision model was unavailable, so size decided';
	return classified.class === 'trivial' ? 'styling, copy or docs only' : 'a small, contained change';
}

const COVERS =
	'Does this diff do everything the request asks for, each part of it, with nothing it names missing or done differently? ' +
	'Judge only what a diff can show: a request to run commands, report or explain is not missing from it.';

/** A small diff the decision model is sure does all the request asks; false without one or when aborted. */
export async function coversRequest(id: string, request: string, patch: string, signal?: AbortSignal): Promise<boolean> {
	if (signal?.aborted || !isSmallChange(patch)) return false;
	const answers = await decide(id, { request: request.slice(0, MAX_REQUEST_CHARS), diff: patch }, { covers: { type: 'yes-no', instructions: COVERS } }, undefined, signal);
	return 1 - (yesOf(answers?.covers) ?? 0) <= UNSURE;
}
