import { isEvalArm } from '../../db/skill-evals.ts';
import { attributeSkillsSoon } from '../insights/skill-attribution.ts';
import { skillsUsedLine } from '../insights/skill-usage.ts';
import { generalSettings } from '../models/general.ts';
import { getProject } from '../../db/projects.ts';
import { getPullRequestRecord, listPullRequestRecords, type PullRequestRecord, recordPullRequest, setPullRequestState } from '../../db/pull-requests.ts';
import { getSessionRecord, updateSession } from '../../db/sessions.ts';
import { getProviders } from '../../providers/index.ts';
import { branchAfterMerge, conflictedFiles, settleFetchedBase, settleMergedBase } from './base-merge.ts';
import { saveCheckpoint } from './checkpoints.ts';
import { reviewAfterPush } from './code-review.ts';
import { commitAll, commitAndPush } from './git.ts';
import { savePullRequestStatus } from './pr-status.ts';
import { watchPullRequest } from './pr-watch.ts';
import { machineFor } from '../sandbox/workspace.ts';
import { InvalidInputError, NotFoundError } from '../../core/errors.ts';
import type { MergeMethod, PullRequestDetail, PullRequestState } from '../../core/ports.ts';
import { safeRelativePath } from '../../core/shell.ts';
import { announce } from '../../core/changes.ts';
import { clearCachedChangesView, decodeDiffText, type DiffFileContents, hostFileOrNull } from '../artifacts/files.ts';

const numberOf = (url: string) => Number(/\/pull\/(\d+)/.exec(url)?.[1] ?? 0);

/**
 * What `open_pull_request` does while a reply runs: commits in the sandbox and checks a push could go, without pushing.
 * The push happens once, when the reply ends (`src/services/replies/push-gate.ts`): each push starts the host's checks and
 * Anton's Reviewer over again, and an agent that pushed early pushed again after every later fix.
 */
export async function preparePullRequest(id: string, input: { title: string }): Promise<void> {
	const session = await getSessionRecord(id);
	if (session && !session.projectId) throw new InvalidInputError('A chat has no repository to open a pull request on.');
	if (!session) throw new NotFoundError('Session not found');
	if (session.review) throw new InvalidInputError("This task reviews someone else's pull request; Anton does not push to it. Describe fixes in the review instead.");
	if (await isEvalArm(id)) throw new InvalidInputError('This task replays an earlier one to test a skill; it never opens a pull request. Leave the change in the working tree.');
	const machine = await machineFor(id);
	const conflicted = await conflictedFiles(machine);
	if (conflicted.length) throw new InvalidInputError(`Resolve the merge conflicts first, then git add the files: ${conflicted.join(', ')}`);
	const ahead = await commitAll(machine, { baseSha: session.baseSha, message: input.title });
	if (ahead === 0) throw new InvalidInputError('There are no changes to open a pull request with.');
}

/** Pushes through the host's API with Anton's own credentials, so they never enter the agent's machine. */
export async function openPullRequest(id: string, input: { title: string; body: string }, options: { checkpoint?: boolean } = {}): Promise<string> {
	let session = await getSessionRecord(id);
	if (session && !session.projectId) throw new InvalidInputError('A chat has no repository to open a pull request on.');
	const project = session && (await getProject(session.projectId));
	if (!session || !project) throw new NotFoundError('Session not found');
	if (session.review) throw new InvalidInputError("This task reviews someone else's pull request; Anton does not push to it. Describe fixes in the review instead.");
	if (await isEvalArm(id)) throw new InvalidInputError('This task replays an earlier one to test a skill; it never opens a pull request. Leave the change in the working tree.');
	const { git } = getProviders();
	const repo = project.repoFullName;
	const machine = await machineFor(id);
	// Each is a round trip to the host or the machine (about a second each on Modal) and none needs another's answer.
	const merged = session.prUrl ? (session.pullRequest?.state === 'merged' ? Promise.resolve(true) : git.pullRequestState(session.prUrl).then((state) => state === 'merged', () => false)) : Promise.resolve(false);
	let [isMerged, conflicted, remoteHead] = await Promise.all([merged, conflictedFiles(machine), git.branchHead(repo, session.branch), settleFetchedBase(id, machine)]);
	if (isMerged) {
		await setPullRequestState(session.prUrl!, 'merged');
		attributeSkillsSoon(session.prUrl!);
		await branchAfterMerge(id, machine);
		// The branch and its base moved: what was read above was of the merged pull request's branch.
		clearCachedChangesView();
		const moved = (await getSessionRecord(id))!;
		[conflicted, remoteHead] = await Promise.all([conflictedFiles(machine), git.branchHead(repo, moved.branch), settleFetchedBase(id, machine)]);
	}
	if (conflicted.length) throw new InvalidInputError(`Resolve the merge conflicts first, then git add the files: ${conflicted.join(', ')}`);
	session = (await getSessionRecord(id))!;
	const pushed = await commitAndPush(machine, git, {
		repo,
		branch: session.branch,
		baseSha: session.baseSha,
		message: input.title,
		remoteHead,
	});
	if (!pushed) throw new InvalidInputError('There are no changes to open a pull request with.');
	const skills = (await generalSettings()).skillsFooter ? await skillsUsedLine(id) : '';
	const [url] = await Promise.all([
		git.openPullRequest({
			repo,
			head: session.branch,
			base: session.baseBranch,
			title: input.title,
			body: skills ? `${input.body.trimEnd()}\n\n---\n${skills}` : input.body,
		}),
		updateSession(id, { pushedSha: pushed }),
		settleMergedBase(id, machine),
	]);
	await updateSession(id, { prUrl: url, pullRequestJson: JSON.stringify({ url, state: 'open', checks: null, runs: [] }) });
	await recordPullRequest({ url, sessionId: id, repo, number: numberOf(url), title: input.title, head: session.branch, base: session.baseBranch, state: 'open' });
	announce({ kind: 'task', id, what: 'pr-metadata' });
	// Its checks start now; the card follows them closely rather than on the next slow round.
	watchPullRequest(id);
	if (options.checkpoint !== false) await saveCheckpoint(id, machine);
	reviewAfterPush(id, pushed);
	return url;
}

