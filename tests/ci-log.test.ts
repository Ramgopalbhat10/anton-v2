import assert from 'node:assert/strict';
import { test } from 'node:test';
import { failureExcerpt, searchLog } from '../src/services/git/ci-log.ts';

const at = (lines: string[]) => lines.map((line, i) => `2026-12-29T07:1${Math.floor(i / 60) % 10}:${String(i % 60).padStart(2, '0')}.1234567Z ${line}`).join('\n');

// The shape of the Dec 29 failure: Node's TAP output, a failing test inside a file that then fails as a whole.
const tapLog = at([
	'##[group]Run actions/checkout@v4',
	'Syncing repository: acme/demo',
	'##[endgroup]',
	'##[group]Run npm test',
	'npm test',
	'##[endgroup]',
	'> node --experimental-strip-types --test tests/*.test.ts',
	...Array.from({ length: 500 }, (_, i) => `ok ${i + 1} - passing test ${i + 1}`),
	'# Subtest: tests/notifications.test.ts',
	'    not ok 700 - the recap returns every task in a busy period, not only the first page',
	'      ---',
	'      duration_ms: 12.5',
	"      location: '/home/runner/work/demo/tests/notifications.test.ts:206:1'",
	"      failureType: 'testCodeFailure'",
	'      error: |-',
	'        Expected values to be strictly equal:',
	'        ',
	"        'noisy-1' !== 'noisy-0'",
	'        ',
	"      expected: 'noisy-0'",
	"      actual: 'noisy-1'",
	"      operator: 'strictEqual'",
	'      stack: |-',
	'        TestContext.<anonymous> (/home/runner/work/demo/tests/notifications.test.ts:220:9)',
	'      ...',
	'not ok 41 - tests/notifications.test.ts',
	'  ---',
	"  failureType: 'subtestsFailed'",
	"  error: '1 subtest failed'",
	'  ...',
	'# tests 1210',
	'# fail 1',
	'\u001b[31m##[error]Process completed with exit code 1.\u001b[0m',
	'##[group]Run actions/upload-artifact@v4',
	'##[endgroup]',
]);

