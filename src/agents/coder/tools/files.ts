import { defineTool, type PackagedSkillDirectory, type SkillReference, useSkill, useTool } from '@flue/runtime';
import { buildPackagedSkill, createSkillReference } from '@flue/runtime/internal';
import * as v from 'valibot';
import { alwaysOnSkillsFor, type MountedSkill, onDemandSkillsFor, skillFolder } from '../../../services/settings/plugins.ts';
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

const ALWAYS_ON_CATALOG_DESC = 'Already active in <always_on_skills> above; supporting files are readable via read_skill_resource.';
const packagedAlwaysOn = new WeakMap<MountedSkill, { directory: PackagedSkillDirectory; ref: SkillReference; basePath: string }>();
const utf8 = new TextEncoder();

/** Packages a pinned installed skill once so Flue registers read_skill_resource for its supporting files before a sandbox starts. */
export function packagedAlwaysOnSkill(skill: MountedSkill): { ref: SkillReference; basePath: string } {
	const cached = packagedAlwaysOn.get(skill);
	if (cached) return { ref: cached.ref, basePath: cached.basePath };
	const front = [`name: ${JSON.stringify(skill.name)}`, `description: ${JSON.stringify(ALWAYS_ON_CATALOG_DESC)}`, ...(skill.license ? [`license: ${JSON.stringify(skill.license)}`] : [])];
	const files = [
		{ path: 'SKILL.md', content: utf8.encode(`---\n${front.join('\n')}\n---\n\n${skill.instructions}\n`) },
		...Object.entries(skill.files).map(([path, value]) => ({ path, content: typeof value === 'string' ? utf8.encode(value) : value })),
	];
	const directory = buildPackagedSkill({ name: skill.name, description: ALWAYS_ON_CATALOG_DESC, files });
	const ref = createSkillReference(directory);
	const basePath = `/.flue/packaged-skills/${encodeURIComponent(directory.id)}`;
	packagedAlwaysOn.set(skill, { directory, ref, basePath });
	return { ref, basePath };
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
	for (const skill of alwaysOnSkillsFor(id)) {
		if (Object.keys(skill.files).length > 0 && skillFolder(id, skill.name)?.startsWith('../skills/')) {
			useSkill(packagedAlwaysOnSkill(skill).ref);
		}
	}
}
