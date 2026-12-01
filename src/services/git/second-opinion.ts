import { announce } from '../../core/changes.ts';
import { InvalidInputError, NotFoundError } from '../../core/errors.ts';
import { findingRef, isFlag, type SecondOpinion, type Severity } from '../../core/findings.ts';
import { logProblem } from '../../core/log.ts';
import { type FindingRecord, listFindingRecords, updateFindingRecord } from '../../db/review-findings.ts';
import { getSessionRecord } from '../../db/sessions.ts';
import { getProviders } from '../../providers/index.ts';
import { backgroundModel, backgroundReasoning, textEffort } from '../models/general.ts';
import { recordUsage } from '../models/usage.ts';
import { labelledDiff } from './review-brief.ts';

/*
 * A review's findings, read again by a model of another family with only the diff in front of it. It says whether it
 * agrees with each, so a person (and a fix round) can tell a finding two models stand behind from one only the reviewer
 * saw. It runs on its own when a pull request review finds something critical or high, and when asked from Bugs.
 */

const SERIOUS: Severity[] = ['critical', 'high'];
const MAX_FINDINGS = 12;
const MAX_TOKENS = 3_000;
const OPINION_MS = 150_000;
const VERDICTS: SecondOpinion['verdict'][] = ['agree', 'disagree', 'unsure'];

export function secondOpinionModel(): string | null {
	const model = backgroundModel('secondOpinion');
	return model && model !== 'off' && getProviders().text?.runs(model) ? model : null;
}

export const opinionPrompt = (title: string, diff: string, findings: FindingRecord[]) =>
	[
		'A code reviewer read the pull request below and reported the findings after it. You are a second reviewer: check each finding against the diff with fresh eyes.',
		'',
		'<title>',
		title,
		'</title>',
		'',
		'<diff>',
		diff,
		'</diff>',
		'',
		'<findings>',
		...findings.map((finding) =>
			[
				`${findingRef(finding.number)} (${finding.severity} ${finding.kind}) at ${finding.path ?? 'the change'}${finding.line ? `:${finding.line}` : ''}: ${finding.title}`,
				finding.body,
				...(finding.exploit ? [`Exploit path: ${finding.exploit}`] : []),
				...(finding.repro ? [`Reproduction: ${finding.repro}`] : []),
				'',
			].join('\n'),
		),
		'</findings>',
		'',
		'For each finding, answer agree when the diff shows the problem is real and as severe as reported, disagree when the code shows it does not hold (or is far less severe), and unsure when the diff alone cannot settle it. Give the reason in one or two sentences, naming the line that decides it.',
		'Answer with one JSON object and nothing else: {"opinions": [{"ref": "bug-3", "verdict": "agree" | "disagree" | "unsure", "note": "why"}]}',
	].join('\n');

export function readOpinions(answer: string, refs: string[], model: string): Map<string, SecondOpinion> {
	const start = answer.indexOf('{');
	const end = answer.lastIndexOf('}');
	if (start < 0 || end <= start) throw new Error('The second opinion did not answer with JSON.');
	const raw = JSON.parse(answer.slice(start, end + 1)) as { opinions?: unknown };
	const opinions = new Map<string, SecondOpinion>();
	for (const entry of Array.isArray(raw.opinions) ? raw.opinions : []) {
		const { ref, verdict, note } = (entry ?? {}) as Record<string, unknown>;
		if (typeof ref !== 'string' || !refs.includes(ref) || opinions.has(ref)) continue;
		opinions.set(ref, { verdict: VERDICTS.includes(verdict as SecondOpinion['verdict']) ? (verdict as SecondOpinion['verdict']) : 'unsure', note: typeof note === 'string' ? note.trim().slice(0, 600) : '', model });
	}
	return opinions;
}

/**
 * Asks for a second opinion on the task's open findings on its pull request: by hand every one that is not a flag, on its
 * own only the critical and high ones none has read yet. Returns how many it answered.
 */
export async function secondOpinion(id: string, { automatic }: { automatic: boolean }): Promise<number> {
	const session = await getSessionRecord(id);
	if (!session) throw new NotFoundError('Session not found');
	if (!session.prUrl) throw new InvalidInputError('This task has no pull request to read.');
	const model = secondOpinionModel();
	if (!model) {
		if (automatic) return 0;
		throw new InvalidInputError('A second opinion needs an OpenRouter model: choose one in Settings › General › Background models.');
	}
	const open = (await listFindingRecords(id)).filter(
		(record) => record.status === 'open' && !isFlag(record.kind) && (record.prUrl === session.prUrl || record.prUrl === null) && (!automatic || (SERIOUS.includes(record.severity) && !record.second)),
	);
	if (open.length === 0) {
		if (automatic) return 0;
		throw new InvalidInputError('No open findings to read again.');
	}
	const findings = open.slice(0, MAX_FINDINGS);
	const { git, text } = getProviders();
	const [pull, patch] = await Promise.all([git.pullRequestDetail(session.prUrl), git.pullRequestDiff(session.prUrl)]);
	const answer = await text!.write({
		model,
		prompt: opinionPrompt(pull.title, labelledDiff(patch).text, findings),
		maxTokens: MAX_TOKENS,
		reasoning: textEffort(backgroundReasoning('secondOpinion')) ?? 'off',
		timeoutMs: OPINION_MS,
	});
	void recordUsage(id, { inputTokens: answer.inputTokens, outputTokens: answer.outputTokens, cost: answer.cost }, model);
	const opinions = readOpinions(
		answer.text,
		findings.map((finding) => findingRef(finding.number)),
		model,
	);
	for (const finding of findings) {
		const opinion = opinions.get(findingRef(finding.number));
		if (opinion) await updateFindingRecord(finding.id, { second: opinion });
	}
	if (opinions.size) announce({ kind: 'task', id, what: 'findings' });
	return opinions.size;
}

/** After a pull request review: only when it found something critical or high. */
export function secondOpinionAfterReview(id: string, severities: Severity[]): void {
	if (!severities.some((severity) => SERIOUS.includes(severity)) || !secondOpinionModel()) return;
	secondOpinion(id, { automatic: true }).catch((error: unknown) => logProblem('warn', 'The second opinion failed', error, id));
}
