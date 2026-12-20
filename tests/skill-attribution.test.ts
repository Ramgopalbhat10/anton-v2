import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

const dir = mkdtempSync(path.join(os.tmpdir(), 'anton-skill-attribution-'));
process.env.ANTON_DATA_DIR = path.join(dir, 'data');
after(() => rmSync(dir, { recursive: true, force: true }));

const { attributeLines, attributeSkills, diffAdditions } = await import('../src/services/insights/skill-attribution.ts');
const { buildSkillInsights, LIFT_MIN_TASKS, weekOf } = await import('../src/services/insights/skill-insights.ts');
const { lineHash, summarizeSkillUsage } = await import('../src/services/insights/skill-usage.ts');
const { saveSkillEvents, skillPrLinksFor } = await import('../src/db/skill-events.ts');
const { recordPullRequest, setPullRequestState } = await import('../src/db/pull-requests.ts');
const { setProviders } = await import('../src/providers/index.ts');
type SkillEvent = import('../src/db/skill-events.ts').SkillEvent;
type SkillPrLink = import('../src/db/skill-events.ts').SkillPrLink;

let seq = 0;
function event(fields: Partial<SkillEvent> & Pick<SkillEvent, 'kind'>): SkillEvent {
	return { id: `e${++seq}`, sessionId: 't1', submissionId: null, lane: 'main', skill: null, version: null, trigger: null, toolCallId: null, path: null, added: null, removed: null, ok: null, detail: null, at: `2026-12-10T00:00:${String(seq % 60).padStart(2, '0')}.000Z`, ...fields };
}
const change = (filePath: string, lines: string[], skills: string[], extra: Partial<SkillEvent> = {}) =>
	event({ kind: 'file_change', path: filePath, added: lines.length, detail: { skills, hashes: lines.map(lineHash).filter((hash): hash is string => Boolean(hash)) }, ...extra });

test('diffAdditions reads added lines by file and leaves deleted files out', () => {
	const patch = [
		'diff --git a/src/a.ts b/src/a.ts',
		'--- a/src/a.ts',
		'+++ b/src/a.ts',
		'@@ -1,2 +1,3 @@',
		' same',
		'+added one',
		'-removed',
		'+added two',
		'diff --git a/old.ts b/old.ts',
		'--- a/old.ts',
		'+++ /dev/null',
		'@@ -1 +0,0 @@',
		'-gone',
	].join('\n');
	assert.deepEqual([...diffAdditions(patch)], [['src/a.ts', ['added one', 'added two']]]);
});

test('attributeLines credits each surviving line to the skills active when it was last written', () => {
	const events = [
		change('/workspace/repo/src/a.ts', ['const fromTdd = 1;', 'shared line here'], ['tdd']),
		change('src/a.ts', ['shared line here', 'const fromBoth = 2;'], ['tdd', 'design']),
		change('src/b.ts', [], ['design'], { detail: { skills: ['design'] } }),
	];
	const additions = new Map([
		['src/a.ts', ['const fromTdd = 1;', '  shared line here', 'const fromBoth = 2;', 'const byPerson = 3;', '}']],
		['src/b.ts', ['const loose = 4;', 'const loose2 = 5;']],
	]);
	const { total, credits } = attributeLines(events, additions);
	assert.equal(total, 6, 'the lone brace counts for no one');
	const by = Object.fromEntries(credits.map((item) => [item.skill, item]));
	assert.equal(by.tdd!.lines, 2);
	assert.equal(by.design!.lines, 3, 'one shared line and two lines credited by file in a change kept without hashes');
	assert.equal(by.design!.byFile, true);
	assert.equal(by['']!.lines, 1);
	assert.equal(by.tdd!.files, 1);
});

test('attributeSkills writes credits for a merged pull request and clears them when it reopens', async () => {
	const url = 'https://github.com/acme/api/pull/7';
	await saveSkillEvents([
		event({ sessionId: 'task-a', kind: 'activated', skill: 'tdd', version: 'v1', trigger: 'user_named' }),
		change('src/a.ts', ['const one = 1;', 'const two = 2;'], ['tdd'], { sessionId: 'task-a' }),
	]);
	await recordPullRequest({ url, sessionId: 'task-a', repo: 'acme/api', number: 7, title: 'Add numbers', head: 'feature', base: 'main', state: 'open' });
	await setPullRequestState(url, 'merged', '2026-12-11T00:00:00.000Z');
	setProviders({ git: { pullRequestDiff: async () => '+++ b/src/a.ts\n+const one = 1;\n+const two = 2;\n+const mine = 3;\n+const mine2 = 4;' } } as never);
	const links = await attributeSkills(url);
	assert.deepEqual(
		links.map((link: SkillPrLink) => [link.skill, link.lines, link.share, link.version, link.outcome, link.decidedAt]),
		[
			['tdd', 2, 0.5, 'v1', 'merged', '2026-12-11T00:00:00.000Z'],
			['', 2, 0.5, null, 'merged', '2026-12-11T00:00:00.000Z'],
		],
	);
	assert.equal((await skillPrLinksFor(url)).length, 2);
	await setPullRequestState(url, 'open');
	await attributeSkills(url);
	assert.deepEqual(await skillPrLinksFor(url), []);
});

test('the task card shows each skill its share of the latest merged pull request', () => {
	const events = [event({ kind: 'activated', skill: 'tdd', trigger: 'agent_chose' }), event({ kind: 'activated', skill: 'pdf', trigger: 'agent_chose' })];
	const link = (skill: string, share: number, decidedAt: string) => ({ skill, share, outcome: 'merged' as const, decidedAt });
	const usage = summarizeSkillUsage(events, [link('tdd', 0.2, '2026-12-01T00:00:00Z'), link('tdd', 0.6, '2026-12-05T00:00:00Z')]);
	assert.deepEqual(usage.map((item) => [item.skill, item.mergedShare]), [['pdf', 0], ['tdd', 0.6]]);
	assert.equal(summarizeSkillUsage(events)[0]!.mergedShare, null);
});

