import type {
	CheckResult,
	CommitData,
	CommitSource,
	DiscussionEntry,
	GitHost,
	InboxPullRequest,
	InboxReason,
	PullRequestDetail,
	PullRequestComment,
	PullRequestInfo,
	PullRequestInput,
	PullRequestState,
	PullRequestSummary,
	RepoInfo,
	ReviewComment,
	ReviewInbox,
	ReviewVerdict,
	TreeChange,
	TreeEntry,
} from '../../core/ports.ts';

/** Requests that take longer than this fail, so a stuck connection never stalls the headless loop. */
const TIMEOUT_MS = 30_000;
/** A file upload or a repo download may take longer than an ordinary request. */
const UPLOAD_TIMEOUT_MS = 5 * 60_000;
/** Lists longer than this many pages are cut, oldest pages first kept. */
const MAX_PAGES = 10;
/** GET answers kept to ask GitHub whether they changed; the least recently used beyond this are dropped. */
const MAX_SAVED = 500;
/** A larger answer (a big repository's tree) is not kept. */
const MAX_SAVED_CHARS = 1_000_000;

const PULL_URL = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)$/;

type PullRequest = {
	html_url: string;
	number: number;
	title: string;
	body: string | null;
	user: { login: string; type?: string } | null;
	author_association?: string;
	state: 'open' | 'closed';
	draft: boolean;
	merged_at: string | null;
	updated_at: string;
	/** Null while the host is still working out whether it merges cleanly. */
	mergeable?: boolean | null;
	head: { sha: string; ref: string };
	base: { sha: string; ref: string };
	created_at?: string;
	closed_at?: string | null;
	merged_by?: { login: string } | null;
	additions?: number;
	deletions?: number;
	changed_files?: number;
	labels?: Array<{ name: string }>;
};
type CommitStatus = { context: string; state: 'error' | 'failure' | 'pending' | 'success'; description: string | null; target_url: string | null };
type CheckRun = { name: string; status: string; conclusion: string | null; html_url: string; output?: { title?: string | null; summary?: string | null } };
type Comment = { id: number; user: { login: string; type?: string } | null; author_association?: string; body: string | null; state?: string; created_at?: string; submitted_at?: string; path?: string; line?: number | null; original_line?: number | null; side?: string; in_reply_to_id?: number | null; diff_hunk?: string };

/** Each reviewer's latest verdict counts: approved when one approves and none still asks for changes. */
function approvedBy(reviews: Comment[]): boolean {
	const latest = new Map<string, string>();
	for (const review of reviews) {
		if (review.user && (review.state === 'APPROVED' || review.state === 'CHANGES_REQUESTED' || review.state === 'DISMISSED')) latest.set(review.user.login, review.state);
	}
	const verdicts = [...latest.values()];
	return verdicts.includes('APPROVED') && !verdicts.includes('CHANGES_REQUESTED');
}

const FAILING = new Set(['failure', 'timed_out', 'startup_failure']);

/** Cancelled, stale and waiting-for-approval runs are not failures of the code. */
function statusOf(run: CheckRun): CheckResult['status'] {
	if (run.status !== 'completed') return 'pending';
	if (FAILING.has(run.conclusion ?? '')) return 'failed';
	return run.conclusion === 'success' ? 'passed' : 'skipped';
}

function checkOf(run: CheckRun): CheckResult {
	const status = statusOf(run);
	const summary = (run.output?.title || run.output?.summary || run.conclusion || '').trim().slice(0, 500);
	return { name: run.name, status, summary, url: run.html_url };
}

/** CI that reports through the older commit status API instead of check runs. */
function statusCheckOf(status: CommitStatus): CheckResult {
	const states: Record<CommitStatus['state'], CheckResult['status']> = { error: 'failed', failure: 'failed', pending: 'pending', success: 'passed' };
	return { name: status.context, status: states[status.state], summary: (status.description ?? '').trim().slice(0, 500), url: status.target_url ?? '' };
}

const TRUSTED = new Set(['OWNER', 'MEMBER', 'COLLABORATOR']);

/** People who can push to the repo, and apps installed on it; anyone else could steer the agent from a public repo. */
const isTrusted = (comment: Comment) => TRUSTED.has(comment.author_association ?? '') || comment.user?.type === 'Bot';

function summaryOf(pull: PullRequest): PullRequestSummary {
	return {
		url: pull.html_url,
		number: pull.number,
		title: pull.title,
		author: pull.user?.login ?? 'someone',
		trusted: TRUSTED.has(pull.author_association ?? ''),
		draft: pull.draft,
		headBranch: pull.head.ref,
		headSha: pull.head.sha,
		updatedAt: pull.updated_at,
		...(pull.labels ? { labels: pull.labels.map((label) => label.name) } : {}),
	};
}

