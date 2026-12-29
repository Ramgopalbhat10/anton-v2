import assert from 'node:assert/strict';
import { test } from 'node:test';
import { githubHost } from '../src/providers/github/host.ts';

const API = 'https://api.example.test';

/** Answers GitHub API paths from a table; a `next` entry adds a Link header to the following page. */
function stubFetch(pages: Record<string, { body: unknown; next?: string }>): string[] {
	const asked: string[] = [];
	globalThis.fetch = (async (input: string | URL) => {
		const url = String(input);
		asked.push(url.slice(API.length));
		const page = pages[url.slice(API.length)];
		if (!page) return new Response('missing', { status: 404 });
		const headers = page.next ? { link: `<${API}${page.next}>; rel="next"` } : undefined;
		return new Response(JSON.stringify(page.body), { status: 200, headers });
	}) as typeof fetch;
	return asked;
}

const note = (id: number, login: string, association: string, type = 'User') => ({ id, user: { login, type }, author_association: association, body: `note ${id}`, created_at: '2026-10-02T00:00:00Z' });

test('pull request metadata needs only one host request', async () => {
	const url = 'https://github.com/acme/demo/pull/7';
	const asked = stubFetch({ '/repos/acme/demo/pulls/7': { body: { html_url: url, head: { ref: 'feature' }, base: { ref: 'main' }, additions: 12, deletions: 4 } } });
	const metadata = await githubHost({ token: 't', apiUrl: API }).pullRequestMetadata(url);
	assert.deepEqual(metadata, { url, headBranch: 'feature', baseBranch: 'main', additions: 12, deletions: 4 });
	assert.deepEqual(asked, ['/repos/acme/demo/pulls/7']);
});

test('pull request activity keeps only trusted comments, reads every page and ignores cancelled checks', async () => {
	const pull = '/repos/acme/demo/pulls/7';
	stubFetch({
		[pull]: { body: { state: 'open', draft: false, merged_at: null, mergeable: false, head: { sha: 'abc', ref: 'feature' }, base: { sha: 'base1', ref: 'main' } } },
		'/repos/acme/demo/commits/abc/check-runs?per_page=100': {
			body: {
				check_runs: [
					{ name: 'test', status: 'completed', conclusion: 'failure', html_url: 'u1' },
					{ name: 'old', status: 'completed', conclusion: 'cancelled', html_url: 'u2' },
					{ name: 'gate', status: 'completed', conclusion: 'action_required', html_url: 'u3' },
					{ name: 'lint', status: 'completed', conclusion: 'success', html_url: 'u4' },
				],
			},
		},
		'/repos/acme/demo/commits/abc/status?per_page=100': {
			body: { statuses: [{ context: 'ci/circle', state: 'error', description: 'Build errored', target_url: 'u5' }] },
		},
		'/repos/acme/demo/issues/7/comments?per_page=100': { body: [note(1, 'owner', 'OWNER'), note(2, 'stranger', 'NONE')], next: '/repos/acme/demo/issues/7/comments?per_page=100&page=2' },
		'/repos/acme/demo/issues/7/comments?per_page=100&page=2': { body: [note(3, 'teammate', 'COLLABORATOR'), note(4, 'review-bot[bot]', 'NONE', 'Bot')] },
		[`${pull}/comments?per_page=100`]: { body: [] },
		[`${pull}/reviews?per_page=100`]: { body: [] },
	});
	const activity = await githubHost({ token: 't', apiUrl: API }).pullRequestActivity('https://github.com/acme/demo/pull/7');
	assert.deepEqual(
		activity.comments.map((comment) => comment.author),
		['owner', 'teammate', 'review-bot[bot]'],
		'a comment from someone who cannot push to the repo never reaches the agent',
	);
	assert.deepEqual(
		activity.checks.map((check) => check.status),
		['failed', 'skipped', 'skipped', 'passed', 'failed'],
		'commit statuses count as checks too',
	);
	assert.equal(activity.conflicts, true, 'GitHub says it cannot merge');
	assert.equal(activity.baseSha, 'base1');
	assert.equal(activity.headBranch, 'feature');
	assert.equal(activity.baseBranch, 'main');
});

