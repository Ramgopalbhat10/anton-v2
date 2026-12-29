import type { RuntimeToolOutput } from '../../core/ports.ts';
import { LINE_MARK } from '../../core/tool-profile.ts';

/*
 * Prod, 29 Dec 2026 (thread 70e6d127): an ACP agent keeps its own context, so Anton's pruning never reaches it, and every
 * read it repeats is paid again on each later model call. A third of Antigravity's reads there asked again for lines it
 * already held, unchanged. A read whose lines all match what this session already returned answers with a line saying
 * so instead; asked again straight away (the agent dropped them from its context), it comes in full.
 */

/** What the ledger keeps before it starts afresh; past it the agent's own context has likely been cut anyway. */
const MAX_KEPT_CHARS = 4_000_000;

const NUMBERED = new RegExp(`^(\\d+)${LINE_MARK}(.*)$`);
const SECTION = /^==> (.+) <==$/;

type Section = { path: string; lines: string[] };

/** A read's text as its files: one, or each under the `==> path <==` line a read of several files puts above it. */
function sectionsOf(text: string, path: string): Section[] {
	const sections: Section[] = [];
	let current: Section = { path, lines: [] };
	for (const line of text.split('\n')) {
		const head = SECTION.exec(line);
		if (head) {
			if (current.lines.some((l) => l.trim())) sections.push(current);
			current = { path: head[1]!, lines: [] };
		} else current.lines.push(line);
	}
	sections.push(current);
	return sections;
}

const keyOf = (path: string, repo: unknown) => (typeof repo === 'string' && repo ? `${repo}:${path}` : path);

/** One ACP session's reads: each file's lines as this session last returned them. */
export class RepeatReads {
	private files = new Map<string, Map<number, string>>();
	private chars = 0;
	/** Reads answered with a note last time, by their arguments: the same read again gets the lines. */
	private noted = new Set<string>();

	answer(args: Record<string, unknown>, output: RuntimeToolOutput): RuntimeToolOutput {
		const only = output.content.length === 1 ? output.content[0] : undefined;
		if (output.isError || only?.type !== 'text' || typeof args.path !== 'string') return output;
		const asked = JSON.stringify(args);
		const again = this.noted.delete(asked);
		let noted = false;
		const parts = sectionsOf(only.text, args.path).map((section) => {
			const numbered = section.lines.map((line) => NUMBERED.exec(line)).filter((match): match is RegExpExecArray => match !== null);
			if (!numbered.length) return section;
			const key = keyOf(section.path, args.repo);
			const known = this.files.get(key);
			if (again || !known || !numbered.every((match) => known.get(Number(match[1])) === match[2])) {
				this.remember(key, numbered);
				return section;
			}
			noted = true;
			const rest = section.lines.filter((line) => line.trim() && !NUMBERED.test(line));
			const note = `(lines ${numbered[0]![1]}-${numbered.at(-1)![1]} unchanged since you read them, so still in your context. If you no longer have them, make the same read again and they come in full.)`;
			return { ...section, lines: [note, ...rest] };
		});
		if (!noted) return output;
		this.noted.add(asked);
		const several = SECTION.test(only.text.split('\n', 1)[0] ?? '');
		const text = parts.map((part) => (several ? [`==> ${part.path} <==`, ...part.lines] : part.lines).join('\n')).join('\n');
		return { ...output, content: [{ type: 'text', text }] };
	}

	private remember(key: string, numbered: RegExpExecArray[]): void {
		let lines = this.files.get(key);
		if (!lines) this.files.set(key, (lines = new Map()));
		for (const match of numbered) {
			lines.set(Number(match[1]), match[2]!);
			this.chars += match[2]!.length;
		}
		if (this.chars > MAX_KEPT_CHARS) {
			this.files = new Map([[key, lines]]);
			this.chars = 0;
		}
	}
}
