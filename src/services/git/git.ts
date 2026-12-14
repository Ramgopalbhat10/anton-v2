import { randomBytes } from 'node:crypto';
import type { CommitData, CommitSource, GitHost, Machine, Signature, TreeChange } from '../../core/ports.ts';
import { quote, run } from '../../core/shell.ts';

/** `mode` is git's file mode: 100755 for executables, 120000 for symlinks. */
export type FileChange = { path: string; status: 'A' | 'M' | 'D'; mode?: string };
export type ChangeFileSummary = { path: string; status: 'A' | 'M' | 'D'; added: number; removed: number; binary?: boolean };
export type LogEntry = { sha: string; subject: string; at: string; pushed?: boolean };
export type Changes = { patch: string; files: FileChange[]; log: LogEntry[] };
export type ChangesSummary = { files: ChangeFileSummary[]; pushedSha: string | null };

export const repoDir = (machine: Machine) => `${machine.root}/repo`;

const AUTHOR = ['user.name "Anton"', 'user.email "anton@users.noreply.github.com"'];

/** A throwaway index, so diffs include new files without touching the index the agent sees. */
const withScratchIndex = (command: string) =>
	`export GIT_INDEX_FILE="$(mktemp)"; cp .git/index "$GIT_INDEX_FILE" 2>/dev/null; git add -A >/dev/null 2>&1; ${command}; status=$?; rm -f "$GIT_INDEX_FILE"; exit $status`;

/** A machine on this server reads the user's own git config, whose diff.mnemonicPrefix, diff.noprefix or colors would break the `a/` and `b/` paths patches are read and applied by. */
const PATCH = 'git diff --cached --no-renames --binary --no-color --no-ext-diff --no-textconv --src-prefix=a/ --dst-prefix=b/';

/** A chat's sandbox is an empty folder under git, so its changes and checkpoints work as a repo's. The first commit is empty and dated the epoch, so every chat's is the same. */
export const SCRATCH_BRANCH = 'scratch';
export const SCRATCH_BASE = '5dbaf08032448172a03f0a1292bf74bcd21a8898';
const SCRATCH_DATE = '1970-01-01T00:00:00Z';

/** A scratch folder has no .gitignore, so without these an `npm install` puts hundreds of files in Changes and its checkpoints. */
const SCRATCH_IGNORES = ['node_modules/', '.venv/', 'venv/', '__pycache__/', '*.pyc', '.pytest_cache/', '.mypy_cache/', '.next/', '.turbo/', '.parcel-cache/', '.cache/', '.npm/', '.DS_Store'];

/** Chats begun before it get it at their next look at Changes. */
const IGNORE_IN_SCRATCH = `mkdir -p .git/info && { grep -qxF 'node_modules/' .git/info/exclude 2>/dev/null || printf '%s\\n' ${SCRATCH_IGNORES.map(quote).join(' ')} >> .git/info/exclude; }`;

export async function initScratch(machine: Machine, after?: string): Promise<void> {
	const script = [
		`rm -rf repo && mkdir repo && cd repo && git init -q -b ${SCRATCH_BRANCH}`,
		AUTHOR.map((setting) => `git config ${setting}`).join(' && '),
		IGNORE_IN_SCRATCH,
		"git -c commit.gpgsign=false commit -q --allow-empty -m 'Scratch folder'",
		...(after ? [after] : []),
	].join(' && ');
	await run(machine, script, {
		cwd: machine.root,
		plain: true,
		env: { GIT_AUTHOR_DATE: SCRATCH_DATE, GIT_COMMITTER_DATE: SCRATCH_DATE },
	});
}

export async function cloneRepo(machine: Machine, url: string, auth: Record<string, string>): Promise<void> {
	const script = [
		`rm -rf repo && git clone --filter=blob:none ${quote(url)} repo`,
		AUTHOR.map((setting) => `git -C repo config ${setting}`).join(' && '),
	].join(' && ');
	await run(machine, script, { cwd: machine.root, env: auth, plain: true });
}