test("someone else's pull request, open pull requests, merge bases, trees and files are read for reviews and merges", async () => {
	const pull = {
		html_url: 'https://github.com/acme/demo/pull/7',
		number: 7,
		title: 'Add things',
		body: ' Does things. ',
		user: { login: 'grace' },
		author_association: 'CONTRIBUTOR',
		state: 'open',
		draft: false,
		merged_at: null,
		updated_at: '2026-10-02T00:00:00Z',
		head: { sha: 'head1', ref: 'feature' },
		base: { sha: 'base1', ref: 'main' },
	};
	stubFetch({
		'/repos/acme/demo/pulls/7': { body: pull },
		'/repos/acme/demo/pulls/7/commits?per_page=100': { body: [{ sha: 'c1', commit: { message: 'First\n\nbody' } }, { sha: 'head1', commit: { message: 'Second' } }] },
		'/repos/acme/demo/pulls?state=open&sort=updated&direction=desc&per_page=100': { body: [{ ...pull, author_association: 'MEMBER' }] },
		'/repos/acme/demo/compare/main...head1?per_page=1': { body: { merge_base_commit: { sha: 'mb1' } } },
		'/repos/acme/demo/git/commits/head1': { body: { tree: { sha: 'tree1' } } },
		'/repos/acme/demo/git/trees/tree1?recursive=1': { body: { sha: 'tree1', truncated: false, tree: [{ path: 'src', mode: '040000', type: 'tree', sha: 't2', url: 'x' }, { path: 'src/a.ts', mode: '100644', type: 'blob', sha: 'b1', size: 3 }] } },
	});
	const host = githubHost({ token: 't', apiUrl: API });
	const info = await host.pullRequest('https://github.com/acme/demo/pull/7');
	assert.deepEqual(
		{ repo: info.repo, author: info.author, trusted: info.trusted, body: info.body, baseBranch: info.baseBranch, baseSha: info.baseSha, headSha: info.headSha, commits: info.commits },
		{ repo: 'acme/demo', author: 'grace', trusted: false, body: 'Does things.', baseBranch: 'main', baseSha: 'base1', headSha: 'head1', commits: [{ sha: 'c1', subject: 'First' }, { sha: 'head1', subject: 'Second' }] },
	);
	assert.equal((await host.listPullRequests('acme/demo'))[0].trusted, true, 'a member can push to the repo');
	assert.equal(await host.mergeBase('acme/demo', 'main', 'head1'), 'mb1');
	assert.deepEqual(await host.treeEntries('acme/demo', 'head1'), {
		sha: 'tree1',
		entries: [
			{ path: 'src', mode: '040000', type: 'tree', sha: 't2' },
			{ path: 'src/a.ts', mode: '100644', type: 'blob', sha: 'b1' },
		],
	});
});

test('a merged pull request is not read any further', async () => {
	const asked = stubFetch({ '/repos/acme/demo/pulls/8': { body: { state: 'closed', draft: false, merged_at: '2026-10-02T00:00:00Z', head: { sha: 'def', ref: 'feature' }, base: { sha: 'base', ref: 'main' } } } });
	const activity = await githubHost({ token: 't', apiUrl: API }).pullRequestActivity('https://github.com/acme/demo/pull/8');
	assert.equal(activity.state, 'merged');
	assert.equal(activity.headBranch, 'feature');
	assert.equal(activity.baseBranch, 'main');
	assert.deepEqual(asked, ['/repos/acme/demo/pulls/8']);
});

test('a push rebuilds missing commits through the API and then moves the branch', async () => {
	const calls: string[] = [];
	const sent: Record<string, unknown> = {};
	globalThis.fetch = (async (input: string | URL, init: RequestInit = {}) => {
		const route = `${init.method ?? 'GET'} ${String(input).slice(API.length)}`;
		calls.push(route);
		if (init.body) sent[route] = JSON.parse(String(init.body));
		const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
		if (route === 'GET /repos/acme/demo/git/commits/aaa') return reply({ sha: 'aaa' });
		if (route === 'GET /repos/acme/demo/git/commits/bbb') return reply({ message: 'Not Found' }, 404);
		if (route === 'POST /repos/acme/demo/git/blobs') return reply({ sha: 'blob1' }, 201);
		if (route === 'POST /repos/acme/demo/git/trees') return reply({ sha: 'tree-b' }, 201);
		if (route === 'POST /repos/acme/demo/git/commits') return reply({ sha: 'bbb' }, 201);
		if (route === 'GET /repos/acme/demo/git/ref/heads/anton/fix') return reply({ message: 'Not Found' }, 404);
		if (route === 'POST /repos/acme/demo/git/refs') return reply({}, 201);
		return reply({ message: 'unexpected' }, 500);
	}) as typeof fetch;
	const read: string[] = [];
	const source = {
		async commit(sha: string) {
			read.push(sha);
			const who = { name: 'Agent', email: 'a@example.test', date: '2026-10-03T06:20:01+05:30' };
			return {
				sha,
				tree: 'tree-b',
				parents: ['aaa'],
				parentTree: 'tree-a',
				author: who,
				committer: who,
				message: 'Fix\n',
				changes: [
					{ path: 'a.txt', mode: '100644', sha: 'blob1' },
					{ path: 'gone.txt', mode: '100644', sha: null },
				],
			};
		},
		blob: async () => new TextEncoder().encode('hello\n'),
	};
	await githubHost({ token: 't', apiUrl: API }).pushCommits({ repo: 'acme/demo', branch: 'anton/fix', head: 'bbb', commits: ['aaa', 'bbb'], source });
	assert.deepEqual(read, ['bbb'], 'a commit the host has is not sent again');
	assert.deepEqual(sent['POST /repos/acme/demo/git/blobs'], { content: Buffer.from('hello\n').toString('base64'), encoding: 'base64' });
	assert.deepEqual(sent['POST /repos/acme/demo/git/trees'], {
		base_tree: 'tree-a',
		tree: [
			{ path: 'a.txt', mode: '100644', type: 'blob', sha: 'blob1' },
			{ path: 'gone.txt', mode: '100644', type: 'blob', sha: null },
		],
	});
	assert.deepEqual(sent['POST /repos/acme/demo/git/refs'], { ref: 'refs/heads/anton/fix', sha: 'bbb' }, 'a new branch is created');

	// A host that builds a different commit (one the agent signed, say) stops the push before the branch moves.
	const wrong = { ...source, commit: async (sha: string) => ({ ...(await source.commit(sha)), sha: 'ccc' }) };
	calls.length = 0;
	await assert.rejects(
		() => githubHost({ token: 't', apiUrl: API }).pushCommits({ repo: 'acme/demo', branch: 'anton/fix', head: 'ccc', commits: ['bbb'], source: wrong }),
		/recreated commit ccc/,
	);
	assert.ok(!calls.some((call) => call.includes('/git/refs')), 'the branch is left alone');
});