export type PullRequestView = { url: string; state: PullRequestState | null };

export async function pullRequestView(id: string): Promise<PullRequestView | null> {
	const session = await getSessionRecord(id);
	if (!session) throw new NotFoundError('Session not found');
	if (!session.prUrl) return null;
	// The link is still worth showing when the host can't be reached.
	const state = await getProviders().git.pullRequestState(session.prUrl).catch(() => null);
	if (state && state !== session.pullRequest?.state) {
		const open = state === 'open' || state === 'draft';
		const checks = open ? session.pullRequest : null;
		await savePullRequestStatus(session, { state, checks: checks?.checks ?? null, runs: checks?.runs ?? [] });
	}
	return { url: session.prUrl, state };
}

export type PullRequestItem = PullRequestRecord & { current: boolean };

export async function pullRequestsOf(id: string): Promise<PullRequestItem[]> {
	const session = await getSessionRecord(id);
	if (!session) throw new NotFoundError('Session not found');
	const records = await listPullRequestRecords(id);
	return records.map((record) => {
		const current = record.url === session.prUrl;
		return { ...record, current, state: (current ? session.pullRequest?.state : null) ?? record.state };
	});
}

async function recordOf(id: string, number: number): Promise<PullRequestRecord> {
	const record = await getPullRequestRecord(id, number);
	if (!record) throw new NotFoundError('This task has no such pull request');
	return record;
}

async function detailRecord(id: string, number: number) {
	const record = await getPullRequestRecord(id, number);
	const session = record ? null : await getSessionRecord(id);
	const url = record?.url ?? (session?.prUrl && numberOf(session.prUrl) === number ? session.prUrl : null);
	if (!url) throw new NotFoundError('This task has no such pull request');
	return { record, url };
}

export async function pullRequestMetadata(id: string, number: number) {
	const { url } = await detailRecord(id, number);
	return getProviders().git.pullRequestMetadata(url);
}

export async function pullRequestDetail(id: string, number: number): Promise<PullRequestDetail> {
	const { record, url } = await detailRecord(id, number);
	const detail = await getProviders().git.pullRequestDetail(url);
	if (record && (detail.state !== record.state || detail.mergedAt !== record.mergedAt)) {
		await setPullRequestState(url, detail.state, detail.mergedAt);
		attributeSkillsSoon(url);
	}
	return detail;
}

export async function pullRequestDiff(id: string, number: number): Promise<string> {
	const { url } = await detailRecord(id, number);
	return getProviders().git.pullRequestDiff(url);
}

export async function pullRequestDiffFiles(id: string, number: number, input: { path: string; prevPath?: string }): Promise<DiffFileContents> {
	const { url } = await detailRecord(id, number);
	return diffFilesOf(url, input);
}

/** Both sides of one file the pull request changes, read from the host at its merge base and its head. */
export async function diffFilesOf(url: string, input: { path: string; prevPath?: string }): Promise<DiffFileContents> {
	const path = safeRelativePath(input.path);
	const oldPath = input.prevPath ? safeRelativePath(input.prevPath) : path;
	const { git } = getProviders();
	const info = await git.pullRequest(url);
	const oldRef = info.baseSha ? await git.mergeBase(info.repo, info.baseSha, info.headSha).catch(() => info.baseSha!) : info.baseBranch;
	const [oldBytes, newBytes] = await Promise.all([
		hostFileOrNull(info.repo, oldRef, oldPath),
		hostFileOrNull(info.repo, info.headSha, path),
	]);
	return { oldText: decodeDiffText(oldBytes), newText: decodeDiffText(newBytes) };
}

/** Only while its head is still the one you saw (`sha`). */
export async function mergePullRequest(id: string, number: number, input: { method?: MergeMethod; sha?: string } = {}): Promise<PullRequestDetail> {
	const session = await getSessionRecord(id);
	if (!session) throw new NotFoundError('Session not found');
	if (session.review) throw new InvalidInputError("This task reviews someone else's pull request; merge it on GitHub.");
	const record = await recordOf(id, number);
	const { git } = getProviders();
	await git.mergePullRequest(record.url, { method: input.method ?? 'squash', title: `${record.title} (#${record.number})`, sha: input.sha }).catch((error: unknown) => {
		// The host says why in words (checks required, not mergeable, head moved); that is what the panel shows.
		const reason = error instanceof Error ? /"message":"([^"]+)"/.exec(error.message)?.[1] : undefined;
		throw reason ? new InvalidInputError(`GitHub did not merge it: ${reason}`) : error;
	});
	const detail = await git.pullRequestDetail(record.url).catch(() => null);
	await setPullRequestState(record.url, 'merged', detail?.mergedAt ?? new Date().toISOString());
	attributeSkillsSoon(record.url);
	if (record.url === session.prUrl) {
		if (!session.pushedSha && detail) await updateSession(id, { pushedSha: detail.headSha });
		await savePullRequestStatus(session, { state: 'merged', checks: null, runs: [] });
	}
	announce({ kind: 'task', id, what: 'state' });
	announce({ kind: 'task', id, what: 'pr-metadata' });
	if (!detail) throw new Error('Merged, but the pull request could not be read back.');
	return detail;
}