/** One command, as each is a round trip to the sandbox; the fetch happens only when the image lacks the commit. */
export async function checkoutTaskBranch(machine: Machine, branch: string, sha: string, auth: Record<string, string>): Promise<void> {
	const fetch = `git cat-file -e ${quote(`${sha}^{commit}`)} 2>/dev/null || git fetch --filter=blob:none origin ${quote(sha)}`;
	// The credentials are for the fetch alone: they are gone before checkout runs the repo's filters.
	const forget = Object.keys(auth).length ? `unset ${Object.keys(auth).join(' ')}; ` : '';
	await run(machine, `(${fetch}) && { ${forget}git checkout -f -B ${quote(branch)} ${quote(sha)} && git clean -fd; }`, { cwd: repoDir(machine), env: auth, plain: true });
}

/** Clones and checks out the starting commit in one round trip while dropping auth variables before checkout runs filters. */
export async function cloneAndCheckoutTaskBranch(machine: Machine, url: string, branch: string, sha: string, auth: Record<string, string>): Promise<void> {
	const fetch = `git cat-file -e ${quote(`${sha}^{commit}`)} 2>/dev/null || git fetch --filter=blob:none origin ${quote(sha)}`;
	const forget = Object.keys(auth).length ? `unset ${Object.keys(auth).join(' ')}; ` : '';
	const script = [
		`rm -rf repo && git clone --filter=blob:none ${quote(url)} repo`,
		AUTHOR.map((setting) => `git -C repo config ${setting}`).join(' && '),
		`(cd repo && (${fetch}) && { ${forget}git checkout -f -B ${quote(branch)} ${quote(sha)} && git clean -fd; })`,
	].join(' && ');
	await run(machine, script, { cwd: machine.root, env: auth, plain: true });
}

function scratchIndexSetup(baseSha: string): string[] {
	return [
		...(baseSha === SCRATCH_BASE ? [`${IGNORE_IN_SCRATCH} || exit $?`] : []),
		'export GIT_INDEX_FILE="$(mktemp)" || exit $?',
		'trap \'rm -f "$GIT_INDEX_FILE"\' EXIT',
		'if [ -f .git/index ]; then cp .git/index "$GIT_INDEX_FILE" || exit $?; else rm -f "$GIT_INDEX_FILE"; fi',
		'git add -A >/dev/null 2>&1 || exit $?',
	];
}

export function parseChangesOutput(out: string, nonce: string, hasMarkSince: boolean): Changes {
	const patchMarker = `\n${nonce}:PATCH\n`;
	const logMarker = `\n${nonce}:LOG\n`;
	const pushedMarker = `\n${nonce}:PUSHED\n`;
	const patchAt = out.indexOf(patchMarker);
	if (patchAt < 0) throw new Error('Unexpected changes output: missing PATCH marker');
	const patchStart = patchAt + patchMarker.length;
	const logAt = out.indexOf(logMarker, patchStart);
	if (logAt < 0) throw new Error('Unexpected changes output: missing LOG marker');
	const logStart = logAt + logMarker.length;
	const pushedAt = out.indexOf(pushedMarker, logStart);
	if (pushedAt < 0) throw new Error('Unexpected changes output: missing PUSHED marker');
	const names = out.slice(0, patchAt);
	const patch = out.slice(patchStart, logAt);
	const log = out.slice(logStart, pushedAt);
	const pushed = out.slice(pushedAt + pushedMarker.length);
	const host = hasMarkSince ? new Set(pushed.split('\n').filter(Boolean)) : null;
	return { patch, files: parseRaw(names), log: parseLog(log).map((entry) => (host ? { ...entry, pushed: host.has(entry.sha) } : entry)) };
}

