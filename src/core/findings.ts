/** What a review found, wherever it ran: the reviewer subagent before a push, or the pull request's reviewer after it. */

export const SEVERITIES = ['critical', 'high', 'medium', 'low'] as const;
export type Severity = (typeof SEVERITIES)[number];

/** What the agent fixes of the pull request reviewer's findings unless Settings › General says otherwise. */
export const DEFAULT_FIX_SEVERITIES: Severity[] = ['critical', 'high', 'medium'];

export const FINDING_KINDS = ['bug', 'security'] as const;
export type FindingKind = (typeof FINDING_KINDS)[number];

/** Open needs a person or the agent; fixed and invalid are settled. */
export const FINDING_STATUSES = ['open', 'fixed', 'invalid'] as const;
export type FindingStatus = (typeof FINDING_STATUSES)[number];

/** Where it came from: the reviewer subagent before a push, or the pull request's reviewer. */
export type FindingSource = 'pre-push' | 'pr';

/** Who settled it: the agent answering it, or the user from the Bugs list. */
export type FindingResolver = 'agent' | 'user';

export type Finding = { path: string; line: number; body: string; title?: string; kind?: FindingKind; severity?: Severity; exploit?: string };

/** The id the agent answers a finding by, as answer_review_comment takes it. */
export const findingRef = (number: number): string => `bug-${number}`;
export const FINDING_REF = /^bug-(\d+)$/;

/**
 * On a finding the user posted to the pull request from the Bugs list. Follow-ups never send it to the agent: it is there
 * for the record, and the user asks for a fix with Fix in the list.
 */
export const FINDING_MARK = '<!-- anton-finding -->';

/** The pull request line comment for a finding. Follow-ups read its severity back (`severityOfComment`). */
export function commentBody({ kind, severity, body, exploit }: Finding): string {
	const label = [kind === 'security' ? 'Security' : kind === 'bug' ? 'Bug' : null, severity].filter(Boolean).join(' · ');
	return [label ? `**${label}**` : null, body.trim(), kind === 'security' && exploit?.trim() ? `**Exploit path:** ${exploit.trim()}` : null].filter(Boolean).join('\n\n');
}

/** The severity of a line comment `commentBody` wrote; null for any other comment. */
export function severityOfComment(body: string): Severity | null {
	const match = /^\*\*(?:(?:Bug|Security) · )?(critical|high|medium|low)\*\*/.exec(body.trimStart());
	return match ? (match[1] as Severity) : null;
}

const MAX_TITLE = 120;

/** A finding written before findings had titles is named by its first sentence. */
export function titleOf(finding: Pick<Finding, 'title' | 'body'>): string {
	const given = finding.title?.trim();
	if (given) return given.length > MAX_TITLE ? `${given.slice(0, MAX_TITLE - 1).trimEnd()}…` : given;
	const first = finding.body.trim().replace(/^\*\*[^*]+\*\*\s*/, '').split('\n')[0];
	const sentence = /^(.+?[.!?])(?:\s|$)/.exec(first)?.[1] ?? first;
	return sentence.length > MAX_TITLE ? `${sentence.slice(0, MAX_TITLE - 1).trimEnd()}…` : sentence;
}

/** Settings › General's choice of what the agent fixes, from what was stored before severities could be picked one by one. */
export function fixSeveritiesFrom(stored: { fixSeverities?: unknown; fixLowFindings?: unknown }): Severity[] {
	if (Array.isArray(stored.fixSeverities)) return SEVERITIES.filter((severity) => (stored.fixSeverities as unknown[]).includes(severity));
	return stored.fixLowFindings === true ? [...SEVERITIES] : [...DEFAULT_FIX_SEVERITIES];
}