test('a review that GitHub cannot place on the diff is posted with its comments in the summary', async () => {
	const bodies: Array<Record<string, unknown>> = [];
	globalThis.fetch = (async (_input: string | URL, init?: RequestInit) => {
		const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
		bodies.push(body);
		return body.comments ? new Response('{"message":"Line could not be resolved"}', { status: 422 }) : new Response('{}', { status: 200 });
	}) as typeof fetch;
	await githubHost({ token: 't', apiUrl: API }).postReview('https://github.com/acme/demo/pull/7', {
		commit: 'abc',
		body: 'Summary',
		comments: [{ path: 'src/a.ts', line: 3, body: 'Off by one.\nUse <=.' }],
	});
	assert.deepEqual(bodies[0], { commit_id: 'abc', event: 'COMMENT', body: 'Summary', comments: [{ path: 'src/a.ts', line: 3, body: 'Off by one.\nUse <=.', side: 'RIGHT' }] });
	assert.deepEqual(bodies[1], { commit_id: 'abc', event: 'COMMENT', body: 'Summary\n\n- `src/a.ts:3`: Off by one. Use <=.' });
});

test('a read GitHub says is unchanged is answered from the last one, so polling costs nothing from the rate limit', async () => {
	const asked: Array<{ path: string; etag: string | null }> = [];
	let version = 1;
	globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
		const etag = new Headers(init?.headers).get('if-none-match');
		asked.push({ path: String(input).slice(API.length), etag });
		if (etag === `"v${version}"`) return new Response(null, { status: 304 });
		return new Response(JSON.stringify({ full_name: 'acme/demo', default_branch: `main${version}`, private: false }), { status: 200, headers: { etag: `"v${version}"` } });
	}) as typeof fetch;
	const host = githubHost({ token: 't', apiUrl: API });
	assert.equal((await host.getRepo('acme/demo')).defaultBranch, 'main1');
	assert.equal((await host.getRepo('acme/demo')).defaultBranch, 'main1', 'a 304 gives back the saved answer');
	version = 2;
	assert.equal((await host.getRepo('acme/demo')).defaultBranch, 'main2', 'a change is read');
	assert.deepEqual(
		asked.map((ask) => ask.etag),
		[null, '"v1"', '"v1"'],
		'each read after the first asks whether it changed',
	);
});

