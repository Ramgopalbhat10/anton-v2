import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

/** The Coder's source, split over src/agents/coder/: one of its files, or all of them together. */
const CODER = new URL('../src/agents/coder/', import.meta.url);
const coder = (file: string) => readFileSync(new URL(file, CODER), 'utf8');
const wholeCoder = () =>
	readdirSync(CODER, { recursive: true, encoding: 'utf8' })
		.filter((file) => file.endsWith('.ts'))
		.sort()
		.map(coder)
		.join('\n');

test('Coder declares explorer, tester, and open_pull_request without useSandbox in specialists', () => {
	const source = wholeCoder();
	const subagents = coder('subagents.ts');
	assert.match(subagents, /name: 'explorer'/);
	assert.match(subagents, /name: 'tester'/);
	assert.match(coder('tools/git.ts'), /name: 'open_pull_request'/);
	for (const tool of ['list_files', 'read_file', 'search_code', 'start_workspace']) assert.match(source, new RegExp(`name: '${tool}'`));
	const explorerFn = subagents.slice(subagents.indexOf('function Explorer'), subagents.indexOf('function Tester'));
	const testerFn = subagents.slice(subagents.indexOf('function Tester'), subagents.indexOf('const explorer'));
	assert.doesNotMatch(explorerFn, /useSandbox/);
	assert.doesNotMatch(testerFn, /useSandbox/);
});

test('workspace agents can check the actual Preview URL and are instructed to verify it in the sandbox browser', () => {
	const workspaceFile = coder('workspace.ts');
	const source = coder('prompts.ts');
	const workspace = workspaceFile.slice(workspaceFile.indexOf('function useWorkspace'));
	assert.match(workspace, /name: 'check_preview'/);
	assert.match(workspace, /checkPreview\(id, data\.port\)/);
	const hint = source.slice(source.indexOf('const PREVIEW_HINT'), source.indexOf('const workspacePrompt'));
	assert.match(hint, /exact Preview URL/);
	assert.match(hint, /in: sandbox/);
	assert.match(hint, /or prove iframe embedding/);
	assert.equal((source.match(/\n\tPREVIEW_HINT,/g) ?? []).length, 2);
	// The Preview check rides on the UI check's browser run, never a run of its own.
	assert.match(hint, /one run checks the rendered app, its console errors and Preview together/);
	assert.match(hint, /Do not start a browser run only to look at Preview once check_preview passes/);
});

