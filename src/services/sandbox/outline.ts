import { LINE_MARK } from '../../core/tool-profile.ts';

/*
 * Prod, 29 Dec 2026 (thread 70e6d127): an ACP agent read whole files to find one function, and reads were half of the
 * 28M tokens it sent. An outline gives a file's shape (its declarations, headings or keys, each with its line number) at
 * a few percent of its size, so the agent reads only the lines it needs. No language is parsed: declarations start with
 * a keyword at the file's top level or one level in, in nearly every language.
 */

/** Outline lines past which the rest is left out; a file with more is better searched with grep. */
const MAX_ENTRIES = 300;
const MAX_ENTRY_CHARS = 160;

const DECLARATION =
	/^(?:export\s+(?:default\s+)?|declare\s+|pub(?:\([\w:]+\))?\s+|public\s+|private\s+|protected\s+|internal\s+|static\s+|abstract\s+|final\s+|override\s+|async\s+|unsafe\s+|extern\s+|inline\s+|virtual\s+|@\w+\s+)*(?:function\*?|class|interface|type|enum|const|let|var|namespace|module|def|fn|impl|struct|trait|union|func|fun|object|record|package|macro_rules!|mod|typedef|template)\b/;
/** A method or a test: a name, then its arguments, then a body opening on the same line. */
const MEMBER = /^(?:(?:public|private|protected|static|async|override|readonly|get|set|\*)\s+)*[A-Za-z_$#][\w$]*\s*(?:<[^>]*>)?\s*\([^;]*\)\s*(?::[^=;]+)?\s*(?:\{|=>|:)\s*$/;
const TEST = /^(?:describe|context|suite|it|test)(?:\.\w+)?\s*\(/;
const NOT_MEMBER = /^(?:if|for|while|switch|catch|return|else|do|try|with|await|new|throw|function)\b/;
const HEADING = /^#{1,6}\s/;
const KEY = /^["']?[\w.-]+["']?\s*[:=]/;

const indentOf = (line: string) => {
	const lead = /^[\t ]*/.exec(line)![0];
	return lead.replaceAll('\t', '    ').length;
};

/** The file's indent step: two or four spaces, or a tab, as its first indented line shows it. */
function stepOf(lines: string[]): number {
	for (const line of lines) {
		const indent = indentOf(line);
		if (line.trim() && indent > 0) return Math.min(indent, 4);
	}
	return 4;
}

function kindOf(path: string): 'markdown' | 'data' | 'code' {
	if (/\.(md|mdx|markdown|rst|adoc)$/i.test(path)) return 'markdown';
	if (/\.(json|jsonc|ya?ml|toml|ini|env|properties)$/i.test(path) || /(^|\/)\.env[^/]*$/.test(path)) return 'data';
	return 'code';
}

/** Whether `line` starts something worth listing: a declaration, member or test (code), heading (prose), or top-level key (data). */
function listed(line: string, depth: number, kind: ReturnType<typeof kindOf>, fenced: boolean): boolean {
	const body = line.trim();
	if (!body) return false;
	if (kind === 'markdown') return !fenced && HEADING.test(body);
	if (kind === 'data') return depth === 0 && (KEY.test(body) || /^\[[^\]]+\]$/.test(body));
	if (depth > 1 || /^(\/\/|#(?!\[)|\*|\/\*|--)/.test(body)) return false;
	if (DECLARATION.test(body)) return depth === 0 || !/^(const|let|var)\b/.test(body);
	if (TEST.test(body)) return true;
	return depth === 1 && MEMBER.test(body) && !NOT_MEMBER.test(body);
}

/** The outline of a file: the lines that open its declarations, headings or keys, numbered as read numbers them. */
export function outlineOf(text: string, path: string): string {
	const lines = text.split('\n');
	const kind = kindOf(path);
	const step = stepOf(lines);
	const entries: string[] = [];
	let fenced = false;
	let more = 0;
	for (let i = 0; i < lines.length; i += 1) {
		const line = lines[i]!;
		if (kind === 'markdown' && /^\s*(```|~~~)/.test(line)) fenced = !fenced;
		if (!listed(line, Math.round(indentOf(line) / step), kind, fenced)) continue;
		if (entries.length === MAX_ENTRIES) {
			more += 1;
			continue;
		}
		const shown = line.trimEnd();
		entries.push(`${i + 1}${LINE_MARK}${shown.length > MAX_ENTRY_CHARS ? `${shown.slice(0, MAX_ENTRY_CHARS)}…` : shown}`);
	}
	if (!entries.length) return `(no declarations, headings or keys found in its ${lines.length} lines; read it with offset and limit, or grep it)`;
	const tail = more ? `\n(${more} more left out; grep the file for what you need)` : '';
	return `${entries.join('\n')}${tail}\n(outline of ${lines.length} lines; read the parts you need with offset and limit)`;
}