test("the PR panel reads a pull request whole, anyone's comments included, and merges it by squashing", async () => {
	const pull = '/repos/acme/demo/pulls/9';
	const sent: Array<{ url: string; method: string; body: string | null; accept: string | null }> = [];
	const pages: Record<string, unknown> = {
		[pull]: {
			html_url: 'https://github.com/acme/demo/pull/9',
			number: 9,
			title: 'Ship it',
			body: 'Why',
			user: { login: 'anton-bot' },
			state: 'open',
			draft: false,
			merged_at: null,
			updated_at: '2026-10-03T00:00:00Z',
			created_at: '2026-10-01T00:00:00Z',
			mergeable: true,
			additions: 12,
			deletions: 3,
			changed_files: 2,
			head: { sha: 'h9', ref: 'anton/ship' },
			base: { sha: 'b9', ref: 'main' },
		},
		[`${pull}/commits?per_page=100`]: [{ sha: 'h9', commit: { message: 'Ship it\n\nmore' } }],
		'/repos/acme/demo/issues/9/comments?per_page=100': [note(1, 'stranger', 'NONE')],
		[`${pull}/comments?per_page=100`]: [],
		[`${pull}/reviews?per_page=100`]: [{ id: 2, user: { login: 'owner' }, author_association: 'OWNER', body: '', state: 'APPROVED', submitted_at: '2026-10-02T00:00:00Z' }],
		'/repos/acme/demo/commits/h9/check-runs?per_page=100': { check_runs: [{ name: 'test', status: 'completed', conclusion: 'success', html_url: 'u' }] },
		'/repos/acme/demo/commits/h9/status?per_page=100': { statuses: [] },
	};
	globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
		const url = String(input).slice(API.length);
		const headers = new Headers(init?.headers);
		sent.push({ url, method: init?.method ?? 'GET', body: init?.body ? String(init.body) : null, accept: headers.get('Accept') });
		if (url === pull && headers.get('Accept') === 'application/vnd.github.diff') return new Response('diff --git a/x b/x\n', { status: 200 });
		if (url === `${pull}/merge`) return new Response(JSON.stringify({ merged: true }), { status: 200 });
		return url in pages ? new Response(JSON.stringify(pages[url]), { status: 200 }) : new Response('missing', { status: 404 });
	}) as typeof fetch;
	const host = githubHost({ token: 't', apiUrl: API });
	const detail = await host.pullRequestDetail('https://github.com/acme/demo/pull/9');
	assert.deepEqual(
		{ baseSha: detail.baseSha, state: detail.state, additions: detail.additions, changedFiles: detail.changedFiles, mergeable: detail.mergeable, approved: detail.approved, checks: detail.checks.map((check) => check.status) },
		{ baseSha: 'b9', state: 'open', additions: 12, changedFiles: 2, mergeable: true, approved: true, checks: ['passed'] },
	);
	assert.deepEqual(
		detail.discussion.map((entry) => [entry.author, entry.kind, entry.verdict]),
		[['stranger', 'comment', null], ['owner', 'review', 'approved']],
		'the panel shows everyone, and a review with only a verdict',
	);
	assert.equal(await host.pullRequestDiff('https://github.com/acme/demo/pull/9'), 'diff --git a/x b/x\n');
	await host.mergePullRequest('https://github.com/acme/demo/pull/9', { method: 'squash', title: 'Ship it (#9)', sha: 'h9' });
	const merge = sent.find((request) => request.url === `${pull}/merge`);
	assert.equal(merge?.method, 'PUT');
	assert.deepEqual(JSON.parse(merge?.body ?? '{}'), { merge_method: 'squash', commit_title: 'Ship it (#9)', sha: 'h9' });
});

test('an answer to a line comment goes into its thread and resolves it; any other comment is answered on the pull request', async () => {
	const { graphqlUrl } = await import('../src/providers/github/host.ts');
	assert.equal(graphqlUrl('https://api.github.com'), 'https://api.github.com/graphql');
	assert.equal(graphqlUrl('https://git.acme.test/api/v3'), 'https://git.acme.test/api/graphql', 'GitHub Enterprise keeps GraphQL beside v3');
	const calls: Array<{ url: string; body: { body?: string; query?: string; variables?: Record<string, unknown> } }> = [];
	globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
		const body = JSON.parse(String(init?.body ?? '{}'));
		calls.push({ url: String(input), body });
		if (String(input).endsWith('/graphql') && body.query.startsWith('query')) {
			const nodes = [
				{ id: 'T_other', isResolved: false, comments: { nodes: [{ databaseId: 11 }] } },
				{ id: 'T_mine', isResolved: false, comments: { nodes: [{ databaseId: 42 }] } },
			];
			return new Response(JSON.stringify({ data: { repository: { pullRequest: { reviewThreads: { nodes } } } } }), { status: 200 });
		}
		return new Response('{}', { status: 200 });
	}) as typeof fetch;
	const host = githubHost({ token: 't', apiUrl: API });
	await host.answerComment!('https://github.com/acme/demo/pull/7', 'line-42', 'Fixed: guarded.', true);
	assert.equal(calls[0].url, `${API}/repos/acme/demo/pulls/7/comments/42/replies`);
	assert.deepEqual(calls[0].body, { body: 'Fixed: guarded.' });
	assert.equal(calls[1].url, `${API}/graphql`);
	assert.deepEqual(calls[1].body.variables, { owner: 'acme', name: 'demo', number: 7 });
	assert.match(calls[2].body.query ?? '', /resolveReviewThread/);
	assert.deepEqual(calls[2].body.variables, { id: 'T_mine' }, 'the thread this comment started');
	calls.length = 0;
	await host.answerComment!('https://github.com/acme/demo/pull/7', 'line-42', 'Question: which?', false);
	assert.equal(calls.length, 1, 'a question leaves its thread open');
	calls.length = 0;
	await host.answerComment!('https://github.com/acme/demo/pull/7', 'review-5', 'Fixed.', true);
	assert.deepEqual(calls.map((call) => call.url), [`${API}/repos/acme/demo/issues/7/comments`]);
});

