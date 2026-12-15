import { randomUUID } from 'node:crypto';
import { announce } from '../core/changes.ts';
import type { Channel, ChannelGroup, SpaceChannels } from '../core/space-channels.ts';
import { appDb } from './client.ts';

type Row = Record<string, unknown>;

const toGroup = (row: Row): ChannelGroup => ({ id: String(row.id), spaceId: String(row.space_id), name: String(row.name), position: Number(row.position) });

const toChannel = (row: Row): Channel => ({
	id: String(row.id),
	spaceId: String(row.space_id),
	groupId: row.group_id == null ? null : String(row.group_id),
	name: String(row.name),
	description: String(row.description ?? ''),
	position: Number(row.position),
	archivedAt: row.archived_at == null ? null : String(row.archived_at),
});

const changed = (spaceId: string) => announce({ kind: 'space', id: spaceId, what: 'channels' });

/**
 * Homes count only for a thread still in this project and a to-do still in it, in a channel still in it: a thread moved
 * to another project or deleted, or a channel removed, leaves its row behind without placing anything.
 */
export async function readSpaceChannels(spaceId: string): Promise<SpaceChannels> {
	const db = await appDb();
	const [groups, channels, threads, todos] = await Promise.all([
		db.execute({ sql: 'SELECT * FROM space_channel_groups WHERE space_id = ? ORDER BY position, created_at', args: [spaceId] }),
		db.execute({ sql: 'SELECT * FROM space_channels WHERE space_id = ? ORDER BY position, created_at', args: [spaceId] }),
		db.execute({
			sql: `SELECT h.session_id AS id, h.channel_id FROM space_thread_channels h
				INNER JOIN sessions s ON s.id = h.session_id AND s.space_id = h.space_id
				INNER JOIN space_channels c ON c.id = h.channel_id AND c.space_id = h.space_id
				WHERE h.space_id = ?`,
			args: [spaceId],
		}),
		db.execute({
			sql: `SELECT h.todo_id AS id, h.channel_id FROM space_todo_channels h
				INNER JOIN space_todos t ON t.id = h.todo_id AND t.space_id = h.space_id
				INNER JOIN space_channels c ON c.id = h.channel_id AND c.space_id = h.space_id
				WHERE h.space_id = ?`,
			args: [spaceId],
		}),
	]);
	const homes = (rows: Row[]) => Object.fromEntries(rows.map((row) => [String(row.id), String(row.channel_id)]));
	return {
		groups: (groups.rows as Row[]).map(toGroup),
		channels: (channels.rows as Row[]).map(toChannel),
		threads: homes(threads.rows as Row[]),
		todos: homes(todos.rows as Row[]),
	};
}

export async function getChannelGroup(id: string): Promise<ChannelGroup | null> {
	const db = await appDb();
	const row = (await db.execute({ sql: 'SELECT * FROM space_channel_groups WHERE id = ?', args: [id] })).rows[0] as Row | undefined;
	return row ? toGroup(row) : null;
}

export async function getChannel(id: string): Promise<Channel | null> {
	const db = await appDb();
	const row = (await db.execute({ sql: 'SELECT * FROM space_channels WHERE id = ?', args: [id] })).rows[0] as Row | undefined;
	return row ? toChannel(row) : null;
}

export async function insertChannelGroup(spaceId: string, name: string, position: number): Promise<string> {
	const db = await appDb();
	const id = `grp_${randomUUID()}`;
	await db.execute({ sql: 'INSERT INTO space_channel_groups (id, space_id, name, position, created_at) VALUES (?, ?, ?, ?, ?)', args: [id, spaceId, name, position, new Date().toISOString()] });
	changed(spaceId);
	return id;
}

export async function insertChannel(input: { spaceId: string; groupId: string | null; name: string; description: string; position: number }): Promise<string> {
	const db = await appDb();
	const id = `ch_${randomUUID()}`;
	const now = new Date().toISOString();
	await db.execute({
		sql: 'INSERT INTO space_channels (id, space_id, group_id, name, description, position, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
		args: [id, input.spaceId, input.groupId, input.name, input.description, input.position, now, now],
	});
	changed(input.spaceId);
	return id;
}

