import { defineTool, useSkill, useTool } from '@flue/runtime';
import * as v from 'valibot';
import { onDemandSkillsFor } from '../../../services/settings/plugins.ts';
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

const LISTED_CHARS = 160;

/** A skill's description as the lean harness lists it: its first sentence, within about 160 characters. */
export function listedDescription(description: string): string {
	const text = description.replace(/\s+/g, ' ').trim();
	const first = text.match(/^.*?[.!?](?=\s|$)/)?.[0] ?? text;
	if (first.length <= LISTED_CHARS) return first;
	const cut = first.slice(0, LISTED_CHARS);
	const space = cut.lastIndexOf(' ');
	return `${space > LISTED_CHARS / 2 ? cut.slice(0, space) : cut}…`;
}

/**
 * Every call lists each skill's description, and installed skills run to dozens. The lean harness lists a line each; the
 * whole description comes with the skill's instructions once it is activated.
 */
export function useSkills(id: string, workspace: boolean, lean = false) {
	for (const skill of onDemandSkillsFor(id, workspace)) {
		const listed = lean ? listedDescription(skill.description) : skill.description;
		useSkill(listed === skill.description ? skill : { ...skill, description: listed, instructions: `${skill.description}\n\n${skill.instructions}` });
	}
}