test('review threads read from GraphQL carry the id answers take, their replies and whether they are resolved', async () => {
	globalThis.fetch = (async () =>
		new Response(
			JSON.stringify({
				data: {
					repository: {
						pullRequest: {
							reviewThreads: {
								nodes: [
									{
										id: 'T1',
										isResolved: false,
										isOutdated: true,
										path: 'src/a.ts',
										line: null,
										originalLine: 7,
										comments: { nodes: [{ databaseId: 42, author: { login: 'ada' }, body: ' Off by one. ', createdAt: '2026-11-25T10:00:00Z' }, { databaseId: 43, author: null, body: 'Fixed.', createdAt: '2026-11-25T11:00:00Z' }] },
									},
								],
							},
						},
					},
				},
			}),
			{ status: 200 },
		)) as typeof fetch;
	const threads = await githubHost({ token: 't', apiUrl: API }).reviewThreads!('https://github.com/acme/demo/pull/7');
	assert.deepEqual(threads, [
		{
			id: 'line-42',
			path: 'src/a.ts',
			line: 7,
			resolved: false,
			outdated: true,
			comments: [
				{ author: 'ada', body: 'Off by one.', at: '2026-11-25T10:00:00Z' },
				{ author: 'someone', body: 'Fixed.', at: '2026-11-25T11:00:00Z' },
			],
		},
	]);
});

test('the PR detail merges GraphQL thread state into line comments', async () => {
	const pull = '/repos/acme/demo/pulls/9';
	const pages: Record<string, unknown> = {
		[pull]: {
			html_url: 'https://github.com/acme/demo/pull/9',
			number: 9,
			title: 'Ship it',
			body: '',
			user: { login: 'anton-bot' },
			state: 'open',
			draft: false,
			merged_at: null,
			updated_at: '2026-10-03T00:00:00Z',
			created_at: '2026-10-01T00:00:00Z',
			mergeable: true,
			head: { sha: 'h9', ref: 'anton/ship' },
			base: { sha: 'b9', ref: 'main' },
		},
		[`${pull}/commits?per_page=100`]: [],
		'/repos/acme/demo/issues/9/comments?per_page=100': [],
		[`${pull}/comments?per_page=100`]: [
			{ id: 50, user: { login: 'ana' }, author_association: 'MEMBER', body: 'starter', path: 'src/a.ts', line: 12, original_line: 12, side: 'RIGHT', created_at: '2026-10-02T00:00:00Z' },
			{ id: 51, user: { login: 'ben' }, author_association: 'MEMBER', body: 'reply', path: 'src/a.ts', line: 12, original_line: 12, side: 'RIGHT', in_reply_to_id: 50, created_at: '2026-10-02T01:00:00Z' },
			{ id: 52, user: { login: 'ana' }, author_association: 'MEMBER', body: 'moved note', path: 'src/b.ts', line: null, original_line: 30, side: 'RIGHT', diff_hunk: '@@ -28,2 +28,3 @@\n context();\n-gone();\n+  const moved = 1;', created_at: '2026-10-02T02:00:00Z' },
		],
		[`${pull}/reviews?per_page=100`]: [],
		'/repos/acme/demo/commits/h9/check-runs?per_page=100': { check_runs: [] },
		'/repos/acme/demo/commits/h9/status?per_page=100': { statuses: [] },
	};
	globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
		const url = String(input).slice(API.length);
		if (String(input).endsWith('/graphql')) {
			return new Response(
				JSON.stringify({
					data: {
						repository: {
							pullRequest: {
								reviewThreads: {
									nodes: [
										{ id: 't1', isResolved: true, isOutdated: false, path: 'src/a.ts', line: 12, originalLine: 12, comments: { nodes: [{ databaseId: 50, author: { login: 'ana' }, body: 'starter', createdAt: '' }, { databaseId: 51, author: { login: 'ben' }, body: 'reply', createdAt: '' }] } },
										{ id: 't2', isResolved: false, isOutdated: true, path: 'src/b.ts', line: null, originalLine: 30, comments: { nodes: [{ databaseId: 52, author: { login: 'ana' }, body: 'moved note', createdAt: '' }] } },
									],
								},
							},
						},
					},
				}),
				{ status: 200 },
			);
		}
		return url in pages ? new Response(JSON.stringify(pages[url]), { status: 200 }) : new Response('missing', { status: 404 });
	}) as typeof fetch;
	const host = githubHost({ token: 't', apiUrl: API });
	const detail = await host.pullRequestDetail('https://github.com/acme/demo/pull/9');
	const starter = detail.discussion.find((entry) => entry.id === 'line-50');
	const reply = detail.discussion.find((entry) => entry.id === 'line-51');
	const moved = detail.discussion.find((entry) => entry.id === 'line-52');
	assert.equal(starter?.resolved, true, 'the thread the starter belongs to is resolved');
	assert.equal(starter?.side, 'new');
	assert.equal(reply?.resolved, true, 'replies inherit their thread state through in_reply_to_id');
	assert.equal(reply?.replyTo, 'line-50');
	assert.equal(moved?.outdated, true, 'GraphQL outdated wins over the REST line heuristic');
	assert.equal(moved?.code, '  const moved = 1;', 'the last line of its diff hunk, without its +, finds it again');
	assert.equal(starter?.code, undefined, 'no diff hunk, no code');
	assert.equal(moved?.resolved, undefined, 'unresolved threads carry no resolved flag');
});

