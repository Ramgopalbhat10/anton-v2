import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_RULE, gateStatus, globTest, normalizeRule, type PullFacts, ruleFor, ruleSkips, shadowVerdict } from '../src/core/review-rules.ts';
import { insightRow, shadowInsight } from '../src/services/git/review-insights.ts';
import type { ReviewRun } from '../src/db/review-runs.ts';
import type { FindingRecord } from '../src/db/review-findings.ts';

const facts = (change: Partial<PullFacts> = {}): PullFacts => ({ own: true, author: 'anton', draft: false, labels: [], paths: ['src/app.ts'], reviews: 0, spent: 0, ...change });

test('globs match paths the way a person writes them', () => {
	assert.ok(globTest('src/**').test('src/a/b.ts'));
	assert.ok(globTest('src/**/*.sql').test('src/db/m/1.sql'));
	assert.ok(globTest('src/**/*.sql').test('src/1.sql'), '** also matches no folder');
	assert.ok(!globTest('src/*.ts').test('src/a/b.ts'), '* stays inside one folder');
	assert.ok(globTest('*.md').test('docs/guide.md'), 'a name with no slash matches in any folder');
	assert.ok(globTest('migrations').test('db/migrations/1.sql'), 'a folder matches what is under it');
	assert.ok(!globTest('src/app.ts').test('lib/src/app.ts'), 'a path with a slash starts at the root');
});

test('a rule says why it leaves a pull request alone', () => {
	assert.equal(ruleSkips(DEFAULT_RULE, facts()), null);
	assert.match(ruleSkips({ ...DEFAULT_RULE, own: false }, facts())!, /own pull requests are off/);
	assert.match(ruleSkips(DEFAULT_RULE, facts({ own: false, author: 'grace' }))!, /others' pull requests are off/);
	const others = { ...DEFAULT_RULE, others: true, authors: ['@Grace'] };
	assert.equal(ruleSkips(normalizeRule(others), facts({ own: false, author: 'grace' })), null, 'authors match without the @ and whatever their case');
	assert.match(ruleSkips(normalizeRule(others), facts({ own: false, author: 'linus' }))!, /linus is not one/);
	assert.match(ruleSkips(DEFAULT_RULE, facts({ draft: true }))!, /draft/);
	assert.match(ruleSkips({ ...DEFAULT_RULE, skipLabels: ['WIP'] }, facts({ labels: ['wip'] }))!, /labelled WIP/);
	assert.match(ruleSkips({ ...DEFAULT_RULE, labels: ['review'] }, facts({ labels: ['bug'] }))!, /none of the labels/);
	assert.equal(ruleSkips({ ...DEFAULT_RULE, labels: ['review'] }, facts({ labels: null })), null, 'labels not read are not held against it');
	assert.match(ruleSkips({ ...DEFAULT_RULE, paths: ['db/**'] }, facts())!, /none of the paths/);
	assert.match(ruleSkips({ ...DEFAULT_RULE, maxReviews: 1 }, facts({ reviews: 1 }))!, /reviewed once already/);
	assert.match(ruleSkips({ ...DEFAULT_RULE, spendCap: 1 }, facts({ spent: 1.2 }))!, /\$1\.20, past the \$1\.00 cap/);
});

test('rules are held to their shape, and a repository falls back to the default', () => {
	const rule = normalizeRule({ maxReviews: 99, spendCap: 0, paths: [' src/** ', 'src/**', ''], gateAt: 'nope' as never });
	assert.equal(rule.maxReviews, 10);
	assert.equal(rule.spendCap, null, 'a cap of nothing is no cap');
	assert.deepEqual(rule.paths, ['src/**']);
	assert.equal(rule.gateAt, 'high');
	const rules = { default: DEFAULT_RULE, repos: { 'acme/web': { ...DEFAULT_RULE, own: false } } };
	assert.equal(ruleFor(rules, 'Acme/Web').own, false);
	assert.equal(ruleFor(rules, 'acme/api').own, true);
});

test('the gate fails only on findings at its level or worse', () => {
	assert.equal(gateStatus({ gateAt: 'high' }, { running: true, open: ['critical'] }).state, 'pending');
	assert.deepEqual(gateStatus({ gateAt: 'high' }, { running: false, open: ['medium', 'low'] }), { state: 'success', description: 'No high or worse findings open; 2 lesser.' });
	assert.deepEqual(gateStatus({ gateAt: 'critical' }, { running: false, open: ['critical', 'critical'] }), { state: 'failure', description: '2 critical findings are open.' });
});

test('shadow approval would approve a clean head only, and is measured against what merged', () => {
	assert.deepEqual(shadowVerdict({ open: ['low'], checksFailed: 0, conflicts: false, draft: false }), { approve: true, reasons: [] });
	assert.deepEqual(shadowVerdict({ open: ['medium', 'high'], checksFailed: 1, conflicts: true, draft: false }).reasons, ['2 open findings of medium or worse', '1 failing check', 'merge conflicts']);
	const run = (prUrl: string, head: string, approve: boolean, postedAt = '2026-11-01T00:00:00Z'): ReviewRun => ({
		id: `${prUrl}${head}`, sessionId: 's', repo: 'acme/web', prUrl, head, model: 'm', automatic: true, startedAt: postedAt, postedAt, findings: 0, flags: 0, cost: 0.2, verdict: { approve, reasons: [] },
	});
	const merged = (headSha: string) => ({ state: 'merged' as const, createdAt: '2026-11-01T00:00:00Z', mergedAt: '2026-11-01T12:00:00Z', headSha });
	const pulls = new Map([
		['a', merged('h1')],
		['b', merged('h3')],
		['c', merged('h1')],
		['d', null],
	]);
	const runs = [run('a', 'h0', false, '2026-11-01T00:00:00Z'), run('a', 'h1', true, '2026-11-02T00:00:00Z'), run('b', 'h2', true), run('c', 'h1', false), run('d', 'h1', true)];
	assert.deepEqual(shadowInsight(runs, pulls), { verdicts: 4, wouldApprove: 3, mergedAsIs: 1, changedAfter: 1, heldBack: 1 });

	const finding = (status: FindingRecord['status'], kind: FindingRecord['kind'] = 'bug') => ({ status, kind, prUrl: 'a' }) as FindingRecord;
	const row = insightRow('acme/web', runs.slice(0, 2), [finding('fixed'), finding('fixed'), finding('invalid'), finding('open'), finding('open', 'fyi')], pulls);
	assert.equal(row.findings, 4, 'flags are not bugs');
	assert.equal(row.precision, 0.667);
	assert.equal(row.costPerReview, 0.2);
	assert.equal(row.costPerFixed, 0.2);
	assert.equal(row.mergeHours, 12);
});
