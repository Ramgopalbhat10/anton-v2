import { chatSecretsProblem, MAX_CHAT_SECRETS } from '../../core/chat-secrets.ts';
import { announce } from '../../core/changes.ts';
import { ConflictError, InvalidInputError, NotFoundError } from '../../core/errors.ts';
import { logProblem } from '../../core/log.ts';
import { chatSecretRows, putChatSecrets, removeChatSecret } from '../../db/chat-secrets.ts';
import { getSessionRecord } from '../../db/sessions.ts';
import { seal, unseal } from './sealed-secrets.ts';

/*
 * Secrets added in a task's composer, for that task alone: environment variables of its commands, read as each one
 * starts so one added mid-task works at once. Never copied to a fork, and deleted with the task.
 */

/** Every command asks, so each task's are opened once and kept until they change. */
const opened = new Map<string, Promise<Record<string, string>>>();

async function open(id: string): Promise<Record<string, string>> {
	const env: Record<string, string> = {};
	for (const { name, value } of await chatSecretRows(id)) {
		try {
			env[name] = unseal(value);
		} catch (error) {
			// Sealed with a key this server no longer has: the task's commands still run, without it.
			logProblem('warn', `The chat's secret ${name} could not be opened; add it again`, error, id);
		}
	}
	return env;
}

export function chatEnv(id: string): Promise<Record<string, string>> {
	let env = opened.get(id);
	if (!env) {
		env = open(id);
		opened.set(id, env);
		env.catch(() => opened.get(id) === env && opened.delete(id));
	}
	return env;
}

export const forgetChatSecrets = (id: string): void => void opened.delete(id);

/** Names only, never values. */
export async function chatSecretNames(id: string): Promise<string[]> {
	return (await chatSecretRows(id)).map((row) => row.name);
}

/** Adds these to the task's, replacing any of the same name. */
export async function saveChatSecrets(id: string, secrets: Record<string, string>): Promise<string[]> {
	const session = await getSessionRecord(id);
	if (!session) throw new NotFoundError('Session not found');
	if (session.review && !session.review.trusted) throw new ConflictError("This task runs an outside contributor's code, so it cannot be given secrets");
	const problem = chatSecretsProblem(secrets);
	if (problem) throw new InvalidInputError(problem);
	if (!Object.keys(secrets).length) return chatSecretNames(id);
	const names = new Set([...(await chatSecretNames(id)), ...Object.keys(secrets)]);
	if (names.size > MAX_CHAT_SECRETS) throw new InvalidInputError(`A chat can have up to ${MAX_CHAT_SECRETS} secrets`);
	const kept = await putChatSecrets(id, Object.fromEntries(Object.entries(secrets).map(([name, value]) => [name, seal(value)])));
	if (!kept) throw new NotFoundError('Session not found');
	return changed(id);
}

export async function deleteChatSecret(id: string, name: string): Promise<string[]> {
	await removeChatSecret(id, name);
	return changed(id);
}

function changed(id: string): Promise<string[]> {
	forgetChatSecrets(id);
	announce({ kind: 'task', id, what: 'secrets' });
	return chatSecretNames(id);
}
