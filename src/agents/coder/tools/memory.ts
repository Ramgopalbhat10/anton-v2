import { defineTool, useTool } from '@flue/runtime';
import * as v from 'valibot';
import type { ThreadProject } from '../../../services/tasks/agent-runner.ts';
import { remember } from '../../../services/projects/memory.ts';
import { TODOS_INPUT, updateTodos } from '../../../services/replies/todos.ts';
import { runReport, subagentRuns } from '../../../services/tasks/subagent-runs.ts';
import { mountTool } from './deferred.ts';

export function useRemember(id: string, project: ThreadProject | null, chat: boolean) {
	const note = v.pipe(v.string(), v.minLength(1), v.description('One line'));
	if (chat) {
		if (!project) return;
		mountTool(
			defineTool({
				name: 'remember',
				description: 'Save a short lasting project-memory note (decision, preference, pitfall) for the coordinator and threads; nothing secret.',
				input: v.object({ note }),
				run: async ({ data }) => ({ output: await remember(id, data.note, 'project') }),
			}),
		);
		return;
	}
	if (!project) {
		mountTool(
			defineTool({
				name: 'remember',
				description: 'Save a short lasting repo fact for future tasks (run/test commands, convention, gotcha; not task-specific and nothing secret).',
				input: v.object({ note }),
				run: async ({ data }) => ({ output: await remember(id, data.note) }),
			}),
		);
		return;
	}
	mountTool(
		defineTool({
			name: 'remember',
			description: 'Save a short lasting note for later work: scope "repo" for repo facts/commands/gotchas, or "project" for decisions/preferences/pitfalls; nothing secret.',
			input: v.object({ note, scope: v.optional(v.picklist(['repo', 'project']), 'repo') }),
			run: async ({ data }) => ({ output: await remember(id, data.note, data.scope) }),
		}),
	);
}

export function useAgentRuns(id: string) {
	mountTool(
		defineTool({
			name: 'agent_runs',
			description: 'Inspect recent subagent runs in this task (brief, state, duration, recent steps, result/ending); use when asked or when one failed/stopped instead of guessing.',
			input: v.object({ count: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(10)), 3) }),
			run: async ({ data }) => {
				const runs = (await subagentRuns(id)).slice(0, data.count);
				return { output: runs.length ? runs.map((run) => runReport(run)).join('\n\n') : 'No subagent has run in this task.' };
			},
		}),
	);
}

/** Written whole once, then updated by item number: resending every item to tick one off cost output tokens that stayed in the conversation. */
export function useTodos(id: string) {
	useTool(
		defineTool({
			name: 'update_todos',
			description:
				'Track progress for 3+ step tasks (skip quick answers/1-step fixes). Write `todos` whole once when starting (or to edit/reorder/replace); ' +
				'For status updates send only changes, the items that changed by number. Keep one item in_progress.',
			input: TODOS_INPUT,
			run: async ({ data, toolCallId }) => ({ output: await updateTodos(id, data, toolCallId) }),
		}),
	);
}
