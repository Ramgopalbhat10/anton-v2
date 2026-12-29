import { randomUUID } from 'node:crypto';
import { announce } from '../../core/changes.ts';
import { InvalidInputError, NotFoundError } from '../../core/errors.ts';
import { logProblem } from '../../core/log.ts';
import { getProject } from '../../db/projects.ts';
import { getSessionRecord, updateSession } from '../../db/sessions.ts';
import {
	deleteEvalCase,
	evalCasesFor,
	evalRuns,
	evalsFor,
	type EvalVerdict,
	getEval,
	getEvalCase,
	getEvalRun,
	runningEvals,
	saveEval,
	saveEvalCase,
	type SkillEval,
	type SkillEvalCase,
	type SkillEvalRun,
	updateEval,
	updateEvalRun,
} from '../../db/skill-evals.ts';
import { listSkillEvents, listSkillPrLinks, severeFindingsByPr, type SkillPrLink, taskUsage } from '../../db/skill-events.ts';
import { getProviders } from '../../providers/index.ts';
import { changesView } from '../artifacts/files.ts';
import { labelledDiff } from '../git/review-brief.ts';
import { secondOpinionModel } from '../git/second-opinion.ts';
import { backgroundReasoning, textEffort } from '../models/general.ts';
import { recordUsage } from '../models/usage.ts';
import { alwaysOnSkills, sessionSkill } from '../settings/plugins.ts';
import { isWorking, stopAgent } from '../tasks/activity.ts';
import { sendToAgent } from '../tasks/agent-runner.ts';
import { firstInput } from '../tasks/latest-input.ts';
import { createSession, stopSession } from '../tasks/sessions.ts';

/*
 * Phase 4 of skill metrics: does a skill help, or is it picked for tasks that would have shipped anyway? Uber's
 * ablation: the same prompt runs twice from the same commit, once offered the skill and once not, and a judge who
 * cannot tell which is which picks the better change. The mix follows Uber's: a few golden cases written by hand, most
 * real prompts from past merged tasks (their merged pull request is the reference), and about 15% left for you to pick.
 * Replays never open a pull request (`isEvalArm` in pull-requests.ts) and stay out of the usage numbers.
 */

export const EVAL_SIZES = [4, 6, 10] as const;
const DAY_MS = 86_400_000;
const CANDIDATE_DAYS = 180;
/** An arm that has not settled by then is stopped and judged on what it has. */
const ARM_TIMEOUT_MS = 60 * 60_000;
const PATCH_CHARS = 120_000;
const REFERENCE_CHARS = 60_000;
const JUDGE_TOKENS = 1_500;
const JUDGE_MS = 180_000;
const DRAFT_TOKENS = 6_000;
/** Judge and draft calls belong to no task; like the reviews' own, they count under one name. */
export const EVALS_USAGE = 'skill-evals';
/** Below this many judged pairs a result is noise; at or past it, a skill that does not win more than it loses is weak. */
export const WEAK_MIN_JUDGED = 3;

export const REPLAY_NOTE =
	'This task replays an earlier one to compare approaches, and nobody is watching it. Do not ask questions: make the reasonable choice and finish. Do not open a pull request; leave the change in the working tree.';

type Mix = { golden: number; real: number; you: number };

/** Uber's mix for `size` pairs: about 5% golden (at least one when you wrote any), about 15% picked by you, the rest real prompts the model judges. */
export function evalMix(size: number, goldens: number): Mix {
	const golden = Math.min(goldens, Math.max(goldens ? 1 : 0, Math.round(size * 0.05)));
	const real = size - golden;
	const you = real >= 3 ? Math.max(1, Math.round(size * 0.15)) : 0;
	return { golden, real, you };
}

/**
 * Past tasks to replay: ones whose merged pull request the skill wrote part of. Pull requests that drew serious review
 * findings come first, as Uber adds blocked pull requests to a skill's eval set; then the ones it wrote most of.
 */
export function realCandidates(links: SkillPrLink[], skill: string, findings: Map<string, number>): SkillPrLink[] {
	const seen = new Set<string>();
	return links
		.filter((link) => link.skill === skill && link.outcome === 'merged' && link.lines > 0)
		.sort((a, b) => Number((findings.get(b.prUrl) ?? 0) >= 2) - Number((findings.get(a.prUrl) ?? 0) >= 2) || b.share - a.share)
		.filter((link) => (seen.has(link.sessionId) ? false : (seen.add(link.sessionId), true)));
}

