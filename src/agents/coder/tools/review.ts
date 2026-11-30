import { defineTool, useTool } from '@flue/runtime';
import * as v from 'valibot';
import { findingInput } from '../../review-tool.ts';
import { recordFindings } from '../../../services/git/findings.ts';
import { getSessionRecord } from '../../../db/sessions.ts';
import { currentRunId } from '../../../services/tasks/subagent-runs.ts';
import { generalSettings } from '../../../services/models/general.ts';

/** The reviewer subagent's findings, kept for the Bugs list as well as told to the agent in its answer. */
export function useReportFindings(id: string) {
	useTool(
		defineTool({
			name: 'report_findings',
			description:
				'Record the problems you confirmed, most severe first, so the user sees them as a list they can act on. Call it once, before your answer, with an empty list when you found none. ' +
				'It gives each an id such as bug-3: name each problem by its id in your answer.',
			input: v.object({ findings: v.pipe(v.array(findingInput('Line in the new version of the file')), v.maxLength(20)) }),
			async run({ data }) {
				if (data.findings.length === 0) return { output: 'Recorded: no problems. Say so in your answer in one line.' };
				const [runId, session, settings] = await Promise.all([currentRunId(id, 'reviewer'), getSessionRecord(id), generalSettings()]);
				const recorded = await recordFindings(id, 'pre-push', data.findings, { runId, prUrl: session?.prUrl ?? null, claim: settings.fixSeverities });
				return { output: `Recorded ${recorded.map((finding) => `${finding.title} as bug-${finding.number}`).join('; ')}. Name each by its id in your answer.` };
			},
		}),
	);
}