export function parseChangesWithPushedOutput(out: string, nonce: string): Changes & { pushedSha: string | null } {
	const filesMarker = `\n${nonce}:FILES\n`;
	const filesAt = out.indexOf(filesMarker);
	if (filesAt < 0) throw new Error('Unexpected changes output: missing FILES marker');
	const pushedSha = out.slice(0, filesAt).trim() || null;
	return { ...parseChangesOutput(out.slice(filesAt + filesMarker.length), nonce, Boolean(pushedSha)), pushedSha };
}

/** With `since` (the last commit pushed) the diff starts there, so it holds only work the host lacks. */
export async function changes(machine: Machine, baseSha: string, since: string | null = null, markSince: string | null = since): Promise<Changes> {
	const cwd = repoDir(machine);
	const from = since ?? baseSha;
	const nonce = `__anton_changes_${randomBytes(8).toString('hex')}__`;
	const script = [
		...scratchIndexSetup(baseSha),
		`git diff --cached --no-renames --raw -z ${quote(from)} || exit $?`,
		`printf '\\n%s:PATCH\\n' ${quote(nonce)}`,
		`${PATCH} ${quote(from)} || exit $?`,
		`printf '\\n%s:LOG\\n' ${quote(nonce)}`,
		`git log --format='%H%x09%s%x09%cI' ${quote(`${baseSha}..HEAD`)} || exit $?`,
		`printf '\\n%s:PUSHED\\n' ${quote(nonce)}`,
		...(markSince ? [`git rev-list ${quote(`${baseSha}..${markSince}`)} || exit $?`] : []),
	].join('\n');
	return parseChangesOutput(await run(machine, script, { cwd, plain: true }), nonce, Boolean(markSince));
}

/** Changed file list without generating a full binary diff patch (for callers such as file trees and single-file revert). */
export async function changedFiles(machine: Machine, baseSha: string, since: string | null = null): Promise<FileChange[]> {
	const cwd = repoDir(machine);
	const from = since ?? baseSha;
	const script = [...scratchIndexSetup(baseSha), `git diff --cached --no-renames --raw -z ${quote(from)} || exit $?`].join('\n');
	return parseRaw(await run(machine, script, { cwd, plain: true }));
}

/** Checks `candidatePushedSha` locally (offline) and collects changes in a single exec to save a sandbox round trip. */
export async function changesWithPushed(
	machine: Machine,
	baseSha: string,
	candidatePushedSha: string | null,
	scope: 'unpushed' | 'branch',
): Promise<Changes & { pushedSha: string | null }> {
	if (!candidatePushedSha || !SHA.test(candidatePushedSha)) return { ...(await changes(machine, baseSha)), pushedSha: null };
	const cwd = repoDir(machine);
	const nonce = `__anton_changes_${randomBytes(8).toString('hex')}__`;
	const script = [
		'pushed=""',
		`if GIT_NO_LAZY_FETCH=1 GIT_ALLOW_PROTOCOL=none GIT_TERMINAL_PROMPT=0 git rev-parse -q --verify ${quote(`${candidatePushedSha}^{commit}`)} >/dev/null 2>&1; then pushed=${quote(candidatePushedSha)}; fi`,
		`from=${quote(baseSha)}`,
		...(scope === 'unpushed' ? ['if [ -n "$pushed" ]; then from="$pushed"; fi'] : []),
		...scratchIndexSetup(baseSha),
		`printf '%s\\n%s:FILES\\n' "$pushed" ${quote(nonce)}`,
		'git diff --cached --no-renames --raw -z "$from" || exit $?',
		`printf '\\n%s:PATCH\\n' ${quote(nonce)}`,
		`${PATCH} "$from" || exit $?`,
		`printf '\\n%s:LOG\\n' ${quote(nonce)}`,
		`git log --format='%H%x09%s%x09%cI' ${quote(`${baseSha}..HEAD`)} || exit $?`,
		`printf '\\n%s:PUSHED\\n' ${quote(nonce)}`,
		`if [ -n "$pushed" ]; then git rev-list ${quote(baseSha)}"..$pushed" || exit $?; fi`,
	].join('\n');
	return parseChangesWithPushedOutput(await run(machine, script, { cwd, plain: true }), nonce);
}

