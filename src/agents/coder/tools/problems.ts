import { defineTool, useTool } from '@flue/runtime';
import * as v from 'valibot';
import { logProblem } from '../../../core/log.ts';

/** Unattended runs (routines, labeled issues, follow-ups) have no one watching: what blocks the agent goes to Settings › Problems. */
export function useReportProblem(id: string) {
	useTool(
		defineTool({
			name: 'report_problem',
			description:
				"Tell the user's Problems page about something in Anton's setup that blocks or degrades your work and that you cannot fix: a missing credential or file, a tool that fails or returns nothing, a sandbox that will not start. Not for bugs in the code you are working on.",
			input: v.object({ problem: v.pipe(v.string(), v.minLength(1), v.maxLength(1_000), v.description('What is wrong and what you saw, in a sentence or two')) }),
			run: ({ data }) => {
				logProblem('warn', `The agent reported: ${data.problem}`, undefined, id);
				return { output: 'Reported. Carry on with what you can still do.' };
			},
		}),
	);
}