function commentOf(kind: string, comment: Comment): PullRequestComment {
	const code = codeOf(comment.diff_hunk);
	return {
		id: `${kind}-${comment.id}`,
		author: comment.user?.login ?? 'someone',
		body: (comment.body ?? '').trim(),
		path: comment.path ?? null,
		line: comment.line ?? comment.original_line ?? null,
		at: comment.submitted_at ?? comment.created_at ?? '',
		...(comment.side ? { side: comment.side === 'LEFT' ? ('old' as const) : ('new' as const) } : {}),
		...(comment.original_line != null && comment.line == null ? { outdated: true } : {}),
		...(comment.in_reply_to_id ? { replyTo: `${kind}-${comment.in_reply_to_id}` } : {}),
		...(code !== null ? { code } : {}),
	};
}

/** A line comment's `diff_hunk` ends on the line it was left on, prefixed with its `+`, `-` or space. */
function codeOf(hunk: string | undefined): string | null {
	const last = (hunk ?? '').split('\n').filter((line) => line && !line.startsWith('\\') && !line.startsWith('@@')).at(-1);
	return last === undefined ? null : last.slice(1);
}

/** GitHub's GraphQL endpoint beside its REST one: api.github.com/graphql, or <host>/api/graphql on GitHub Enterprise. */
export const graphqlUrl = (apiUrl: string) => `${apiUrl.replace(/\/+$/, '').replace(/\/v3$/, '')}/graphql`;

function foldComments(body: string, comments: ReviewComment[]): string {
	const list = comments.map((comment) => `- \`${comment.path}:${comment.line}\`: ${comment.body.replace(/\n+/g, ' ')}`);
	return [body, ...(list.length ? [list.join('\n')] : [])].join('\n\n');
}

/** Anyone's comment as the discussion shows it; a review without words but with a verdict still counts. */
function discussionOf(kind: DiscussionEntry['kind'], comment: Comment): DiscussionEntry {
	const verdict = kind === 'review' && comment.state && comment.state !== 'COMMENTED' ? comment.state.toLowerCase().replace(/_/g, ' ') : null;
	return { ...commentOf(kind, comment), kind, verdict };
}

function pullOf(url: string): { repo: string; number: string } {
	const match = PULL_URL.exec(url);
	if (!match) throw new Error(`Not a GitHub pull request URL: ${url}`);
	return { repo: match[1], number: match[2] };
}

function stateOf(pull: PullRequest): PullRequestState {
	if (pull.merged_at) return 'merged';
	if (pull.state === 'closed') return 'closed';
	return pull.draft ? 'draft' : 'open';
}

export type GitHubOptions = { token: string; apiUrl: string };