export type CheckpointChanges = {
	whole: Changes;
	since: { files: FileChange[]; patch: string } | null;
	pushedSha: string | null;
};

export function parseCheckpointChangesOutput(out: string, nonce: string): CheckpointChanges {
	const unpushedFilesMarker = `\n${nonce}:UNPUSHED_FILES\n`;
	const unpushedPatchMarker = `\n${nonce}:UNPUSHED_PATCH\n`;
	const filesAt = out.indexOf(unpushedFilesMarker);
	if (filesAt < 0) throw new Error('Unexpected checkpoint changes output: missing UNPUSHED_FILES marker');
	const filesStart = filesAt + unpushedFilesMarker.length;
	const patchAt = out.indexOf(unpushedPatchMarker, filesStart);
	if (patchAt < 0) throw new Error('Unexpected checkpoint changes output: missing UNPUSHED_PATCH marker');
	const { files, patch, log, pushedSha } = parseChangesWithPushedOutput(out.slice(0, filesAt), nonce);
	const since = pushedSha
		? { files: parseRaw(out.slice(filesStart, patchAt)), patch: out.slice(patchAt + unpushedPatchMarker.length) }
		: null;
	return { whole: { files, patch, log }, since, pushedSha };
}

/** Collects full branch changes, commit log with pushed flags, and unpushed delta in one sandbox round trip. */
export async function checkpointChanges(machine: Machine, baseSha: string, candidatePushedSha: string | null): Promise<CheckpointChanges> {
	if (!candidatePushedSha || !SHA.test(candidatePushedSha)) {
		return { whole: await changes(machine, baseSha), since: null, pushedSha: null };
	}
	const cwd = repoDir(machine);
	const nonce = `__anton_ckpt_${randomBytes(8).toString('hex')}__`;
	const script = [
		'pushed=""',
		`if GIT_NO_LAZY_FETCH=1 GIT_ALLOW_PROTOCOL=none GIT_TERMINAL_PROMPT=0 git rev-parse -q --verify ${quote(`${candidatePushedSha}^{commit}`)} >/dev/null 2>&1; then pushed=${quote(candidatePushedSha)}; fi`,
		...scratchIndexSetup(baseSha),
		`printf '%s\\n%s:FILES\\n' "$pushed" ${quote(nonce)}`,
		`git diff --cached --no-renames --raw -z ${quote(baseSha)} || exit $?`,
		`printf '\\n%s:PATCH\\n' ${quote(nonce)}`,
		`${PATCH} ${quote(baseSha)} || exit $?`,
		`printf '\\n%s:LOG\\n' ${quote(nonce)}`,
		`git log --format='%H%x09%s%x09%cI' ${quote(`${baseSha}..HEAD`)} || exit $?`,
		`printf '\\n%s:PUSHED\\n' ${quote(nonce)}`,
		`if [ -n "$pushed" ]; then git rev-list ${quote(baseSha)}"..$pushed" || exit $?; fi`,
		`printf '\\n%s:UNPUSHED_FILES\\n' ${quote(nonce)}`,
		'if [ -n "$pushed" ]; then git diff --cached --no-renames --raw -z "$pushed" || exit $?; fi',
		`printf '\\n%s:UNPUSHED_PATCH\\n' ${quote(nonce)}`,
		`if [ -n "$pushed" ]; then ${PATCH} "$pushed" || exit $?; fi`,
	].join('\n');
	return parseCheckpointChangesOutput(await run(machine, script, { cwd, plain: true }), nonce);
}

