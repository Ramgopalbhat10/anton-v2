import { json } from './http';
import type { ImageModelInfo } from './plans';
import type { BackgroundTask, GeneralSettings } from './settings';

export type GeneralProfile = { id: string; name: string; settings: GeneralSettings };
export type GeneralProfiles = { revision: number; activeId: string; profiles: GeneralProfile[]; modelDefault: string; titleModelDefault: string };
export type GeneralProfileChange =
	| { action: 'create'; name: string; settings: GeneralSettings }
	| { action: 'save'; id: string; settings: GeneralSettings }
	| { action: 'rename'; id: string; name: string }
	| { action: 'activate' | 'delete'; id: string };

// Only the lazy General editor needs these calls. Home reads the active settings through settingsApi.
export const api = {
	generalProfiles: () => json<GeneralProfiles>('/api/settings/general/profiles'),
	changeGeneralProfile: (revision: number, change: GeneralProfileChange) =>
		json<GeneralProfiles>('/api/settings/general/profiles', { method: 'PUT', body: JSON.stringify({ revision, change }) }),
	backgroundModelDefaults: () => json<{ defaults: Record<BackgroundTask, string | null> }>('/api/settings/background-models'),
	imageModels: () => json<{ models: ImageModelInfo[]; default: string; available: boolean }>('/api/image-models'),
};