/** The skills' own arm is A when `aIsWith`; the judge only ever sees A and B. */
export const verdictOf = (pick: 'A' | 'B' | 'tie', aIsWith: boolean): EvalVerdict => (pick === 'tie' ? 'tie' : (pick === 'A') === aIsWith ? 'with' : 'without');

type Arm = { patch: string; cost: number; calls: number };

export const judgePrompt = (input: { prompt: string; expectation: string | null; reference: string | null; a: Arm; b: Arm }) =>
	[
		'Two coding agents were given the same task in the same repository, from the same commit. Judge which change does the task better. You do not know how the two runs differed, and it does not matter: judge only the changes.',
		'',
		'<task>',
		input.prompt.slice(0, 8_000),
		'</task>',
		...(input.expectation ? ['', 'What a good result looks like, written by the person who set this case:', '<expectation>', input.expectation.slice(0, 4_000), '</expectation>'] : []),
		...(input.reference
			? ['', 'The change that was merged for this task before, as a reference for what was wanted (not the only right answer):', '<reference>', input.reference, '</reference>']
			: []),
		'',
		`<change name="A" cost_usd="${input.a.cost.toFixed(2)}" model_calls="${input.a.calls}">`,
		input.a.patch || '(no change)',
		'</change>',
		'',
		`<change name="B" cost_usd="${input.b.cost.toFixed(2)}" model_calls="${input.b.calls}">`,
		input.b.patch || '(no change)',
		'</change>',
		'',
		'Weigh, in order: does it do what the task asks, is it correct, does it fit the repository’s code, is it no larger than needed. Cost breaks a tie only. Call it a tie when neither is clearly better.',
		'Answer with one JSON object and nothing else: {"winner": "A" | "B" | "tie", "reason": "two or three sentences naming what decided it"}',
	].join('\n');

export function readJudgement(answer: string): { pick: 'A' | 'B' | 'tie'; reason: string } {
	const start = answer.indexOf('{');
	const end = answer.lastIndexOf('}');
	if (start < 0 || end <= start) throw new Error('The judge did not answer with JSON.');
	const raw = JSON.parse(answer.slice(start, end + 1)) as { winner?: unknown; reason?: unknown };
	const pick = raw.winner === 'A' || raw.winner === 'B' ? raw.winner : 'tie';
	return { pick, reason: typeof raw.reason === 'string' ? raw.reason.trim().slice(0, 800) : '' };
}

export type EvalSummary = { judged: number; withWins: number; withoutWins: number; ties: number; activated: number; finished: number; costWith: number; costWithout: number; weak: boolean };

export function summarizeRuns(runs: SkillEvalRun[]): EvalSummary {
	const judged = runs.filter((run) => run.status === 'done' && run.verdict);
	const finished = runs.filter((run) => run.withCost !== null);
	const count = (verdict: EvalVerdict) => judged.filter((run) => run.verdict === verdict).length;
	const withWins = count('with');
	const withoutWins = count('without');
	return {
		judged: judged.length,
		withWins,
		withoutWins,
		ties: count('tie'),
		activated: finished.filter((run) => run.withActivated).length,
		finished: finished.length,
		costWith: finished.reduce((sum, run) => sum + (run.withCost ?? 0), 0),
		costWithout: finished.reduce((sum, run) => sum + (run.withoutCost ?? 0), 0),
		weak: judged.length >= WEAK_MIN_JUDGED && withWins <= withoutWins,
	};
}

/** What the page shows of a run: the two changes as A and B, and which was which only once it is decided. */
export type EvalRunView = {
	id: string;
	position: number;
	caseKind: SkillEvalRun['caseKind'];
	grader: SkillEvalRun['grader'];
	status: SkillEvalRun['status'];
	prompt: string;
	verdict: EvalVerdict | null;
	reason: string | null;
	error: string | null;
	a: { patch: string | null; cost: number | null; isWith: boolean | null };
	b: { patch: string | null; cost: number | null; isWith: boolean | null };
	withActivated: boolean | null;
};

export type SkillEvalView = {
	skill: string;
	judge: string | null;
	candidates: number;
	/** What one pair of replays is likely to cost: twice the average spend of the tasks it would replay. */
	pairCost: number | null;
	golden: SkillEvalCase[];
	evals: Array<SkillEval & { summary: EvalSummary; runs: EvalRunView[] }>;
};

