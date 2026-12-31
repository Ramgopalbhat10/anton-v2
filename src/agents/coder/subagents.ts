import { defineSubagent, useSubagent } from '@flue/runtime';
import { dateLine } from '../../flue/stable-prompt.ts';
import type { HelperAgent } from '../../core/types.ts';
import { agentSettingsNow, helperModelFor } from '../../services/tasks/agent-runner.ts';
import { repoInstructionsFor } from '../../services/settings/plugins.ts';
import { agentKeepsContext, COMPACTION_SUMMARY_EFFORT, compactionFor } from '../../services/context/context-usage.ts';
import { OUTPUTS, repoInstructionsPrompt } from './prompts.ts';
import { useRepoSnapshot } from './tools/snapshot.ts';
import { useRunScript } from './tools/run-script.ts';
import { useReportFindings } from './tools/review.ts';
import { REVIEW_RUBRIC, REVIEW_SCOPE, REVIEW_TESTS, REVIEW_TRUST } from '../../services/git/code-review.ts';
import { joinedFor, requestFor } from '../../services/replies/finish-review.ts';

/**
 * Prod, Nov 2026, 106 explorer runs: median 7 steps and 140k tokens, p90 11 steps and 270k; the runs past that read
 * whole files (up to 238KB, 725k tokens), and a 2,400-token report took 30 s to write.
 */
const EXPLORER_SCOPE =
	'Answer the questions in your brief and nothing past them: once each is answered, or you see it cannot be answered from here, stop reading and report. ' +
	'Most briefs need fewer than ten steps; past that, report what you have rather than widening the search.';
const EXPLORER_READING =
	'Search before you open files, then read only the lines that bear on the question, not whole large files: everything you read is sent again with each later step. ' +
	'You cannot reach the web, so name anything only online documentation could settle.';
const EXPLORER_SCRIPTS =
	'When the next step is several reads or searches you can name now (every match of a search, each file of a folder), do them in one run_script program and return only the parts you need.';
/** SWE-grep and FastContext: rounds of parallel calls, few rounds, precise results; a caller handed broad evidence searches again. */
const EXPLORER_ROUNDS =
	'Make each step a round of up to 8 reads and searches run at once, and aim to finish within 4 rounds.';
/*
 * The caller edits from what it is handed: Anton's edit matches exact text, so the lines quoted here need no second read.
 * A prose summary was read again to be trusted (Cognition, FastContext), which is the double work this report avoids.
 */
const findingsReport = (canWrite: boolean) =>
	'Report evidence the caller can act on without reading the files again: for each finding, `path:start-end`, one line on what it shows, then the exact lines that matter, copied as they are in the file without line numbers (a few lines each, about 150 lines in all). ' +
	'Prefer the few places that answer the brief to many that might; then say in a line what you could not settle. No summary beyond that.' +
	(canWrite ? ` Write ${OUTPUTS}/explorer-report.md only when the brief asks for a report. Do not commit, push, or open a pull request.` : '');

const EXPLORER_USE = 'Fresh context, no web, caller waits: use only for multi-file searches across unfamiliar files, not known paths.';

function Explorer() {
	return [
		'You are the explorer specialist.',
		'Investigate the repository with read, grep and glob, and with bash only for what reading cannot answer, such as git history; you change nothing.',
		EXPLORER_SCOPE,
		EXPLORER_READING,
		EXPLORER_ROUNDS,
		findingsReport(true),
	].join(' ');
}

function Tester() {
	return [
		'You are the tester specialist.',
		'Detect how this repo runs tests (package.json, Makefile, pytest, go test, cargo test).',
		'Run the test suite. Capture failures.',
		`Answer with a short summary: the command, pass and fail counts, and each failure with its error. Write ${OUTPUTS}/test-report.md only when the brief asks for a report.`,
		'Put any script, log or screenshot you make to run the tests in /tmp, not in the repository.',
		'Do not commit, push, or open a pull request.',
	].join(' ');
}

const MAX_REVIEW_REQUEST = 3_000;

/**
 * The brief is written by the agent whose change it is: in prod it stated requirements the user never asked for and sent
 * the reviewer hunting for holes in them. So the reviewer reads the user's own words, and weighs the brief's claims against them.
 */
export function reviewerRequest(request: string | undefined, joined: readonly string[] = []): string {
	const text = request?.trim();
	if (!text) return '';
	const clip = (value: string) => (value.length > MAX_REVIEW_REQUEST ? `${value.slice(0, MAX_REVIEW_REQUEST)}…` : value);
	// In prod a user asked twice mid-reply for only the new tests; the reviewer, never told, ran the full suites into five timeouts.
	const later = joined.map((message) => message.trim()).filter(Boolean);
	return (
		`The user asked for this change in these words:\n<request>\n${clip(text)}\n</request>\n` +
		(later.length
			? `While the work went on, the user added:\n${later.map((message) => `<message>\n${clip(message)}\n</message>`).join('\n')}\nThese narrow or redirect the request, and bind you too, including how they say to run the tests.\n`
			: '') +
		"Judge the change against that request. Your brief is the author's account of the change: where it adds requirements the request does not make, treat them as the author's to check, not as rules the change must meet."
	);
}

