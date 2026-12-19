import { existsSync } from 'node:fs';
import path from 'node:path';
import { createClient } from '@libsql/client';
import { config } from '../../config.ts';
import { splitAttachments } from '../../core/attachments.ts';
import { appDb } from '../../db/client.ts';
import { updateSession } from '../../db/sessions.ts';
import { logProblem } from '../../core/log.ts';

const MAX_LENGTH = 2000;

export async function recordLatestInput(id: string, text: string, at = new Date(), delivered = true): Promise<void> {
	// Attached files show by name, not by the text they carry.
	const message = splitAttachments(text);
	const input = [message.text.trim(), ...message.files.map((file) => `[${file.name}]`)].filter(Boolean).join(' ');
	if (!input) return;
	// A message answers whatever the agent was waiting on, and one given now reopens a thread that was done.
	await updateSession(id, { lastInput: input.slice(0, MAX_LENGTH), lastInputAt: at.toISOString(), asking: null, ...(delivered ? { resolvedAt: null } : {}) }).catch((error: unknown) =>
		logProblem('warn', 'Could not keep the latest input', error, id),
	);
}

export function bodyOf(payload: string): string | null {
	const message = (JSON.parse(payload) as { message?: unknown }).message;
	if (typeof message === 'string') return message;
	const user = message as { kind?: string; body?: unknown } | undefined;
	return user?.kind === 'user' && typeof user.body === 'string' ? user.body : null;
}

/** Best effort, once at start: if the runtime's table shape changes, older tasks keep showing their first message. */
export async function backfillLatestInputs(file = path.join(config.dataDir, 'flue.db')): Promise<number> {
	if (!existsSync(file)) return 0;
	const db = await appDb();
	const missing = new Set((await db.execute('SELECT id FROM sessions WHERE last_input IS NULL')).rows.map((row) => String(row.id)));
	if (!missing.size) return 0;
	const flue = createClient({ url: `file:${file}` });
	try {
		const keys = [...missing].map((id) => `agent-session:${JSON.stringify(['Coder', id, 'default', 'default'])}`);
		const latest = new Map<string, { text: string; at: Date }>();
		for (let at = 0; at < keys.length; at += 400) {
			const slice = keys.slice(at, at + 400);
			const marks = slice.map(() => '?').join(', ');
			const rows = (await flue.execute({ sql: `SELECT session_key, payload, accepted_at FROM flue_agent_submissions WHERE session_key IN (${marks}) ORDER BY sequence`, args: slice })).rows;
			for (const row of rows) {
				const [, id] = JSON.parse(String(row.session_key).replace(/^agent-session:/, '')) as string[];
				const text = bodyOf(String(row.payload));
				if (text?.trim()) latest.set(id, { text, at: new Date(Number(row.accepted_at)) });
			}
		}
		for (const [id, entry] of latest) await recordLatestInput(id, entry.text, entry.at, false);
		return latest.size;
	} catch (error) {
		logProblem('warn', 'Could not fill in older tasks’ latest inputs', error);
		return 0;
	} finally {
		flue.close();
	}
}

/** The first message a task was given, from the runtime's own record of what it accepted; null when it holds none. */
export async function firstInput(id: string, file = path.join(config.dataDir, 'flue.db')): Promise<string | null> {
	if (!existsSync(file)) return null;
	const flue = createClient({ url: `file:${file}` });
	try {
		const key = `agent-session:${JSON.stringify(['Coder', id, 'default', 'default'])}`;
		const rows = (await flue.execute({ sql: 'SELECT payload FROM flue_agent_submissions WHERE session_key = ? ORDER BY sequence LIMIT 5', args: [key] })).rows;
		for (const row of rows) {
			const text = bodyOf(String(row.payload));
			if (text?.trim()) return splitAttachments(text).text.trim() || null;
		}
		return null;
	} catch (error) {
		logProblem('warn', 'Could not read the first message', error, id);
		return null;
	} finally {
		flue.close();
	}
}