export function githubHost({ token, apiUrl }: GitHubOptions): GitHost {
	const urlOf = (path: string) => (/^https?:\/\//.test(path) ? path : `${apiUrl}${path}`);

	/** `path` is under the API, or a full URL: one GitHub returned for a next page, or its GraphQL endpoint. */
	async function call(path: string, init: RequestInit & { accept?: string; etag?: string } = {}): Promise<Response> {
		const { accept, etag, ...request } = init;
		const response = await fetch(urlOf(path), {
			signal: AbortSignal.timeout(TIMEOUT_MS),
			...request,
			headers: {
				Accept: accept ?? 'application/vnd.github+json',
				'X-GitHub-Api-Version': '2022-11-28',
				...(token ? { Authorization: `Bearer ${token}` } : {}),
				...(request.body ? { 'Content-Type': 'application/json' } : {}),
				...(etag ? { 'If-None-Match': etag } : {}),
			},
		});
		if (!response.ok && !(etag && response.status === 304)) {
			const body = await response.text();
			throw new GitHubError(response.status, `GitHub ${path}: ${response.status} ${body.slice(0, 300)}`);
		}
		return response;
	}

	/** Asked again with its ETag, GitHub answers 304 when nothing changed, which costs nothing from the rate limit. */
	const saved = new Map<string, { etag: string; text: string; next: string | null }>();

	async function cachedGet(path: string): Promise<{ text: string; next: string | null }> {
		const url = urlOf(path);
		const known = saved.get(url);
		const response = await call(url, { etag: known?.etag });
		if (known && response.status === 304) {
			// Most recently used last, so the oldest is the one dropped.
			saved.delete(url);
			saved.set(url, known);
			return known;
		}
		const fresh = { text: await response.text(), next: /<([^>]+)>;\s*rel="next"/.exec(response.headers.get('link') ?? '')?.[1] ?? null };
		const etag = response.headers.get('etag');
		saved.delete(url);
		if (etag && fresh.text.length <= MAX_SAVED_CHARS) {
			saved.set(url, { etag, ...fresh });
			if (saved.size > MAX_SAVED) saved.delete(saved.keys().next().value!);
		}
		return fresh;
	}

	async function json<T>(path: string, init?: RequestInit & { accept?: string }): Promise<T> {
		if (!init) return JSON.parse((await cachedGet(path)).text) as T;
		return (await call(path, init)).json() as Promise<T>;
	}

	async function all<T>(path: string): Promise<T[]> {
		const items: T[] = [];
		let next: string | null = path;
		for (let page = 0; next && page < MAX_PAGES; page += 1) {
			const answer = await cachedGet(next);
			items.push(...(JSON.parse(answer.text) as T[]));
			next = answer.next;
		}
		return items;
	}

	const post = <T>(path: string, body: unknown, timeoutMs = TIMEOUT_MS) =>
		json<T>(path, { method: 'POST', body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
	const notFound = (error: unknown) => (error instanceof GitHubError && error.status === 404 ? null : Promise.reject(error));
	/** A branch name as a ref path: each segment encoded, slashes kept. */
	const refPath = (branch: string) => `heads/${branch.split('/').map(encodeURIComponent).join('/')}`;

	/** Review threads and resolving them are only in GitHub's GraphQL API. */
	async function graphql<T>(query: string, variables: Record<string, unknown>): Promise<T> {
		const answer = await json<{ data?: T; errors?: Array<{ message: string }> }>(graphqlUrl(apiUrl), { method: 'POST', body: JSON.stringify({ query, variables }), signal: AbortSignal.timeout(TIMEOUT_MS) });
		if (answer.errors?.length) throw new GitHubError(422, `GitHub GraphQL: ${answer.errors.map((error) => error.message).join('; ').slice(0, 300)}`);
		return answer.data as T;
	}

	type ThreadNode = {
		id: string;
		isResolved: boolean;
		isOutdated: boolean;
		path: string;
		line: number | null;
		originalLine: number | null;
		comments: { nodes: Array<{ databaseId: number; author: { login: string } | null; body: string | null; createdAt: string }> };
	};

	async function threadsOf(repo: string, number: string): Promise<ThreadNode[]> {
		const [owner, name] = repo.split('/');
		const found = await graphql<{ repository: { pullRequest: { reviewThreads: { nodes: ThreadNode[] } } } }>(
			'query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){pullRequest(number:$number){reviewThreads(first:100){nodes{id isResolved isOutdated path line originalLine comments(first:30){nodes{databaseId author{login} body createdAt}}}}}}}',
			{ owner, name, number: Number(number) },
		);
		return found.repository.pullRequest.reviewThreads.nodes;
	}

	async function branchHead(repo: string, branch: string): Promise<string | null> {
		const ref = await json<{ object: { sha: string } }>(`/repos/${repo}/git/ref/${refPath(branch)}`).catch(notFound);
		return ref?.object.sha ?? null;
	}

	async function hasCommit(repo: string, sha: string): Promise<boolean> {
		return (await call(`/repos/${repo}/git/commits/${sha}`).catch(notFound)) !== null;
	}

	const BLOB_UPLOAD_CONCURRENCY = 6;

	async function uploadBlob(repo: string, sha: string, source: CommitSource, uploaded: Map<string, Promise<void>>, bytes?: Uint8Array): Promise<void> {
		let pending = uploaded.get(sha);
		if (!pending) {
			pending = (async () => {
				const content = Buffer.from(bytes ?? (await source.blob(sha))).toString('base64');
				await post(`/repos/${repo}/git/blobs`, { content, encoding: 'base64' }, UPLOAD_TIMEOUT_MS);
			})();
			void pending.catch(() => {
				if (uploaded.get(sha) === pending) uploaded.delete(sha);
			});
			uploaded.set(sha, pending);
		}
		return pending;
	}

	async function writeTree(repo: string, commit: CommitData, source: CommitSource, uploaded: Map<string, Promise<void>>): Promise<string> {
		if (commit.changes.length === 0) return commit.tree;
		const entries = commit.changes.map(({ path, mode, sha }) => ({ path, mode, type: mode === '160000' ? 'commit' : 'blob', sha }));
		const blobs = [...new Set(commit.changes.filter((change) => change.sha !== null && change.mode !== '160000').map((change) => change.sha!))];
		const missing = blobs.filter((sha) => !uploaded.has(sha));
		const prefetched = source.blobs && missing.length > 1 ? await source.blobs(missing) : null;
		let next = 0;
		const workers = Math.min(BLOB_UPLOAD_CONCURRENCY, blobs.length);
		await Promise.all(
			Array.from({ length: workers }, async () => {
				while (next < blobs.length) {
					const sha = blobs[next++]!;
					await uploadBlob(repo, sha, source, uploaded, prefetched?.get(sha));
				}
			}),
		);
		return (await post<{ sha: string }>(`/repos/${repo}/git/trees`, { base_tree: commit.parentTree ?? undefined, tree: entries })).sha;
	}

	/** Same contents, parents, people, dates and message give the same hash; anything else is refused. */
	async function recreate(repo: string, commit: CommitData, source: CommitSource, uploaded: Map<string, Promise<void>>): Promise<void> {
		const short = commit.sha.slice(0, 7);
		const tree = await writeTree(repo, commit, source, uploaded);
		if (tree !== commit.tree) throw new Error(`GitHub built a different tree for commit ${short}`);
		const { message, parents, author, committer } = commit;
		const created = await post<{ sha: string }>(`/repos/${repo}/git/commits`, { message, tree, parents, author, committer });
		if (created.sha !== commit.sha) throw new Error(`GitHub recreated commit ${short} as ${created.sha.slice(0, 7)}`);
	}

	async function existingPullRequest({ repo, head }: PullRequestInput): Promise<string | null> {
		const owner = repo.split('/')[0];
		const open = await json<Array<{ html_url: string }>>(`/repos/${repo}/pulls?state=open&head=${owner}:${encodeURIComponent(head)}`);
		return open[0]?.html_url ?? null;
	}

	return {
		name: 'github',
		async listRepos() {
			if (!token) return [];
			const repos = await all<{ full_name: string }>('/user/repos?per_page=100&sort=pushed');
			return repos.map((repo) => repo.full_name);
		},
		async searchRepos(query, limit) {
			const found = await json<{ items: Array<{ full_name: string; description: string | null; stargazers_count: number }> }>(
				`/search/repositories?q=${encodeURIComponent(query)}&per_page=${limit}`,
			);
			return found.items.map((item) => ({ fullName: item.full_name, description: item.description ?? '', stars: item.stargazers_count }));
		},
		async searchFiles(query, filename, limit) {
			// Code search needs an account.
			if (!token) return [];
			const found = await json<{ items: Array<{ path: string; url: string; repository: { full_name: string } }> }>(
				`/search/code?q=${encodeURIComponent(`${query} filename:${filename}`)}&per_page=${limit}`,
			);
			return found.items.map((item) => ({ repo: item.repository.full_name, path: item.path, ref: new URL(item.url).searchParams.get('ref') ?? 'HEAD' }));
		},
		async accountName() {
			if (!token) return null;
			const user = await json<{ login: string; name: string | null }>('/user');
			return user.name?.trim() || user.login;
		},
		async getRepo(fullName): Promise<RepoInfo> {
			const repo = await json<{ full_name: string; default_branch: string; private: boolean }>(`/repos/${fullName}`);
			return { fullName: repo.full_name, defaultBranch: repo.default_branch, private: repo.private };
		},
		async listBranches(fullName) {
			const branches = await json<Array<{ name: string }>>(`/repos/${fullName}/branches?per_page=100`);
			return branches.map((branch) => branch.name);
		},
		async resolveRef(fullName, ref) {
			return (await (await call(`/repos/${fullName}/commits/${encodeURIComponent(ref)}`, { accept: 'application/vnd.github.sha' })).text()).trim();
		},
		async tree(fullName, sha) {
			const tree = await json<{ tree: Array<{ path: string; type: string }> }>(`/repos/${fullName}/git/trees/${sha}?recursive=1`);
			return tree.tree.filter((entry) => entry.type === 'blob').map((entry) => entry.path);
		},
		async archive(fullName, sha) {
			const response = await call(`/repos/${fullName}/tarball/${sha}`, { signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS) });
			if (!response.body) throw new Error(`GitHub sent no archive for ${fullName}@${sha}`);
			return response.body;
		},
		async file(fullName, sha, path) {
			const encoded = path.split('/').map(encodeURIComponent).join('/');
			const response = await call(`/repos/${fullName}/contents/${encoded}?ref=${sha}`, { accept: 'application/vnd.github.raw' });
			return new Uint8Array(await response.arrayBuffer());
		},
		cloneUrl: (fullName) => `https://github.com/${fullName}.git`,
		gitAuthEnv(): Record<string, string> {
			if (!token) return {};
			const basic = Buffer.from(`x-access-token:${token}`).toString('base64');
			return {
				GIT_TERMINAL_PROMPT: '0',
				// Hooks and fsmonitor in the agent's repo must not run while the token is in the environment.
				GIT_CONFIG_COUNT: '3',
				GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader',
				GIT_CONFIG_VALUE_0: `Authorization: Basic ${basic}`,
				GIT_CONFIG_KEY_1: 'core.hooksPath',
				GIT_CONFIG_VALUE_1: '/dev/null',
				GIT_CONFIG_KEY_2: 'core.fsmonitor',
				GIT_CONFIG_VALUE_2: 'false',
			};
		},
		async openPullRequest(input) {
			const existing = await existingPullRequest(input);
			if (existing) return existing;
			const created = await json<{ html_url: string }>(`/repos/${input.repo}/pulls`, {
				method: 'POST',
				body: JSON.stringify({ title: input.title, body: input.body, head: input.head, base: input.base }),
			});
			return created.html_url;
		},
		async pullRequestState(url) {
			const { repo, number } = pullOf(url);
			return stateOf(await json<PullRequest>(`/repos/${repo}/pulls/${number}`));
		},
		branchHead,
		async pushCommits({ repo, branch, head, commits, source, remoteHead }) {
			const exists = new Array<boolean>(commits.length);
			let checkNext = 0;
			const checkWorkers = Math.min(BLOB_UPLOAD_CONCURRENCY, commits.length);
			await Promise.all(
				Array.from({ length: checkWorkers }, async () => {
					while (checkNext < commits.length) {
						const index = checkNext++;
						exists[index] = await hasCommit(repo, commits[index]!);
					}
				}),
			);
			const uploaded = new Map<string, Promise<void>>();
			for (let index = 0; index < commits.length; index += 1) {
				if (!exists[index]) await recreate(repo, await source.commit(commits[index]!), source, uploaded);
			}
			// Like a forced push: the task's branch is the agent's, so it moves to wherever the agent's work is.
			const existingHead = remoteHead !== undefined ? remoteHead : await branchHead(repo, branch);
			if (existingHead === null) await post(`/repos/${repo}/git/refs`, { ref: `refs/heads/${branch}`, sha: head });
			else await json(`/repos/${repo}/git/refs/${refPath(branch)}`, { method: 'PATCH', body: JSON.stringify({ sha: head, force: true }) });
		},
		async listIssues(fullName, label) {
			const issues = await all<{ number: number; title: string; body: string | null; html_url: string; pull_request?: unknown }>(
				`/repos/${fullName}/issues?state=open&labels=${encodeURIComponent(label)}&sort=created&direction=asc&per_page=100`,
			);
			return issues
				.filter((issue) => !issue.pull_request)
				.map((issue) => ({ number: issue.number, title: issue.title, body: issue.body ?? '', url: issue.html_url }));
		},
		async pullRequestActivity(url) {
			const { repo, number } = pullOf(url);
			const pull = await json<PullRequest>(`/repos/${repo}/pulls/${number}`);
			const state = stateOf(pull);
			// A finished pull request needs nothing more, so its checks and comments are not fetched.
			if (state === 'merged' || state === 'closed') return { state, headSha: pull.head.sha, headBranch: pull.head.ref, baseBranch: pull.base.ref, checks: [], comments: [] };
			const [runs, statuses, notes, lineNotes, reviews] = await Promise.all([
				json<{ check_runs: CheckRun[] }>(`/repos/${repo}/commits/${pull.head.sha}/check-runs?per_page=100`),
				json<{ statuses: CommitStatus[] }>(`/repos/${repo}/commits/${pull.head.sha}/status?per_page=100`),
				all<Comment>(`/repos/${repo}/issues/${number}/comments?per_page=100`),
				all<Comment>(`/repos/${repo}/pulls/${number}/comments?per_page=100`),
				all<Comment>(`/repos/${repo}/pulls/${number}/reviews?per_page=100`),
			]);
			const comments = [
				...notes.filter(isTrusted).map((comment) => commentOf('comment', comment)),
				...lineNotes.filter(isTrusted).map((comment) => commentOf('line', comment)),
				...reviews.filter(isTrusted).map((review) => commentOf('review', review)),
			].filter((comment) => comment.body);
			const checks = [...runs.check_runs.map(checkOf), ...statuses.statuses.map(statusCheckOf)];
			return {
				state,
				headSha: pull.head.sha,
				headBranch: pull.head.ref,
				baseBranch: pull.base.ref,
				checks,
				comments,
				approved: approvedBy(reviews),
				conflicts: pull.mergeable === false,
				baseSha: pull.base.sha,
				author: pull.user?.login ?? 'someone',
				additions: pull.additions ?? 0,
				deletions: pull.deletions ?? 0,
			};
		},
		async pullRequest(url): Promise<PullRequestInfo> {
			const { repo, number } = pullOf(url);
			const [pull, commits] = await Promise.all([
				json<PullRequest>(`/repos/${repo}/pulls/${number}`),
				all<{ sha: string; commit: { message: string } }>(`/repos/${repo}/pulls/${number}/commits?per_page=100`),
			]);
			return {
				...summaryOf(pull),
				repo,
				body: (pull.body ?? '').trim(),
				state: stateOf(pull),
				baseBranch: pull.base.ref,
				baseSha: pull.base.sha,
				commits: commits.map((commit) => ({ sha: commit.sha, subject: commit.commit.message.split('\n')[0] })),
			};
		},
		async pullRequestMetadata(url) {
			const { repo, number } = pullOf(url);
			const pull = await json<PullRequest>(`/repos/${repo}/pulls/${number}`);
			return { url: pull.html_url, headBranch: pull.head.ref, baseBranch: pull.base.ref, additions: pull.additions ?? 0, deletions: pull.deletions ?? 0 };
		},
		async pullRequestDetail(url): Promise<PullRequestDetail> {
			const { repo, number } = pullOf(url);
			const [pull, commits, notes, lineNotes, reviews, threads] = await Promise.all([
				json<PullRequest>(`/repos/${repo}/pulls/${number}`),
				all<{ sha: string; commit: { message: string } }>(`/repos/${repo}/pulls/${number}/commits?per_page=100`),
				all<Comment>(`/repos/${repo}/issues/${number}/comments?per_page=100`),
				all<Comment>(`/repos/${repo}/pulls/${number}/comments?per_page=100`),
				all<Comment>(`/repos/${repo}/pulls/${number}/reviews?per_page=100`),
				// Resolved and outdated states only exist in GraphQL; when it fails the REST heuristic still applies.
				threadsOf(repo, number).catch(() => [] as Awaited<ReturnType<typeof threadsOf>>),
			]);
			const [runs, statuses] = await Promise.all([
				json<{ check_runs: CheckRun[] }>(`/repos/${repo}/commits/${pull.head.sha}/check-runs?per_page=100`),
				json<{ statuses: CommitStatus[] }>(`/repos/${repo}/commits/${pull.head.sha}/status?per_page=100`),
			]);
			// A thread's key is its first comment's database id, matching what REST replies carry in `in_reply_to_id`.
			const threadByComment = new Map<number, { resolved: boolean; outdated: boolean }>();
			for (const thread of threads) {
				for (const node of thread.comments.nodes) {
					threadByComment.set(node.databaseId, { resolved: thread.isResolved, outdated: thread.isOutdated });
				}
			}
			const discussion = [
				...notes.map((comment) => discussionOf('comment', comment)),
				...lineNotes.map((comment) => {
					const entry = discussionOf('line', comment);
					const thread = threadByComment.get(comment.id) ?? (comment.in_reply_to_id ? threadByComment.get(comment.in_reply_to_id) : undefined);
					if (!thread) return entry;
					return { ...entry, outdated: thread.outdated, ...(thread.resolved ? { resolved: true } : {}) };
				}),
				...reviews.map((review) => discussionOf('review', review)),
			]
				.filter((entry) => entry.body || entry.verdict)
				.sort((a, b) => a.at.localeCompare(b.at));
			return {
				...summaryOf(pull),
				repo,
				body: (pull.body ?? '').trim(),
				state: stateOf(pull),
				baseBranch: pull.base.ref,
				baseSha: pull.base.sha,
				commits: commits.map((commit) => ({ sha: commit.sha, subject: commit.commit.message.split('\n')[0] })),
				createdAt: pull.created_at ?? pull.updated_at,
				mergedAt: pull.merged_at,
				mergedBy: pull.merged_by?.login ?? null,
				closedAt: pull.closed_at ?? null,
				additions: pull.additions ?? 0,
				deletions: pull.deletions ?? 0,
				changedFiles: pull.changed_files ?? 0,
				mergeable: pull.mergeable ?? null,
				approved: approvedBy(reviews),
				checks: [...runs.check_runs.map(checkOf), ...statuses.statuses.map(statusCheckOf)],
				discussion,
			};
		},
		async checkLog(url) {
			const job = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/actions\/runs\/\d+\/job\/(\d+)/.exec(url);
			if (!job) return null;
			// GitHub answers with a redirect to signed storage; the token stays with GitHub and the signed URL needs none.
			const response = await fetch(urlOf(`/repos/${job[1]}/actions/jobs/${job[2]}/logs`), {
				redirect: 'manual',
				signal: AbortSignal.timeout(TIMEOUT_MS),
				headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
			});
			const location = response.headers.get('location');
			if (response.status >= 300 && response.status < 400 && location) {
				const log = await fetch(location, { signal: AbortSignal.timeout(TIMEOUT_MS) });
				if (!log.ok) throw new GitHubError(log.status, `GitHub job ${job[2]} log: ${log.status}`);
				return log.text();
			}
			if (!response.ok) throw new GitHubError(response.status, `GitHub job ${job[2]} log: ${response.status} ${(await response.text()).slice(0, 300)}`);
			return response.text();
		},
		async pullRequestDiff(url) {
			const { repo, number } = pullOf(url);
			return (await call(`/repos/${repo}/pulls/${number}`, { accept: 'application/vnd.github.diff' })).text();
		},
		async mergePullRequest(url, { method, title, sha }) {
			const { repo, number } = pullOf(url);
			await json(`/repos/${repo}/pulls/${number}/merge`, {
				method: 'PUT',
				body: JSON.stringify({ merge_method: method, ...(title ? { commit_title: title } : {}), ...(sha ? { sha } : {}) }),
			});
		},
		async listPullRequests(fullName) {
			const pulls = await json<PullRequest[]>(`/repos/${fullName}/pulls?state=open&sort=updated&direction=desc&per_page=100`);
			return pulls.map(summaryOf);
		},
		async setCommitStatus(fullName, sha, { context, state, description, targetUrl }) {
			// GitHub cuts a longer description off with an error rather than shortening it.
			await post(`/repos/${fullName}/statuses/${sha}`, { context, state, description: description.slice(0, 140), ...(targetUrl ? { target_url: targetUrl } : {}) });
		},
		async pullRequestTimes(url) {
			const { repo, number } = pullOf(url);
			const pull = await json<PullRequest>(`/repos/${repo}/pulls/${number}`);
			return { state: stateOf(pull), createdAt: pull.created_at ?? pull.updated_at, mergedAt: pull.merged_at, headSha: pull.head.sha };
		},
		async mergeBase(fullName, a, b) {
			const compared = await json<{ merge_base_commit: { sha: string } }>(`/repos/${fullName}/compare/${a}...${b}?per_page=1`);
			return compared.merge_base_commit.sha;
		},
		async treeEntries(fullName, commit) {
			const { tree } = await json<{ tree: { sha: string } }>(`/repos/${fullName}/git/commits/${commit}`);
			const listing = await json<{ sha: string; truncated: boolean; tree: TreeEntry[] }>(`/repos/${fullName}/git/trees/${tree.sha}?recursive=1`);
			if (listing.truncated) throw new Error(`${fullName} has too many files at ${commit.slice(0, 7)} for GitHub to list them all`);
			return { sha: listing.sha, entries: listing.tree.map(({ path, mode, type, sha }) => ({ path, mode, type, sha })) };
		},
		async blob(fullName, sha) {
			const response = await call(`/repos/${fullName}/git/blobs/${sha}`, { accept: 'application/vnd.github.raw+json', signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS) });
			return new Uint8Array(await response.arrayBuffer());
		},
		async changedFiles(url) {
			const { repo, number } = pullOf(url);
			const files = await all<{ filename: string; patch?: string }>(`/repos/${repo}/pulls/${number}/files?per_page=100`);
			return files.map((file) => ({ path: file.filename, patch: file.patch ?? null }));
		},
		async postReview(url, { commit, body, comments }) {
			const { repo, number } = pullOf(url);
			const path = `/repos/${repo}/pulls/${number}/reviews`;
			const review = { ...(commit ? { commit_id: commit } : {}), event: 'COMMENT' };
			try {
				await post(path, { ...review, body, comments: comments.map((comment) => ({ ...comment, side: 'RIGHT' })) });
			} catch (error) {
				// GitHub refuses the whole review when one line is outside the diff.
				if (!(error instanceof GitHubError && error.status === 422 && comments.length)) throw error;
				await post(path, { ...review, body: foldComments(body, comments) });
			}
		},
		async answerComment(url, comment, body, resolve) {
			const { repo, number } = pullOf(url);
			const [kind, raw] = comment.split('-');
			const commentId = Number(raw);
			if (kind !== 'line' || !Number.isInteger(commentId)) {
				// Only a line comment has a thread; anything else is answered on the pull request, quoting what it answers.
				await post(`/repos/${repo}/issues/${number}/comments`, { body });
				return;
			}
			await post(`/repos/${repo}/pulls/${number}/comments/${commentId}/replies`, { body });
			if (!resolve) return;
			// Resolving a thread is only in GraphQL: find the thread whose first comment this is.
			const thread = (await threadsOf(repo, number)).find((node) => node.comments.nodes[0]?.databaseId === commentId);
			if (!thread || thread.isResolved) return;
			await graphql('mutation($id:ID!){resolveReviewThread(input:{threadId:$id}){thread{isResolved}}}', { id: thread.id });
		},
		async reviewThreads(url) {
			const { repo, number } = pullOf(url);
			return (await threadsOf(repo, number)).map((node) => ({
				id: `line-${node.comments.nodes[0]?.databaseId ?? 0}`,
				path: node.path,
				line: node.line ?? node.originalLine ?? null,
				resolved: node.isResolved,
				outdated: node.isOutdated,
				comments: node.comments.nodes.map((comment) => ({ author: comment.author?.login ?? 'someone', body: (comment.body ?? '').trim(), at: comment.createdAt })),
			}));
		},
		async reviewInbox(): Promise<ReviewInbox> {
			const found = await graphql<{ viewer: { login: string }; requested: { nodes: InboxNode[] }; authored: { nodes: InboxNode[] } }>(INBOX_QUERY, {
				requested: 'is:pr is:open archived:false review-requested:@me',
				authored: 'is:pr is:open archived:false author:@me',
			});
			const pulls = new Map<string, InboxPullRequest>();
			const add = (nodes: InboxNode[], reason: InboxReason) => {
				for (const node of nodes) {
					// Search hits that are not pull requests come back as empty objects.
					if (!node?.url) continue;
					const known = pulls.get(node.url);
					if (known) known.reasons.push(reason);
					else pulls.set(node.url, inboxPullOf(node, reason));
				}
			};
			add(found.requested.nodes, 'requested');
			add(found.authored.nodes, 'authored');
			return { login: found.viewer.login, pulls: [...pulls.values()] };
		},
		async submitReview(url, { verdict, body, commit, comments }) {
			const { repo, number } = pullOf(url);
			await post(`/repos/${repo}/pulls/${number}/reviews`, {
				...(commit ? { commit_id: commit } : {}),
				event: EVENTS[verdict],
				...(body.trim() ? { body: body.trim() } : {}),
				comments: comments.map(({ path, line, startLine, side, body: text }) => {
					const githubSide = side === 'old' ? 'LEFT' : 'RIGHT';
					return { path, line, side: githubSide, body: text, ...(startLine !== undefined && startLine < line ? { start_line: startLine, start_side: githubSide } : {}) };
				}),
			});
		},
	};
}

const EVENTS: Record<ReviewVerdict, string> = { comment: 'COMMENT', approve: 'APPROVE', 'request-changes': 'REQUEST_CHANGES' };

type InboxNode = {
	url: string;
	number: number;
	title: string;
	isDraft: boolean;
	createdAt: string;
	updatedAt: string;
	additions: number;
	deletions: number;
	changedFiles: number;
	mergeable: 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN';
	reviewDecision: 'APPROVED' | 'CHANGES_REQUESTED' | 'REVIEW_REQUIRED' | null;
	author: { login: string } | null;
	repository: { nameWithOwner: string };
	commits: { nodes: Array<{ commit: { statusCheckRollup: { state: 'SUCCESS' | 'FAILURE' | 'ERROR' | 'PENDING' | 'EXPECTED' } | null } }> };
};

const INBOX_FIELDS =
	'url number title isDraft createdAt updatedAt additions deletions changedFiles mergeable reviewDecision author{login} repository{nameWithOwner} commits(last:1){nodes{commit{statusCheckRollup{state}}}}';

/** Both searches in one request: the inbox is read every few minutes and its checks come with it. */
const INBOX_QUERY = `query($requested:String!,$authored:String!){viewer{login} requested:search(query:$requested,type:ISSUE,first:30){nodes{...on PullRequest{${INBOX_FIELDS}}}} authored:search(query:$authored,type:ISSUE,first:30){nodes{...on PullRequest{${INBOX_FIELDS}}}}}`;

const ROLLUP: Record<string, InboxPullRequest['checks']> = { SUCCESS: 'passed', FAILURE: 'failed', ERROR: 'failed', PENDING: 'pending', EXPECTED: 'pending' };

function inboxPullOf(node: InboxNode, reason: InboxReason): InboxPullRequest {
	const rollup = node.commits.nodes[0]?.commit.statusCheckRollup?.state;
	return {
		url: node.url,
		repo: node.repository.nameWithOwner,
		number: node.number,
		title: node.title,
		author: node.author?.login ?? 'someone',
		draft: node.isDraft,
		createdAt: node.createdAt,
		updatedAt: node.updatedAt,
		additions: node.additions,
		deletions: node.deletions,
		changedFiles: node.changedFiles,
		checks: rollup ? (ROLLUP[rollup] ?? null) : null,
		conflicts: node.mergeable === 'CONFLICTING',
		decision: node.reviewDecision === 'APPROVED' ? 'approved' : node.reviewDecision === 'CHANGES_REQUESTED' ? 'changes-requested' : null,
		reasons: [reason],
	};
}

export class GitHubError extends Error {
	readonly status: number;
	constructor(status: number, message: string) {
		super(message);
		this.status = status;
	}
}