export function parseNumstatZ(out: string): Map<string, { added: number; removed: number; binary: boolean }> {
	const stats = new Map<string, { added: number; removed: number; binary: boolean }>();
	for (const entry of out.split('\0')) {
		if (!entry) continue;
		const first = entry.indexOf('\t');
		if (first < 0) continue;
		const second = entry.indexOf('\t', first + 1);
		if (second < 0) continue;
		const addedStr = entry.slice(0, first);
		const removedStr = entry.slice(first + 1, second);
		const path = entry.slice(second + 1);
		if (!path) continue;
		if (addedStr === '-' && removedStr === '-') stats.set(path, { added: 0, removed: 0, binary: true });
		else stats.set(path, { added: Number(addedStr) || 0, removed: Number(removedStr) || 0, binary: false });
	}
	return stats;
}

export function parseChangesSummaryOutput(out: string, nonce: string): ChangesSummary {
	const rawMarker = `\n${nonce}:RAW\n`;
	const numstatMarker = `\n${nonce}:NUMSTAT\n`;
	const rawAt = out.indexOf(rawMarker);
	if (rawAt < 0) throw new Error('Unexpected summary output: missing RAW marker');
	const rawStart = rawAt + rawMarker.length;
	const numstatAt = out.indexOf(numstatMarker, rawStart);
	if (numstatAt < 0) throw new Error('Unexpected summary output: missing NUMSTAT marker');
	const pushedSha = out.slice(0, rawAt).trim() || null;
	const files = parseRaw(out.slice(rawStart, numstatAt));
	const stats = parseNumstatZ(out.slice(numstatAt + numstatMarker.length));
	return {
		pushedSha,
		files: files.map((file) => {
			const stat = stats.get(file.path);
			return {
				path: file.path,
				status: file.status,
				added: stat?.added ?? 0,
				removed: stat?.removed ?? 0,
				...(stat?.binary ? { binary: true } : {}),
			};
		}),
	};
}

/** Per-file change counts without generating full `--binary` patches or reading commit logs. */
export async function changesSummaryWithPushed(
	machine: Machine,
	baseSha: string,
	candidatePushedSha: string | null,
	scope: 'unpushed' | 'branch',
): Promise<ChangesSummary> {
	const checkPushed = Boolean(candidatePushedSha && SHA.test(candidatePushedSha));
	const cwd = repoDir(machine);
	const nonce = `__anton_summary_${randomBytes(8).toString('hex')}__`;
	const script = [
		'pushed=""',
		...(checkPushed
			? [`if GIT_NO_LAZY_FETCH=1 GIT_ALLOW_PROTOCOL=none GIT_TERMINAL_PROMPT=0 git rev-parse -q --verify ${quote(`${candidatePushedSha}^{commit}`)} >/dev/null 2>&1; then pushed=${quote(candidatePushedSha!)}; fi`]
			: []),
		`from=${quote(baseSha)}`,
		...(scope === 'unpushed' && checkPushed ? ['if [ -n "$pushed" ]; then from="$pushed"; fi'] : []),
		...scratchIndexSetup(baseSha),
		`printf '%s\\n%s:RAW\\n' "$pushed" ${quote(nonce)}`,
		'git diff --cached --no-renames --raw -z "$from" || exit $?',
		`printf '\\n%s:NUMSTAT\\n' ${quote(nonce)}`,
		'git diff --cached --no-renames --numstat -z --no-ext-diff --no-textconv "$from" || exit $?',
	].join('\n');
	return parseChangesSummaryOutput(await run(machine, script, { cwd, plain: true }), nonce);
}

export const workingPatchCommand = (from: string) => `(${withScratchIndex(`${PATCH} ${from}`)})`;

/** So a build's untracked output never comes back whole. */
const MAX_OTHER_PATCH = 200_000;

