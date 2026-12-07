import { InvalidInputError, NotFoundError } from '../../core/errors.ts';
import type { Machine } from '../../core/ports.ts';
import { quote, run } from '../../core/shell.ts';
import { getProject } from '../../db/projects.ts';
import { getSessionRecord, updateSession } from '../../db/sessions.ts';
import { getProviders } from '../../providers/index.ts';
import { memoizeInChangesView } from '../artifacts/files.ts';
import { repoDir, workingPatchCommand } from './git.ts';
import { bringCommit, hasCommit, OFFLINE_GIT } from './host-commits.ts';
import { logProblem } from '../../core/log.ts';
import { machineFor } from '../sandbox/workspace.ts';

/** Kept in the machine until the merge is committed. */
const PENDING = '.git/anton-merged-base';

export async function conflictedFiles(machine: Machine): Promise<string[]> {
	const out = await run(machine, 'git diff --name-only --diff-filter=U', { cwd: repoDir(machine), env: OFFLINE_GIT, plain: true });
	return out.split('\n').filter(Boolean);
}

const list = (paths: string[]) => paths.map((path) => `- ${path}`).join('\n');

/** The machine has no credentials, so the base's files come through the host's API (`bringCommit`); conflicts are left for the agent. */
export async function mergeBaseBranch(id: string): Promise<string> {
	const session = await getSessionRecord(id);
	if (!session) throw new NotFoundError('Session not found');
	if (!session.projectId) throw new InvalidInputError('A chat has no base branch to merge.');
	if (session.review) throw new InvalidInputError("This task reviews someone else's pull request, and its branch follows theirs.");
	const project = await getProject(session.projectId);
	if (!project) throw new NotFoundError('Project not found');
	const machine = await machineFor(id);
	const cwd = repoDir(machine);
	if ((await machine.exec('git rev-parse -q --verify MERGE_HEAD', { cwd, env: OFFLINE_GIT, plain: true })).exitCode === 0) {
		const left = await conflictedFiles(machine);
		throw new InvalidInputError(
			left.length ? `A merge is already under way, with conflicts left in:\n${list(left)}\nResolve them, git add them and commit.` : 'A merge is already under way: commit it with git commit --no-edit.',
		);
	}
	if ((await run(machine, 'git status --porcelain', { cwd, env: OFFLINE_GIT, plain: true })).trim()) {
		throw new InvalidInputError('Commit your changes first (git add -A && git commit -m "…"), then merge the base branch.');
	}
	const { git } = getProviders();
	const base = session.baseBranch;
	const head = await git.branchHead(project.repoFullName, base);
	if (!head) throw new InvalidInputError(`${base} no longer exists on GitHub.`);
	const short = head.slice(0, 7);
	if ((await machine.exec(`git merge-base --is-ancestor ${head} HEAD`, { cwd, env: OFFLINE_GIT, plain: true })).exitCode === 0) {
		return `Your branch already has the latest ${base} (${short}).`;
	}
	// The stand-in's parent is where the task branch left the base, so git finds the same merge base the host does.
	const forkPoint = await git.mergeBase(project.repoFullName, head, session.baseSha);
	await bringCommit(machine, project.repoFullName, head, forkPoint, `${base} at ${head}, brought in by Anton from GitHub`);
	await run(machine, `printf %s ${head} > ${PENDING}`, { cwd, plain: true });
	const merged = await machine.exec(`git -c commit.gpgsign=false merge --no-ff --no-edit -m ${quote(`Merge ${base} into ${session.branch}`)} ${head}`, {
		cwd,
		env: OFFLINE_GIT,
		timeoutMs: 5 * 60_000,
		plain: true,
	});
	if (merged.exitCode === 0) {
		await settleMergedBase(id, machine);
		return `Merged the latest ${base} (${short}) with no conflicts. Run the relevant checks, then call open_pull_request to update the pull request.`;
	}
	const conflicted = await conflictedFiles(machine);
	if (!conflicted.length) {
		await run(machine, `rm -f ${PENDING}`, { cwd, plain: true });
		throw new Error(`git merge failed: ${(merged.stderr || new TextDecoder().decode(merged.stdout)).trim().slice(-1000)}`);
	}
	return [
		`Merged the latest ${base} (${short}); these files have conflicts:`,
		list(conflicted),
		'Resolve each one: read both sides, keep what each meant, and remove the conflict markers. Then git add them, run the relevant checks,',
		'commit the merge with git commit --no-edit, and call open_pull_request to update the pull request.',
	].join('\n');
}

/** From then on the task's changes are measured from that base, so its diff and reviews leave out what the base already had. */
export async function settleMergedBase(id: string, machine: Machine): Promise<void> {
	const cwd = repoDir(machine);
	const pending = await machine.exec(`cat ${PENDING}`, { cwd, plain: true });
	const sha = new TextDecoder().decode(pending.stdout).trim();
	if (pending.exitCode !== 0 || !sha) return;
	if ((await machine.exec(`git merge-base --is-ancestor ${sha} HEAD`, { cwd, env: OFFLINE_GIT, plain: true })).exitCode !== 0) return;
	await updateSession(id, { baseSha: sha });
	await run(machine, `rm -f ${PENDING}`, { cwd, plain: true });
}

