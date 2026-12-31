import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, beforeEach, test } from 'node:test';
import { createClient } from '@libsql/client';
import type { GitHost, ModelCatalog, ModelInfo } from '../src/core/ports.ts';

const dir = mkdtempSync(path.join(os.tmpdir(), 'anton-spaces-'));
process.env.ANTON_DATA_DIR = path.join(dir, 'data');
after(() => rmSync(dir, { recursive: true, force: true }));

const fakeHost = {
	name: 'fake',
	getRepo: async (fullName: string) => ({ fullName, defaultBranch: 'main', private: false }),
	listBranches: async () => ['main'],
	resolveRef: async () => 'sha-main',
	tree: async () => ['README.md'],
	file: async () => new TextEncoder().encode('# demo\n'),
	cloneUrl: () => '',
	gitAuthEnv: () => ({}),
	accountName: async () => 'Ada Lovelace',
	listRepos: async () => ['acme/api', 'acme/web'],
	searchRepos: async () => [],
	searchFiles: async () => [],
} as unknown as GitHost;

const model = (id: string): ModelInfo => ({
	id,
	name: id,
	vendor: 'Test',
	description: '',
	createdAt: 0,
	contextLength: 128_000,
	maxOutput: null,
	price: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	vision: false,
	reasoning: ['low', 'high'],
	defaultReasoning: 'high',
});
const fakeCatalog: ModelCatalog = { name: 'fake', list: async () => [model('openrouter/test/cheap'), model('openrouter/test/strong')] };

const { useDatabase } = await import('../src/db/client.ts');
const { setProviders } = await import('../src/providers/index.ts');
const { diskStore } = await import('../src/providers/disk/store.ts');
const { localSandboxProvider } = await import('../src/providers/local/sandbox.ts');
const { addProject } = await import('../src/services/projects/projects.ts');
const { setAgentDelivery } = await import('../src/services/tasks/agent-runner.ts');
const { recordAgentEvent } = await import('../src/services/tasks/activity.ts');
const spaces = await import('../src/services/projects/spaces.ts');
const reports = await import('../src/services/projects/thread-reports.ts');
const { savePullRequestStatus } = await import('../src/services/git/pr-status.ts');
const files = await import('../src/services/projects/space-files.ts');
const { stateBlock } = await import('../src/services/projects/coordinator.ts');
const sessions = await import('../src/services/tasks/sessions.ts');
const { updateSession, getSessionRecord } = await import('../src/db/sessions.ts');
const automations = await import('../src/services/automations/automations.ts');
/** A routine's schedule in the tests: every day at 9:00 on the UTC clock. */
const DAILY = { frequency: 'daily', time: '09:00', timeZone: 'UTC' } as const;

useDatabase(createClient({ url: `file:${path.join(dir, 'anton.db')}` }));
setProviders({ sandbox: localSandboxProvider(path.join(dir, 'data')), store: diskStore(path.join(dir, 'data', 'objects')), git: fakeHost, models: fakeCatalog });

/** Messages Anton sent to threads' agents, and to coordinators. */
const toThreads: Array<{ id: string; text: string }> = [];
const toCoordinator: Array<{ id: string; text: string }> = [];
// The runtime picks each message up and settles its reply, as a thread is counted working until it does; the tests end replies with `threadFinished`.
/** Set to hold every message at the runtime's door until it resolves, as an agent's setup can take seconds. */
let holdDelivery: Promise<void> | null = null;
setAgentDelivery(async (id, text) => {
	await holdDelivery;
	toThreads.push({ id, text });
	const submissionId = `sub-${toThreads.length}`;
	recordAgentEvent({ type: 'submission_running', instanceId: id, submissionId });
	recordAgentEvent({ type: 'submission_settled', instanceId: id, submissionId });
});
setAgentDelivery(async (id, text) => void toCoordinator.push({ id, text }), 'coordinator');

beforeEach(() => {
	toThreads.length = 0;
	toCoordinator.length = 0;
});

const api = await addProject('acme/api');
const web = await addProject('acme/web');

test('a project needs a name, and only known repositories', async () => {
	await assert.rejects(() => spaces.createSpace({ name: ' ', repoIds: [api.id] }), /Name the project/);
	await assert.rejects(() => spaces.createSpace({ name: 'Nothing', repoIds: ['proj_missing'] }), /repository/);
	const space = await spaces.createSpace({ name: 'Billing', goal: 'Ship billing v2', repoIds: [api.id] });
	assert.equal(space.maxParallel, 3);
	assert.equal(space.autonomy, 'start');
	assert.deepEqual(
		space.repos.map((repo) => repo.repoFullName),
		['acme/api'],
	);
	const edited = await spaces.editSpace(space.id, { repoIds: [api.id, web.id], coordinatorModel: 'openrouter/test/cheap' });
	assert.equal(edited.repos.length, 2);
	await assert.rejects(() => spaces.editSpace(space.id, { coordinatorModel: 'openrouter/none/such' }), /Unknown model/);
	await assert.rejects(() => spaces.editSpace(space.id, { repoIds: ['proj_missing'] }), /repository/);
	assert.deepEqual((await spaces.editSpace(space.id, { repoIds: [] })).repos, [], 'the last repository can be removed');

	// Each helper agent can have its own model for the project's threads; an unset one follows Settings › General.
	const helpers = await spaces.editSpace(space.id, {
		agentModels: { explorer: { model: 'openrouter/test/cheap', reasoning: 'low' }, tester: null, browser: null, computer: null, reviewer: null, prePushReviewer: null },
	});
	assert.deepEqual(helpers.agentModels.explorer, { model: 'openrouter/test/cheap', reasoning: 'low' });
	assert.equal(helpers.agentModels.tester, null);
	await assert.rejects(
		() => spaces.editSpace(space.id, { agentModels: { explorer: null, tester: { model: 'openrouter/none/such', reasoning: null }, browser: null, computer: null, reviewer: null, prePushReviewer: null } }),
		/Unknown model/,
	);
	assert.equal((await spaces.spaceView(space.id)).agentModels.explorer?.model, 'openrouter/test/cheap', 'it is stored');
});

test("a project's threads run their helper agents on the project's models, else Settings › General's, else the thread's", async () => {
	const { primeAgent, helperModelFor } = await import('../src/services/tasks/agent-runner.ts');
	const { generalSettings, setGeneralSettings } = await import('../src/services/models/general.ts');
	const before = await generalSettings();
	try {
		const space = await spaces.createSpace({ name: 'Helpers', repoIds: [api.id] });
		const thread = await spaces.startThread(space.id, { title: 'Work', brief: 'Do work' });
		assert.equal(helperModelFor(thread.id, 'explorer'), null, 'nothing chosen anywhere: the thread’s own model');

		await spaces.editSpace(space.id, {
			agentModels: { explorer: { model: 'openrouter/test/cheap', reasoning: 'low' }, tester: null, browser: null, computer: null, reviewer: null, prePushReviewer: null },
		});
		await primeAgent(thread.id);
		assert.deepEqual(helperModelFor(thread.id, 'explorer'), { model: 'openrouter/test/cheap', reasoning: 'low' }, "the project's own choice");
		// A helper the project leaves alone follows Settings › General; a level unset there runs the model's default.
		await setGeneralSettings({ ...before, agentModels: { explorer: null, tester: { model: 'openrouter/test/strong', reasoning: null }, browser: null, computer: null, reviewer: null, prePushReviewer: null } });
		await primeAgent(thread.id);
		assert.deepEqual(helperModelFor(thread.id, 'tester'), { model: 'openrouter/test/strong', reasoning: 'high' });
		// A task of its own, not a thread, sees only the global choice.
		const loose = await sessions.createSession({ projectId: api.id, title: 'Loose' });
		await primeAgent(loose.id);
		assert.equal(helperModelFor(loose.id, 'explorer'), null);
		assert.deepEqual(helperModelFor(loose.id, 'tester'), { model: 'openrouter/test/strong', reasoning: 'high' });
	} finally {
		await setGeneralSettings(before);
	}
});