/** Each repository it cloned or found is diffed from its last commit before `since`, under its own path; the agent's index is untouched. */
export async function otherRepoChanges(machine: Machine, since: Date, under = '/'): Promise<string> {
	const epoch = Math.floor(since.getTime() / 1000);
	const git = `git -c safe.directory='*'`;
	const script = [
		`for g in $(find ${quote(under)} -xdev -maxdepth 4 \\( -path /proc -o -path /sys -o -path /dev -o -name node_modules \\) -prune -o -name .git -type d -print 2>/dev/null); do`,
		'd="${g%/.git}"',
		`[ "$d" = ${quote(repoDir(machine))} ] && continue`,
		`if ${git} -C "$d" rev-parse -q --verify HEAD >/dev/null 2>&1; then base=$(${git} -C "$d" rev-list -1 --before=@${epoch} HEAD 2>/dev/null); else base=; fi`,
		`(cd "$d" && export GIT_INDEX_FILE="$(mktemp)"; cp .git/index "$GIT_INDEX_FILE" 2>/dev/null; ${git} add -A >/dev/null 2>&1; ${git} diff --cached --no-renames --binary --no-color --no-ext-diff --no-textconv --src-prefix="a$d/" --dst-prefix="b$d/" "\${base:-${EMPTY_TREE}}"; rm -f "$GIT_INDEX_FILE")`,
		`done | head -c ${MAX_OTHER_PATCH}; true`,
	].join('\n');
	return run(machine, script, { cwd: machine.root, timeoutMs: 60_000, plain: true });
}

export async function listFiles(machine: Machine): Promise<string[]> {
	const out = await run(machine, 'git ls-files -co --exclude-standard', { cwd: repoDir(machine), plain: true });
	return out.split('\n').filter(Boolean);
}

/** Run in a login shell, not `plain`: `git commit` runs the repository's hooks, which may need tools the login profile puts on PATH (nvm, mise). */
function commitScript(input: { baseSha: string; message: string }, withHead: boolean): string {
	// Unsigned, as a signature the host cannot reproduce would change the commit's hash.
	return (
		`git add -A && (git diff --cached --quiet || git -c commit.gpgsign=false commit -q -m ${quote(input.message)}) && ` +
		`git rev-list --count ${quote(`${input.baseSha}..HEAD`)}` +
		(withHead ? ' && git rev-parse HEAD' : '')
	);
}

/** Commits whatever is uncommitted, in the sandbox only. Returns how many commits the branch has past `baseSha`. */
export async function commitAll(machine: Machine, input: { baseSha: string; message: string }): Promise<number> {
	const out = await run(machine, commitScript(input, false), { cwd: repoDir(machine) });
	return Number(out.trim().split('\n').pop());
}

const UNPUSHED = '__anton_unpushed__';

/**
 * Commits whatever is uncommitted and lists what the host lacks in one command, as each is a round trip to the machine.
 * A caller that already asked the host for the branch's head passes it as `remoteHead`.
 */
export async function commitAndPush(
	machine: Machine,
	host: GitHost,
	input: { repo: string; branch: string; baseSha: string; message: string; remoteHead?: string | null },
): Promise<string | null> {
	const remoteHead = input.remoteHead !== undefined ? input.remoteHead : await host.branchHead(input.repo, input.branch);
	const out = await run(machine, `${commitScript(input, true)} && printf '%s\\n' ${UNPUSHED} && ${revListCommand(input.baseSha, remoteHead)}`, { cwd: repoDir(machine) });
	const lines = out.split('\n');
	const marker = lines.lastIndexOf(UNPUSHED);
	if (marker < 2) throw new Error(`Unexpected commit output: ${out.trim().slice(-500)}`);
	const ahead = Number(lines[marker - 2]);
	const head = lines[marker - 1].trim();
	if (ahead === 0) return null;
	const commits = lines.slice(marker + 1).filter(Boolean);
	await host.pushCommits({ repo: input.repo, branch: input.branch, head, commits, source: commitSource(machine), remoteHead });
	return head;
}

const SHA = /^[0-9a-f]{40}$/;

