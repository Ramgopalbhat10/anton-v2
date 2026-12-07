import { defineTool, useSkill, useTool } from '@flue/runtime';
import * as v from 'valibot';
import { skillsFor } from '../../../services/settings/plugins.ts';
import { readProjectFileForAgent } from '../../../services/projects/space-files.ts';
import { readAttachment } from '../../../services/artifacts/attachments.ts';

export function useProjectFiles(id: string) {
	useTool(
		defineTool({
			name: 'read_project_file',
			description: 'Read a project Library file as text (converts PDF/Word/PowerPoint/Excel/ODF); omit path to list files.',
			input: v.object({
				path: v.optional(v.pipe(v.string(), v.description('Listed file name'))),
				offset: v.optional(v.pipe(v.number(), v.description('Start character offset for continuation'))),
			}),
			run: async ({ data }) => ({ output: await readProjectFileForAgent(id, data.path, data.offset) }),
		}),
	);
}

export function useReadAttachment(id: string) {
	useTool(
		defineTool({
			name: 'read_attachment',
			description: 'Read a user-attached file under uploads/ as text from an offset (converts PDF/Word/PowerPoint/Excel/ODF).',
			input: v.object({
				path: v.pipe(v.string(), v.minLength(1), v.description('Path from <attachment>, e.g. uploads/report.pdf')),
				offset: v.optional(v.pipe(v.number(), v.description('Start character offset'))),
			}),
			run: async ({ data }) => ({ output: await readAttachment(id, data.path, data.offset) }),
		}),
	);
}

export function useSkills(id: string, workspace: boolean) {
	for (const skill of skillsFor(id, workspace)) useSkill(skill);
}
