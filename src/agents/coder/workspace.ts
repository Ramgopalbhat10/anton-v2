import { defineTool, useSandbox, useSubagent, useTool, type Sandbox, type SandboxToolFactory } from '@flue/runtime';
import * as v from 'valibot';
import type { Machine } from '../../core/ports.ts';
import type { ToolProfile } from '../../core/tool-profile.ts';
import { machineSandbox } from '../../flue/machine-sandbox.ts';
import { useListingPin } from '../../flue/stable-prompt.ts';
import type { ListingPin } from '../../flue/workspace-discovery.ts';
import { type ImageSight, sandboxTools } from '../../flue/sandbox-tools.ts';
import { PLAN_SANDBOX_REFUSAL, PLAN_WRITE_REFUSAL, taskSandbox, taskTools } from '../../flue/task-sandbox.ts';
import { repoDir } from '../../services/git/git.ts';
import { takeScreenshot } from '../../services/browser/browser.ts';
import { modelFor } from '../../services/tasks/sessions.ts';
import { hasWorkspace, isPlanning, noteWorkspace, type ReviewTask } from '../../services/tasks/agent-runner.ts';
import { postReviewTool } from '../review-tool.ts';
import { pluginSkillsFor } from '../../services/settings/plugins.ts';
import { copySkillFilesSoon } from '../../services/sandbox/skill-files.ts';
import { chatSecretsToHide, secretsToHide } from '../../services/secrets/secrets.ts';
import { globTask, grepTask, readTaskFile, taskFileBytes, taskRoot, workMachine } from '../../services/sandbox/task-files.ts';
import { getSessionRecord } from '../../db/sessions.ts';
import { findModel } from '../../services/models/models.ts';
import { machineFor } from '../../services/sandbox/workspace.ts';
import { checkPreview } from '../../services/browser/preview-check.ts';
import { describeImage } from '../../services/models/vision.ts';
import { logProblem } from '../../core/log.ts';
import { elapsedNote } from '../../services/replies/reply-clock.ts';
import { noteToolResult } from '../../services/replies/passed-checks.ts';
import { checkJob, jobNotice, MAX_WAIT_S, startJob } from '../../services/sandbox/background-jobs.ts';
import { checkNotice } from '../../services/sandbox/repo-check.ts';
import { explorer, tester, withSettingsModel, useTaskSubagents } from './subagents.ts';
import { useAnswerReviewComment, useOpenPullRequest, useMergeBaseBranch, useReadCiLog, useReadReviewComments } from './tools/git.ts';
import { mountTool } from './tools/deferred.ts';

export function useStartWorkspace(id: string, chat: boolean, startWorkspace: () => void) {
	useTool(
		defineTool({
			name: 'start_workspace',
			description: chat
				? 'Start a scratch sandbox (empty folder with shell, no repo) before running code/commands, making files, or installing packages (~1m).'
				: 'Start this task\'s sandbox (cloned repo branch with shell) before editing files, running commands/tests, or opening a PR (~1–2m).',
			input: v.object({ reason: v.pipe(v.string(), v.description('Brief reason for starting the workspace')) }),
			async run() {
				await machineFor(id);
				startWorkspace();
				if (chat) return { output: 'Scratch sandbox ready, with an empty folder as your working directory. Your shell and file editing tools are available from your next step.' };
				const session = await getSessionRecord(id);
				return { output: `Workspace ready on branch ${session?.branch}. Your shell and file editing tools are available from your next step.` };
			},
		}),
	);
}

function sightOf(id: string): ImageSight {
	return {
		sees: async () => (await findModel(modelFor(id).model).catch(() => undefined))?.vision === true,
		describe: (bytes, mimeType) => describeImage(id, bytes, mimeType),
	};
}

/** Each result of the agent's file and shell tools, noted for the checks at the reply's end (`passed-checks.ts`). */
function noting(id: string, factory: SandboxToolFactory): SandboxToolFactory {
	return (...args) =>
		factory(...args).map((tool) => ({
			...tool,
			async execute(...call: Parameters<typeof tool.execute>) {
				const result = await tool.execute(...call);
				noteToolResult(id, tool.name, call[1], result);
				return result;
			},
		}));
}

async function sandboxOf(id: string, machine: Machine, hidden?: Promise<Record<string, string>>, listing?: ListingPin): Promise<Sandbox> {
	const secrets = await (hidden ?? secretsToHide(id));
	copySkillFilesSoon(id, machine, pluginSkillsFor(id), (error) => logProblem('warn', "Could not copy the skills' files into the sandbox", error, id));
	return machineSandbox(machine, repoDir(machine), () => !isPlanning(id), secrets, undefined, () => elapsedNote(id) + jobNotice(id) + checkNotice(id), {
		discovery: true,
		...(listing ? { listing } : {}),
		lateSecrets: () => chatSecretsToHide(id),
	});
}