function revListCommand(baseSha: string, remoteHead: string | null): string {
	const exclude = remoteHead !== null && SHA.test(remoteHead) ? ` $(git cat-file -e ${quote(`${remoteHead}^{commit}`)} 2>/dev/null && printf %s ${quote(`^${remoteHead}`)})` : '';
	return `git rev-list --reverse --topo-order HEAD ${quote(`^${baseSha}`)}${exclude}`;
}

export async function unpushedCommits(machine: Machine, baseSha: string, remoteHead: string | null): Promise<string[]> {
	const out = await run(machine, revListCommand(baseSha, remoteHead), { cwd: repoDir(machine), plain: true });
	return out.split('\n').filter(Boolean);
}

const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
const BATCH_BLOB_LIMIT = 200;
const LF = 0x0a;
const batchDecoder = new TextDecoder();

export function parseCommitExecOutput(sha: string, out: string, nonce: string): CommitData {
	const parentMarker = `\n${nonce}:PARENT_TREE\n`;
	const changesMarker = `\n${nonce}:CHANGES\n`;
	const parentAt = out.indexOf(parentMarker);
	if (parentAt < 0) throw new Error(`Unexpected commit output for ${sha.slice(0, 7)}: missing PARENT_TREE marker`);
	const parentStart = parentAt + parentMarker.length;
	const changesAt = out.indexOf(changesMarker, parentStart);
	if (changesAt < 0) throw new Error(`Unexpected commit output for ${sha.slice(0, 7)}: missing CHANGES marker`);
	const raw = parseCommit(sha, out.slice(0, parentAt));
	const parentTree = out.slice(parentStart, changesAt).trim() || null;
	const changes = parseTreeChanges(out.slice(changesAt + changesMarker.length));
	return { ...raw, sha, parentTree, changes };
}

export function parseBatchBlobs(out: Uint8Array, requested: readonly string[]): Map<string, Uint8Array> {
	const blobs = new Map<string, Uint8Array>();
	let offset = 0;
	for (const expected of requested) {
		const nl = out.indexOf(LF, offset);
		if (nl < 0) throw new Error(`Could not read ${expected} from the repo: incomplete batch header`);
		const header = batchDecoder.decode(out.subarray(offset, nl));
		offset = nl + 1;
		const parts = header.split(' ');
		const [sha, kind, rawSize] = parts;
		if (kind === 'missing' || parts.length < 3 || kind !== 'blob') {
			throw new Error(`Could not read ${sha || expected} from the repo: ${header}`);
		}
		const size = Number(rawSize);
		if (!Number.isInteger(size) || size < 0 || offset + size > out.length) {
			throw new Error(`Could not read ${sha} from the repo: incomplete blob data`);
		}
		blobs.set(sha, out.slice(offset, offset + size));
		offset += size;
		if (offset < out.length && out[offset] === LF) offset += 1;
	}
	return blobs;
}

export function commitSource(machine: Machine): CommitSource {
	const cwd = repoDir(machine);
	return {
		async commit(sha) {
			const nonce = `__anton_commit_${randomBytes(8).toString('hex')}__`;
			const script = [
				`git cat-file commit ${quote(sha)} || exit $?`,
				`printf '\\n%s:PARENT_TREE\\n' ${quote(nonce)}`,
				`p=$(git rev-parse -q --verify ${quote(`${sha}^1`)} 2>/dev/null) || p=""`,
				`if [ -n "$p" ]; then git rev-parse "$p^{tree}" || exit $?; fi`,
				`printf '\\n%s:CHANGES\\n' ${quote(nonce)}`,
				`git diff-tree -r -z --raw --no-renames --no-commit-id "\${p:-${EMPTY_TREE}}" ${quote(sha)} || exit $?`,
			].join('\n');
			return parseCommitExecOutput(sha, await run(machine, script, { cwd, plain: true }), nonce);
		},
		async blob(sha) {
			const result = await machine.exec(`git cat-file blob ${sha}`, { cwd, plain: true });
			if (result.exitCode !== 0) throw new Error(`Could not read ${sha} from the repo: ${result.stderr.trim()}`);
			return result.stdout;
		},
		async blobs(shas) {
			const unique = [...new Set(shas)];
			const outMap = new Map<string, Uint8Array>();
			for (let start = 0; start < unique.length; start += BATCH_BLOB_LIMIT) {
				const chunk = unique.slice(start, start + BATCH_BLOB_LIMIT);
				const result = await machine.exec('git cat-file --batch', { cwd, stdin: new TextEncoder().encode(`${chunk.join('\n')}\n`), plain: true });
				if (result.exitCode !== 0) throw new Error(`Could not read blobs from the repo: ${result.stderr.trim()}`);
				for (const [sha, bytes] of parseBatchBlobs(result.stdout, chunk)) outMap.set(sha, bytes);
			}
			return outMap;
		},
	};
}