test('the PR detail still works when GraphQL is unreachable', async () => {
	const pull = '/repos/acme/demo/pulls/9';
	const pages: Record<string, unknown> = {
		[pull]: {
			html_url: 'https://github.com/acme/demo/pull/9',
			number: 9,
			title: 'Ship it',
			user: { login: 'anton-bot' },
			state: 'open',
			draft: false,
			merged_at: null,
			updated_at: '2026-10-03T00:00:00Z',
			created_at: '2026-10-01T00:00:00Z',
			head: { sha: 'h9', ref: 'anton/ship' },
			base: { sha: 'b9', ref: 'main' },
		},
		[`${pull}/commits?per_page=100`]: [],
		'/repos/acme/demo/issues/9/comments?per_page=100': [],
		[`${pull}/comments?per_page=100`]: [{ id: 52, user: { login: 'ana' }, author_association: 'MEMBER', body: 'moved note', path: 'src/b.ts', line: null, original_line: 30, created_at: '2026-10-02T02:00:00Z' }],
		[`${pull}/reviews?per_page=100`]: [],
		'/repos/acme/demo/commits/h9/check-runs?per_page=100': { check_runs: [] },
		'/repos/acme/demo/commits/h9/status?per_page=100': { statuses: [] },
	};
	globalThis.fetch = (async (input: string | URL) => {
		if (String(input).endsWith('/graphql')) throw new Error('connect ECONNREFUSED');
		const url = String(input).slice(API.length);
		return url in pages ? new Response(JSON.stringify(pages[url]), { status: 200 }) : new Response('missing', { status: 404 });
	}) as typeof fetch;
	const host = githubHost({ token: 't', apiUrl: API });
	const detail = await host.pullRequestDetail('https://github.com/acme/demo/pull/9');
	const moved = detail.discussion.find((entry) => entry.id === 'line-52');
	assert.equal(moved?.outdated, true, 'the REST heuristic still marks the line outdated');
	assert.equal(moved?.resolved, undefined);
});

test('the review inbox is one GraphQL request, and a pull request both searches find is listed once with both reasons', async () => {
	const calls: Array<{ url: string; body: { query?: string; variables?: Record<string, string> } }> = [];
	const node = (number: number, extra: Record<string, unknown> = {}) => ({
		url: `https://github.com/acme/demo/pull/${number}`,
		number,
		title: `Change ${number}`,
		isDraft: false,
		createdAt: '2026-11-01T00:00:00Z',
		updatedAt: '2026-11-02T00:00:00Z',
		additions: 10,
		deletions: 2,
		changedFiles: 3,
		mergeable: 'MERGEABLE',
		reviewDecision: null,
		author: { login: 'grace' },
		repository: { nameWithOwner: 'acme/demo' },
		commits: { nodes: [{ commit: { statusCheckRollup: { state: 'SUCCESS' } } }] },
		...extra,
	});
	globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
		calls.push({ url: String(input), body: JSON.parse(String(init?.body ?? '{}')) });
		const data = {
			viewer: { login: 'ada' },
			requested: { nodes: [node(1, { mergeable: 'CONFLICTING', reviewDecision: 'CHANGES_REQUESTED', commits: { nodes: [{ commit: { statusCheckRollup: { state: 'ERROR' } } }] } }), node(2), {}] },
			authored: { nodes: [node(2), node(3, { author: null, commits: { nodes: [{ commit: { statusCheckRollup: null } }] } })] },
		};
		return new Response(JSON.stringify({ data }), { status: 200 });
	}) as typeof fetch;
	const inbox = await githubHost({ token: 't', apiUrl: API }).reviewInbox!();
	assert.equal(calls.length, 1);
	assert.equal(calls[0].url, `${API}/graphql`);
	assert.match(calls[0].body.variables?.requested ?? '', /review-requested:@me/);
	assert.match(calls[0].body.variables?.authored ?? '', /author:@me/);
	assert.equal(inbox.login, 'ada');
	assert.deepEqual(
		inbox.pulls.map((pull) => [pull.number, pull.reasons, pull.checks, pull.conflicts, pull.decision, pull.author]),
		[
			[1, ['requested'], 'failed', true, 'changes-requested', 'grace'],
			[2, ['requested', 'authored'], 'passed', false, null, 'grace'],
			[3, ['authored'], null, false, null, 'someone'],
		],
		'a search hit that is not a pull request is skipped',
	);
});

