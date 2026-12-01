import { InvalidInputError } from '../../core/errors.ts';
import { logProblem } from '../../core/log.ts';
import { hunkId, isGeneratedPath, splitPatch } from '../../core/patch-hunks.ts';
import type { PullRequestDetail } from '../../core/ports.ts';
import { latestBrief, saveBrief } from '../../db/review-briefs.ts';
import { listSessionRecords } from '../../db/sessions.ts';
import { getProviders } from '../../providers/index.ts';
import { backgroundModel, backgroundReasoning, textEffort } from '../models/general.ts';
import { recordUsage } from '../models/usage.ts';
import { pullRequestUrl } from './review-tasks.ts';

/*
 * What a person needs before reading a pull request's code: what it does, whether the code does what its description
 * says, what changed with no test, what to try by hand, and its hunks grouped into chapters to read in order. One call
 * to the Pull request briefs model reads the description and diff, once for each head; it never starts a sandbox.
 */

export type ClaimVerdict = 'done' | 'partly' | 'missing' | 'unclear';
export type BriefRisk = 'low' | 'medium' | 'high';

export type BriefChapter = { title: string; summary: string; hunks: string[] };

export type ReviewBrief = {
	url: string;
	head: string;
	model: string;
	cost: number;
	createdAt: string;
	summary: string;
	risk: BriefRisk;
	riskWhy: string;
	claims: Array<{ claim: string; verdict: ClaimVerdict; note: string }>;
	untested: Array<{ path: string; what: string }>;
	checks: string[];
	/** Hunks by `hunkId`, in reading order. The last chapter holds what the model left out or never read. */
	chapters: BriefChapter[];
	/** Hunks left out of the model's diff for room; they are in the last chapter, unexplained. */
	unread: number;
};

/** `brief` is the newest one written, `current` whether it was written at the head the pull request has now. */
export type BriefView = { brief: ReviewBrief | null; current: boolean; available: boolean };

/** Past this the diff's remaining hunks are listed but not shown to the model. */
const MAX_DIFF = 120_000;
const MAX_DESCRIPTION = 8_000;
const MAX_TOKENS = 6_000;
const WRITE_MS = 180_000;
/** Usage with no task of its own is logged under this name. */
export const REVIEWS_USAGE = 'reviews';

const writing = new Map<string, Promise<ReviewBrief>>();

export function briefModel(): string | null {
	const model = backgroundModel('reviewBrief');
	const writer = getProviders().text;
	return model && model !== 'off' && writer?.runs(model) ? model : null;
}

async function readBrief(url: string): Promise<ReviewBrief | null> {
	const row = await latestBrief(url).catch(() => null);
	if (!row) return null;
	try {
		return JSON.parse(row.json) as ReviewBrief;
	} catch {
		return null;
	}
}

export async function briefView(link: string, head?: string): Promise<BriefView> {
	const url = pullRequestUrl(link);
	const brief = await readBrief(url);
	return { brief, current: Boolean(brief && (!head || brief.head === head)), available: briefModel() !== null };
}

/** The brief for the pull request's head now: the kept one when it was written there, else a new one. `fresh` writes it again. */
export async function writeBrief(link: string, { fresh = false }: { fresh?: boolean } = {}): Promise<ReviewBrief> {
	const url = pullRequestUrl(link);
	const model = briefModel();
	if (!model) throw new InvalidInputError('Pull request briefs need an OpenRouter model: choose one in Settings › General › Background models.');
	const { git } = getProviders();
	const pull = await git.pullRequestDetail(url);
	const kept = fresh ? null : await readBrief(url);
	if (kept && kept.head === pull.headSha) return kept;
	const key = `${url}@${pull.headSha}`;
	const running = writing.get(key);
	if (running) return running;
	const work = (async () => {
		const patch = await git.pullRequestDiff(url);
		// Its cost counts on the task that has the pull request, when one does.
		const task = (await listSessionRecords().catch(() => [])).find((session) => session.prUrl === url);
		const brief = await compose(url, pull, patch, model, task?.id ?? null);
		await saveBrief({ url, head: brief.head, json: JSON.stringify(brief), createdAt: brief.createdAt });
		return brief;
	})().finally(() => writing.delete(key));
	writing.set(key, work);
	return work;
}