function parseSignature(line: string): Signature {
	const match = /^(.*) <(.*)> (\d+) ([+-])(\d{2})(\d{2})$/.exec(line);
	if (!match) throw new Error(`Unreadable commit signature: ${line}`);
	const [, name, email, seconds, sign, hours, minutes] = match;
	const offset = (sign === '-' ? -1 : 1) * (Number(hours) * 60 + Number(minutes));
	const local = new Date((Number(seconds) + offset * 60) * 1000).toISOString().slice(0, 19);
	return { name, email, date: `${local}${sign}${hours}:${minutes}` };
}

/** A signature or any other header would be lost on the host and change the hash, so those commits are refused. */
export function parseCommit(sha: string, raw: string): Pick<CommitData, 'tree' | 'parents' | 'author' | 'committer' | 'message'> {
	const split = raw.indexOf('\n\n');
	const headers = (split === -1 ? raw : raw.slice(0, split)).split('\n');
	const message = split === -1 ? '' : raw.slice(split + 2);
	const value = (name: string) => headers.filter((line) => line.startsWith(`${name} `)).map((line) => line.slice(name.length + 1));
	const other = headers.find((line) => !/^(tree|parent|author|committer) /.test(line));
	if (other !== undefined) throw new Error(`Commit ${sha.slice(0, 7)} has a "${other.split(' ')[0]}" header (a signature?), so it can't be pushed unchanged. Recreate it without one.`);
	const [tree] = value('tree');
	const [author] = value('author');
	const [committer] = value('committer');
	if (!tree || !author || !committer) throw new Error(`Commit ${sha.slice(0, 7)} is incomplete`);
	return { tree, parents: value('parent'), author: parseSignature(author), committer: parseSignature(committer), message };
}

export function parseTreeChanges(out: string): TreeChange[] {
	const fields = out.split('\0');
	const changes: TreeChange[] = [];
	for (let index = 0; index + 1 < fields.length; index += 2) {
		const [oldMode, newMode, , newSha, status] = fields[index].slice(1).split(' ');
		const path = fields[index + 1];
		if (!status || !path) continue;
		changes.push(status === 'D' ? { path, mode: oldMode, sha: null } : { path, mode: newMode, sha: newSha });
	}
	return changes;
}

export function parseRaw(out: string): FileChange[] {
	const fields = out.split('\0');
	const changes: FileChange[] = [];
	for (let index = 0; index + 1 < fields.length; index += 2) {
		const [, mode, , , status] = fields[index].split(' ');
		const path = fields[index + 1];
		if (!status || !path) continue;
		const kind = (status[0] === 'A' || status[0] === 'D' ? status[0] : 'M') as FileChange['status'];
		changes.push(kind === 'D' ? { path, status: kind } : { path, status: kind, mode });
	}
	return changes;
}

export function parseLog(out: string): LogEntry[] {
	return out
		.split('\n')
		.filter(Boolean)
		.map((line) => {
			const [sha, subject, at] = line.split('\t');
			return { sha, subject, at };
		});
}