test('workspace agents batch the edits they know and do not run the same tests twice', () => {
	const source = coder('prompts.ts');
	assert.match(source, /const EDIT_HINT =\n\t'Make the changes you already know in one step: all the changes to a file in one edit call, as its edits list/);
	assert.match(source, /const PATCH_HINT =\n\t'Make the changes you already know in one step: one apply_patch call can change several files and several places in each/);
	// Both workspace prompts take the profile's hint in the place EDIT_HINT had.
	assert.equal((source.match(/\n\tedit,\n\tPARALLEL_HINT,\n\tSIZE_HINT,\n\tFINISH_HINT,/g) ?? []).length, 1);
	assert.equal((source.match(/\n\tedit,\n\tREAD_HINT,/g) ?? []).length, 1);
	assert.match(source, /const edit = profile === 'patch' \? PATCH_HINT : EDIT_HINT;/);
	assert.match(source, /Never run the same tests both ways/);
});

test('a small, exact change is made and checked without the process a behaviour change gets, and no skill is pulled in for it', () => {
	const source = coder('prompts.ts');
	const size = source.slice(source.indexOf('const SIZE_HINT'), source.indexOf('const PARALLEL_HINT'));
	assert.match(size, /run the type check and the tests of the files you changed, and finish/);
	assert.match(size, /still fails to run after two fixes to it, drop it and say in your reply what went unchecked/);
	assert.equal(source.match(/\bSIZE_HINT\b/g)?.length, 3, 'in both workspace prompts');
	assert.match(source, /Check a UI change that alters behaviour \(what shows, what a click or key does, the requests made\) with a script first/);
	assert.match(source, /A change to styling alone needs at most one screenshot of the view it touches\./);
	assert.match(source, /Activate one the user did not name only when its process fits the job: for a small, exact change the request spells out/);
	assert.match(source, /in the folder its activation names: a repository's own skill in its folder in the repository, an installed one at \.\.\/skills\/<skill name>\//);
});

test('the sandbox browser needs no desktop, and do keeps the opening notice after autopilot', () => {
	const source = coder('tools/browser.ts');
	const tool = source.slice(source.indexOf('function browserTool'), source.indexOf('function Browser()'));
	assert.doesNotMatch(tool, /fresh/);
	assert.match(source, /sandbox: "a browser inside the sandbox, which the user can watch and take over in the Computer panel/);
	assert.match(tool, /go\(\{ action: 'open', url: rest\.url \}\)/);
	assert.match(tool, /openingNotice = opened\.notice/);
	assert.match(tool, /\[openingNotice, state\.notice\]/);
	// The run starts on the page that was opened, without looking at it again.
	assert.match(tool, /start: opened/);
});

test('Coder gives a workspace the computer subagent, whose tool sees through the vision port and never through the model it runs on', () => {
	const source = coder('tools/computer.ts');
	assert.match(source, /name: 'computer'/);
	assert.match(coder('index.ts'), /if \(sandboxed\) useComputerSubagent\(id\);/);
	const tool = source.slice(source.indexOf('function computerTool'), source.indexOf('function Computer()'));
	// A model prompted through the harness keeps the subagent's tools and may act instead of answering.
	assert.doesNotMatch(tool, /harness/);
	assert.match(tool, /asAgentStep\(id/);
});

test('Coder reaches connectors through two fixed tools, so turning one on or off never changes its tools, and sending only asks', () => {
	const source = wholeCoder();
	assert.match(coder('index.ts'), /if \(connectors\.length\) useConnectorTools\(id, connectors\);/);
	const connectors = coder('tools/connectors.ts');
	const tools = connectors.slice(connectors.indexOf('function useConnectorTools'));
	assert.match(tools, /name: 'connector_tools'/);
	assert.match(tools, /name: 'connector_call'/);
	// The agent never sends: the mailbox's send asks, and the task waits on the user's Send.
	assert.match(tools, /if \(approval\) noteAsk\(id,/);
	assert.doesNotMatch(tools, /sendDraft|decideSend/);
	// Nothing about whether a connector is on reaches the prompt or a tool's definition: only the connectors set up are named.
	assert.doesNotMatch(source, /useMcpConnection\(\{[^}]*connector/);
	const tools2 = readFileSync(new URL('../src/services/connectors/connector-tools.ts', import.meta.url), 'utf8');
	assert.match(tools2, /access\.send\s*\?/);
	assert.match(tools2, /requestSend\(task, id, checked\(send, args\)\.draft_id, signal\)/);
	assert.doesNotMatch(tools2, /sendDraft|decideSend/);
});

test('Coder makes images through the image port whatever its model, with the tool only when there is one', () => {
	assert.match(coder('index.ts'), /if \(drawing\) useGenerateImage\(id\);/);
	const replies = coder('tools/replies.ts');
	const tool = replies.slice(replies.indexOf('function useGenerateImage'));
	assert.match(tool, /name: 'generate_image'/);
	assert.match(tool, /generateImage\(id, data, signal\)/);
});

test('Coordinator keeps its instructions fixed and gives the project state as a signal, only when it has changed', () => {
	const source = readFileSync(new URL('../src/agents/coordinator.ts', import.meta.url), 'utf8');
	const render = source.slice(source.indexOf('export function Coordinator'), source.indexOf('const STATE_NOTE'));
	assert.match(render, /useProjectState\(id, scope, delivery\)/);
	// A channel's coordinator adds its role and rules; both are fixed for the conversation (a rename changes its name once).
	assert.match(render, /const role = brief\.channelName \? `\$\{channelRole\(brief\.channelName\)\} \$\{PROMPT\} \$\{IN_CHANNEL\}` : `\$\{PROJECT_ROLE\} \$\{PROMPT\} \$\{CHANNELS\}`;/);
	assert.match(render, /return `\$\{role\}\$\{brief\.propose \? ` \$\{PROPOSE\}` : ''\} \$\{STATE_NOTE\}`;/);
	assert.doesNotMatch(render, /brief\.state|new Date/, 'nothing that changes between messages is in the instructions');
	const hook = source.slice(source.indexOf('function useProjectState'));
	assert.match(hook, /shown\?\.body === body && shown\.since < STATE_EVERY/);
	assert.match(hook, /append\(\{ kind: 'signal', type: STATE_SIGNAL, body \}\)/);
	assert.match(source, /import \{ STATE_SIGNAL \} from '\.\.\/services\/context\/context-prune\.ts';/, 'the name a model call knows an earlier state by');
});

test('the browser turns away raw GitHub files, which web_fetch reads in a second', async () => {
	const { isRawFile } = await import('../src/services/browser/browser-step.ts');
	assert.ok(isRawFile('https://raw.githubusercontent.com/acme/app/main/src/driver.ts'));
	assert.ok(isRawFile('gist.githubusercontent.com/ada/1/raw/notes.md'));
	assert.ok(!isRawFile('https://github.com/acme/app/pulls'));
	assert.ok(!isRawFile(undefined));
});

test('a coder turn may run up to 4 hours, past Flue\'s 1-hour default, or as long as ANTON_REPLY_TIMEOUT_HOURS says', async () => {
	const source = coder('index.ts');
	assert.match(source, /Coder\.durability = \{ timeoutMs: config\.replyTimeoutMs \};/);
	const { config } = await import('../src/config.ts');
	assert.equal(config.replyTimeoutMs, 4 * 3_600_000);
	assert.match(readFileSync(new URL('../src/config.ts', import.meta.url), 'utf8'), /replyTimeoutMs: .*read\('ANTON_REPLY_TIMEOUT_HOURS', '4'\)/);
});

test('Coder keeps slow work in the background and independent checks side by side, in every workspace prompt', async () => {
	const { PROMPTS } = await import('../src/agents/coder/prompts.ts');
	for (const prompt of [PROMPTS.edit.task, PROMPTS.edit.workspace, PROMPTS.edit.chatWorkspace, PROMPTS.patch.task]) {
		assert.match(prompt, /start a slow command \(an install, a build, a test run, a whole suite\) with run_in_background as soon as you know you need it/);
		assert.match(prompt, /wait in check_job only when nothing else is left to do/);
		assert.match(prompt, /go as separate commands at once, not chained with &&/);
		assert.match(prompt, /Never chain an install in front of other commands/);
		assert.match(prompt, /Before you start a subagent you will wait on, start in the background the checks it does not need/);
	}
});

test('Coder checks a change against the whole request and the tests that cover it before finishing, and sends a stalled reply back to work', () => {
	const source = coder('prompts.ts');
	for (const prompt of ['const workspacePrompt', 'const chatWorkspacePrompt']) {
		const start = source.indexOf(prompt);
		assert.ok(start >= 0, prompt);
		assert.match(source.slice(start, source.indexOf('.join(', start)), /FINISH_HINT/, prompt);
	}
	const finish = source.slice(source.indexOf('const FINISH_HINT'), source.indexOf('/** Links to the outputs folder'));
	assert.match(finish, /the tests that cover what you changed and what depends on it, not every suite/);
	assert.match(finish, /vitest related or jest --findRelatedTests/);
	assert.match(finish, /Run a whole suite only when the change reaches widely .* or no CI runs it on the pull request/);
	assert.match(finish, /Do not end on part of the request left undone/);
	assert.match(finish, /A doubt you would report as a caveat or a judgement call/);
	assert.match(coder('index.ts'), /signal\.aborted \? null : stallReminder\(id, response\.toolCalls\)/);
	assert.match(coder('index.ts'), /startStallCheck\(id\);/);
});

test('Coder lists the request’s requirements as todos, and has a change read against the request before a coding reply ends', () => {
	const source = coder('index.ts');
	// In every repository and chat prompt: a coding task writes its list before it starts its workspace.
	assert.equal(source.match(/\$\{TODO_HINT\} \$\{REQUIREMENTS_HINT\} \$\{WHILE_WORKING_HINT\}/g)?.length, 2);
	// Only the message that starts a reply is its request: a joining one fires useAgentStart again, never useResponseStart.
	const latest = source.slice(source.indexOf('function useLatestInput'), source.indexOf('/** Each task\'s bookkeeping writes'));
	assert.match(latest, /useResponseStart\(\(\) => \{\n\t\tif \(delivery\.kind === 'user'\) noteRequest\(id, delivery\.body\);/);
	assert.equal(latest.match(/noteRequest\(/g)?.length, 1);
	assert.match(source, /\(workspace \|\| hasWorkspace\(id\)\) && !planning && !review && !signal\.aborted \? await finishReview\(id, response\.toolCalls, signal\) : null/);
	assert.match(source, /startFinishReview\(id\);/);
});

test('Coder writes its todo list whole once and updates its statuses by item number, alongside other tool calls', () => {
	const source = wholeCoder();
	const memory = coder('tools/memory.ts');
	const tool = memory.slice(memory.indexOf('function useTodos'));
	assert.match(tool, /input: TODOS_INPUT,/);
	assert.match(tool, /run: async \(\{ data, toolCallId \}\) => \(\{ output: await updateTodos\(id, data, toolCallId\) \}\)/);
	assert.match(tool, /For status updates send only changes, the items that changed by number\./);
	assert.match(source, /mark it completed and the next one in_progress with update_todos \(only the items that changed, by number\) alongside the next step's tool calls, never as a step of its own;/);
	// Only the main Coder keeps a todo list.
	assert.equal(source.match(/\buseTodos\(id\)/g)?.length, 1);
});

test('Coder tells a reply how long it may run, the same on every render, and sends a reply that ends with work undone back to do it', () => {
	const source = coder('prompts.ts');
	const budget = source.slice(source.indexOf('const BUDGET_HINT'), source.indexOf('/** Links to the outputs folder'));
	// From config alone, never the clock: it sits in the cached system prompt.
	assert.match(budget, /`A reply may run for up to \$\{hoursText\(config\.replyTimeoutMs\)\}, so do a large job in full rather than scope it down or hand it back part-done\.`/);
	assert.doesNotMatch(budget, /Date|now\(/);
	for (const prompt of ['const workspacePrompt', 'const chatWorkspacePrompt']) {
		const start = source.indexOf(prompt);
		assert.match(source.slice(start, source.indexOf('.join(', start)), /\tFINISH_HINT,\n\tBUDGET_HINT,/, prompt);
	}
	// After the todo reminder, the stall check and the finish review, and never in plan mode or on a review task.
	const index = coder('index.ts');
	const finish = index.slice(index.indexOf('useAgentFinish(async'), index.indexOf('queueCheckpoint(id);\n\t\t\t// What the reply leaves'));
	assert.ok(finish.indexOf('finishReview(') < finish.indexOf('completionGate('));
	assert.match(finish, /!planning && !review && !signal\.aborted \? await completionGate\(id, response\.toolCalls, \{ chat, workspace: workspace \|\| hasWorkspace\(id\), signal(?:, evaluation: completionCheck)? \}\) : null/);
	assert.match(index, /startCompletionGate\(id\);/);
});

test('Coder tells a long reply how long it has run, with a command’s result', () => {
	assert.match(coder('workspace.ts'), /machineSandbox\(machine, repoDir\(machine\), \(\) => !isPlanning\(id\), secrets, undefined, \(\) => elapsedNote\(id\) \+ jobNotice\(id\) \+ checkNotice\(id\), \{ discovery: true \}\)/);
	assert.match(coder('index.ts'), /startReplyClock\(id\);/);
});

test('Coder runs suites as background jobs wherever its prompt names them, and sends a reply back for a job left running or unread', () => {
	const source = coder('prompts.ts');
	const index = coder('index.ts');
	const workspaceFile = coder('workspace.ts');
	// The tools are on wherever the workspace is, and the workspace prompts are the only ones that name them.
	const workspace = workspaceFile.slice(workspaceFile.indexOf('function useWorkspace'), workspaceFile.indexOf('function useBackgroundJobs'));
	assert.match(workspace, /\n\tuseBackgroundJobs\(id\);\n/);
	const jobs = workspaceFile.slice(workspaceFile.indexOf('function useBackgroundJobs'));
	assert.match(jobs, /name: 'run_in_background'/);
	assert.match(jobs, /name: 'check_job'/);
	assert.match(jobs, /A server that should keep running is started with nohup instead/);
	const finish = source.slice(source.indexOf('const FINISH_HINT'), source.indexOf('/**', source.indexOf('const FINISH_HINT')));
	assert.match(finish, /and then once, with run_in_background; you are told when it ends, and check_job gives its exit code and failures\./);
	assert.doesNotMatch(finish, /log under \/tmp/);
	const named = [...source.matchAll(/^(?:export )?const ([A-Z_]+) =[\s\S]*?(?=\n(?:export )?(?:const|function|\/\*\*) )/gm)].filter((match) => /run_in_background|check_job/.test(match[0])).map((match) => match[1]);
	assert.deepEqual(named, ['FINISH_HINT', 'PARALLEL_HINT', 'LEAN_COMMANDS']);
	// The lean harness's line for them is in its workspace prompts only, as PARALLEL_HINT is in the full ones.
	for (const prompt of ['leanWorkspacePrompt', 'leanChatWorkspacePrompt']) {
		const start = source.indexOf(`const ${prompt}`);
		assert.match(source.slice(start, source.indexOf('.join(', start)), /\tLEAN_COMMANDS,\n/, prompt);
	}
	assert.equal(source.match(/\bLEAN_COMMANDS\b/g)?.length, 3);
	const builder = source.slice(source.indexOf('const workspacePrompt'), source.indexOf(".join(' ')", source.indexOf('const workspacePrompt')));
	assert.match(builder, /run_in_background/);
	for (const prompt of ['workspacePrompt', 'chatWorkspacePrompt']) {
		const start = source.indexOf(`const ${prompt}`);
		assert.match(source.slice(start, source.indexOf('.join(', start)), /\tPARALLEL_HINT,\n\tSIZE_HINT,\n\tFINISH_HINT,/, prompt);
	}
	assert.equal(source.match(/\bPARALLEL_HINT\b/g)?.length, 3);
	// FINISH_HINT is only in the workspace prompts, which render only with the workspace and so with the tools.
	assert.equal(source.match(/\bFINISH_HINT\b/g)?.length, 3);
	assert.match(index, /const prompt = workspace \? prompts\.chatWorkspace : CHAT_PROMPT;/);
	assert.match(index, /const prompt = repoTask \? prompts\.task : workspace \? prompts\.workspace : READ_ONLY_PROMPT;/);
	// A repository task has the tools from its first model call, as it has the prompt; the rest once they have a sandbox.
	assert.match(index, /if \(repoTask\) useTaskWorkspace\(id, profile\);\n\telse if \(workspace\) useWorkspace\(id, chat, review, profile\);/);
	const task = workspaceFile.slice(workspaceFile.indexOf('function useTaskWorkspace'), workspaceFile.indexOf('function useSandboxChecks'));
	assert.match(task, /\n\tuseBackgroundJobs\(id, \(task\) => workMachine\(task\)\);\n/);
	// The tester stays, for a failure set too large to triage in the agent's own context.
	assert.match(source, /Give a suite to the tester subagent only when triaging its failures would flood your own context/);
	// After the todo reminder and the stall check, before the finish review; reset with each reply; a stopped reply stops its jobs.
	const gates = index.slice(index.indexOf('useAgentFinish(async'), index.indexOf('queueCheckpoint(id);\n\t\t\t// What the reply leaves'));
	assert.ok(gates.indexOf('stallReminder(') < gates.indexOf('jobsGate('));
	assert.ok(gates.indexOf('jobsGate(') < gates.indexOf('finishReview('));
	assert.match(gates, /signal\.aborted \? null : await jobsGate\(id, response\.toolCalls, \{ signal \}\)/);
	assert.match(gates, /if \(signal\.aborted\) \{\n\t\t\t\tvoid stopReplyJobs\(id\);/);
	assert.match(index, /startJobsGate\(id\);/);
});

test('Coder runs the repository’s check only for a repository task in its sandbox, tells news with a command’s result, and waits for it at the end of a reply', () => {
	const source = coder('index.ts');
	assert.match(source, /watchRepoCheck\(id, repoTask && !planning && !runsOnHost\(id\)\);/);
	// After the jobs gate, before the finish review; reset with each reply; a stopped reply stops its check.
	const gates = source.slice(source.indexOf('useAgentFinish(async'), source.indexOf('queueCheckpoint(id);\n\t\t\t// What the reply leaves'));
	assert.ok(gates.indexOf('jobsGate(') < gates.indexOf('checkGate('));
	assert.ok(gates.indexOf('checkGate(') < gates.indexOf('finishReview('));
	assert.match(gates, /signal\.aborted \? null : await checkGate\(id, response\.toolCalls, \{ signal \}\)/);
	assert.match(gates, /if \(signal\.aborted\) \{\n\t\t\t\tvoid stopReplyJobs\(id\);\n\t\t\t\tvoid stopRepoCheck\(id\);/);
	assert.match(source, /startCheckGate\(id\);/);
});

test('a subagent on its own model has its summary written by that model at the effort the task’s own model writes one', () => {
	const source = coder('subagents.ts');
	const helper = source.slice(source.indexOf('function withSettingsModel'), source.indexOf('function SnapshotExplorer'));
	// Claude Code's models compact at their own point, with the summary compactionFor names; the rest at the runtime's point.
	assert.match(helper, /choice\.model\.startsWith\('claude-code\/'\) \? compactionFor\(choice\.model\) : \{ reasoning: COMPACTION_SUMMARY_EFFORT \}/);
	// A subagent on the task's model takes the task's compaction, as before.
	assert.match(helper, /if \(!choice\) return subagent;/);
});

test('Coder keeps system prompt and repo tools stable across Plan -> Execute and delivers PLAN_PROMPT as a turn signal', () => {
	const source = coder('index.ts');
	const body = source.slice(source.indexOf('export function Coder'));
	assert.match(source, /const \[planned, setPlanned\] = usePersistentState\('planned', false\);/);
	assert.match(source, /const repoTask = !chat && !review;/);
	assert.match(source, /if \(planning \|\| planned\) useProposePlan\(id\);/);
	assert.match(source, /if \(project && !review && !incognito\) useSetRepo\(id\);/);
	assert.match(source, /append\(\{ kind: 'signal', type: 'reminder', body: PLAN_PROMPT \}\);/);
	const returnPart = body.slice(body.indexOf('if (incognito) {\n\t\treturn'));
	assert.doesNotMatch(returnPart, /PLAN_PROMPT/, 'PLAN_PROMPT must not sit inside the cached system prompt');
	assert.match(coder('tools/plan.ts'), /if \(!isPlanning\(id\)\)/);
	const subagents = coder('subagents.ts');
	assert.doesNotMatch(subagents, /if \(!reviewerRan/, 'reviewer must stay mounted unconditionally to preserve prompt cache');
	assert.match(subagents, /\n\tuseSubagent\(withSettingsModel\(id, reviewer, 'prePushReviewer'\)\);\n/);
});
