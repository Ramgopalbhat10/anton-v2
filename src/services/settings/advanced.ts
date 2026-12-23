import { announce } from '../../core/changes.ts';
import { getSetting, setSetting } from '../../db/settings.ts';

export type AdvancedSettings = { bgrep: boolean };

// Workspace searches must not pay a database round trip for each tool call.
let current: AdvancedSettings | undefined;

export async function advancedSettings(): Promise<AdvancedSettings> {
	if (!current) {
		const saved = await getSetting<Partial<AdvancedSettings>>('advanced', {});
		current ??= { bgrep: saved.bgrep === true };
	}
	return current;
}

export async function setAdvancedSettings(next: AdvancedSettings) {
	await setSetting('advanced', next);
	current = next;
	announce({ kind: 'advanced' });
	return next;
}