type Labelled = { label: string; id: string };

/** The diff as the model reads it: each hunk headed by its label, generated files named but not shown, and a cut past `MAX_DIFF`. */
export function labelledDiff(patch: string): { text: string; labels: Labelled[]; skipped: string[]; files: string[] } {
	const labels: Labelled[] = [];
	const skipped: string[] = [];
	const files: string[] = [];
	let text = '';
	let next = 1;
	for (const file of splitPatch(patch)) {
		files.push(file.path);
		if (isGeneratedPath(file.path)) {
			skipped.push(...file.hunks.map((_, index) => hunkId(file.path, index)));
			text += `${file.header}[generated file, not shown]\n`;
			continue;
		}
		const hunks: string[] = [];
		for (const [index, hunk] of file.hunks.entries()) {
			const id = hunkId(file.path, index);
			if (text.length + file.header.length + hunks.join('').length + hunk.length > MAX_DIFF) {
				skipped.push(id);
				continue;
			}
			const label = `H${next++}`;
			labels.push({ label, id });
			hunks.push(`[${label}]\n${hunk}`);
		}
		// A file with no hunks (binary, a rename) is its header alone; one cut whole for room is left to the file list.
		if (hunks.length || !file.hunks.length) text += file.header + hunks.join('');
	}
	return { text, labels, skipped, files };
}

export const briefPrompt = (pull: Pick<PullRequestDetail, 'title' | 'body'>, diff: string, files: string[]) =>
	[
		'You help a person review a pull request. Read its description and diff, and write what they need before they read the code.',
		'',
		'<title>',
		pull.title,
		'</title>',
		'',
		'<description>',
		pull.body?.trim() ? pull.body.trim().slice(0, MAX_DESCRIPTION) : '(none)',
		'</description>',
		'',
		'<files>',
		files.join('\n'),
		'</files>',
		'',
		'<diff>',
		diff,
		'</diff>',
		'',
		'Each hunk in the diff starts with a label line such as [H3]. Answer with one JSON object and nothing else:',
		'{',
		'  "summary": "two to four plain sentences: what the change does and why",',
		'  "risk": "low" | "medium" | "high",',
		'  "riskWhy": "one sentence on what could break",',
		'  "claims": [{ "claim": "something the description says the change does", "verdict": "done" | "partly" | "missing" | "unclear", "note": "what the code shows" }],',
		'  "untested": [{ "path": "a changed file", "what": "the changed behaviour no test in this diff covers" }],',
		'  "checks": ["something a person should try or look at by hand"],',
		'  "chapters": [{ "title": "a short title", "summary": "one or two sentences", "hunks": ["H1", "H4"] }]',
		'}',
		'Claims come only from the description: none when it has none. Judge each against the diff: "done" when the code does it, "partly" or "missing" when it does less, "unclear" when the diff cannot show it.',
		'Untested lists changed behaviour, not documentation, styling or the tests themselves; leave out what a test in the diff covers. At most 8.',
		'Checks are for a person with the change running or in front of them: at most 6, the most telling first.',
		'Chapters order the hunks the way a reader should take them: the core change first, then what follows from it, then tests, then configuration and docs. Put every label in exactly one chapter; two to eight chapters, one for a small change.',
		'Write for an engineer who has not seen the change. No praise, no filler.',
	].join('\n');

const VERDICTS: ClaimVerdict[] = ['done', 'partly', 'missing', 'unclear'];
const RISKS: BriefRisk[] = ['low', 'medium', 'high'];
const str = (value: unknown, max: number) => (typeof value === 'string' ? value.trim().slice(0, max) : '');
const list = (value: unknown, max: number): unknown[] => (Array.isArray(value) ? value.slice(0, max) : []);

