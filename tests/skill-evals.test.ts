import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

const dir = mkdtempSync(path.join(os.tmpdir(), 'anton-skill-evals-'));
process.env.ANTON_DATA_DIR = path.join(dir, 'data');
after(() => rmSync(dir, { recursive: true, force: true }));

const { evalMix, judgePrompt, readJudgement, realCandidates, summarizeRuns, verdictOf, WEAK_MIN_JUDGED } = await import('../src/services/insights/skill-evals.ts');
const { evalArmSessions, evalSkillsFor, isEvalArm, saveEval } = await import('../src/db/skill-evals.ts');
const { savePlugin } = await import('../src/db/plugins.ts');
const { insertSession } = await import('../src/db/sessions.ts');
const { offeredSkills, primeSkills, skillsFor } = await import('../src/services/settings/plugins.ts');
type SkillPrLink = import('../src/db/skill-events.ts').SkillPrLink;
type SkillEvalRun = import('../src/db/skill-evals.ts').SkillEvalRun;

test('the mix follows Uber’s: a golden case when you wrote one, about 15% for you, the rest judged by the model', () => {
	assert.deepEqual(evalMix(10, 0), { golden: 0, real: 10, you: 2 });
	assert.deepEqual(evalMix(10, 3), { golden: 1, real: 9, you: 2 });
	assert.deepEqual(evalMix(4, 1), { golden: 1, real: 3, you: 1 });
	assert.deepEqual(evalMix(4, 0), { golden: 0, real: 4, you: 1 });
	assert.deepEqual(evalMix(6, 9), { golden: 1, real: 5, you: 1 });
});

test('real cases are merged pull requests the skill wrote part of, the ones that drew serious findings first, one per task', () => {
	const link = (prUrl: string, sessionId: string, share: number, fields: Partial<SkillPrLink> = {}): SkillPrLink => ({
		prUrl, skill: 'tdd', version: 'v', sessionId, repo: 'acme/api', outcome: 'merged', lines: 10, share, files: 1, byFile: false, spend: 0, decidedAt: '2026-12-01T00:00:00Z', ...fields,
	});
	const links = [
		link('pr1', 't1', 0.9),
		link('pr2', 't2', 0.2),
		link('pr3', 't3', 0.5),
		link('pr4', 't1', 0.3),
		link('pr5', 't5', 0.8, { outcome: 'closed' }),
		link('pr6', 't6', 0.8, { skill: 'pdf' }),
		link('pr7', 't7', 0.8, { lines: 0 }),
	];
	assert.deepEqual(realCandidates(links, 'tdd', new Map([['pr2', 3], ['pr3', 1]])).map((item) => item.prUrl), ['pr2', 'pr1', 'pr3']);
});

test('the judge sees only A and B; its pick maps back to the arm with or without the skill', () => {
	const prompt = judgePrompt({ prompt: 'Add retries', expectation: null, reference: '+retry()', a: { patch: '+a', cost: 1, calls: 3 }, b: { patch: '+b', cost: 2, calls: 5 } });
	assert.doesNotMatch(prompt, /skill|with(out)? it/i);
	assert.match(prompt, /<reference>\n\+retry\(\)/);
	assert.deepEqual(readJudgement('Sure. {"winner": "B", "reason": "B handles the timeout."}'), { pick: 'B', reason: 'B handles the timeout.' });
	assert.equal(readJudgement('{"winner": "both"}').pick, 'tie');
	assert.throws(() => readJudgement('no json'));
	assert.equal(verdictOf('A', true), 'with');
	assert.equal(verdictOf('A', false), 'without');
	assert.equal(verdictOf('B', false), 'with');
	assert.equal(verdictOf('tie', true), 'tie');
});

test(`a skill that wins no more pairs than it loses, over ${WEAK_MIN_JUDGED} or more, is weak`, () => {
	const run = (verdict: SkillEvalRun['verdict'], fields: Partial<SkillEvalRun> = {}): SkillEvalRun => ({
		id: `r${Math.random()}`, evalId: 'e', position: 0, caseId: 'c', caseKind: 'real', grader: 'model', withSession: 'w', withoutSession: 'o', aIsWith: true,
		status: verdict ? 'done' : 'waiting_you', verdict, reason: null, withPatch: '', withoutPatch: '', withCost: 2, withoutCost: 1, withActivated: true, judgeCost: 0.01, error: null, startedAt: null, decidedAt: null, ...fields,
	});
	const summary = summarizeRuns([run('with'), run('without'), run('tie', { withActivated: false }), run(null)]);
	assert.deepEqual(summary, { judged: 3, withWins: 1, withoutWins: 1, ties: 1, activated: 3, finished: 4, costWith: 8, costWithout: 4, weak: true });
	assert.equal(summarizeRuns([run('with'), run('with'), run('without')]).weak, false);
	assert.equal(summarizeRuns([run('without'), run('without')]).weak, false, 'too few pairs to say');
});

test('the arm without the skill is never offered it; replays are known and kept apart', async () => {
	await savePlugin({
		id: 'kit',
		name: 'kit',
		description: 'Two skills.',
		source: { repo: 'acme/skills', path: '', ref: null },
		sha: 'abc',
		marketplace: null,
		pick: null,
		skills: [
			{ name: 'tdd', description: 'Tests first.', instructions: 'Write the test first.', files: {}, folder: 'tdd', omitted: [] },
			{ name: 'pdf', description: 'PDFs.', instructions: 'Read PDFs.', files: {}, folder: 'pdf', omitted: [] },
		],
		mcpServers: [],
		skipped: [],
	});
	const chat = (id: string) => insertSession({ id, projectId: null as never, title: id, model: 'x', reasoning: null, branch: '', baseBranch: '', baseSha: '', planMode: false });
	await saveEval(
		{ id: 'e1', skill: 'tdd', status: 'running', createdAt: new Date().toISOString(), finishedAt: null, draftFix: null, draftAt: null },
		[],
		[{ id: 'r1', evalId: 'e1', position: 0, caseId: 'c1', caseKind: 'golden', grader: 'model', withSession: 'arm-with', withoutSession: 'arm-without', aIsWith: false, status: 'queued', verdict: null, reason: null, withPatch: null, withoutPatch: null, withCost: null, withoutCost: null, withActivated: null, judgeCost: null, error: null, startedAt: null, decidedAt: null }],
	);
	await chat('arm-with');
	await chat('arm-without');
	await chat('ordinary');
	await Promise.all(['arm-with', 'arm-without', 'ordinary'].map((id) => primeSkills(id)));
	assert.deepEqual(skillsFor('arm-with', false).map((skill) => skill.name), ['tdd', 'pdf']);
	assert.deepEqual(skillsFor('arm-without', false).map((skill) => skill.name), ['pdf']);
	assert.deepEqual(offeredSkills('arm-without').map((skill) => skill.name), ['pdf']);
	assert.deepEqual(await evalSkillsFor('arm-without'), { withheld: ['tdd'], tested: undefined });
	assert.deepEqual(await evalSkillsFor('arm-with'), { withheld: [], tested: 'tdd' });
	assert.deepEqual(await evalSkillsFor('ordinary'), { withheld: [], tested: undefined });
	assert.equal(await isEvalArm('arm-with'), true);
	assert.equal(await isEvalArm('ordinary'), false);
	assert.deepEqual([...(await evalArmSessions())].sort(), ['arm-with', 'arm-without']);
});
