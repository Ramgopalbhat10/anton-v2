import { json } from './http';

export type ProjectSkill = { name: string; description: string; from: string; tokens: number };

/** Imported by the lazy project settings card itself, not through `lib/api.ts`, to keep Home within its bundle budget. */
export const projectSkillsApi = {
	skills: (spaceId: string) => json<{ skills: ProjectSkill[] }>(`/api/spaces/${spaceId}/skills`),
};