/** A chat's, plan's or review's sandbox, once it has one. A repository task outside plan mode and review uses `useTaskWorkspace`. */
export function useWorkspace(id: string, chat: boolean, review: ReviewTask | null, profile: ToolProfile) {
	const listing = useListingPin();
	useSandbox({
		async createSandbox() {
			const hidden = secretsToHide(id);
			hidden.catch(() => undefined);
			return sandboxOf(id, await machineFor(id), hidden, listing);
		},
		tools: noting(id, sandboxTools(sightOf(id), profile)),
	});
	useBackgroundJobs(id);
	if (!chat) {
		useSubagent(withSettingsModel(id, explorer, 'explorer'));
		useSubagent(withSettingsModel(id, tester, 'tester'));
		if (review) useTool(postReviewTool(id));
	}
	useSandboxChecks(id);
}

/** From the first model call, so tools and prompt never change; nothing here starts a machine before a tool needs one. */
export function useTaskWorkspace(id: string, profile: ToolProfile) {
	useSandbox({
		async createSandbox() {
			let started: Promise<Sandbox> | undefined;
			const machine = async (work: boolean): Promise<Sandbox> => {
				started ??= machineFor(id)
					.then((found) => sandboxOf(id, found))
					.catch((error: unknown) => {
						started = undefined;
						throw error;
					});
				const sandbox = await started;
				if (work) noteWorkspace(id);
				return sandbox;
			};
			return taskSandbox(await taskRoot(id), machine, { canWrite: () => !isPlanning(id), canExec: () => !isPlanning(id) || hasWorkspace(id) });
		},
		tools: noting(
			id,
			taskTools(
				{
					read: (input) => readTaskFile(id, input),
					bytes: (path, repo) => taskFileBytes(id, path, repo),
					grep: (input) => grepTask(id, input),
					glob: (input) => globTask(id, input),
				},
				sightOf(id),
				profile,
			),
		),
	});
	useBackgroundJobs(id, (task) => workMachine(task));
	useTaskSubagents(id);
	useOpenPullRequest(id);
	useAnswerReviewComment(id);
	useReadReviewComments(id);
	useReadCiLog(id);
	useMergeBaseBranch(id);
	useSandboxChecks(id);
}

function useSandboxChecks(id: string) {
	mountTool(
		defineTool({
			name: 'check_preview',
			description: 'Get the Preview panel URL and check a Preview port (for public URLs returns HTTP status/final URL/framing headers from Anton’s server, not browser rendering; local is TCP only). Does not start a sandbox.',
			input: v.object({ port: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(65535), v.description('Configured Preview port')) }),
			async run({ data }) {
				return { output: await checkPreview(id, data.port) };
			},
		}),
	);
	mountTool(
		defineTool({
			name: 'screenshot',
			description: 'Capture a headless-browser PNG of a sandbox URL into outputs (Library), returning path, title, status, and console errors; read the PNG to inspect it.',
			input: v.object({
				url: v.pipe(v.string(), v.description('Target URL (e.g. http://localhost:3000)')),
				name: v.optional(v.pipe(v.string(), v.description('Short filename without extension'))),
				fullPage: v.optional(v.pipe(v.boolean(), v.description('Capture full scrollable page'))),
				width: v.optional(v.pipe(v.number(), v.integer(), v.minValue(320), v.maxValue(2560))),
				height: v.optional(v.pipe(v.number(), v.integer(), v.minValue(320), v.maxValue(2560))),
			}),
			async run({ data }) {
				if (isPlanning(id) && !hasWorkspace(id)) return { output: PLAN_SANDBOX_REFUSAL };
				return { output: await takeScreenshot(await machineFor(id), data) };
			},
		}),
	);
}

function useBackgroundJobs(id: string, machine?: (id: string) => Promise<Machine>) {
	useTool(
		defineTool({
			name: 'run_in_background',
			description:
				'Run a finite command (tests, build, typecheck, script) in the background; returns job number and log immediately and notifies on completion. A server that should keep running is started with nohup instead.',
			input: v.object({
				command: v.pipe(v.string(), v.minLength(1)),
				timeout: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.description('Timeout in seconds (default 1800)'))),
			}),
			async run({ data }) {
				if (isPlanning(id)) return { output: PLAN_WRITE_REFUSAL };
				try {
					return { output: (await startJob(id, data.command, data.timeout, machine ? { machine } : {})).output };
				} catch (error) {
					return { output: `The job did not start. ${error instanceof Error ? error.message : String(error)}` };
				}
			},
		}),
	);
	useTool(
		defineTool({
			name: 'check_job',
			description: 'Get a background job’s status, exit code, duration, failures, and tail lines (`wait` blocks in seconds; `stop` kills it).',
			input: v.object({
				job: v.pipe(v.number(), v.integer(), v.minValue(1)),
				wait: v.optional(v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(MAX_WAIT_S))),
				stop: v.optional(v.boolean()),
			}),
			run: async ({ data, signal }) => ({ output: await checkJob(id, data.job, { wait: data.wait, stop: data.stop, signal }) }),
		}),
	);
}
