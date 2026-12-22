import { config } from '../../config.ts';
import { listSessionRecords } from '../../db/sessions.ts';
import { getProviders } from '../../providers/index.ts';
import { runningKeys, runningNow } from './running.ts';
import { stopSession } from './sessions.ts';
import { sparesWaiting } from '../sandbox/spares.ts';

export type RunningTask = { id: string; title: string; repo: string; createdAt: string };

/** `others` counts sandboxes in the provider that are no task of this Anton, such as another install's sharing the app. */
export type ComputeView = { provider: string; app: string | null; running: RunningTask[]; others: number };

export async function computeView(): Promise<ComputeView> {
	const [keys, records] = await Promise.all([runningKeys(), listSessionRecords()]);
	const running = records.filter((record) => keys.has(record.id));
	const ours = new Set([...records.map((record) => record.id), ...sparesWaiting()]);
	return {
		provider: getProviders().sandbox.name,
		app: config.sandbox === 'modal' ? config.modal.app : null,
		running: running.map(({ id, title, repo, createdAt }) => ({ id, title, repo, createdAt })),
		// Sandboxes started for drafts not yet sent have no task yet, but are this Anton's.
		others: [...keys].filter((key) => !ours.has(key)).length,
	};
}

export async function stopAllSandboxes(): Promise<{ stopped: number }> {
	const [keys, records] = await Promise.all([runningNow(), listSessionRecords()]);
	const running = records.filter((record) => keys.has(record.id));
	await Promise.all(running.map((task) => stopSession(task.id)));
	return { stopped: running.length };
}
