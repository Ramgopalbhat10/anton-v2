/** What a review found, wherever it ran: the reviewer subagent before a push, or the pull request's reviewer after it. */

export const SEVERITIES = ['critical', 'high', 'medium', 'low'] as const;
export type Severity = (typeof SEVERITIES)[number];

/** What the agent fixes of the pull request reviewer's findings unless Settings › General says otherwise. */
export const DEFAULT_FIX_SEVERITIES: Severity[] = ['critical', 'high', 'medium'];

/**
 * `check` and `fyi` are flags, not problems to fix: something the reviewer could not confirm that a person should look at
 * ("Check this"), or something worth knowing that needs no change. A flag never starts a fix round on its own.
 */
export const FINDING_KINDS = ['bug', 'security', 'check', 'fyi'] as const;
export type FindingKind = (typeof FINDING_KINDS)[number];
export const isFlag = (kind: FindingKind | undefined | null): boolean => kind === 'check' || kind === 'fyi';

/** How far the reviewer proved it: followed the code path (`traced`), or ran something that shows it (`reproduced`). */
export const EVIDENCE = ['traced', 'reproduced'] as const;
export type Evidence = (typeof EVIDENCE)[number];

/** What a fix of a finding with a reproduction must do, wherever the fix is asked for. */
export const REPRO_RULE =
	'A finding with a reproduction is fixed only when it passes: add it as a test (or run its command) first and see it fail, fix the code, run it again, and answer the finding fixed only once it passes.';

/** Second opinion: another model's reading of the finding. */
export type SecondOpinion = { verdict: 'agree' | 'disagree' | 'unsure'; note: string; model: string };

/** Open needs a person or the agent; fixed and invalid are settled. */
export const FINDING_STATUSES = ['open', 'fixed', 'invalid'] as const;
export type FindingStatus = (typeof FINDING_STATUSES)[number];

/** Where it came from: the reviewer subagent before a push, or the pull request's reviewer. */
export type FindingSource = 'pre-push' | 'pr';

/** Who settled it: the agent answering it, or the user from the Bugs list. */
export type FindingResolver = 'agent' | 'user';

export type Finding = {
	path: string;
	line: number;
	body: string;
	title?: string;
	kind?: FindingKind;
	severity?: Severity;
	exploit?: string;
	evidence?: Evidence;
	/** The command run and what it printed, or a failing test the fix must turn green. */
	repro?: string;
};

/** The id the agent answers a finding by, as answer_review_comment takes it. */
export const findingRef = (number: number): string => `bug-${number}`;
export const FINDING_REF = /^bug-(\d+)$/;

/**
 * On a finding the user posted to the pull request from the Bugs list. Follow-ups never send it to the agent: it is there
 * for the record, and the user asks for a fix with Fix in the list.
 */
export const FINDING_MARK = '<!-- anton-finding -->';

const FENCE = (text: string) => '`'.repeat(Math.max(3, ...[...text.matchAll(/`+/g)].map((match) => match[0].length + 1)));

/** The pull request line comment for a finding. Follow-ups read its severity back (`severityOfComment`), and a flag's label (`isFlagComment`). */
export function commentBody({ kind, severity, body, exploit, evidence, repro }: Finding): string {
	const label = isFlag(kind) ? (kind === 'check' ? 'Check this' : 'FYI') : [kind === 'security' ? 'Security' : kind === 'bug' ? 'Bug' : null, severity].filter(Boolean).join(' · ');
	const proof = repro?.trim();
	return [
		label ? `**${label}**` : null,
		body.trim(),
		kind === 'security' && exploit?.trim() ? `**Exploit path:** ${exploit.trim()}` : null,
		proof ? `**Reproduction** (${evidence ?? 'reproduced'}):\n\n${FENCE(proof)}\n${proof}\n${FENCE(proof)}` : evidence ? `_Evidence: ${evidence}._` : null,
	]
		.filter(Boolean)
		.join('\n\n');
}

/** A line comment `commentBody` wrote for a flag (Check this, FYI): it never wakes the agent. */
export const isFlagComment = (body: string): boolean => /^\*\*(?:Check this|FYI)\*\*/.test(body.trimStart());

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

const listed = (items: string[]) => (items.length > 1 ? `${items.slice(0, -1).join(', ')} and ${items.at(-1)}` : (items[0] ?? ''));

/**
 * What `report_findings` tells the reviewer subagent, whose answer is all the agent reads of the review. In prod (Nov 2026)
 * that answer gave a low finding its fix like any other, and the agent weighed fixing it although Fix on its own left low
 * ones to the user. So the findings outside `fix` reach the agent only as ids marked the user's, with no fix to follow,
 * and the answer ends on one line that says which ids the agent fixes.
 */
export function reviewerHandoff(recorded: { number: number; title: string; severity: Severity; kind?: FindingKind; repro?: string | null }[], fix: readonly Severity[]): string {
	const named = `Recorded ${recorded.map((finding) => `${finding.title} as ${findingRef(finding.number)}`).join('; ')}.${recorded.some((finding) => finding.repro && !isFlag(finding.kind)) ? ` Give each reproduction in full: ${REPRO_RULE}` : ''}`;
	const agents = recorded.filter((finding) => !isFlag(finding.kind) && fix.includes(finding.severity)).map((finding) => findingRef(finding.number));
	const users = recorded.filter((finding) => isFlag(finding.kind) || !fix.includes(finding.severity));
	if (users.length === 0) return `${named} Name each by its id in your answer.`;
	const ids = users.map((finding) => findingRef(finding.number));
	const theirs = `${listed(ids)} ${ids.length === 1 ? 'stays' : 'stay'} with the user`;
	const covers = fix.length ? `the user's settings have the agent fix only ${listed([...fix])} findings` : 'the user fixes every finding themselves';
	const last = agents.length
		? `Fix only ${listed(agents)}. ${theirs}: do not change code for ${ids.length === 1 ? 'it' : 'them'} or answer ${ids.length === 1 ? 'it' : 'them'}.`
		: `Fix none of these: ${theirs}. Do not change code for ${ids.length === 1 ? 'it' : 'them'} or answer ${ids.length === 1 ? 'it' : 'them'}.`;
	return [
		named,
		`${users.map((finding) => `${findingRef(finding.number)} (${isFlag(finding.kind) ? (finding.kind === 'check' ? 'check this' : 'fyi') : finding.severity})`).join(', ')} ${users.length === 1 ? 'is' : 'are'} the user's, not the agent's: ${users.every((finding) => isFlag(finding.kind)) ? 'flags are for a person to weigh' : users.some((finding) => isFlag(finding.kind)) ? `${covers}, and flags are for a person to weigh` : covers}.`,
		`In your answer, name each of those once by its id, severity, file and title under "Left for the user", with no fix and no how-to; report the rest in full, each by its id.`,
		`End your answer with this line, exactly: ${last}`,
	].join(' ');
}
