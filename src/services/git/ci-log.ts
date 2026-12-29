import type { CheckResult } from '../../core/ports.ts';
import { InvalidInputError, statusOf } from '../../core/errors.ts';
import { logProblem } from '../../core/log.ts';
import { getSessionRecord } from '../../db/sessions.ts';
import { getProviders } from '../../providers/index.ts';

/*
 * Prod, 29 Dec 2026 (thread 70e6d127): a "Checks failed" message carried only the job's link. The agent could not read the
 * log (the public API wants admin rights for it, the connector lists steps only), so it ran the whole suite in its sandbox
 * five times, fixed two tests that failed only there, and found the real one a minute after the user pasted a screenshot
 * of its `not ok` block. Anton reads the log with its own token and sends the failing part.
 */

/** What a failure excerpt may take in the message; the rest stays for read_ci_log. */
export const EXCERPT_CHARS = 6_000;
/** Lines kept above a failure line, for the test or file it belongs to. */
const BEFORE = 2;
/** Lines kept below one at least; more while they are indented under it (a stack, a diff, a YAML block), up to BLOCK_LINES. */
const AFTER = 3;
const BLOCK_LINES = 40;
/** The step's last lines, where runners print their summary, always kept. */
const SUMMARY_LINES = 12;
/** The step's last lines, when no line in it reads as a failure. */
const TAIL_LINES = 60;
/** What a search of the log returns at most. */
const SEARCH_CHARS = 12_000;

const STAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z ?/;
const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*[A-Za-z]`, 'g');

/*
 * No test runner, compiler or linter is parsed by name. They all give a failure a line that starts with a verdict
 * (not ok, FAIL, E, error[E…], `file:line: error`, panicked, a cross mark) and put its detail on the lines below it,
 * indented. An exception or `fatal:` a program logged is weaker: tests that pass print those too, so they are shown
 * only when no line gives a verdict. Lines that only mention a failure word (a test named "retries a failed build")
 * are shown only when neither is found.
 */
const PREFIX = String.raw`^[\s#\d.:|>[\]-]*`;
const VERDICT = new RegExp(
	`${PREFIX}(?:not ok\\b|FAIL(?:ED|URE|URES)?\\b|ERROR\\b|ERR!|E {2,}|error(?:\\[\\w+\\])?(?::|\\b(?= ))|npm (?:ERR!|error)\\b|thread '.*' panicked|panic:|Traceback\\b|--- FAIL|failures:|[✗✘×✖❌])` +
		`|^\\S+:\\d+(?::\\d+)?:? (?:error|fatal)\\b|\\berror TS\\d+:|${PREFIX}\\d+:\\d+\\s+error\\b`,
);
const LOGGED = new RegExp(`${PREFIX}(?:[A-Z]\\w*(?:Error|Exception)\\b|fatal:)`);
const MENTIONS = /\b(errors?|fail(?:s|ed|ure|ures|ing)?|exception|panic(?:ked)?|fatal|traceback|segmentation fault|undefined reference|timed? ?out)\b/i;
/** A passing test's line, in the shapes runners print one. */
const PASSING = /^\s*(ok \d|✓|✔|√|PASS(ED)?\b|--- PASS|\[?OK\]?\b)|\s(\.\.\.|-) ok$/i;
/** Lines that name failure words without failing: a count of none, step markers, the runner's own exit line. */
const NOT_FAILURE = /\b0 (errors?|fail(ed|ures?)?|problems?)\b|\b(errors?|fail(ed|ures?)?)[:=]? 0\b|^##\[(group|endgroup)\]|^##\[error\]Process completed with exit code/i;
/** GitHub's annotation of an error a runner reported, which stands for itself. */
const ANNOTATION = /^##\[error\](?!Process completed with exit code)/;
const EXIT = /^##\[error\]Process completed with exit code/;

/** The log as its lines, without the runner's timestamps and colour codes. */
export function logLines(log: string): string[] {
	return log.replace(/\r\n?/g, '\n').split('\n').map((line) => line.replace(STAMP, '').replace(ANSI, '').trimEnd());
}

/**
 * The lines of the step that failed. GitHub Actions starts each step with `##[group]Run …` and ends a failed one with
 * `##[error]Process completed with exit code`, after the errors it annotated; a log without those markers is one step.
 */
function failedStep(lines: string[]): { name: string | null; lines: string[] } | null {
	const first = lines.findIndex((line) => line.startsWith('##[error]'));
	if (first < 0) return lines.some((line) => line.trim()) ? { name: null, lines } : null;
	const exit = lines.findIndex((line, i) => i >= first && EXIT.test(line));
	const end = exit < 0 ? first + 1 : exit + 1;
	for (let i = first - 1; i >= 0; i -= 1) {
		if (lines[i]!.startsWith('##[group]Run ')) return { name: lines[i]!.slice('##[group]'.length).trim(), lines: lines.slice(i + 1, end) };
	}
	return { name: null, lines: lines.slice(0, end) };
}

const indentOf = (line: string) => line.length - line.trimStart().length;

/** Each line `fails` picks out, with the lines around it and indented under it, as [start, end, first failing line] ranges, overlapping ones merged. */
function failureRanges(lines: string[], fails: (line: string) => boolean): [number, number, number][] {
	const ranges: [number, number, number][] = [];
	for (let i = 0; i < lines.length; i += 1) {
		const line = lines[i]!;
		if (!fails(line)) continue;
		const indent = indentOf(line);
		const under = (at: number) => {
			let next = at;
			while (next < lines.length && !lines[next]!.trim()) next += 1;
			return next < lines.length && indentOf(lines[next]!) > indent;
		};
		let end = i + 1;
		if (!ANNOTATION.test(line)) {
			while (end < lines.length && end - i < BLOCK_LINES && (end - i <= AFTER ? lines[end]!.trim() && !PASSING.test(lines[end]!) && !lines[end]!.startsWith('##[') : under(end))) end += 1;
		}
		let start = i;
		while (start > 0 && i - start < BEFORE && lines[start - 1]!.trim() && !PASSING.test(lines[start - 1]!) && !lines[start - 1]!.startsWith('##[')) start -= 1;
		const last = ranges.at(-1);
		if (last && start <= last[1]) last[1] = Math.max(last[1], end);
		else ranges.push([start, end, i]);
	}
	return ranges;
}

const show = (lines: string[]) =>
	lines
		.filter((line) => !line.startsWith('##[') || ANNOTATION.test(line))
		.map((line) => line.replace(ANNOTATION, 'Reported: '))
		.join('\n')
		.replace(/\n{3,}/g, '\n\n')
		.trim();
/** Blocks that differ only in numbers, ids and addresses are one: a warning printed for every test, a retried request. */
const shapeOf = (block: string) => block.replace(/[0-9a-f]{6,}|\d+/gi, '#').replace(/\s+/g, ' ');

/**
 * The failing part of a CI job's log: the step that failed, each failure in it with its detail, and the step's last lines
 * (the runner's summary). Failures come in the order the log has them, each once however often it was printed. Null when
 * the log is empty.
 */
export function failureExcerpt(log: string, chars = EXCERPT_CHARS): string | null {
	const step = failedStep(logLines(log));
	if (!step) return null;
	const head = step.name ? `Failed step: ${step.name}` : 'Failed step';
	const summaryStart = Math.max(0, step.lines.length - SUMMARY_LINES);
	const before = step.lines.slice(0, summaryStart);
	const counts = (line: string) => !NOT_FAILURE.test(line) && !PASSING.test(line);
	const verdicts = failureRanges(before, (line) => (VERDICT.test(line) || ANNOTATION.test(line)) && counts(line));
	const inVerdict = (start: number, end: number) => verdicts.some(([from, to]) => start < to && end > from);
	const logged = failureRanges(before, (line) => LOGGED.test(line) && counts(line)).filter(([start, end]) => !inVerdict(start, end));
	// With a verdict, logged errors are left out: in the Dec 29 log they were 40 stacks from passing tests around one failure.
	const ranges = verdicts.length ? verdicts : logged.length ? logged : failureRanges(before, (line) => MENTIONS.test(line) && counts(line));
	const quiet = verdicts.length ? logged.length : 0;
	const summary = show(step.lines.slice(summaryStart).filter((line) => !PASSING.test(line)));
	const repeats = new Map<string, number>();
	const blocks: { text: string; shape: string }[] = [];
	for (const [start, end, first] of ranges) {
		const block = show(before.slice(start, end));
		if (!block) continue;
		const shape = shapeOf(show(before.slice(first, end)));
		const seen = repeats.get(shape) ?? 0;
		repeats.set(shape, seen + 1);
		if (!seen) blocks.push({ text: block, shape });
	}
	const kept: string[] = [];
	let used = head.length + summary.length + 200;
	for (const { text: block, shape } of blocks) {
		const times = repeats.get(shape)!;
		const text = times > 1 ? `${block}\n(and ${times - 1} more like it, differing only in numbers)` : block;
		if (used + text.length > chars) {
			if (!kept.length) kept.push(`${text.slice(0, Math.max(0, chars - used))}\n…`);
			break;
		}
		kept.push(text);
		used += text.length + 2;
	}
	const left = blocks.length - kept.length;
	if (!kept.length) return `${head}. Its last lines:\n${show(step.lines.slice(-TAIL_LINES).filter((line) => !PASSING.test(line)))}`.slice(0, chars);
	return [
		head,
		...kept,
		...(left ? [`… ${left} more failure ${left === 1 ? 'block' : 'blocks'} not shown: read_ci_log with a pattern finds them.`] : []),
		...(quiet ? [`(${quiet} logged ${quiet === 1 ? 'error' : 'errors'} outside these left out, as passing tests print them too; read_ci_log with a pattern finds them.)`] : []),
		...(summary ? [`The step ended with:\n${summary}`] : []),
	].join('\n\n');
}

/** Lines matching `pattern`, each with `context` lines around it, as path-less grep shows them. */
export function searchLog(log: string, pattern: string, context = 3): string {
	let regex: RegExp;
	try {
		regex = new RegExp(pattern, 'i');
	} catch {
		throw new InvalidInputError(`Not a regular expression: ${pattern}`);
	}
	const lines = logLines(log);
	const keep = new Set<number>();
	for (let i = 0; i < lines.length; i += 1) {
		if (!regex.test(lines[i]!)) continue;
		for (let j = Math.max(0, i - context); j <= Math.min(lines.length - 1, i + context); j += 1) keep.add(j);
	}
	if (!keep.size) return `No line of the log matches ${pattern}.`;
	const out: string[] = [];
	let last = -2;
	for (const i of [...keep].sort((a, b) => a - b)) {
		if (i > last + 1 && out.length) out.push('--');
		out.push(`${i + 1}: ${lines[i]}`);
		last = i;
	}
	const text = out.join('\n');
	return text.length > SEARCH_CHARS ? `${text.slice(0, SEARCH_CHARS)}\n… cut at ${SEARCH_CHARS} characters: narrow the pattern.` : text;
}

/** Failed checks with the failing part of each one's log in its summary, where the host can read the log. */
export async function withFailureExcerpts(checks: CheckResult[]): Promise<CheckResult[]> {
	const { git } = getProviders();
	if (!git.checkLog) return checks;
	return Promise.all(
		checks.map(async (check) => {
			if (check.status !== 'failed' || !check.url) return check;
			try {
				const log = await git.checkLog!(check.url);
				const excerpt = log ? failureExcerpt(log) : null;
				return excerpt ? { ...check, summary: excerpt } : check;
			} catch (error) {
				logProblem('warn', `Could not read the log of check ${check.name}`, error);
				return check;
			}
		}),
	);
}

/** read_ci_log: a failed check's log, its failing part by default, or the lines matching `pattern`. */
export async function readCiLog(id: string, { url, pattern, context }: { url?: string; pattern?: string; context?: number } = {}): Promise<string> {
	const { git } = getProviders();
	if (!git.checkLog) return 'CI logs cannot be read on this host.';
	let target = url?.trim();
	if (!target) {
		const session = await getSessionRecord(id);
		if (!session?.prUrl) throw new InvalidInputError('This task has no pull request; pass the check’s url.');
		const activity = await git.pullRequestActivity(session.prUrl);
		const failed = activity.checks.filter((check) => check.status === 'failed' && check.url);
		if (!failed.length) return activity.checks.some((check) => check.status === 'pending') ? 'No check has failed yet; some are still running.' : 'No check failed on the pull request’s head.';
		target = failed[0]!.url;
	}
	const log = await git.checkLog(target).catch((error: unknown) => {
		// GitHub keeps job logs for a while (90 days by default), then answers 410.
		if (statusOf(error) === 410) return undefined;
		throw error;
	});
	if (log === undefined) return `GitHub no longer keeps the log of ${target}; run the check in the sandbox instead.`;
	if (log === null) return `${target} is not a GitHub Actions job, so Anton cannot read its log.`;
	if (pattern) return searchLog(log, pattern, Math.min(10, Math.max(0, Math.floor(context ?? 3))));
	return failureExcerpt(log, SEARCH_CHARS) ?? 'The log names no failed step.';
}