test('a failing test comes back with its detail, and the hundreds of passing ones and the setup steps do not', () => {
	const excerpt = failureExcerpt(tapLog)!;
	assert.match(excerpt, /^Failed step: Run npm test\n/);
	assert.match(excerpt, /not ok 700 - the recap returns every task/);
	assert.match(excerpt, /'noisy-1' !== 'noisy-0'/);
	assert.match(excerpt, /notifications\.test\.ts:220:9/);
	assert.match(excerpt, /# fail 1/);
	assert.doesNotMatch(excerpt, /passing test|Syncing repository|upload-artifact|2026-12-29T|\u001b|##\[/);
	assert.ok(excerpt.length < 1_500, `${excerpt.length} characters`);
});

// Real failures from runners and languages the cutter knows nothing about by name.
const failures: Record<string, { log: string[]; shows: RegExp[]; hides?: RegExp[] }> = {
	vitest: {
		log: [' ✓ tests/ui/a.test.tsx (3 tests) 20ms', ' ✓ tests/ui/error-banner.test.tsx (2 tests) 9ms', '⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯', '', ' FAIL  tests/ui/thread.test.tsx > thread > draws the reply', 'AssertionError: expected 2 to be 3', ' ❯ tests/ui/thread.test.tsx:41:20', '', ' Test Files  1 failed | 80 passed (81)'],
		shows: [/FAIL {2}tests\/ui\/thread\.test\.tsx > thread > draws the reply\nAssertionError: expected 2 to be 3\n ❯ tests\/ui\/thread\.test\.tsx:41:20/],
		hides: [/a\.test\.tsx|error-banner/],
	},
	typescript: {
		log: ['> tsc --noEmit', "src/a.ts(3,7): error TS2322: Type 'string' is not assignable to type 'number'."],
		shows: [/src\/a\.ts\(3,7\): error TS2322/],
	},
	pytest: {
		log: ['============================= test session starts ==============================', 'collected 212 items', '', 'tests/test_api.py ........F.....                                        [100%]', '', '=================================== FAILURES ===================================', '_______________________________ test_create_user _______________________________', '', '    def test_create_user(client):', '        response = client.post("/users", json={"name": "a"})', '>       assert response.status_code == 201', 'E       assert 400 == 201', 'E        +  where 400 = <Response [400]>.status_code', '', 'tests/test_api.py:42: AssertionError', '=========================== short test summary info ============================', 'FAILED tests/test_api.py::test_create_user - assert 400 == 201', '========================= 1 failed, 211 passed in 3.21s ========================='],
		shows: [/>       assert response\.status_code == 201\nE       assert 400 == 201/, /FAILED tests\/test_api\.py::test_create_user/],
		hides: [/collected 212 items/],
	},
	go: {
		log: ['=== RUN   TestParse', '--- PASS: TestParse (0.00s)', '=== RUN   TestRender', '    render_test.go:31: got "<b>", want "<strong>"', '--- FAIL: TestRender (0.00s)', 'FAIL', 'FAIL\texample.com/web/render\t0.012s', 'ok  \texample.com/web/parse\t0.010s'],
		shows: [/render_test\.go:31: got "<b>", want "<strong>"\n--- FAIL: TestRender/],
	},
	rust: {
		log: ['running 14 tests', 'test parse::tests::reads_header ... ok', 'test parse::tests::rejects_empty ... FAILED', '', 'failures:', '', '---- parse::tests::rejects_empty stdout ----', "thread 'parse::tests::rejects_empty' panicked at src/parse.rs:88:9:", 'assertion `left == right` failed', '  left: Ok(())', ' right: Err(Empty)', '', 'test result: FAILED. 13 passed; 1 failed; 0 ignored'],
		shows: [/panicked at src\/parse\.rs:88:9:\nassertion `left == right` failed\n {2}left: Ok\(\(\)\)/],
		hides: [/reads_header/],
	},
	eslint: {
		log: ['> eslint .', '', '/home/runner/work/app/src/web/list.tsx', '  14:7  error  React Hook useEffect has a missing dependency  react-hooks/exhaustive-deps', '', '✖ 1 problem (1 error, 0 warnings)'],
		shows: [/list\.tsx\n {2}14:7 {2}error {2}React Hook useEffect/],
	},
	docker: {
		log: ['#12 [build 4/6] RUN npm ci', '#12 2.113 npm ERR! code ERESOLVE', '#12 2.114 npm ERR! ERESOLVE unable to resolve dependency tree', '#12 ERROR: process "/bin/sh -c npm ci" did not complete successfully: exit code: 1'],
		shows: [/npm ERR! code ERESOLVE/, /did not complete successfully/],
	},
};

for (const [name, { log, shows, hides = [] }] of Object.entries(failures)) {
	test(`a ${name} failure is found without knowing its format`, () => {
		const excerpt = failureExcerpt(at(['##[group]Run actions/checkout@v4', 'Fetching the repository', '##[endgroup]', '##[group]Run ./ci.sh', '##[endgroup]', ...log, '##[error]Process completed with exit code 1.']))!;
		assert.match(excerpt, /^Failed step: Run \.\/ci\.sh\b/);
		for (const shown of shows) assert.match(excerpt, shown);
		for (const hidden of [/Fetching the repository/, ...hides]) assert.doesNotMatch(excerpt, hidden);
	});
}

test('a log without step markers is one step, and a failure with no failure words ends with its last lines', () => {
	assert.match(failureExcerpt('Compiling\nerror[E0425]: cannot find value `x` in this scope\n --> src/main.rs:2:5')!, /^Failed step\. Its last lines:\nCompiling\nerror\[E0425\][\s\S]*src\/main\.rs:2:5/);
	const other = failureExcerpt(at(['##[group]Run ./deploy.sh', '##[endgroup]', 'connecting', 'refused: no route to host', '##[error]Process completed with exit code 7.']))!;
	assert.equal(other, 'Failed step: Run ./deploy.sh. Its last lines:\nconnecting\nrefused: no route to host');
	assert.equal(failureExcerpt(''), null);
});

test('many failures fill the excerpt up to its size, first ones first, and say how many were left out', () => {
	const log = at(['##[group]Run npm test', ...Array.from({ length: 50 }, (_, i) => [`not ok ${i} - test ${String.fromCharCode(97 + (i % 26), 97 + Math.floor(i / 26))}`, '  ---', `  error: '${'x'.repeat(200)}'`, '  ...', `ok ${i + 100} - fine`, '', '']).flat(), '# fail 50', '##[error]Process completed with exit code 1.']);
	const excerpt = failureExcerpt(log, 2_000)!;
	assert.ok(excerpt.length <= 2_000, `${excerpt.length} characters`);
	assert.match(excerpt, /not ok 0 - test aa/);
	assert.match(excerpt, /\d+ more failure blocks not shown: read_ci_log/);
	assert.match(excerpt, /The step ended with:\n[\s\S]*# fail 50$/);
});

test('a failure printed again and again with other numbers is shown once', () => {
	const log = at(['##[group]Run npm test', ...Array.from({ length: 30 }, (_, i) => [`Error: connect ECONNREFUSED 127.0.0.1:${3000 + i}`, '', 'next', 'next', 'next']).flat(), ...Array.from({ length: 12 }, () => 'done'), '##[error]Process completed with exit code 1.']);
	const excerpt = failureExcerpt(log)!;
	assert.equal(excerpt.match(/ECONNREFUSED/g)?.length, 1);
	assert.match(excerpt, /and 29 more like it/);
});

test('errors a run only logged are left out beside a verdict, and said to be', () => {
	const log = at(['##[group]Run npm test', '# TypeError: cannot read x', '#     at run (src/a.ts:3:1)', 'ok 1 - a', 'not ok 2 - b', '  ---', "  error: 'boom'", '  ...', ...Array.from({ length: 12 }, () => '# pass 1'), '##[error]Process completed with exit code 1.']);
	const excerpt = failureExcerpt(log)!;
	assert.match(excerpt, /not ok 2 - b/);
	assert.doesNotMatch(excerpt, /TypeError/);
	assert.match(excerpt, /1 logged error outside these left out/);
});

test('a search of the log returns matching lines with their numbers and context', () => {
	const found = searchLog(tapLog, 'noisy-1', 1);
	assert.match(searchLog(tapLog, 'passing test (2|12)$', 0), /^\d+: ok 2 - passing test 2\n--\n\d+: ok 12 - passing test 12$/);
	assert.match(found, /^\d+: \n\d+: {9}'noisy-1' !== 'noisy-0'\n\d+: \n\d+: {7}expected: 'noisy-0'\n\d+: {7}actual: 'noisy-1'\n\d+: {7}operator: 'strictEqual'$/);
	assert.match(searchLog(tapLog, 'nothing like this'), /No line of the log matches/);
	assert.throws(() => searchLog(tapLog, '('), /Not a regular expression/);
});

test("failed checks carry the failing part of their log, and a log the host cannot read leaves the check as it was", async () => {
	const { getProviders, setProviders } = await import('../src/providers/index.ts');
	const { withFailureExcerpts } = await import('../src/services/git/ci-log.ts');
	const before = getProviders();
	const logs: Record<string, string> = { 'https://github.com/a/b/actions/runs/1/job/2': tapLog };
	setProviders({
		...before,
		git: {
			...before.git,
			checkLog: async (url: string) => {
				if (url.endsWith('/9')) throw new Error('410');
				return logs[url] ?? null;
			},
		},
	});
	try {
		const [failed, gone, passed] = await withFailureExcerpts([
			{ name: 'check', status: 'failed', summary: 'failure', url: 'https://github.com/a/b/actions/runs/1/job/2' },
			{ name: 'old', status: 'failed', summary: 'failure', url: 'https://github.com/a/b/actions/runs/1/job/9' },
			{ name: 'lint', status: 'passed', summary: 'success', url: 'https://github.com/a/b/actions/runs/1/job/3' },
		]);
		assert.match(failed!.summary, /^Failed step: Run npm test\n[\s\S]*not ok 700/);
		assert.equal(gone!.summary, 'failure');
		assert.equal(passed!.summary, 'success');
	} finally {
		setProviders(before);
	}
});