function runView(run: SkillEvalRun, prompt: string): EvalRunView {
	const decided = run.status === 'done';
	const arm = (isWith: boolean) => ({ patch: isWith ? run.withPatch : run.withoutPatch, cost: isWith ? run.withCost : run.withoutCost, isWith: decided ? isWith : null });
	return {
		id: run.id,
		position: run.position,
		caseKind: run.caseKind,
		grader: run.grader,
		status: run.status,
		prompt: prompt.slice(0, 400),
		verdict: decided ? run.verdict : null,
		reason: decided ? run.reason : null,
		error: run.error,
		a: arm(run.aIsWith),
		b: arm(!run.aIsWith),
		withActivated: decided ? run.withActivated : null,
	};
}

async function candidatesFor(skill: string, now = Date.now()): Promise<SkillPrLink[]> {
	const [links, findings] = await Promise.all([listSkillPrLinks(new Date(now - CANDIDATE_DAYS * DAY_MS).toISOString()), severeFindingsByPr()]);
	return realCandidates(links, skill, findings);
}

export async function skillEvalView(skill: string): Promise<SkillEvalView> {
	const [cases, evals, candidates] = await Promise.all([evalCasesFor(skill), evalsFor(skill), candidatesFor(skill)]);
	const promptOf = new Map(cases.map((item) => [item.id, item.prompt]));
	const costs = (await Promise.all(candidates.slice(0, 10).map((link) => getSessionRecord(link.sessionId)))).flatMap((record) => (record ? [record.usage.cost] : []));
	return {
		skill,
		judge: secondOpinionModel(),
		candidates: candidates.length,
		pairCost: costs.length ? (2 * costs.reduce((sum, cost) => sum + cost, 0)) / costs.length : null,
		golden: cases.filter((item) => item.kind === 'golden'),
		evals: await Promise.all(
			evals.map(async (item) => {
				const runs = await evalRuns(item.id);
				return { ...item, summary: summarizeRuns(runs), runs: runs.map((run) => runView(run, promptOf.get(run.caseId) ?? '')) };
			}),
		),
	};
}

export async function addGoldenCase(skill: string, input: { projectId: string; prompt: string; expectation: string }): Promise<SkillEvalCase> {
	const prompt = input.prompt.trim();
	const expectation = input.expectation.trim();
	if (!prompt || !expectation) throw new InvalidInputError('A golden case needs a prompt and what a good result looks like.');
	if (!(await getProject(input.projectId))) throw new NotFoundError('Repository not found');
	const item: SkillEvalCase = { id: randomUUID(), skill, kind: 'golden', projectId: input.projectId, prompt, expectation, baseSha: null, sourceSessionId: null, sourcePrUrl: null, createdAt: new Date().toISOString() };
	await saveEvalCase(item);
	announce({ kind: 'skill-evals', skill });
	return item;
}

export async function removeGoldenCase(skill: string, id: string): Promise<void> {
	await deleteEvalCase(id);
	announce({ kind: 'skill-evals', skill });
}