test('the pre-push reviewer runs on its own model, else on the Reviewer\'s', async () => {
	const { primeAgent, helperModelFor } = await import('../src/services/tasks/agent-runner.ts');
	const { generalSettings, setGeneralSettings } = await import('../src/services/models/general.ts');
	const before = await generalSettings();
	const none = { explorer: null, tester: null, browser: null, computer: null, reviewer: null, prePushReviewer: null };
	try {
		const space = await spaces.createSpace({ name: 'Pre-push', repoIds: [api.id] });
		const thread = await spaces.startThread(space.id, { title: 'Work', brief: 'Do work' });
		await setGeneralSettings({ ...before, agentModels: { ...none, reviewer: { model: 'openrouter/test/strong', reasoning: null } } });
		await primeAgent(thread.id);
		assert.equal(helperModelFor(thread.id, 'prePushReviewer')?.model, 'openrouter/test/strong', "unset, it follows the Reviewer as before");

		await setGeneralSettings({ ...before, agentModels: { ...none, reviewer: { model: 'openrouter/test/strong', reasoning: null }, prePushReviewer: { model: 'openrouter/test/cheap', reasoning: 'low' } } });
		await primeAgent(thread.id);
		assert.deepEqual(helperModelFor(thread.id, 'prePushReviewer'), { model: 'openrouter/test/cheap', reasoning: 'low' });
		assert.equal(helperModelFor(thread.id, 'reviewer')?.model, 'openrouter/test/strong', 'the pull request review keeps its own');

		// A project's Reviewer is still a fallback when nothing picks a pre-push model.
		await setGeneralSettings({ ...before, agentModels: none });
		await spaces.editSpace(space.id, { agentModels: { ...none, reviewer: { model: 'openrouter/test/cheap', reasoning: null } } });
		await primeAgent(thread.id);
		assert.equal(helperModelFor(thread.id, 'prePushReviewer')?.model, 'openrouter/test/cheap');
	} finally {
		await setGeneralSettings(before);
	}
});