/** The model's JSON, held to the shape: unknown labels and repeats are dropped, and each hunk it left out goes to a last chapter. */
export function readAnswer(answer: string, labels: Labelled[], skipped: string[]): Omit<ReviewBrief, 'url' | 'head' | 'model' | 'cost' | 'createdAt'> {
	const start = answer.indexOf('{');
	const end = answer.lastIndexOf('}');
	if (start < 0 || end <= start) throw new Error('The brief model did not answer with JSON.');
	const raw = JSON.parse(answer.slice(start, end + 1)) as Record<string, unknown>;
	const byLabel = new Map(labels.map((entry) => [entry.label, entry.id]));
	const placed = new Set<string>();
	const chapters: BriefChapter[] = [];
	for (const entry of list(raw.chapters, 12)) {
		const chapter = entry as Record<string, unknown>;
		const title = str(chapter.title, 120);
		// An untitled chapter is dropped whole, so its hunks still reach the last one.
		if (!title) continue;
		const hunks: string[] = [];
		for (const label of list(chapter.hunks, 500)) {
			const id = byLabel.get(String(label).replace(/[[\]\s]/g, ''));
			if (!id || placed.has(id)) continue;
			placed.add(id);
			hunks.push(id);
		}
		if (hunks.length) chapters.push({ title, summary: str(chapter.summary, 600), hunks });
	}
	const left = [...labels.map((entry) => entry.id).filter((id) => !placed.has(id)), ...skipped];
	if (left.length) {
		chapters.push({
			title: chapters.length ? 'Everything else' : 'All changes',
			summary: skipped.length ? 'Generated files, and hunks the brief did not read for room.' : '',
			hunks: left,
		});
	}
	return {
		summary: str(raw.summary, 1200),
		risk: RISKS.includes(raw.risk as BriefRisk) ? (raw.risk as BriefRisk) : 'medium',
		riskWhy: str(raw.riskWhy, 400),
		claims: list(raw.claims, 12)
			.map((entry) => entry as Record<string, unknown>)
			.map((claim) => ({ claim: str(claim.claim, 300), verdict: VERDICTS.includes(claim.verdict as ClaimVerdict) ? (claim.verdict as ClaimVerdict) : 'unclear', note: str(claim.note, 400) }))
			.filter((claim) => claim.claim),
		untested: list(raw.untested, 8)
			.map((entry) => entry as Record<string, unknown>)
			.map((item) => ({ path: str(item.path, 300), what: str(item.what, 400) }))
			.filter((item) => item.path && item.what),
		checks: list(raw.checks, 6)
			.map((check) => str(check, 300))
			.filter(Boolean),
		chapters,
		unread: skipped.length,
	};
}

async function compose(url: string, pull: PullRequestDetail, patch: string, model: string, sessionId: string | null): Promise<ReviewBrief> {
	const writer = getProviders().text!;
	const { text, labels, skipped, files } = labelledDiff(patch);
	const answer = await writer.write({
		model,
		prompt: briefPrompt(pull, text, files),
		maxTokens: MAX_TOKENS,
		reasoning: textEffort(backgroundReasoning('reviewBrief')) ?? 'off',
		timeoutMs: WRITE_MS,
	});
	void recordUsage(sessionId ?? REVIEWS_USAGE, { inputTokens: answer.inputTokens, outputTokens: answer.outputTokens, cost: answer.cost }, model);
	try {
		return { url, head: pull.headSha, model, cost: answer.cost, createdAt: new Date().toISOString(), ...readAnswer(answer.text, labels, skipped) };
	} catch (error) {
		logProblem('warn', 'The pull request brief could not be read', error);
		throw new InvalidInputError('The brief model answered in a shape Anton could not read. Try again, or pick another model in Settings.');
	}
}