/** Plans `size` pairs and starts the first; one pair runs at a time, so two sandboxes at most. */
export async function startSkillEval(skill: string, size: number, random: () => number = Math.random): Promise<SkillEval> {
	if (!EVAL_SIZES.includes(size as (typeof EVAL_SIZES)[number])) throw new InvalidInputError(`Pick ${EVAL_SIZES.join(', ')} pairs.`);
	if (!secondOpinionModel()) throw new InvalidInputError('Replays are judged by the Second opinion model: turn it on in Settings › General › Background models.');
	if ((await evalsFor(skill)).some((item) => item.status === 'running')) throw new InvalidInputError(`${skill} is already being replayed.`);
	const goldens = (await evalCasesFor(skill)).filter((item) => item.kind === 'golden');
	const mix = evalMix(size, goldens.length);
	const real: SkillEvalCase[] = [];
	for (const link of await candidatesFor(skill)) {
		if (real.length >= mix.real) break;
		const session = await getSessionRecord(link.sessionId);
		if (!session?.projectId || !(await getProject(session.projectId))) continue;
		const prompt = (await firstInput(session.id)) ?? session.lastInput;
		if (!prompt?.trim()) continue;
		real.push({ id: randomUUID(), skill, kind: 'real', projectId: session.projectId, prompt: prompt.trim(), expectation: null, baseSha: session.baseSha, sourceSessionId: session.id, sourcePrUrl: link.prUrl, createdAt: new Date().toISOString() });
	}
	const cases = [...goldens.slice(-mix.golden), ...real];
	if (!cases.length) throw new InvalidInputError(`No merged pull request ${skill} wrote part of has a prompt to replay yet, and there are no golden cases.`);
	const item: SkillEval = { id: randomUUID(), skill, status: 'running', createdAt: new Date().toISOString(), finishedAt: null, draftFix: null, draftAt: null };
	// The cases you judge are spread through the real ones, not bunched at the end.
	const yours = new Set(real.map((_, index) => index).sort(() => random() - 0.5).slice(0, Math.min(mix.you, real.length)));
	const runs: SkillEvalRun[] = cases.map((entry, position) => ({
		id: randomUUID(),
		evalId: item.id,
		position,
		caseId: entry.id,
		caseKind: entry.kind,
		grader: entry.kind === 'real' && yours.has(position - (cases.length - real.length)) ? 'you' : 'model',
		withSession: randomUUID(),
		withoutSession: randomUUID(),
		aIsWith: random() < 0.5,
		status: 'queued',
		verdict: null,
		reason: null,
		withPatch: null,
		withoutPatch: null,
		withCost: null,
		withoutCost: null,
		withActivated: null,
		judgeCost: null,
		error: null,
		startedAt: null,
		decidedAt: null,
	}));
	await saveEval(item, real, runs);
	announce({ kind: 'skill-evals', skill });
	void advanceSkillEvals().catch((error: unknown) => logProblem('warn', 'Skill replays could not move on', error));
	return item;
}

export async function stopSkillEval(id: string): Promise<void> {
	const item = await getEval(id);
	if (!item) throw new NotFoundError('Replay not found');
	await updateEval(id, { status: 'stopped', finishedAt: new Date().toISOString() });
	for (const run of await evalRuns(id)) {
		if (run.status !== 'running') continue;
		await updateEvalRun(run.id, { status: 'failed', error: 'Stopped' });
		await Promise.all([run.withSession, run.withoutSession].map((session) => stopSession(session).catch(() => undefined)));
	}
	announce({ kind: 'skill-evals', skill: item.skill });
}

/** You pick between A and B without knowing which had the skill. */
export async function judgeRunYourself(runId: string, pick: 'A' | 'B' | 'tie'): Promise<void> {
	const run = await getEvalRun(runId);
	if (!run) throw new NotFoundError('Replay not found');
	if (run.status !== 'waiting_you') throw new InvalidInputError('This pair is not waiting for you.');
	await updateEvalRun(runId, { status: 'done', verdict: verdictOf(pick, run.aIsWith), reason: pick === 'tie' ? 'You called it a tie.' : `You picked ${pick}.`, decidedAt: new Date().toISOString() });
	const item = await getEval(run.evalId);
	if (item) {
		announce({ kind: 'skill-evals', skill: item.skill });
		await finishIfDone(item);
	}
}

let advancing: Promise<void> | null = null;

/** Moves every running eval on by a step; the headless round calls it each minute. One round at a time. */
export function advanceSkillEvals(now = Date.now()): Promise<void> {
	advancing ??= (async () => {
		try {
			for (const item of await runningEvals()) {
				await advanceEval(item, now).catch(async (error: unknown) => logProblem('warn', `Replays of ${item.skill} could not move on`, error));
			}
		} finally {
			advancing = null;
		}
	})();
	return advancing;
}

async function advanceEval(item: SkillEval, now: number): Promise<void> {
	const runs = await evalRuns(item.id);
	const active = runs.find((run) => run.status === 'running' || run.status === 'judging');
	if (active) return settleRun(item, active, now);
	const next = runs.find((run) => run.status === 'queued');
	if (next) return startRun(item, next);
	await finishIfDone(item);
}

async function finishIfDone(item: SkillEval): Promise<void> {
	const runs = await evalRuns(item.id);
	if (item.status !== 'running' || runs.some((run) => !['done', 'failed'].includes(run.status))) return;
	await updateEval(item.id, { status: 'done', finishedAt: new Date().toISOString() });
	announce({ kind: 'skill-evals', skill: item.skill });
}

