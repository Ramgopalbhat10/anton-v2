import { existsSync } from 'node:fs';
import path from 'node:path';
import { type Client, createClient } from '@libsql/client';
import { config } from '../../config.ts';
import { whenFree } from '../../db/client.ts';
import { bodyOf } from './latest-input.ts';
import { withoutAgentNote } from '../../core/attachments.ts';
import { logProblem } from '../../core/log.ts';

export type WaitingMessage = { id: string; text: string; at: string };

const clients = new Map<string, Client>();

function clientFor(file: string): Client | null {
	const existing = clients.get(file);
	if (existing) return existing;
	if (!existsSync(file)) return null;
	const created = createClient({ url: `file:${file}` });
	clients.set(file, created);
	return created;
}

/** Queued messages are in no conversation the page loads until the agent reads them, so they are read from the runtime's record (`flue.db`). */
export async function waitingMessages(id: string, file = path.join(config.dataDir, 'flue.db')): Promise<WaitingMessage[]> {
	const flue = clientFor(file);
	if (!flue) return [];
	try {
		const rows = (
			await whenFree(() =>
				flue.execute({
					sql: "SELECT submission_id, payload, accepted_at FROM flue_agent_submissions WHERE session_key = ? AND status = 'queued' AND abort_requested_at IS NULL ORDER BY sequence",
					args: [`agent-session:${JSON.stringify(['Coder', id, 'default', 'default'])}`],
				}),
			)
		).rows;
		return rows.flatMap((row) => {
			const text = bodyOf(String(row.payload));
			return text?.trim() ? [{ id: String(row.submission_id), text: withoutAgentNote(text), at: new Date(Number(row.accepted_at)).toISOString() }] : [];
		});
	} catch (error) {
		clients.delete(file);
		try {
			flue.close();
		} catch {
			// Ignore close errors after query failure.
		}
		logProblem('warn', 'Could not read the messages waiting for the agent', error, id);
		return [];
	}
}