test('insights rank by build credit, count requests followed, hold lift back on few tasks, and list dormant skills', () => {
	const now = new Date('2026-12-19T00:00:00Z');
	const at = '2026-12-15T10:00:00.000Z';
	const events: SkillEvent[] = [];
	for (const task of ['t1', 't2', 't3']) {
		events.push(event({ sessionId: task, kind: 'offered', skill: 'tdd', at }), event({ sessionId: task, kind: 'offered', skill: 'design', at }), event({ sessionId: task, kind: 'offered', skill: 'sleepy', at }));
	}
	events.push(
		event({ sessionId: 't1', kind: 'requested', skill: 'tdd', trigger: 'user_named', at }),
		event({ sessionId: 't1', kind: 'activated', skill: 'tdd', version: 'v1', trigger: 'user_named', at: '2026-12-15T10:00:01.000Z' }),
		event({ sessionId: 't1', kind: 'activated', skill: 'design', version: 'd1', trigger: 'agent_chose', at: '2026-12-15T10:00:02.000Z' }),
		event({ sessionId: 't2', kind: 'activated', skill: 'design', version: 'd1', trigger: 'agent_chose', at }),
		event({ sessionId: 't2', kind: 'requested', skill: 'tdd', trigger: 'user_named', at }),
		event({ sessionId: 't1', kind: 'problem_reported', detail: { skills: ['design'], text: 'npm is missing' }, at }),
	);
	const link = (prUrl: string, sessionId: string, skill: string, share: number, outcome: 'merged' | 'closed' = 'merged'): SkillPrLink => ({ prUrl, skill, version: skill === 'tdd' ? 'v1' : 'd1', sessionId, repo: 'acme/api', outcome, lines: Math.round(share * 100), share, files: 1, byFile: false, spend: 0, decidedAt: '2026-12-16T00:00:00.000Z' });
	const links = [link('pr1', 't1', 'tdd', 0.6), link('pr1', 't1', 'design', 0.3), link('pr1', 't1', '', 0.1), link('pr2', 't2', 'design', 0.9, 'closed')];
	const pulls = [
		{ url: 'pr1', sessionId: 't1', repo: 'acme/api', number: 1, title: 'One', head: 'h', base: 'main', state: 'merged' as const, openedAt: at, mergedAt: at },
		{ url: 'pr2', sessionId: 't2', repo: 'acme/api', number: 2, title: 'Two', head: 'h', base: 'main', state: 'closed' as const, openedAt: at, mergedAt: null },
	];
	const { insights, detail } = buildSkillInsights({ events, links, pulls, findings: new Map([['pr1', 2]]), repos: new Map([['t1', 'acme/api'], ['t2', 'acme/web']]), versions: [{ hash: 'v1', name: 'tdd', source: 'repo', origin: 'x', firstSeen: at, listingTokens: 25, bodyTokens: 800 }, { hash: 's1', name: 'sleepy', source: 'installed', origin: 'installed', firstSeen: at, listingTokens: 40, bodyTokens: 300 }], usage: [], calls: new Map([['t1', 4], ['t2', 2], ['t3', 5]]), now, days: 30 });
	assert.deepEqual(insights.skills.map((row) => [row.skill, row.mergedPrs, row.credit, row.mergedShaped, row.tasksUsing, row.tasksOffered]), [
		['design', 1, 0.3, 1, 2, 3],
		['tdd', 1, 0.6, 1, 1, 3],
	], 'ranked by merged pull requests counted whole, then by tasks');
	const tdd = insights.skills[1]!;
	assert.deepEqual(tdd.requests, { hits: 1, of: 2 });
	assert.equal(tdd.source, 'repo');
	assert.equal(tdd.severeFindings, 2);
	assert.equal(tdd.lift.value, null, `held back below ${LIFT_MIN_TASKS} tasks`);
	assert.deepEqual(tdd.lift.used, { hits: 1, of: 1 });
	const design = insights.skills[0]!;
	assert.equal(design.repos, 2);
	assert.deepEqual(design.repoNames, ['acme/api', 'acme/web']);
	assert.deepEqual(tdd.repoNames, ['acme/api']);
	assert.deepEqual(design.coUsed, ['tdd']);
	assert.equal(design.closedShaped, 1);
	assert.equal(design.problems, 1);
	assert.equal(tdd.loadTokens, 800);
	assert.equal(tdd.idleListingTokens, 25 * (2 + 5), 'its line rode along on every call of the tasks that never used it');
	assert.deepEqual(insights.dormant, [{ skill: 'sleepy', source: 'installed', tasksOffered: 3, listingTokens: 40, idleListingTokens: 40 * 11 }]);
	assert.deepEqual({ ...insights.totals, credit: Math.round(insights.totals.credit * 10) / 10 }, { tasks: 3, tasksWithSkills: 2, mergedPrs: 1, mergedWithSkills: 1, credit: 0.9, spend: 0, idleListingTokens: 25 * 7 + 40 * 11 });
	const one = detail('design');
	assert.deepEqual(one.funnel, { offered: 3, requested: 0, invoked: 2, used: 0, shaped: 1 });
	assert.deepEqual(one.pulls.map((pull) => [pull.title, pull.outcome]).sort(), [['One', 'merged'], ['Two', 'closed']], 'every decided pull request of a task that loaded it');
	assert.deepEqual(one.problems.map((problem) => problem.text), ['npm is missing']);
	assert.equal(one.weekly.at(-1)!.week, weekOf('2026-12-16T00:00:00.000Z'));
});