async function startRun(item: SkillEval, run: SkillEvalRun): Promise<void> {
	const fail = async (error: string) => {
		await updateEvalRun(run.id, { status: 'failed', error });
		announce({ kind: 'skill-evals', skill: item.skill });
	};
	const entry = await getEvalCase(run.caseId);
	if (!entry || !(await getProject(entry.projectId))) return fail('Its repository is gone.');
	const source = entry.sourceSessionId ? await getSessionRecord(entry.sourceSessionId) : null;
	const prompt = `${entry.prompt}\n\n${REPLAY_NOTE}`;
	await updateEvalRun(run.id, { status: 'running', startedAt: new Date().toISOString() });
	try {
		for (const [id, isWith] of [
			[run.withSession, true],
			[run.withoutSession, false],
		] as const) {
			// The title names the arm only as A or B, so the task list gives away nothing you are about to judge.
			await createSession({
				id,
				projectId: entry.projectId,
				baseSha: entry.baseSha ?? undefined,
				title: `Replay of ${item.skill} · ${run.position + 1}${isWith === run.aIsWith ? 'A' : 'B'}`,
				model: source?.model ?? undefined,
				reasoning: source?.reasoning ?? undefined,
				planMode: false,
			});
			await sendToAgent(id, prompt);
		}
	} catch (error) {
		return fail(error instanceof Error ? error.message : String(error));
	}
	announce({ kind: 'skill-evals', skill: item.skill });
}

async function armDone(id: string): Promise<boolean> {
	const record = await getSessionRecord(id);
	return !record || (!isWorking(id) && (record.lastReply !== null || record.failed));
}

async function settleRun(item: SkillEval, run: SkillEvalRun, now: number): Promise<void> {
	if (run.status === 'judging') return judgeRun(item, run);
	const timedOut = run.startedAt !== null && now - Date.parse(run.startedAt) > ARM_TIMEOUT_MS;
	const done = await Promise.all([armDone(run.withSession), armDone(run.withoutSession)]);
	if (!timedOut && !done.every(Boolean)) return;
	if (timedOut) await Promise.all([run.withSession, run.withoutSession].map((id) => stopAgent(id).catch(() => undefined)));
	const read = async (id: string) => {
		const [record, patch] = await Promise.all([getSessionRecord(id), changesView(id).then((view) => view.patch, () => '')]);
		return { cost: record?.usage.cost ?? 0, patch: patch.length > PATCH_CHARS ? `${patch.slice(0, PATCH_CHARS)}\n… (cut)` : patch };
	};
	const [withArm, withoutArm, events, pinned] = await Promise.all([read(run.withSession), read(run.withoutSession), listSkillEvents(run.withSession), alwaysOnSkills()]);
	const next = run.grader === 'you' ? 'waiting_you' : 'judging';
	await updateEvalRun(run.id, {
		status: next,
		withPatch: withArm.patch,
		withoutPatch: withoutArm.patch,
		withCost: withArm.cost,
		withoutCost: withoutArm.cost,
		// A pinned skill is in the with arm's system prompt from the start, so it is never activated by a call.
		withActivated: pinned.includes(item.skill) || events.some((event) => event.kind === 'activated' && event.skill === item.skill),
		...(timedOut ? { error: 'An arm ran past an hour and was stopped.' } : {}),
	});
	// The changes are kept above; the sandboxes are not needed to judge them.
	await Promise.all(
		[run.withSession, run.withoutSession].map(async (id) => {
			await stopSession(id).catch(() => undefined);
			await updateSession(id, { resolvedAt: new Date().toISOString() }).catch(() => undefined);
		}),
	);
	announce({ kind: 'skill-evals', skill: item.skill });
	if (next === 'judging') await judgeRun(item, (await getEvalRun(run.id))!);
}

const modelCalls = async (id: string) => (await taskUsage(id)).length;