export async function updateChannelGroupName(group: ChannelGroup, name: string): Promise<void> {
	const db = await appDb();
	await db.execute({ sql: 'UPDATE space_channel_groups SET name = ? WHERE id = ?', args: [name, group.id] });
	changed(group.spaceId);
}

export async function updateChannelFields(channel: Channel, fields: { name?: string; description?: string; archivedAt?: string | null }): Promise<void> {
	const sets: string[] = [];
	const args: Array<string | null> = [];
	if (fields.name !== undefined) (sets.push('name = ?'), args.push(fields.name));
	if (fields.description !== undefined) (sets.push('description = ?'), args.push(fields.description));
	if (fields.archivedAt !== undefined) (sets.push('archived_at = ?'), args.push(fields.archivedAt));
	if (!sets.length) return;
	const db = await appDb();
	await db.execute({ sql: `UPDATE space_channels SET ${sets.join(', ')}, updated_at = ? WHERE id = ?`, args: [...args, new Date().toISOString(), channel.id] });
	changed(channel.spaceId);
}

/** Writes the whole order at once: each group's position, and each channel's group and position. */
export async function writeChannelOrder(spaceId: string, groups: string[], channels: Array<{ id: string; groupId: string | null }>): Promise<void> {
	const db = await appDb();
	const now = new Date().toISOString();
	await db.batch(
		[
			...groups.map((id, position) => ({ sql: 'UPDATE space_channel_groups SET position = ? WHERE id = ? AND space_id = ?', args: [position, id, spaceId] })),
			...channels.map((channel, position) => ({
				sql: 'UPDATE space_channels SET group_id = ?, position = ?, updated_at = ? WHERE id = ? AND space_id = ?',
				args: [channel.groupId, position, now, channel.id, spaceId],
			})),
		],
		'write',
	);
	changed(spaceId);
}

/** Its channels stay, ungrouped. */
export async function deleteChannelGroupRecord(group: ChannelGroup): Promise<void> {
	const db = await appDb();
	await db.batch(
		[
			{ sql: 'UPDATE space_channels SET group_id = NULL WHERE group_id = ? AND space_id = ?', args: [group.id, group.spaceId] },
			{ sql: 'DELETE FROM space_channel_groups WHERE id = ?', args: [group.id] },
		],
		'write',
	);
	changed(group.spaceId);
}

/** Its work goes back to Unassigned; the threads and to-dos themselves are untouched. */
export async function deleteChannelRecord(channel: Channel): Promise<void> {
	const db = await appDb();
	await db.batch(
		[
			{ sql: 'DELETE FROM space_thread_channels WHERE channel_id = ?', args: [channel.id] },
			{ sql: 'DELETE FROM space_todo_channels WHERE channel_id = ?', args: [channel.id] },
			{ sql: 'DELETE FROM space_channels WHERE id = ?', args: [channel.id] },
		],
		'write',
	);
	changed(channel.spaceId);
}

/** One home each: a channel replaces the one before; null clears it, to Unassigned. */
export async function writeHomes(spaceId: string, channelId: string | null, work: { threads: string[]; todos: string[] }, { quiet = false } = {}): Promise<void> {
	if (!work.threads.length && !work.todos.length) return;
	const db = await appDb();
	const now = new Date().toISOString();
	await db.batch(
		[
			...work.threads.map((id) =>
				channelId
					? { sql: 'INSERT OR REPLACE INTO space_thread_channels (session_id, space_id, channel_id, assigned_at) VALUES (?, ?, ?, ?)', args: [id, spaceId, channelId, now] }
					: { sql: 'DELETE FROM space_thread_channels WHERE session_id = ?', args: [id] },
			),
			...work.todos.map((id) =>
				channelId
					? { sql: 'INSERT OR REPLACE INTO space_todo_channels (todo_id, space_id, channel_id, assigned_at) VALUES (?, ?, ?, ?)', args: [id, spaceId, channelId, now] }
					: { sql: 'DELETE FROM space_todo_channels WHERE todo_id = ?', args: [id] },
			),
		],
		'write',
	);
	if (!quiet) changed(spaceId);
}

export async function todoHome(todoId: string): Promise<string | null> {
	const db = await appDb();
	const row = (await db.execute({ sql: 'SELECT channel_id FROM space_todo_channels WHERE todo_id = ?', args: [todoId] })).rows[0] as Row | undefined;
	return row ? String(row.channel_id) : null;
}