test('a project without repositories starts its threads as chats', async () => {
	const space = await spaces.createSpace({ name: 'Research', goal: 'Compare vendors' });
	assert.deepEqual(space.repos, []);
	const thread = await spaces.startThread(space.id, { title: 'Pricing', brief: 'Compare the pricing pages', planMode: true });
	assert.equal(thread.projectId, null);
	assert.equal(thread.repo, '');
	assert.equal(thread.spaceId, space.id);
	assert.equal(thread.planMode, false, 'a chat has no code to plan');
	assert.deepEqual(toThreads, [{ id: thread.id, text: 'Compare the pricing pages' }]);
	await assert.rejects(() => spaces.startThread(space.id, { title: 'No', brief: 'Fix the API', repo: 'acme/api' }), /not one of this project's repositories/);
	const block = await stateBlock(space.id);
	assert.match(block, /Repositories: none/);
	assert.match(block, /"Pricing" · no repository · /);

	// A repository added later is where new threads start; a thread can still ask for none.
	await spaces.editSpace(space.id, { repoIds: [api.id] });
	assert.equal((await spaces.startThread(space.id, { title: 'Fix', brief: 'Fix the API' })).repo, 'acme/api');
	assert.equal((await spaces.startThread(space.id, { title: 'Read', brief: 'Read the docs', repo: 'none' })).projectId, null);
	assert.equal((await spaces.startThread(space.id, { title: 'Ask', brief: 'Ask around', projectId: null })).projectId, null);

	// A chat can join a project as a thread, and stays a chat.
	const chat = await sessions.createSession({ title: 'Loose chat' });
	const moved = await spaces.moveToSpace(chat.id, space.id);
	assert.equal(moved.spaceId, space.id);
	assert.equal(moved.projectId, null);
	assert.deepEqual((await spaces.spaceView(space.id)).repoIds, [api.id]);
});

test('threads beyond the limit queue, and start as others finish', async () => {
	const space = await spaces.createSpace({ name: 'Parallel', repoIds: [api.id, web.id], maxParallel: 2 });
	const one = await spaces.startThread(space.id, { title: 'Schema', brief: 'Add the invoices table' });
	const two = await spaces.startThread(space.id, { title: 'API', brief: 'Add the invoices endpoint', repo: 'web' });
	const three = await spaces.startThread(space.id, { title: 'Docs', brief: 'Document invoices' });
	assert.equal(two.repo, 'acme/web', 'a repository named by its short name');
	assert.deepEqual(
		toThreads.map((sent) => sent.text),
		['Add the invoices table', 'Add the invoices endpoint'],
	);
	assert.equal(three.threadState, 'queued');
	assert.equal(three.brief, 'Document invoices');

	// A note to a queued thread joins its brief rather than starting it.
	await spaces.nudgeThread(space.id, three.id, 'Use the README style');
	assert.equal(toThreads.length, 2);

	await reports.threadFinished(one.id, 'Added the table.');
	assert.equal(toThreads.length, 3);
	assert.equal(toThreads[2].id, three.id);
	assert.equal(toThreads[2].text, 'Document invoices\n\nUse the README style');
	const started = await sessions.getSession(three.id);
	assert.equal(started.brief, null);
	assert.equal((await sessions.getSession(one.id)).lastReply, 'Added the table.');
});

test('a thread started without waiting has its slot at once, and its brief follows behind', async () => {
	const space = await spaces.createSpace({ name: 'Snappy', repoIds: [api.id], maxParallel: 1 });
	let release = () => {};
	holdDelivery = new Promise((resolve) => (release = resolve));
	try {
		const id = crypto.randomUUID();
		const first = await spaces.startThread(space.id, { id, title: 'First', brief: 'Do the first' }, { wait: false });
		assert.equal(first.id, id, 'the page chose its id');
		assert.equal(first.threadState, 'working', 'working while its agent is set up');
		assert.equal(first.brief, null);
		assert.equal(first.handingBrief, 'Do the first');
		assert.equal(toThreads.length, 0, 'the brief is still on its way');
		const second = await spaces.startThread(space.id, { title: 'Second', brief: 'Do the second' }, { wait: false });
		assert.equal(second.threadState, 'queued', 'the slot is taken');
		await assert.rejects(() => spaces.startThread(space.id, { id, title: 'Again', brief: 'Do it again' }), /already exists/);
		release();
		for (let tries = 0; (toThreads.length === 0 || (await sessions.getSession(id)).handingBrief !== null) && tries < 100; tries++) {
			await new Promise((resolve) => setTimeout(resolve, 5));
		}
		assert.deepEqual(toThreads, [{ id, text: 'Do the first' }]);
		assert.equal((await sessions.getSession(id)).handingBrief, null);
	} finally {
		holdDelivery = null;
	}
	// An id once deleted is never given out again.
	const gone = await sessions.createSession({ id: crypto.randomUUID(), title: 'Gone' });
	await spaces.deleteTask(gone.id);
	await assert.rejects(() => sessions.createSession({ id: gone.id, title: 'Back' }), /already exists/);
});

test('a paused project queues threads until it is active again', async () => {
	const space = await spaces.createSpace({ name: 'Paused', repoIds: [api.id] });
	await spaces.editSpace(space.id, { state: 'paused' });
	const thread = await spaces.startThread(space.id, { title: 'Later', brief: 'Wait for me' });
	assert.equal(thread.threadState, 'queued');
	assert.equal(toThreads.length, 0);
	await spaces.editSpace(space.id, { state: 'active' });
	assert.deepEqual(toThreads, [{ id: thread.id, text: 'Wait for me' }]);
	await spaces.editSpace(space.id, { state: 'archived' });
	await assert.rejects(() => spaces.startThread(space.id, { title: 'No', brief: 'Nope' }), /archived/);
});

test('reports reach the coordinator once per change of state, batched', async () => {
	const space = await spaces.createSpace({ name: 'Reports', repoIds: [api.id] });
	const ask = await spaces.startThread(space.id, { title: 'Pick a name', brief: 'Name the module' });
	const done = await spaces.startThread(space.id, { title: 'Tidy', brief: 'Tidy the code' });
	await updateSession(ask.id, { asking: 'Should it be billing or invoices?' });
	await reports.threadFinished(ask.id, 'Should it be billing or invoices?');
	await reports.threadFinished(done.id, 'Tidied.');
	await reports.flushReports();
	// Reports from earlier tests' projects go out in the same flush; only this project's count here.
	const mine = () => toCoordinator.filter((sent) => sent.id === space.id);
	assert.equal(mine().length, 1, 'one message for both threads');
	const [message] = mine();
	assert.equal(message.id, space.id);
	assert.match(message.text, /^<thread-reports>/);
	assert.match(message.text, /title="Pick a name" state="waiting" asks="Should it be billing or invoices\?"/);
	assert.match(message.text, /title="Tidy" state="idle">Tidied\.<\/thread>/);

	// Nothing new: no second report.
	await reports.threadChanged(done.id, 5);
	await reports.flushReports();
	assert.equal(mine().length, 1);

	// A merged pull request resolves the thread and is reported.
	await updateSession(done.id, { prUrl: 'https://github.com/acme/api/pull/7', pullRequestJson: JSON.stringify({ url: 'https://github.com/acme/api/pull/7', state: 'open', checks: 'passed', runs: [] }) });
	await savePullRequestStatus((await getSessionRecord(done.id))!, { state: 'merged', checks: 'passed', runs: [] });
	await reports.flushReports();
	assert.equal(mine().length, 2);
	assert.match(mine()[1].text, /state="resolved" pr="#7 merged, checks passed"/);
	assert.ok((await getSessionRecord(done.id))?.resolvedAt);
});

test('a thread reopened after its pull request merged stays open when its reply ends, and waits on you when it asks', async () => {
	const space = await spaces.createSpace({ name: 'After the merge', repoIds: [api.id] });
	const thread = await spaces.startThread(space.id, { title: 'Follow-up', brief: 'Ship it' });
	const pr = 'https://github.com/acme/api/pull/8';
	await updateSession(thread.id, { prUrl: pr, pullRequestJson: JSON.stringify({ url: pr, state: 'open', checks: null, runs: [] }) });
	await savePullRequestStatus((await getSessionRecord(thread.id))!, { state: 'merged', checks: null, runs: [] });
	assert.ok((await getSessionRecord(thread.id))?.resolvedAt, 'the merge resolves it');

	// A new message reopens it; the same merged pull request, read again, leaves it open.
	await updateSession(thread.id, { resolvedAt: null });
	await savePullRequestStatus((await getSessionRecord(thread.id))!, { state: 'merged', checks: null, runs: [] });
	await updateSession(thread.id, { asking: 'Should the docs change too?' });
	await reports.threadFinished(thread.id, 'Should the docs change too?');
	const record = await getSessionRecord(thread.id);
	assert.equal(record?.resolvedAt, null);
	assert.equal((await sessions.getSession(thread.id)).threadState, 'waiting');
});

test('approval rolls up review pushes while the PR is open and the merge retains earlier fixes', async () => {
	const space = await spaces.createSpace({ name: 'Review rounds', repoIds: [api.id] });
	const thread = await spaces.startThread(space.id, { title: 'Rate limits', brief: 'Add rate limits' });
	await reports.flushReports();
	const mine = () => toCoordinator.filter((sent) => sent.id === space.id);
	const sentBefore = mine().length;
	const pr = 'https://github.com/acme/api/pull/9';
	await updateSession(thread.id, { prUrl: pr, pushedSha: 'sha-1', pullRequestJson: JSON.stringify({ url: pr, state: 'open', checks: 'pending', runs: [] }) });
	// The reviewer runs on the same thread, starting as the reply settles and before its batch goes.
	const reviewing = (submissionId: string) => recordAgentEvent({ type: 'submission_running', instanceId: thread.id, submissionId });
	const reviewed = (submissionId: string) => recordAgentEvent({ type: 'submission_settled', instanceId: thread.id, submissionId });

	await reports.threadFinished(thread.id, 'Opened the pull request. Added rate limits.');
	reviewing('review-1');
	await reports.flushReports();
	assert.equal(mine().length, sentBefore + 1);
	assert.match(mine().at(-1)!.text, /state="review" pr="#9 open, checks pending">Opened the pull request\./);
	// A status refresh during automatic review must not reset the last milestone to Working.
	await reports.threadChanged(thread.id);
	await reports.flushReports();
	reviewed('review-1');

	await updateSession(thread.id, { pushedSha: 'sha-2' });
	await reports.threadFinished(thread.id, 'Addressed the 3 review comments.');
	reviewing('review-2');
	await reports.flushReports();
	assert.equal(mine().length, sentBefore + 1);
	reviewed('review-2');

	await updateSession(thread.id, { pushedSha: 'sha-3' });
	await reports.threadFinished(thread.id, 'Fixed a retry bug.');
	await savePullRequestStatus((await getSessionRecord(thread.id))!, { state: 'open', approved: true, checks: null, runs: [] });
	await reports.flushReports();
	assert.equal(mine().length, sentBefore + 2);
	const refresh = mine().at(-1)!.text;
	assert.match(refresh, /state="landing" pr="#9 open" refresh="true"/);
	assert.match(refresh, /Added rate limits/);
	assert.match(refresh, /Addressed the 3 review comments/);
	assert.match(refresh, /Fixed a retry bug/);
	await reports.threadChanged(thread.id);
	await reports.flushReports();
	assert.equal(mine().length, sentBefore + 2);

	await savePullRequestStatus((await getSessionRecord(thread.id))!, { state: 'merged', checks: null, runs: [] });
	await reports.flushReports();
	assert.equal(mine().length, sentBefore + 3);
	const summary = mine().at(-1)!.text;
	assert.match(summary, /state="resolved" pr="#9 merged"/);
	assert.match(summary, /Addressed the 3 review comments\./);
	assert.match(summary, /Fixed a retry bug\./);
	assert.equal(summary.match(/<thread /g)?.length, 1);
});

test('an open PR refreshes once after the last push settles, even without checks', async (t) => {
	t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
	const space = await spaces.createSpace({ name: 'Open summary', repoIds: [api.id] });
	const thread = await spaces.startThread(space.id, { title: 'Picker', brief: 'Add a picker' });
	const prUrl = 'https://github.com/acme/api/pull/24';
	await updateSession(thread.id, { prUrl, pullRequestJson: JSON.stringify({ url: prUrl, state: 'open', checks: null, runs: [] }) });
	const mine = () => toCoordinator.filter((sent) => sent.id === space.id);
	const push = async (pushedSha: string, text: string) => {
		await updateSession(thread.id, { pushedSha });
		await reports.threadFinished(thread.id, text);
		await reports.flushReports();
	};
	await push('a', 'Added the new picker.');
	await push('b', 'Fixed scrolling.');
	t.mock.timers.tick(90_000);
	await push('c', 'Fixed focus.');
	t.mock.timers.tick(60_000);
	await reports.flushReports();
	assert.equal(mine().length, 1);
	t.mock.timers.tick(60_000);
	await reports.flushReports();
	assert.equal(mine().length, 2);
	assert.match(mine()[1].text, /state="review" pr="#24 open" refresh="true"/);
	for (const part of ['Added the new picker.', 'Fixed scrolling.', 'Fixed focus.']) assert.ok(mine()[1].text.includes(part));
	await push('d', 'Fixed keyboard navigation.');
	await savePullRequestStatus((await getSessionRecord(thread.id))!, { state: 'open', checks: 'passed', runs: [] });
	await reports.flushReports();
	assert.equal(mine().length, 3);
	assert.match(mine()[2].text, /checks passed" refresh="true">Fixed keyboard navigation/);
});

test('passing checks replaces the open PR summary after a review push and a failed check', async () => {
	const space = await spaces.createSpace({ name: 'Check recovery', repoIds: [api.id] });
	const thread = await spaces.startThread(space.id, { title: 'Picker', brief: 'Add a picker' });
	const mine = () => toCoordinator.filter((sent) => sent.id === space.id);
	const prUrl = 'https://github.com/acme/api/pull/24';
	await updateSession(thread.id, { prUrl, pushedSha: 'a', pullRequestJson: JSON.stringify({ url: prUrl, state: 'open', checks: 'pending', runs: [] }) });
	await reports.threadFinished(thread.id, 'Added the new picker.');
	await reports.flushReports();
	await updateSession(thread.id, { pushedSha: 'b' });
	await reports.threadFinished(thread.id, 'Fixed scrolling.');
	await reports.flushReports();
	assert.equal(mine().length, 1);
	for (const checks of ['failed', 'passed'] as const) {
		await savePullRequestStatus((await getSessionRecord(thread.id))!, { state: 'open', checks, runs: [] });
		await reports.flushReports();
	}
	assert.equal(mine().length, 3);
	assert.match(mine()[1].text, /state="waiting"/);
	assert.match(mine()[2].text, /state="review" pr="#24 open, checks passed" refresh="true">Fixed scrolling/);
	assert.match(mine()[2].text, /Added the new picker/);
	await reports.threadChanged(thread.id);
	await reports.flushReports();
	assert.equal(mine().length, 3);
});

for (const reportedState of ['review', 'landing']) {
	test(`upgrading a legacy ${reportedState} key retains the pending review fix but not status-only duplicates`, async (t) => {
		t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
		const space = await spaces.createSpace({ name: 'Legacy review', repoIds: [api.id] });
		const mine = () => toCoordinator.filter((sent) => sent.id === space.id);
		for (const number of [24, 25]) {
			const thread = await spaces.startThread(space.id, { title: `Picker ${number}`, brief: 'Update the picker' });
			const prUrl = `https://github.com/acme/api/pull/${number}`;
			await updateSession(thread.id, { reportedState, prUrl, pushedSha: 'a', pullRequestJson: JSON.stringify({ url: prUrl, state: 'open', checks: 'pending', runs: [] }) });
			if (number === 24) {
				await updateSession(thread.id, { pushedSha: 'b' });
				await reports.threadFinished(thread.id, 'Fixed scrolling.');
			} else await reports.threadChanged(thread.id);
		}
		await reports.flushReports();
		assert.equal(mine().length, 0);
		t.mock.timers.tick(121_000);
		await reports.flushReports();
		assert.equal(mine().length, 1);
		assert.match(mine()[0].text, /pr="#24 open, checks pending" refresh="true">Fixed scrolling/);
		assert.doesNotMatch(mine()[0].text, /#25/);
	});
}

test('a PR and a quick fix in one batch keep the main change, without carrying notes into another PR', async () => {
	const space = await spaces.createSpace({ name: 'Rapid updates', repoIds: [api.id] });
	const thread = await spaces.startThread(space.id, { title: 'Reports', brief: 'Export reports' });
	const open = (prUrl: string) => updateSession(thread.id, { prUrl, pullRequestJson: JSON.stringify({ url: prUrl, state: 'open', checks: null, runs: [] }) });
	const mine = () => toCoordinator.filter((sent) => sent.id === space.id);
	await open('https://github.com/acme/api/pull/21');
	await reports.threadFinished(thread.id, 'Added CSV exports.');
	await reports.threadFinished(thread.id, 'Fixed escaping of <names>.');
	await reports.flushReports();
	assert.equal(mine().length, 1);
	assert.match(mine()[0].text, /Added CSV exports/);
	assert.match(mine()[0].text, /Fixed escaping of &lt;names>/);
	await open('https://github.com/acme/api/pull/22');
	await reports.threadFinished(thread.id, 'Added PDF exports.');
	await reports.flushReports();
	assert.equal(mine().length, 2);
	assert.match(mine()[1].text, /#22 open/);
	assert.doesNotMatch(mine()[1].text, /CSV|escaping/);
});

test('a draft becoming ready and a blocker recurring after a retry are new milestones', async () => {
	const space = await spaces.createSpace({ name: 'Retry', repoIds: [api.id] });
	const thread = await spaces.startThread(space.id, { title: 'Retry CI', brief: 'Retry CI' });
	const mine = () => toCoordinator.filter((sent) => sent.id === space.id);
	const prUrl = 'https://github.com/acme/api/pull/23';
	await updateSession(thread.id, { prUrl, pullRequestJson: JSON.stringify({ url: prUrl, state: 'draft', checks: null, runs: [] }) });
	await reports.threadFinished(thread.id, 'Drafted the change.');
	await reports.flushReports();
	assert.match(mine()[0].text, /pr="#23 draft"/);
	await savePullRequestStatus((await getSessionRecord(thread.id))!, { state: 'open', checks: null, runs: [] });
	await reports.flushReports();
	assert.match(mine()[1].text, /pr="#23 open"/);
	await savePullRequestStatus((await getSessionRecord(thread.id))!, { state: 'open', checks: 'failed', runs: [] });
	await reports.flushReports();
	assert.match(mine()[2].text, /state="waiting"/);
	recordAgentEvent({ type: 'submission_running', instanceId: thread.id, submissionId: 'retry' });
	await reports.threadChanged(thread.id);
	await reports.flushReports();
	assert.equal(mine().length, 3);
	recordAgentEvent({ type: 'submission_settled', instanceId: thread.id, submissionId: 'retry' });
	await reports.threadFinished(thread.id, 'Still blocked.');
	await reports.flushReports();
	assert.match(mine()[3].text, /state="waiting".*Still blocked/);
});

test('the coordinator reads the project, its threads and what they ask', async () => {
	const space = await spaces.createSpace({ name: 'State', goal: 'Keep it green', repoIds: [api.id], instructions: 'Small PRs.' });
	const thread = await spaces.startThread(space.id, { title: 'Fix CI', brief: 'Make the build pass' });
	await updateSession(thread.id, { asking: 'Can I skip the flaky test?' });
	const block = await stateBlock(space.id);
	assert.match(block, /Keep it green/);
	assert.match(block, /Small PRs\./);
	assert.match(block, new RegExp(`\\[${thread.id.slice(0, 8)}\\] "Fix CI"`));
	assert.match(block, /Can I skip the flaky test\?/);
	assert.equal((await spaces.findThread(space.id, thread.id.slice(0, 8))).id, thread.id);
	assert.equal((await spaces.findThread(space.id, 'fix ci')).id, thread.id);
	await assert.rejects(() => spaces.findThread(space.id, 'nope'), /No thread/);
});

test('a thread you start is reported as it starts, with its brief, and again when it replies', async () => {
	const space = await spaces.createSpace({ name: 'Yours', repoIds: [api.id] });
	const thread = await spaces.startThread(space.id, { title: 'API keys', brief: 'Add API key auth <for> third-party apps.' });
	await reports.threadStarted(thread.id, { by: 'you', brief: 'Add API key auth <for> third-party apps.' });
	await reports.flushReports();
	const mine = () => toCoordinator.filter((sent) => sent.id === space.id);
	assert.equal(mine().length, 1, 'the coordinator hears of it at once, before it replies');
	assert.match(mine()[0].text, new RegExp(`<thread id="${thread.id.slice(0, 8)}" title="API keys" state="\\w+" started="you">Add API key auth &lt;for> third-party apps\\.</thread>`));
	// Its first reply is news, as for any thread.
	await reports.threadFinished(thread.id, 'Which routes should the keys reach?');
	await reports.flushReports();
	assert.equal(mine().length, 2);
	assert.doesNotMatch(mine()[1].text, /started=/);
	// A fast reply before the start batch flushes keeps the opening brief on the start line.
	const replied = await sessions.getSession(thread.id);
	assert.match(
		reports.reportLine(replied, 'idle', { by: 'you', brief: 'Add API key auth <for> third-party apps.' }),
		/started="you" brief="Add API key auth &lt;for&gt; third-party apps\.">Which routes should the keys reach\?<\/thread>/,
	);
});

test('a project without repositories runs routines on a schedule, starting chats', async () => {
	const space = await spaces.createSpace({ name: 'Digest', goal: 'A weekly digest' });
	await assert.rejects(() => automations.addAutomation(null, { kind: 'schedule', schedule: DAILY, prompt: 'Summarize the news.' }), /repository/);
	await assert.rejects(() => automations.addAutomation(null, { kind: 'issues', label: 'anton', prompt: '', spaceId: space.id }), /need a repository/);
	const routine = await automations.addAutomation(null, { kind: 'schedule', schedule: DAILY, prompt: 'Summarize the news.', spaceId: space.id });
	assert.equal(routine.projectId, '');
	assert.deepEqual(
		(await automations.spaceAutomations(space.id)).map((item) => item.id),
		[routine.id],
	);
	const ran = await automations.runAutomation(routine.id, { force: true });
	assert.equal(ran.lastError, null);
	assert.deepEqual(
		toThreads.map((item) => item.text),
		['Summarize the news.'],
	);
	const thread = await sessions.getSession(toThreads[0].id);
	assert.equal(thread.spaceId, space.id);
	assert.equal(thread.projectId, null, 'the thread is a chat');
	// The coordinator did not start it, so it hears of it as it starts.
	await reports.flushReports();
	const told = toCoordinator.filter((sent) => sent.id === space.id);
	assert.equal(told.length, 1);
	// Without a title model, a run is named by the start of the routine's instructions and the day it ran.
	assert.match(thread.title, /^Summarize the news · \w{3} \d{1,2}$/);
	assert.equal(thread.automationId, routine.id);
	assert.match(told[0].text, new RegExp(`<thread id="${thread.id.slice(0, 8)}" title="Summarize the news · \\w+ \\d+" state="\\w+" started="routine">Started by the routine that runs every day at 9:00 AM, UTC\\.</thread>`));
	// Its first reply is reported too; a run that replies without asking anything is done, with no decision model to judge it.
	await reports.threadFinished(thread.id, 'Here is the digest.');
	await reports.flushReports();
	assert.match(toCoordinator.filter((sent) => sent.id === space.id)[1]?.text ?? '', /title="Summarize the news · \w+ \d+" state="resolved">Here is the digest\.<\/thread>/);

	// A routine is changed in place, checked as when it was added, and keeps its runs.
	const sixHourly = { frequency: 'hourly', everyHours: 6, time: '00:30', timeZone: 'Asia/Kolkata' } as const;
	const edited = await automations.editAutomation(routine.id, { kind: 'schedule', schedule: sixHourly, prompt: ' Summarize the headlines. ', model: 'openrouter/test/cheap', reasoning: 'low' });
	assert.equal(edited.id, routine.id);
	assert.deepEqual(edited.schedule, { ...sixHourly, days: [1], dayOfMonth: 1, cron: '', timeZone: 'Asia/Kolkata' }, 'what it leaves out takes its defaults');
	// 00:30, 06:30, 12:30 and 18:30 in Kolkata: on the hour in UTC, and never more than six hours away.
	const next = Date.parse(edited.nextRunAt!);
	assert.equal(new Date(next).getUTCMinutes(), 0);
	assert.ok(next > Date.now() && next <= Date.now() + 6 * 60 * 60_000);
	assert.equal(edited.prompt, 'Summarize the headlines.');
	assert.equal(edited.model, 'openrouter/test/cheap');
	assert.equal(edited.reasoning, 'low');
	assert.equal(edited.lastRunAt, ran.lastRunAt);
	assert.equal(edited.spaceId, space.id);
	await assert.rejects(() => automations.editAutomation(routine.id, { kind: 'issues', label: 'anton', prompt: '' }), /need a repository/);
	await assert.rejects(() => automations.editAutomation(routine.id, { kind: 'schedule', schedule: sixHourly, prompt: ' ' }), /needs instructions/);
	await assert.rejects(() => automations.editAutomation(routine.id, { kind: 'schedule', prompt: 'x' }), /when the routine runs/);
	await assert.rejects(() => automations.editAutomation(routine.id, { kind: 'schedule', schedule: { frequency: 'weekly', days: [] }, prompt: 'x' }), /at least one day/);
	await assert.rejects(() => automations.editAutomation(routine.id, { kind: 'schedule', schedule: { frequency: 'cron', cron: '0 9 * *' }, prompt: 'x' }), /five fields/);
	await assert.rejects(() => automations.editAutomation(routine.id, { kind: 'schedule', schedule: { frequency: 'daily', timeZone: 'Mars/Olympus' }, prompt: 'x' }), /not a time zone/);
	await assert.rejects(() => automations.editAutomation(routine.id, { kind: 'schedule', schedule: sixHourly, prompt: 'x', projectId: api.id }), /not in this project/);
	assert.equal((await automations.spaceAutomations(space.id))[0].schedule?.everyHours, 6, 'a rejected change leaves it as it was');

	// It only ever starts this project's threads, so it goes when the project does.
	await spaces.removeSpace(space.id);
	await assert.rejects(() => automations.runAutomation(routine.id), /not found/);
});

test("a routine's gate, a skill's script, skips a due run that has nothing to do, and Run now or a failing gate still run", async () => {
	const { savePlugin } = await import('../src/db/plugins.ts');
	const gate = `const state = JSON.parse((await tools.read_project_file({ path: 'trading/state.json' })) ?? '{}');
return state.busy ? { run: true, reason: 'TMCV crossed its level' } : { run: false, reason: 'nothing near a level since ' + (args.lastRunAt ?? 'never') };`;
	await savePlugin({
		id: 'added/trading',
		name: 'trading',
		description: 'Trading',
		source: { repo: 'added/trading', path: '', ref: null },
		sha: 'sha-1',
		marketplace: null,
		pick: null,
		skills: [{ name: 'intraday', description: 'Intraday trading', instructions: 'Trade.', files: { 'scripts/gate.js': { text: gate }, 'scripts/broken.js': { text: 'throw new Error("no quotes")' } } }],
		mcpServers: [],
		skipped: [],
	});
	const space = await spaces.createSpace({ name: 'Trading', goal: 'Paper trading' });
	await assert.rejects(() => automations.addAutomation(null, { kind: 'schedule', schedule: DAILY, prompt: 'Check in.', spaceId: space.id, gate: '../x.js' }), /skill-name\/scripts\/file\.js/);
	await assert.rejects(() => automations.addAutomation(api.id, { kind: 'schedule', schedule: DAILY, prompt: 'Check in.', gate: 'intraday/scripts/gate.js' }), /in a project/);
	const routine = await automations.addAutomation(null, { kind: 'schedule', schedule: DAILY, prompt: 'Check in.', spaceId: space.id, gate: ' intraday/scripts/gate.js ' });
	assert.equal(routine.gate, 'intraday/scripts/gate.js');
	const due = async () => Date.parse((await automations.spaceAutomations(space.id))[0].nextRunAt!) + 1000;

	// Nothing to do: no thread starts, the next time comes, and the routine shows why it skipped.
	const quiet = await automations.runAutomation(routine.id, { now: await due() });
	assert.equal(toThreads.length, 0);
	assert.equal(quiet.lastRunAt, null);
	assert.equal(quiet.lastGate?.run, false);
	assert.equal(quiet.lastGate?.reason, 'nothing near a level since never');
	assert.ok(Date.parse(quiet.nextRunAt!) > Date.parse(quiet.lastGate!.at));

	// Something to do: the run starts, and its thread hears why.
	// As a thread's ../project-files/trading/state.json reaches the Library.
	const { getProviders } = await import('../src/providers/index.ts');
	const record = (text: string) => getProviders().store.put(`spaces/${space.id}/files/trading/state.json`, new TextEncoder().encode(text));
	await record('{"busy": true}');
	const busy = await automations.runAutomation(routine.id, { now: await due() });
	assert.equal(busy.lastError, null);
	assert.deepEqual(
		toThreads.map((item) => item.text),
		['Check in.\n\n(Started because: TMCV crossed its level)'],
	);
	assert.equal(busy.lastGate?.run, true);

	// Run now skips the gate; so does a gate that fails, which lets the run start and says so.
	await record('{}');
	await automations.runAutomation(routine.id, { force: true });
	assert.equal(toThreads.at(-1)?.text, 'Check in.');
	await automations.editAutomation(routine.id, { kind: 'schedule', schedule: DAILY, prompt: 'Check in.', gate: 'intraday/scripts/broken.js' });
	const broken = await automations.runAutomation(routine.id, { now: await due() });
	assert.match(toThreads.at(-1)?.text ?? '', /\(Started because: the gate intraday\/scripts\/broken\.js could not answer \(failed: no quotes\)\)$/);
	assert.equal(broken.lastGate?.run, true);
	// An edit that leaves the gate out keeps it; null takes it off.
	assert.equal((await automations.editAutomation(routine.id, { kind: 'schedule', schedule: DAILY, prompt: 'Check in.' })).gate, 'intraday/scripts/broken.js');
	assert.equal((await automations.editAutomation(routine.id, { kind: 'schedule', schedule: DAILY, prompt: 'Check in.', gate: null })).gate, null);
	await spaces.removeSpace(space.id);
});

test('tasks move into and out of a project, and deleting it keeps its threads', async () => {
	const space = await spaces.createSpace({ name: 'Moves', repoIds: [api.id] });
	const task = await sessions.createSession({ projectId: web.id, title: 'Loose task' });
	const moved = await spaces.moveToSpace(task.id, space.id);
	assert.equal(moved.spaceId, space.id);
	assert.equal(moved.threadState, 'idle');
	assert.ok((await spaces.spaceView(space.id)).repoIds.includes(web.id), 'its repository joins the project');
	await spaces.removeSpace(space.id);
	const kept = await sessions.getSession(task.id);
	assert.equal(kept.spaceId, null);
	assert.equal(kept.threadState, 'idle', 'a task of its own stands where it did, as every task has a state');
});

test('idle threads resolve after a week, and project files reach every thread', async () => {
	const space = await spaces.createSpace({ name: 'Files', repoIds: [api.id] });
	const thread = await spaces.startThread(space.id, { title: 'Read the spec', brief: 'Read it' });
	await reports.threadFinished(thread.id, 'Read.');
	assert.equal(await reports.resolveIdleThreads(Date.now()), 0);
	assert.ok((await reports.resolveIdleThreads(Date.now() + reports.IDLE_RESOLVE_MS + 60_000)) >= 1);
	assert.equal((await sessions.getSession(thread.id)).threadState, 'resolved');

	await files.uploadSpaceFile(space.id, 'spec.md', new TextEncoder().encode('# Spec\nInvoices are monthly.\n'));
	assert.deepEqual(
		(await files.listSpaceFiles(space.id)).map((file) => file.path),
		['spec.md'],
	);
	assert.match(await files.readProjectFileForAgent(thread.id), /spec\.md/);
	assert.match(await files.readProjectFileForAgent(thread.id, 'spec.md'), /Invoices are monthly/);
	await assert.rejects(() => files.readSpaceFile(space.id, '../escape'));
	await files.removeSpaceFile(space.id, 'spec.md');
	assert.deepEqual(await files.listSpaceFiles(space.id), []);
});

test('what a thread saves in ../project-files reaches the project, and the next thread starts with it', async () => {
	const space = await spaces.createSpace({ name: 'Journal', goal: 'Trade on paper' });
	const enc = (value: string) => new TextEncoder().encode(value);
	const dec = (bytes: Uint8Array | null) => (bytes ? new TextDecoder().decode(bytes) : null);
	const machineFor = async (key: string) =>
		(
			await localSandboxProvider(path.join(dir, 'machines')).acquire({
				key,
				state: null,
				image: null,
				baseImage: null,
				ports: [],
				resources: { runtime: 'container', cpu: 1, memoryMiB: 1024, idleTimeoutMs: 60_000, lifetimeMs: 60_000, regions: [], allowedDomains: [] },
			})
		).machine;
	const write = (machine: { root: string }, name: string, value: string) => {
		mkdirSync(path.dirname(path.join(machine.root, 'project-files', name)), { recursive: true });
		writeFileSync(path.join(machine.root, 'project-files', name), value);
	};
	const read = (machine: { root: string }, name: string) => readFileSync(path.join(machine.root, 'project-files', name), 'utf8');
	await files.uploadSpaceFile(space.id, 'settings.md', enc('# Limits'));

	const monday = await spaces.startThread(space.id, { title: 'Monday', brief: 'Trade' });
	const first = await machineFor(monday.id);
	await files.copySpaceFiles(first, monday.id);
	assert.equal(read(first, 'settings.md'), '# Limits');
	assert.deepEqual(await files.saveSpaceFiles(first, monday.id), [], 'a file only copied in is not saved back');
	write(first, 'trading/journal.md', 'Monday: one trade');
	assert.deepEqual(await files.saveSpaceFiles(first, monday.id), ['trading/journal.md']);
	assert.deepEqual(await files.saveSpaceFiles(first, monday.id), [], 'saved once');
	assert.equal(dec(await files.readSpaceFile(space.id, 'trading/journal.md')), 'Monday: one trade');

	const tuesday = await spaces.startThread(space.id, { title: 'Tuesday', brief: 'Trade' });
	const second = await machineFor(tuesday.id);
	await files.copySpaceFiles(second, tuesday.id);
	assert.equal(read(second, 'trading/journal.md'), 'Monday: one trade', 'the next thread starts with it');
	write(second, 'trading/journal.md', 'Monday: one trade\nTuesday: none');
	// Copying in again, as the next message does, saves the change first rather than writing over it.
	await files.copySpaceFiles(second, tuesday.id);
	assert.equal(read(second, 'trading/journal.md'), 'Monday: one trade\nTuesday: none');
	assert.equal(dec(await files.readSpaceFile(space.id, 'trading/journal.md')), 'Monday: one trade\nTuesday: none');

	// Monday's machine changes its stale copy: Tuesday's save is kept, and Monday's beside it.
	write(first, 'trading/journal.md', 'Monday: one trade, closed');
	assert.deepEqual(await files.saveSpaceFiles(first, monday.id), ['trading/journal (Monday).md']);
	assert.equal(dec(await files.readSpaceFile(space.id, 'trading/journal.md')), 'Monday: one trade\nTuesday: none');
	await files.copySpaceFiles(first, monday.id);
	assert.equal(read(first, 'trading/journal.md'), 'Monday: one trade\nTuesday: none', 'then it catches up');

	// A file the user uploads while a thread runs is not taken for the thread's change.
	await files.uploadSpaceFile(space.id, 'settings.md', enc('# Limits v2'));
	write(second, 'settings.md', '# Limits v2'); // as the upload writes it into a running machine
	assert.deepEqual(await files.saveSpaceFiles(second, tuesday.id), []);
	// One removed from the Library leaves the machines on their next copy, rather than coming back.
	await files.removeSpaceFile(space.id, 'trading/journal (Monday).md');
	await files.copySpaceFiles(first, monday.id);
	assert.ok(!existsSync(path.join(first.root, 'project-files', 'trading/journal (Monday).md')));
	assert.ok(!(await files.listSpaceFiles(space.id)).some((file) => file.path.includes('(Monday)')));
	// A machine with no record of what it matched, as one running before this was kept, saves only what differs.
	rmSync(path.join(second.root, '.anton-project-files.json'));
	assert.deepEqual(await files.saveSpaceFiles(second, tuesday.id), []);
});

test('a machine back from its snapshot with new file times saves nothing it did not change', async () => {
	const space = await spaces.createSpace({ name: 'Screenshots', goal: 'Keep them' });
	const thread = await spaces.startThread(space.id, { title: 'Resume', brief: 'Look' });
	const machine = (
		await localSandboxProvider(path.join(dir, 'machines')).acquire({
			key: thread.id,
			state: null,
			image: null,
			baseImage: null,
			ports: [],
			resources: { runtime: 'container', cpu: 1, memoryMiB: 1024, idleTimeoutMs: 60_000, lifetimeMs: 60_000, regions: [], allowedDomains: [] },
		})
	).machine;
	const enc = (value: string) => new TextEncoder().encode(value);
	const file = (name: string) => path.join(machine.root, 'project-files', name);
	const later = (name: string) => utimesSync(file(name), new Date(Date.now() + 60_000), new Date(Date.now() + 60_000));
	const libraryTimes = async () => Object.fromEntries((await files.listSpaceFiles(space.id)).map((entry) => [entry.path, entry.modifiedAt]));
	await files.uploadSpaceFile(space.id, 'a.png', enc('first picture'));
	await files.uploadSpaceFile(space.id, 'b.png', enc('other picture'));
	await files.copySpaceFiles(machine, thread.id);
	const before = await libraryTimes();

	later('a.png');
	later('b.png');
	assert.deepEqual(await files.saveSpaceFiles(machine, thread.id), [], 'only the times moved');
	assert.deepEqual(await libraryTimes(), before, 'nothing was uploaded again');

	// A record kept before contents were, compared with the Library instead.
	const seenPath = path.join(machine.root, '.anton-project-files.json');
	const seen = JSON.parse(readFileSync(seenPath, 'utf8')) as Record<string, { sha?: string }>;
	for (const entry of Object.values(seen)) delete entry.sha;
	writeFileSync(seenPath, JSON.stringify(seen));
	later('a.png');
	assert.deepEqual(await files.saveSpaceFiles(machine, thread.id), []);
	assert.deepEqual(await libraryTimes(), before);

	// A change that keeps the size is still a change.
	writeFileSync(file('b.png'), 'other pictur!');
	later('b.png');
	assert.deepEqual(await files.saveSpaceFiles(machine, thread.id), ['b.png']);
});

test('a deleted thread leaves the project and keeps its files as project files; a resolved one is reopened first', async () => {
	const space = await spaces.createSpace({ name: 'Deletes', repoIds: [api.id] });
	const thread = await spaces.startThread(space.id, { title: 'Draw the diagram', brief: 'Draw it' });
	const { uploadOutput } = await import('../src/services/artifacts/files.ts');
	await uploadOutput(thread.id, 'diagram.svg', new TextEncoder().encode('<svg/>'));
	await updateSession(thread.id, { resolvedAt: new Date().toISOString() });
	await assert.rejects(() => spaces.deleteTask(thread.id), /Reopen it to delete it/);
	assert.ok(await getSessionRecord(thread.id), 'a resolved thread stays');

	await updateSession(thread.id, { resolvedAt: null });
	const { kept } = await spaces.deleteTask(thread.id);
	assert.deepEqual(kept, ['From threads/Draw the diagram/uploads/diagram.svg']);
	assert.equal(await getSessionRecord(thread.id), null);
	assert.equal((await spaces.spaceView(space.id)).threads, 0);
	assert.equal(new TextDecoder().decode((await files.readSpaceFile(space.id, kept[0]))!), '<svg/>');
	// Its coordinator learns it is gone, and a message for it says so rather than "no such thread".
	assert.match(await stateBlock(space.id), new RegExp(`Deleted by the user[^\\n]*\\n- \\[${thread.id.slice(0, 8)}\\] "Draw the diagram" · deleted`));
	await assert.rejects(() => spaces.findThread(space.id, thread.id.slice(0, 8)), /"Draw the diagram" was deleted by the user and takes no messages/);

	// Another thread of the same name keeps its files beside the first's, not over them.
	const again = await spaces.startThread(space.id, { title: 'Draw the diagram', brief: 'Draw it again' });
	await uploadOutput(again.id, 'diagram.svg', new TextEncoder().encode('<svg id="2"/>'));
	assert.deepEqual((await spaces.deleteTask(again.id)).kept, ['From threads/Draw the diagram 2/uploads/diagram.svg']);

	// A task outside a project is deleted as before.
	const loose = await sessions.createSession({ projectId: api.id, title: 'Loose' });
	assert.deepEqual(await spaces.deleteTask(loose.id), { kept: [] });
	assert.equal(await getSessionRecord(loose.id), null);
});

test("a thread gets the files its brief names, or else the ones attached to the user's message", async () => {
	const space = await spaces.createSpace({ name: 'Pictures', repoIds: [api.id] });
	const { filesForThread } = await import('../src/services/artifacts/attachments.ts');
	const { withAttachments } = await import('../src/core/attachments.ts');
	await files.uploadSpaceFile(space.id, 'pasted-092117.png', new Uint8Array([1, 2, 3]));
	await files.uploadSpaceFile(space.id, 'spec.md', new TextEncoder().encode('# Spec'));
	const asked = withAttachments('Build this diagram', [{ name: 'pasted-092117.png', path: 'pasted-092117.png', size: 3, kind: 'PNG image', text: null, cut: null }], 'project');

	assert.deepEqual(await filesForThread(space.id, 'Recreate the diagram in pasted-092117.png.'), ['pasted-092117.png']);
	assert.deepEqual(await filesForThread(space.id, 'Follow ../project-files/spec.md'), ['spec.md']);
	assert.deepEqual(await filesForThread(space.id, 'Read myspec.md'), [], 'a name inside another word is not the file');
	assert.deepEqual(await filesForThread(space.id, 'Recreate the diagram from the screenshot', [], asked), ['pasted-092117.png'], "the user's attachment goes along");
	assert.deepEqual(await filesForThread(space.id, 'Write the spec', ['spec.md'], asked), ['spec.md'], 'files the coordinator lists are the ones that go');
	assert.deepEqual(await filesForThread(space.id, 'Recreate the diagram'), []);
});

test('a thread whose reply delivers what was asked is done, an answer stays open, and its next message reopens it', async () => {
	const { recordLatestInput } = await import('../src/services/tasks/latest-input.ts');
	const finished = (state: Record<string, unknown>) => /Saved diagram\.svg/.test(String(state.reply));
	setProviders({
		sandbox: localSandboxProvider(path.join(dir, 'data')),
		store: diskStore(path.join(dir, 'data', 'objects')),
		git: fakeHost,
		models: fakeCatalog,
		decisions: {
			name: 'fake',
			decide: async (state, questions) => ({ answers: Object.fromEntries(Object.keys(questions).map((key) => [key, { yes: finished(state) ? 0.9 : 0.1 }])), inputTokens: 1, cost: 0 }),
		},
	});
	try {
		const space = await spaces.createSpace({ name: 'Finishing', repoIds: [] });
		const made = await spaces.startThread(space.id, { title: 'Diagram', brief: 'Draw the diagram' });
		const answered = await spaces.startThread(space.id, { title: 'Question', brief: 'Which queue do we use?' });
		await reports.threadFinished(made.id, 'Saved diagram.svg and a PNG preview.');
		await reports.threadFinished(answered.id, 'We use SQS for the order queue.');
		assert.equal((await sessions.getSession(made.id)).threadState, 'resolved');
		assert.equal((await sessions.getSession(answered.id)).threadState, 'idle', 'an answer leaves the thread open');
		await recordLatestInput(made.id, 'Make the arrows vertical');
		assert.equal((await sessions.getSession(made.id)).resolvedAt, null);
	} finally {
		setProviders({ sandbox: localSandboxProvider(path.join(dir, 'data')), store: diskStore(path.join(dir, 'data', 'objects')), git: fakeHost, models: fakeCatalog });
	}
});

test('a reply is judged once it has settled, and any task can be done, not only a thread, unless it was sent a message meanwhile', async () => {
	const { noteSending, recordAgentEvent } = await import('../src/services/tasks/activity.ts');
	setProviders({
		sandbox: localSandboxProvider(path.join(dir, 'data')),
		store: diskStore(path.join(dir, 'data', 'objects')),
		git: fakeHost,
		models: fakeCatalog,
		decisions: {
			name: 'fake',
			decide: async (_state, questions) => ({ answers: Object.fromEntries(Object.keys(questions).map((key) => [key, { yes: key === 'finished' ? 0.9 : 0.1 }])), inputTokens: 1, cost: 0 }),
		},
	});
	try {
		const space = await spaces.createSpace({ name: 'In flight', repoIds: [] });
		const thread = await spaces.startThread(space.id, { title: 'Report', brief: 'Write the report' });
		const task = await sessions.createSession({ title: 'Loose report' });
		const busy = await sessions.createSession({ title: 'Busy report' });
		for (const id of [thread.id, task.id, busy.id]) {
			// The reply settles first, so its page shows it finished at once; what it leaves is judged after.
			recordAgentEvent({ type: 'submission_running', instanceId: id, submissionId: 'reply' });
			assert.equal((await sessions.getSession(id)).threadState, 'working');
			recordAgentEvent({ type: 'submission_settled', instanceId: id, submissionId: 'reply' });
			if (id === busy.id) noteSending(id);
			await reports.threadFinished(id, 'Saved report.md.');
		}
		assert.equal((await sessions.getSession(thread.id)).threadState, 'resolved');
		assert.equal((await sessions.getSession(task.id)).threadState, 'resolved');
		assert.equal((await sessions.getSession(task.id)).lastReply, 'Saved report.md.');
		assert.equal((await sessions.getSession(busy.id)).resolvedAt, null, 'a message sent meanwhile keeps it open');
		recordAgentEvent({ type: 'submission_running', instanceId: busy.id, submissionId: 'next' });
		recordAgentEvent({ type: 'submission_settled', instanceId: busy.id, submissionId: 'next' });
	} finally {
		setProviders({ sandbox: localSandboxProvider(path.join(dir, 'data')), store: diskStore(path.join(dir, 'data', 'objects')), git: fakeHost, models: fakeCatalog });
	}
});

test('a reply the user stops leaves its thread waiting on them, never judged done or swept, until the next reply', async () => {
	const { noteStopped, recordAgentEvent } = await import('../src/services/tasks/activity.ts');
	setProviders({
		sandbox: localSandboxProvider(path.join(dir, 'data')),
		store: diskStore(path.join(dir, 'data', 'objects')),
		git: fakeHost,
		models: fakeCatalog,
		decisions: {
			name: 'fake',
			decide: async (_state, questions) => ({ answers: Object.fromEntries(Object.keys(questions).map((key) => [key, { yes: key === 'finished' ? 0.9 : 0.1 }])), inputTokens: 1, cost: 0 }),
		},
	});
	try {
		const space = await spaces.createSpace({ name: 'Stopped', repoIds: [] });
		const thread = await spaces.startThread(space.id, { title: 'Half done', brief: 'Build it' });
		await noteStopped(thread.id);
		assert.equal((await getSessionRecord(thread.id))?.stoppedAt, null, 'stopping an idle thread records nothing');
		recordAgentEvent({ type: 'submission_running', instanceId: thread.id, submissionId: 'reply' });
		await noteStopped(thread.id);
		recordAgentEvent({ type: 'submission_settled', instanceId: thread.id, submissionId: 'reply' });
		// The decision model would call this reply finished; a stop means it was not.
		await reports.threadFinished(thread.id, 'Wrote half of it.');
		const stopped = await sessions.getSession(thread.id);
		assert.equal(stopped.resolvedAt, null);
		assert.equal(stopped.threadState, 'waiting', 'Needs you, not Idle or Done');
		assert.match(reports.reportLine(stopped, 'waiting'), /stopped this reply/);
		await reports.resolveIdleThreads(Date.now() + reports.IDLE_RESOLVE_MS * 2);
		assert.equal((await getSessionRecord(thread.id))?.resolvedAt, null, 'the idle sweep leaves it');
		// The next reply clears it.
		reports.noteReplyOutcome({ type: 'submission_running', instanceId: thread.id, agentName: 'Coder' });
		for (let tries = 0; (await getSessionRecord(thread.id))?.stoppedAt && tries < 200; tries++) await new Promise((resolve) => setTimeout(resolve, 5));
		assert.equal((await getSessionRecord(thread.id))?.stoppedAt, null);
	} finally {
		setProviders({ sandbox: localSandboxProvider(path.join(dir, 'data')), store: diskStore(path.join(dir, 'data', 'objects')), git: fakeHost, models: fakeCatalog });
	}
});

test('a note sent while a brief is on its way follows it as a message, never lost or sent first', async () => {
	const space = await spaces.createSpace({ name: 'Note in flight', repoIds: [api.id], maxParallel: 1 });
	let release = () => {};
	holdDelivery = new Promise((resolve) => (release = resolve));
	try {
		const thread = await spaces.startThread(space.id, { title: 'First', brief: 'Do the first' }, { wait: false });
		const note = spaces.nudgeThread(space.id, thread.id, 'Also the second');
		await new Promise((resolve) => setTimeout(resolve, 20));
		assert.equal(toThreads.length, 0, 'nothing goes before the brief arrives');
		release();
		await note;
		assert.deepEqual(
			toThreads.map((sent) => sent.text),
			['Do the first', 'Also the second'],
		);
	} finally {
		holdDelivery = null;
	}
});

test('a brief cut off by a restart while it was handed over goes back in the queue and starts', async () => {
	const { takeBrief } = await import('../src/db/sessions.ts');
	const space = await spaces.createSpace({ name: 'Restarted queue', repoIds: [api.id] });
	await spaces.editSpace(space.id, { state: 'paused' });
	const thread = await spaces.startThread(space.id, { title: 'Cut off', brief: 'Finish the job' });
	// A server that took the brief and stopped before the agent had it.
	assert.equal(await takeBrief(thread.id), 'Finish the job');
	assert.equal((await sessions.getSession(thread.id)).brief, null);
	assert.equal((await sessions.getSession(thread.id)).handingBrief, 'Finish the job');
	await spaces.editSpace(space.id, { state: 'active' });
	assert.equal(toThreads.length, 0, 'not queued while it is being handed over');
	await spaces.requeueInterruptedBriefs();
	assert.deepEqual(toThreads, [{ id: thread.id, text: 'Finish the job' }]);
	assert.equal((await sessions.getSession(thread.id)).brief, null);
	assert.equal((await sessions.getSession(thread.id)).handingBrief, null);
});

test('a queued thread moved to another project keeps its brief and starts there; moved out of any, it starts now', async () => {
	const full = await spaces.createSpace({ name: 'Full', repoIds: [api.id], maxParallel: 1 });
	await spaces.startThread(full.id, { title: 'Busy', brief: 'Keep busy' });
	const waiting = await spaces.startThread(full.id, { title: 'Waiting', brief: 'Wait your turn' });
	const leaving = await spaces.startThread(full.id, { title: 'Leaving', brief: 'Go it alone' });
	assert.equal(waiting.threadState, 'queued');
	toThreads.length = 0;
	const roomy = await spaces.createSpace({ name: 'Roomy', repoIds: [api.id] });
	await spaces.moveToSpace(waiting.id, roomy.id);
	assert.deepEqual(toThreads, [{ id: waiting.id, text: 'Wait your turn' }]);
	await spaces.moveToSpace(leaving.id, null);
	assert.deepEqual(toThreads[1], { id: leaving.id, text: 'Go it alone' });
	assert.equal((await sessions.getSession(leaving.id)).brief, null);
});

test('a thread finishing its reply frees its slot for a queued one at once', async () => {
	const { recordAgentEvent } = await import('../src/services/tasks/activity.ts');
	const space = await spaces.createSpace({ name: 'One at a time', repoIds: [], maxParallel: 1 });
	const first = await spaces.startThread(space.id, { title: 'First', brief: 'Do the first' });
	const second = await spaces.startThread(space.id, { title: 'Second', brief: 'Do the second' });
	recordAgentEvent({ type: 'submission_running', instanceId: first.id, submissionId: 'first' });
	assert.equal((await sessions.getSession(second.id)).threadState, 'queued');
	await reports.threadFinished(first.id, 'Done the first.');
	recordAgentEvent({ type: 'submission_settled', instanceId: first.id, submissionId: 'first' });
	assert.deepEqual(
		toThreads.map((sent) => sent.text),
		['Do the first', 'Do the second'],
	);
});

test('a thread whose agent fails to start is Failed rather than Done, and frees its slot for a queued one at once', async () => {
	const space = await spaces.createSpace({ name: 'Failing start', repoIds: [], maxParallel: 1 });
	const first = await spaces.startThread(space.id, { title: 'First', brief: 'Do the first' });
	const second = await spaces.startThread(space.id, { title: 'Second', brief: 'Do the second' });
	assert.equal((await sessions.getSession(second.id)).threadState, 'queued', 'the first still holds its slot while it launches');
	// The runtime settles the reply as failed before any model call, so the end-of-reply hook never runs.
	reports.noteReplyOutcome({ type: 'submission_settled', instanceId: first.id, agentName: 'Coder', outcome: 'failed', error: { message: 'sandbox name "acp-x" is already in use' } });
	for (let tries = 0; toThreads.length < 2 && tries < 200; tries++) await new Promise((resolve) => setTimeout(resolve, 5));
	assert.deepEqual(
		toThreads.map((sent) => sent.text),
		['Do the first', 'Do the second'],
	);
	const failed = await sessions.getSession(first.id);
	assert.equal(failed.status, 'error');
	assert.equal(failed.threadState, 'waiting', 'it needs the user, not Done');
	assert.match(failed.errorMessage ?? '', /already in use/);
	// Starting its sandbox, as typing a reply wakes it, leaves a reply's failure for the user.
	await sessions.resumeSession(first.id);
	assert.equal((await sessions.getSession(first.id)).status, 'error');
	assert.equal((await sessions.getSession(first.id)).threadState, 'waiting');
	assert.match((await sessions.getSession(first.id)).errorMessage ?? '', /already in use/);
	await sessions.stopSession(first.id);
	// Sent again, its next reply clears the failure.
	reports.noteReplyOutcome({ type: 'submission_running', instanceId: first.id, agentName: 'Coder' });
	for (let tries = 0; (await getSessionRecord(first.id))?.failed && tries < 200; tries++) await new Promise((resolve) => setTimeout(resolve, 5));
	assert.equal((await sessions.getSession(first.id)).status, 'stopped');
});

test('tasks and routines are named in a few words by the title model, unless renamed first', async () => {
	const prompts: string[] = [];
	let answer = '"Daily tech briefing."';
	setProviders({
		sandbox: localSandboxProvider(path.join(dir, 'data')),
		store: diskStore(path.join(dir, 'data', 'objects')),
		git: fakeHost,
		models: fakeCatalog,
		text: {
			runs: (model) => model.startsWith('openrouter/'),
			write: async ({ prompt }) => {
				prompts.push(prompt);
				return { text: answer, inputTokens: 40, outputTokens: 4, cost: 0.0001 };
			},
		},
	});
	const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
	try {
		const space = await spaces.createSpace({ name: 'Names', repoIds: [] });
		const long = 'Go through the internet and capture the latest news on tech and AI from yesterday, with sources';
		const { titleFrom, cleanTitle } = await import('../src/services/tasks/titles.ts');
		assert.equal(titleFrom(long), 'Go through the internet and capture the latest news on…', 'the start of the brief, until the model answers or without one');
		assert.equal(cleanTitle('Title: **"Q3 pricing review."**\nBecause…'), 'Q3 pricing review');
		const thread = await spaces.startThread(space.id, { title: '', brief: long });
		await settle();
		assert.equal((await sessions.getSession(thread.id)).title, 'Daily tech briefing');
		assert.match(prompts[0], /capture the latest news/);
		assert.ok((await sessions.getSession(thread.id)).usage.cost > 0, 'the call counts on the task');

		// A title the coordinator gave stands; a task renamed meanwhile keeps your name.
		const named = await spaces.startThread(space.id, { title: 'Pricing', brief: 'Compare pricing' });
		const task = await sessions.createSession({ title: 'Compare pricing pages', titleFrom: 'Compare pricing pages' });
		await sessions.editSession(task.id, { title: 'Mine' });
		await settle();
		assert.equal((await sessions.getSession(named.id)).title, 'Pricing');
		assert.equal((await sessions.getSession(task.id)).title, 'Mine');

		// A routine is named once, and each run takes that name with its day.
		answer = 'Morning briefing';
		const routine = await automations.addAutomation(null, { kind: 'schedule', schedule: DAILY, prompt: long, spaceId: space.id });
		const calls = prompts.length;
		await automations.runAutomation(routine.id, { force: true });
		await automations.runAutomation(routine.id, { force: true });
		assert.equal(prompts.length, calls + 1, 'named on its first run only');
		const runs = (await sessions.listThreads(space.id)).filter((item) => item.automationId === routine.id);
		assert.equal(runs.length, 2);
		for (const run of runs) assert.match(run.title, /^Morning briefing · \w{3} \d{1,2}$/);
		const edited = await automations.editAutomation(routine.id, { kind: 'schedule', schedule: DAILY, prompt: 'Summarize the markets' });
		assert.equal(edited.title, null, 'new instructions are named again');
	} finally {
		setProviders({ sandbox: localSandboxProvider(path.join(dir, 'data')), store: diskStore(path.join(dir, 'data', 'objects')), git: fakeHost, models: fakeCatalog });
	}
});

test('project usage includes the entire first UTC chart day without moving the local month boundary', async () => {
	const { addSessionUsage } = await import('../src/db/sessions.ts');
	const space = await spaces.createSpace({ name: 'Boundary', repoIds: [] });
	const thread = await spaces.startThread(space.id, { title: 'Boundary', brief: 'Check usage' });
	await addSessionUsage(thread.id, { inputTokens: 10, outputTokens: 2, cost: 0.25 }, new Date('2026-12-01T04:00:00Z'));
	await addSessionUsage(thread.id, { inputTokens: 30, outputTokens: 4, cost: 0.5 }, new Date('2026-12-14T11:00:00Z'));
	const tz = process.env.TZ;
	try {
		process.env.TZ = 'America/Los_Angeles';
		const usage = await spaces.spaceUsage(space.id, new Date('2026-12-14T12:00:00Z'));
		assert.deepEqual(usage.daily[0], { day: '2026-12-01', tokens: 12, cost: 0.25 });
		assert.equal(usage.daily.reduce((sum, day) => sum + day.tokens, 0), 46);
		assert.equal(usage.month, 0.5, '04:00 UTC still belongs to November locally');
	} finally {
		if (tz === undefined) delete process.env.TZ;
		else process.env.TZ = tz;
	}
});

test('a project’s usage counts the month by thread, and its daily bars, with tokens, the last 14 days even across the month', async () => {
	const { addSessionUsage } = await import('../src/db/sessions.ts');
	const space = await spaces.createSpace({ name: 'Usage', repoIds: [] });
	const thread = await spaces.startThread(space.id, { title: 'Counted', brief: 'Count this' });
	await addSessionUsage(thread.id, { inputTokens: 900_000, outputTokens: 10_000, cost: 0 }, new Date('2026-09-28T12:00:00Z'));
	await addSessionUsage(thread.id, { inputTokens: 40_000, outputTokens: 2_000, cost: 0.002 }, new Date('2026-10-04T12:00:00Z'));
	const usage = await spaces.spaceUsage(space.id, new Date('2026-10-05T12:00:00Z'));
	assert.deepEqual(
		usage.byThread.map((row) => [row.title, row.tokens]),
		[['Counted', 42_000]],
		'the month starts on the 1st',
	);
	assert.deepEqual(
		usage.daily.map((day) => [day.day, day.tokens]),
		[
			['2026-09-28', 910_000],
			['2026-10-04', 42_000],
		],
		'the daily bars reach back into September',
	);
});