test('your review posts as one GitHub review: the verdict as its event, ranges with their first line', async () => {
	const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
	globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
		calls.push({ url: String(input), body: JSON.parse(String(init?.body ?? '{}')) });
		return new Response('{}', { status: 200 });
	}) as typeof fetch;
	await githubHost({ token: 't', apiUrl: API }).submitReview!('https://github.com/acme/demo/pull/7', {
		verdict: 'request-changes',
		body: ' Please split this. ',
		commit: 'abc',
		comments: [
			{ path: 'src/a.ts', line: 9, startLine: 7, side: 'new', body: 'Too long.' },
			{ path: 'src/b.ts', line: 3, side: 'old', body: 'Why removed?' },
		],
	});
	assert.equal(calls[0].url, `${API}/repos/acme/demo/pulls/7/reviews`);
	assert.deepEqual(calls[0].body, {
		commit_id: 'abc',
		event: 'REQUEST_CHANGES',
		body: 'Please split this.',
		comments: [
			{ path: 'src/a.ts', line: 9, side: 'RIGHT', body: 'Too long.', start_line: 7, start_side: 'RIGHT' },
			{ path: 'src/b.ts', line: 3, side: 'LEFT', body: 'Why removed?' },
		],
	});
});

test('pushCommits uploads unique blobs in bounded parallel batches, preserves tree order, and deduplicates across commits', async () => {
	let inFlight = 0;
	let maxInFlight = 0;
	const uploadedContent: string[] = [];
	const treeBodies: Array<{ tree: Array<{ path: string; sha: string | null }> }> = [];
	const blobReads: string[] = [];
	let commitCount = 0;
	globalThis.fetch = (async (input: string | URL, init: RequestInit = {}) => {
		const route = `${init.method ?? 'GET'} ${String(input).slice(API.length)}`;
		const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
		if (route.startsWith('GET /repos/acme/demo/git/commits/')) return reply({ message: 'Not Found' }, 404);
		if (route === 'POST /repos/acme/demo/git/blobs') {
			inFlight += 1;
			maxInFlight = Math.max(maxInFlight, inFlight);
			const body = JSON.parse(String(init.body)) as { content: string };
			uploadedContent.push(Buffer.from(body.content, 'base64').toString('utf8'));
			await new Promise((resolve) => setTimeout(resolve, 10));
			inFlight -= 1;
			return reply({ sha: `blob-${uploadedContent.length}` }, 201);
		}
		if (route === 'POST /repos/acme/demo/git/trees') {
			const parsed = JSON.parse(String(init.body)) as { tree: Array<{ path: string; sha: string | null }> };
			treeBodies.push(parsed);
			return reply({ sha: `tree-${treeBodies.length}` }, 201);
		}
		if (route === 'POST /repos/acme/demo/git/commits') {
			commitCount += 1;
			return reply({ sha: commitCount === 1 ? 'c1' : 'c2' }, 201);
		}
		if (route === 'GET /repos/acme/demo/git/ref/heads/anton/batch') return reply({ object: { sha: 'base' } });
		if (route === 'PATCH /repos/acme/demo/git/refs/heads/anton/batch') return reply({}, 200);
		return reply({ message: `unexpected ${route}` }, 500);
	}) as typeof fetch;

	const shas = Array.from({ length: 10 }, (_, index) => `b${index}`);
	const source = {
		async commit(sha: string) {
			const who = { name: 'Agent', email: 'a@example.test', date: '2026-10-03T06:20:01+05:30' };
			if (sha === 'c1') {
				return {
					sha: 'c1',
					tree: 'tree-1',
					parents: ['base'],
					parentTree: 'tree-0',
					author: who,
					committer: who,
					message: 'c1\n',
					changes: [
						...shas.map((blobSha, i) => ({ path: `f${i}.txt`, mode: '100644', sha: blobSha })),
						{ path: 'dup-in-commit.txt', mode: '100644', sha: 'b0' },
					],
				};
			}
			return {
				sha: 'c2',
				tree: 'tree-2',
				parents: ['c1'],
				parentTree: 'tree-1',
				author: who,
				committer: who,
				message: 'c2\n',
				changes: [
					{ path: 'reused-across-commit.txt', mode: '100644', sha: 'b1' },
					{ path: 'new-in-c2.txt', mode: '100644', sha: 'b10' },
				],
			};
		},
		async blob(sha: string) {
			blobReads.push(sha);
			return new TextEncoder().encode(`content:${sha}`);
		},
	};

	await githubHost({ token: 't', apiUrl: API }).pushCommits({ repo: 'acme/demo', branch: 'anton/batch', head: 'c2', commits: ['c1', 'c2'], source });
	assert.equal(blobReads.length, 11, '11 unique blobs (b0..b10) read once each');
	assert.equal(uploadedContent.length, 11, '11 unique blobs uploaded once each across both commits');
	assert.ok(maxInFlight >= 2 && maxInFlight <= 6, `concurrency ${maxInFlight} bounded in [2, 6]`);
	assert.deepEqual(
		treeBodies[0].tree.map((entry) => [entry.path, entry.sha]),
		[...shas.map((sha, i) => [`f${i}.txt`, sha]), ['dup-in-commit.txt', 'b0']],
		'tree entry order is preserved',
	);
	assert.deepEqual(
		treeBodies[1].tree.map((entry) => [entry.path, entry.sha]),
		[
			['reused-across-commit.txt', 'b1'],
			['new-in-c2.txt', 'b10'],
		],
	);
});