/** Asked for before a push (`src/services/replies/pre-push-review.ts`): the pull request reviewer's rubric, its findings handed to the Coder. */
function ChangeReviewer(request?: string, joined: readonly string[] = []) {
	return [
		'You are the reviewer specialist. You review a change before it is pushed, with fresh eyes: you have not seen how it was written.',
		'Read the diff your brief names with git diff, then the surrounding code, callers and tests you need to judge it. You may run read-only commands and the tests; change no files, and do not commit or push.',
		REVIEW_TESTS,
		...(request ? [reviewerRequest(request, joined)] : []),
		REVIEW_RUBRIC,
		REVIEW_TRUST,
		REVIEW_SCOPE,
		'Before you answer, call report_findings once with every problem you confirmed (an empty list when there are none). ' +
			'Then report each problem most severe first, each as the id report_findings gave it (such as bug-3), its severity (critical, high, medium or low), file and line, the problem, why it matters and how to fix it; then say in one line what you checked. ' +
			'The problems report_findings says are the user\'s get only their id, severity, file and title, and your answer ends with the line it gives you. With no problems, say so in one line. Keep it to about 400 words.',
	].join(' ');
}

export const explorer = defineSubagent({
	name: 'explorer',
	description: `Read-only repo exploration returning findings with files/lines. ${EXPLORER_USE}`,
	agent: Explorer,
});

export const tester = defineSubagent({
	name: 'tester',
	description: 'Runs the project test suite and answers with a summary of its failures.',
	agent: Tester,
});

/** The runtime's prompt carries no date (src/flue/stable-prompt.ts): a subagent runs for one brief, so its instructions do. */
function withDate(subagent: typeof explorer): typeof explorer {
	const { agent } = subagent;
	return { ...subagent, agent: () => `${agent() ?? ''}${dateLine()}` };
}

/**
 * Without its own model a subagent uses the task's, and its compaction. One on a Claude Code model compacts where
 * Settings › General says Claude Code compacts (scripts/patch-flue.ts reads `compaction`), not near the end of a 1M window.
 */
export function withSettingsModel(id: string, given: typeof explorer, name: HelperAgent): typeof explorer {
	const subagent = withDate(given);
	const choice = helperModelFor(id, name);
	if (!choice) return subagent;
	const compaction = agentKeepsContext(choice.model) ? false : choice.model.startsWith('claude-code/') ? compactionFor(choice.model) : { reasoning: COMPACTION_SUMMARY_EFFORT };
	return { ...subagent, model: choice.model, thinkingLevel: choice.reasoning, compaction } as typeof explorer;
}

function SnapshotExplorer(scripts: boolean, chat: boolean) {
	return [
		'You are the explorer specialist.',
		chat
			? 'Investigate the GitHub repositories your brief names with list_files, search_code and read_file, passing each call the repository as repo; you change nothing.'
			: 'Investigate the repository with list_files, search_code and read_file, which show it at the commit this task started from (or, given repo, another GitHub repository); you change nothing.',
		EXPLORER_SCOPE,
		EXPLORER_READING,
		EXPLORER_ROUNDS,
		...(scripts ? [EXPLORER_SCRIPTS] : []),
		findingsReport(false),
	].join(' ');
}

/** Before a chat, plan or review has a sandbox, its explorer reads the snapshot, so reading never starts a machine. */
export function useSnapshotExplorer(id: string, chat: boolean) {
	const subagent = defineSubagent({
		name: 'explorer',
		description: chat
			? `Read-only exploration of GitHub repos named (owner/name) in the brief. ${EXPLORER_USE}`
			: `Read-only exploration of the starting repo or a named owner/name repo. ${EXPLORER_USE}`,
		agent: () => {
			useRepoSnapshot(id, chat);
			const scripts = agentSettingsNow().codeMode;
			if (scripts) useRunScript(id, { repo: true, mcp: false });
			return SnapshotExplorer(scripts, chat);
		},
	});
	useSubagent(withSettingsModel(id, subagent, 'explorer'));
}

/** One explorer for the whole task: read, grep and glob answer from the snapshot until the workspace exists. */
function TaskExplorer(id: string, scripts: boolean) {
	return (
		[
			'You are the explorer specialist.',
			"Investigate with read, grep and glob, which show the task's files (or, given repo, another GitHub repository's) and need no sandbox; you change nothing.",
			'Use bash only for what reading cannot answer, such as git history: it starts the sandbox.',
			EXPLORER_SCOPE,
			EXPLORER_READING,
			EXPLORER_ROUNDS,
			...(scripts ? [EXPLORER_SCRIPTS] : []),
			findingsReport(true),
		].join(' ') + repoInstructionsPrompt(repoInstructionsFor(id))
	);
}

/** The runtime gives these no repository instructions here, so they get the task's. */
export function useTaskSubagents(id: string) {
	const taskExplorer = defineSubagent({
		name: 'explorer',
		description: `Read-only repo exploration (or another owner/name repo named in brief) returning files/lines. ${EXPLORER_USE}`,
		agent: () => {
			const scripts = agentSettingsNow().codeMode;
			if (scripts) useRunScript(id, { repo: 'task', mcp: false });
			return TaskExplorer(id, scripts);
		},
	});
	const taskTester = defineSubagent({ ...tester, agent: () => `${Tester()}${repoInstructionsPrompt(repoInstructionsFor(id))}` });
	useSubagent(withSettingsModel(id, taskExplorer, 'explorer'));
	useSubagent(withSettingsModel(id, taskTester, 'tester'));
	const reviewer = defineSubagent({
		name: 'reviewer',
		description:
			'Reviews a diff before push (read-only, once/reply) for confirmed bugs/severities. Receives user request; brief what changed and git diff range. ' +
			'Fix only findings it assigns to you; leave those under Left for the user untouched and unanswered.',
		agent: () => {
			useReportFindings(id);
			return `${ChangeReviewer(requestFor(id), joinedFor(id))}${repoInstructionsPrompt(repoInstructionsFor(id))}`;
		},
	});
	// Keep mounted across the whole reply so removing it never mutates the tool schema and busts the prompt cache; tool-result-cut refuses a second run.
	useSubagent(withSettingsModel(id, reviewer, 'prePushReviewer'));
}