const SHA = /^[0-9a-f]{40}$/;

/**
 * For a base the agent fetched and merged with its own git, which leaves no note for `settleMergedBase`; without this a
 * thread that only took the latest main ended with a hundred files of other pull requests as its change. The host, not
 * the agent's machine, says whether the shared commit is on the base branch. Never throws.
 */
export async function settleFetchedBase(id: string, machine: Machine): Promise<void> {
	return memoizeInChangesView(`base\0${id}`, async () => {
		try {
			const session = await getSessionRecord(id);
			if (!session?.projectId || session.review || !SHA.test(session.baseSha)) return;
			const refs = [`refs/remotes/origin/${session.baseBranch}`, 'FETCH_HEAD'];
			const found = await machine.exec(
				`best=${session.baseSha}; for ref in ${refs.map(quote).join(' ')}; do shared=$(git merge-base HEAD "$ref" 2>/dev/null) || continue; ` +
					'[ "$shared" != "$best" ] && git merge-base --is-ancestor "$best" "$shared" 2>/dev/null && best=$shared; done; printf %s "$best"',
				{ cwd: repoDir(machine), env: OFFLINE_GIT, plain: true },
			);
			const shared = new TextDecoder().decode(found.stdout).trim();
			if (found.exitCode !== 0 || !SHA.test(shared) || shared === session.baseSha) return;
			const project = await getProject(session.projectId);
			if (!project) return;
			const { git } = getProviders();
			const head = await git.branchHead(project.repoFullName, session.baseBranch);
			if (!head) return;
			if (head !== shared && (await git.mergeBase(project.repoFullName, head, shared)) !== shared) return;
			await updateSession(id, { baseSha: shared });
		} catch (error) {
			logProblem('warn', 'Could not tell whether the task branch took in a newer base', error, id);
		}
	});
}

export function nextBranch(branch: string): string {
	const numbered = /^(.*)-v(\d+)$/.exec(branch);
	return numbered ? `${numbered[1]}-v${Number(numbered[2]) + 1}` : `${branch}-v2`;
}

const CARRIED = '.git/anton-carried.patch';

/** A squash merge puts the work on the base as a new commit, so pushing more to the old branch would offer it all again. Unpushed work is carried over as a patch. */
export async function branchAfterMerge(id: string, machine: Machine): Promise<{ branch: string; conflicts: string[] }> {
	const session = await getSessionRecord(id);
	if (!session) throw new NotFoundError('Session not found');
	const project = session.projectId ? await getProject(session.projectId) : null;
	if (!project) throw new NotFoundError('Project not found');
	const { git } = getProviders();
	const cwd = repoDir(machine);
	const pushed = session.pushedSha ?? (session.prUrl ? (await git.pullRequest(session.prUrl)).headSha : null);
	if (!pushed || !(await hasCommit(machine, pushed))) throw new Error('The sandbox lacks the commit the merged pull request ended at, so its later work cannot be told apart.');
	await run(machine, `${workingPatchCommand(pushed)} > ${CARRIED}`, { cwd, env: OFFLINE_GIT, plain: true });
	if (Number((await run(machine, `wc -c < ${CARRIED}`, { cwd, plain: true })).trim()) === 0) {
		await run(machine, `rm -f ${CARRIED}`, { cwd, plain: true });
		throw new InvalidInputError('There are no changes since the merged pull request to open a new one with.');
	}
	const head = await git.branchHead(project.repoFullName, session.baseBranch);
	if (!head) throw new InvalidInputError(`${session.baseBranch} no longer exists on GitHub.`);
	await bringCommit(machine, project.repoFullName, head, await git.mergeBase(project.repoFullName, head, pushed), `${session.baseBranch} at ${head}, brought in by Anton from GitHub`);
	let branch = nextBranch(session.branch);
	for (let tries = 0; (await git.branchHead(project.repoFullName, branch)) !== null; tries += 1) {
		if (tries > 20) throw new Error(`Could not find a free branch name after ${session.branch}`);
		branch = nextBranch(branch);
	}
	await run(machine, `git checkout -q -f -B ${quote(branch)} ${head} && git clean -fdq`, { cwd, env: OFFLINE_GIT, plain: true });
	const carried = await machine.exec(`git apply --3way --binary ${CARRIED}`, { cwd, env: OFFLINE_GIT, plain: true });
	const conflicts = await conflictedFiles(machine);
	await run(machine, `rm -f ${CARRIED}`, { cwd, plain: true });
	if (carried.exitCode !== 0 && conflicts.length === 0) throw new Error(`Could not carry the work over to ${branch}: ${carried.stderr.trim().slice(-1000)}`);
	await updateSession(id, { branch, baseSha: head, pushedSha: null, prUrl: null, pullRequestJson: null });
	return { branch, conflicts };
}