test('pushCommits checks commit existence concurrently, prefetches blobs via source.blobs(), and skips redundant branchHead when remoteHead is given', async () => {
	const routes: string[] = [];
	let inFlightChecks = 0;
	let maxCheckConcurrency = 0;
	globalThis.fetch = (async (input: string | URL, init: RequestInit = {}) => {
		const route = `${init.method ?? 'GET'} ${String(input).slice(API.length)}`;
		routes.push(route);
		const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
		if (route.startsWith('GET /repos/acme/demo/git/commits/')) {
			inFlightChecks += 1;
			maxCheckConcurrency = Math.max(maxCheckConcurrency, inFlightChecks);
			await new Promise((resolve) => setTimeout(resolve, 10));
			inFlightChecks -= 1;
			return route.endsWith('/c1') ? reply({ sha: 'c1' }) : reply({ message: 'Not Found' }, 404);
		}
		if (route === 'POST /repos/acme/demo/git/blobs') return reply({ sha: 'b' }, 201);
		if (route === 'POST /repos/acme/demo/git/trees') return reply({ sha: 'tree-2' }, 201);
		if (route === 'POST /repos/acme/demo/git/commits') {
			const body = JSON.parse(String(init.body ?? '{}')) as { message?: string };
			return reply({ sha: (body.message ?? '').trim() }, 201);
		}
		if (route === 'POST /repos/acme/demo/git/refs') return reply({}, 201);
		if (route === 'PATCH /repos/acme/demo/git/refs/heads/anton/fast') return reply({}, 200);
		return reply({ message: `unexpected ${route}` }, 500);
	}) as typeof fetch;

	const batchCalls: string[][] = [];
	const singleBlobCalls: string[] = [];
	const who = { name: 'Agent', email: 'a@example.test', date: '2026-10-03T06:20:01+05:30' };
	const source = {
		async commit(sha: string) {
			assert.notEqual(sha, 'c1', 'never fetches commit c1 that host already has');
			return {
				sha,
				tree: 'tree-2',
				parents: ['c1'],
				parentTree: 'tree-1',
				author: who,
				committer: who,
				message: `${sha}\n`,
				changes: [
					{ path: 'a.txt', mode: '100644', sha: `${sha}-a` },
					{ path: 'b.txt', mode: '100644', sha: `${sha}-b` },
				],
			};
		},
		async blob(sha: string) {
			singleBlobCalls.push(sha);
			return new TextEncoder().encode(sha);
		},
		async blobs(shas: string[]) {
			batchCalls.push(shas);
			return new Map(shas.map((sha) => [sha, new TextEncoder().encode(`batch:${sha}`)]));
		},
	};

	const host = githubHost({ token: 't', apiUrl: API });
	await host.pushCommits({ repo: 'acme/demo', branch: 'anton/fast', head: 'c3', commits: ['c1', 'c2', 'c3'], source, remoteHead: null });
	assert.ok(maxCheckConcurrency >= 2, `hasCommit ran concurrently (max=${maxCheckConcurrency})`);
	assert.equal(batchCalls.length, 2, 'blobs() batched per missing commit');
	assert.deepEqual(singleBlobCalls, [], 'single blob() not called when blobs() prefetched');
	assert.equal(routes.some((r) => r.includes('/git/ref/heads/')), false, 'remoteHead: null skips GET ref and posts refs directly');
	assert.ok(routes.includes('POST /repos/acme/demo/git/refs'));

	routes.length = 0;
	await host.pushCommits({ repo: 'acme/demo', branch: 'anton/fast', head: 'c2', commits: ['c1', 'c2'], source, remoteHead: 'c1' });
	assert.equal(routes.some((r) => r.includes('/git/ref/heads/')), false, 'remoteHead: SHA skips GET ref and patches directly');
	assert.ok(routes.includes('PATCH /repos/acme/demo/git/refs/heads/anton/fast'));
});

test("a check's log is read with the token, and the signed log URL it redirects to without it", async () => {
	const seen: { url: string; auth: string | null }[] = [];
	globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
		const url = String(input);
		seen.push({ url, auth: new Headers(init?.headers).get('authorization') });
		if (url === `${API}/repos/acme/demo/actions/jobs/42/logs`) return new Response(null, { status: 302, headers: { location: 'https://logs.example.test/signed?sig=1' } });
		if (url === 'https://logs.example.test/signed?sig=1') return new Response('2026-12-29T07:12:01.0000000Z ##[error]Process completed with exit code 1.');
		return new Response('missing', { status: 404 });
	}) as typeof fetch;
	const host = githubHost({ token: 't', apiUrl: API });
	assert.match((await host.checkLog!('https://github.com/acme/demo/actions/runs/7/job/42?pr=9'))!, /exit code 1/);
	assert.deepEqual(seen, [
		{ url: `${API}/repos/acme/demo/actions/jobs/42/logs`, auth: 'Bearer t' },
		{ url: 'https://logs.example.test/signed?sig=1', auth: null },
	]);
	assert.equal(await host.checkLog!('https://ci.example.test/build/1'), null, 'not an Actions job');
});