async function judgeRun(item: SkillEval, run: SkillEvalRun): Promise<void> {
	const model = secondOpinionModel();
	if (!model) {
		await updateEvalRun(run.id, { status: 'waiting_you', error: 'No judge model, so this pair waits for you.' });
		announce({ kind: 'skill-evals', skill: item.skill });
		return;
	}
	const entry = await getEvalCase(run.caseId);
	const reference = entry?.sourcePrUrl
		? await getProviders()
				.git.pullRequestDiff(entry.sourcePrUrl)
				.then((patch) => labelledDiff(patch).text.slice(0, REFERENCE_CHARS), () => null)
		: null;
	const [withCalls, withoutCalls] = await Promise.all([modelCalls(run.withSession), modelCalls(run.withoutSession)]);
	const withArm: Arm = { patch: run.withPatch ?? '', cost: run.withCost ?? 0, calls: withCalls };
	const withoutArm: Arm = { patch: run.withoutPatch ?? '', cost: run.withoutCost ?? 0, calls: withoutCalls };
	try {
		const answer = await getProviders().text!.write({
			model,
			prompt: judgePrompt({ prompt: entry?.prompt ?? '', expectation: entry?.expectation ?? null, reference, a: run.aIsWith ? withArm : withoutArm, b: run.aIsWith ? withoutArm : withArm }),
			maxTokens: JUDGE_TOKENS,
			reasoning: textEffort(backgroundReasoning('secondOpinion')) ?? 'off',
			timeoutMs: JUDGE_MS,
		});
		void recordUsage(EVALS_USAGE, { inputTokens: answer.inputTokens, outputTokens: answer.outputTokens, cost: answer.cost }, model);
		const { pick, reason } = readJudgement(answer.text);
		await updateEvalRun(run.id, { status: 'done', verdict: verdictOf(pick, run.aIsWith), reason, judgeCost: answer.cost, decidedAt: new Date().toISOString() });
	} catch (error) {
		await updateEvalRun(run.id, { status: 'failed', error: `The judge could not answer: ${error instanceof Error ? error.message : String(error)}` });
	}
	announce({ kind: 'skill-evals', skill: item.skill });
	await finishIfDone(item);
}

export const draftPrompt = (skill: { name: string; description: string; instructions: string }, losses: Array<{ prompt: string; reason: string }>) =>
	[
		`The agent skill "${skill.name}" was tested: the same tasks ran with and without it, and a blind judge preferred the run without it, or found no difference, as often as not. Improve the skill so it helps on tasks like these.`,
		'',
		'<skill>',
		'---',
		`name: ${skill.name}`,
		`description: ${skill.description}`,
		'---',
		skill.instructions.slice(0, 40_000),
		'</skill>',
		'',
		'<pairs_it_did_not_win>',
		...losses.map((loss) => `Task: ${loss.prompt.slice(0, 600)}\nJudge: ${loss.reason}\n`),
		'</pairs_it_did_not_win>',
		'',
		'Write the whole revised SKILL.md, frontmatter included, and nothing else. Keep what works; cut instructions that pull the agent off the task; make the description say precisely when to use it, so it is picked only where it helps.',
	].join('\n');

/** For a weak skill: a revised SKILL.md drafted from the pairs it did not win, kept on the eval for you to copy. */
export async function draftSkillFix(evalId: string): Promise<string> {
	const item = await getEval(evalId);
	if (!item) throw new NotFoundError('Replay not found');
	const model = secondOpinionModel();
	if (!model) throw new InvalidInputError('Drafting a fix needs the Second opinion model: turn it on in Settings › General › Background models.');
	const runs = await evalRuns(evalId);
	const losses = runs.filter((run) => run.status === 'done' && run.verdict !== 'with');
	if (!losses.length) throw new InvalidInputError(`${item.skill} won every pair it was judged on; there is nothing to fix.`);
	const skill = await sessionSkill(runs[0]!.withSession, item.skill);
	if (!skill) throw new InvalidInputError(`${item.skill} is no longer offered, so there is nothing to revise.`);
	const prompts = new Map((await evalCasesFor(item.skill)).map((entry) => [entry.id, entry.prompt]));
	const answer = await getProviders().text!.write({
		model,
		prompt: draftPrompt(skill, losses.map((run) => ({ prompt: prompts.get(run.caseId) ?? '', reason: run.reason ?? '' }))),
		maxTokens: DRAFT_TOKENS,
		reasoning: textEffort(backgroundReasoning('secondOpinion')) ?? 'off',
		timeoutMs: JUDGE_MS,
	});
	void recordUsage(EVALS_USAGE, { inputTokens: answer.inputTokens, outputTokens: answer.outputTokens, cost: answer.cost }, model);
	const draft = answer.text.trim().replace(/^```(?:markdown|md)?\n([\s\S]*)\n```$/, '$1');
	if (!draft) throw new Error('The model wrote no draft. Try again.');
	await updateEval(evalId, { draftFix: draft, draftAt: new Date().toISOString() });
	announce({ kind: 'skill-evals', skill: item.skill });
	return draft;
}
