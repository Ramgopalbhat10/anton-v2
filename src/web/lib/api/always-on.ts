import { json } from './http';

/** Imported by the lazy Skills page itself, not through `lib/api.ts`, to keep Home within its bundle budget. */
export const alwaysOnApi = {
	setAlwaysOnSkills: (skills: string[]) => json<{ alwaysOn: string[] }>('/api/settings/always-on-skills', { method: 'PUT', body: JSON.stringify({ skills }) }),
};
