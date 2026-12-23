import type { Project } from '../../core/types.ts';
import { getProject, listProjects } from '../../db/projects.ts';
import { getSessionRecord } from '../../db/sessions.ts';
import { getSetting, setSetting } from '../../db/settings.ts';
import { chatEnv } from './chat-secrets.ts';
import { sealedValues } from './sealed-secrets.ts';

const SHARED = 'shared-env';
const GUARDRAILS = 'guardrails';

/** One set to null keeps its stored value, one left out is removed. */
export function mergeEnv(stored: Record<string, string>, change: Record<string, string | null>): Record<string, string> {
	return Object.fromEntries(
		Object.entries(change)
			.map(([key, value]) => [key, value ?? stored[key]] as const)
			.filter((entry): entry is readonly [string, string] => entry[1] !== undefined),
	);
}

export function sharedEnv(): Promise<Record<string, string>> {
	return getSetting<Record<string, string>>(SHARED, {});
}

/** The repo's own over the shared ones; a chat's get the shared ones. */
export async function envFor(project: Project | null): Promise<Record<string, string>> {
	return { ...(await sharedEnv()), ...project?.env };
}

export type Guardrails = { hideSecrets: boolean };

export async function guardrails(): Promise<Guardrails> {
	return { hideSecrets: true, ...(await getSetting<Partial<Guardrails>>(GUARDRAILS, {})) };
}

export async function setGuardrails(next: Guardrails): Promise<Guardrails> {
	await setSetting(GUARDRAILS, next);
	return next;
}

export async function secretsToHide(sessionId: string): Promise<Record<string, string>> {
	const session = await getSessionRecord(sessionId);
	const project = session && (await getProject(session.projectId));
	// Sealed secrets never reach the agent, so one showing up anyway is hidden whatever the guardrail says.
	const sealed = await sealedValues().catch(() => ({}));
	return { ...(session && (await guardrails()).hideSecrets ? { ...(await envFor(project)), ...(await chatEnv(sessionId)) } : {}), ...sealed };
}

/** The task's own, asked as each command ends: one added since the reply started is hidden too. */
export async function chatSecretsToHide(sessionId: string): Promise<Record<string, string>> {
	const env = await chatEnv(sessionId);
	return Object.keys(env).length > 0 && (await guardrails()).hideSecrets ? env : {};
}

/** Names only, never values. */
export type SecretsView = { shared: string[]; repos: Array<{ projectId: string; repo: string; names: string[] }> };

export async function secretsView(): Promise<SecretsView> {
	const [shared, projects] = await Promise.all([sharedEnv(), listProjects()]);
	return {
		shared: Object.keys(shared).sort(),
		repos: projects
			.map((project) => ({ projectId: project.id, repo: project.repoFullName, names: Object.keys(project.env).sort() }))
			.filter((repo) => repo.names.length > 0),
	};
}

export async function setSharedEnv(change: Record<string, string | null>): Promise<SecretsView> {
	await setSetting(SHARED, mergeEnv(await sharedEnv(), change));
	return secretsView();
}
