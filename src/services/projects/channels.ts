import { ConflictError, InvalidInputError, NotFoundError } from '../../core/errors.ts';
import { logProblem } from '../../core/log.ts';
import { type Channel, type ChannelGroup, channelName, MAX_CHANNEL_DESCRIPTION, MAX_CHANNEL_NAME, MAX_CHANNELS, MAX_GROUP_NAME, MAX_GROUPS, type SpaceChannels } from '../../core/space-channels.ts';
import { getSessionRecord } from '../../db/sessions.ts';
import {
	deleteChannelGroupRecord,
	deleteChannelRecord,
	getChannel,
	getChannelGroup,
	insertChannel,
	insertChannelGroup,
	readSpaceChannels,
	todoHome,
	updateChannelFields,
	updateChannelGroupName,
	writeChannelOrder,
	writeHomes,
} from '../../db/space-channels.ts';
import { getSpaceTodo } from '../../db/space-todos.ts';
import { getSpace } from '../../db/spaces.ts';

async function existingSpace(spaceId: string) {
	const space = await getSpace(spaceId);
	if (!space) throw new NotFoundError('Project not found');
	return space;
}

async function existingGroup(spaceId: string, groupId: string): Promise<ChannelGroup> {
	const group = await getChannelGroup(groupId);
	if (!group || group.spaceId !== spaceId) throw new NotFoundError('That group is not in this project');
	return group;
}

async function existingChannel(spaceId: string, channelId: string): Promise<Channel> {
	const channel = await getChannel(channelId);
	if (!channel || channel.spaceId !== spaceId) throw new NotFoundError('That channel is not in this project');
	return channel;
}

/** A channel work can go to: in this project, and not archived. */
export async function openChannel(spaceId: string, channelId: string): Promise<Channel> {
	const channel = await existingChannel(spaceId, channelId);
	if (channel.archivedAt) throw new ConflictError(`#${channel.name} is archived; restore it to add work to it`);
	return channel;
}

function cleanChannelName(name: string): string {
	const clean = channelName(name);
	if (!clean) throw new InvalidInputError('Name the channel');
	if (clean.length > MAX_CHANNEL_NAME) throw new InvalidInputError(`Keep the name under ${MAX_CHANNEL_NAME} characters`);
	return clean;
}

function cleanGroupName(name: string): string {
	const clean = name.trim().replace(/\s+/g, ' ');
	if (!clean) throw new InvalidInputError('Name the group');
	if (clean.length > MAX_GROUP_NAME) throw new InvalidInputError(`Keep the name under ${MAX_GROUP_NAME} characters`);
	return clean;
}

function cleanDescription(description: string): string {
	const clean = description.trim();
	if (clean.length > MAX_CHANNEL_DESCRIPTION) throw new InvalidInputError(`Keep the description under ${MAX_CHANNEL_DESCRIPTION} characters`);
	return clean;
}

/** Names are how people tell channels apart, so two in a project never share one, whatever the case. */
function checkUnique(view: SpaceChannels, name: string, except?: string): void {
	const taken = view.channels.find((channel) => channel.id !== except && channel.name.toLowerCase() === name.toLowerCase());
	if (taken) throw new ConflictError(`There is already a #${taken.name}${taken.archivedAt ? ' (archived)' : ''} in this project`);
}

export async function channelsView(spaceId: string): Promise<SpaceChannels> {
	await existingSpace(spaceId);
	return readSpaceChannels(spaceId);
}

export async function createChannelGroup(spaceId: string, input: { name: string }): Promise<SpaceChannels> {
	await existingSpace(spaceId);
	const name = cleanGroupName(input.name);
	const view = await readSpaceChannels(spaceId);
	if (view.groups.length >= MAX_GROUPS) throw new InvalidInputError(`A project can have up to ${MAX_GROUPS} groups`);
	await insertChannelGroup(spaceId, name, view.groups.length);
	return readSpaceChannels(spaceId);
}

/** `index`: where the group goes among the project's groups. */
export async function editChannelGroup(spaceId: string, groupId: string, change: { name?: string; index?: number }): Promise<SpaceChannels> {
	const group = await existingGroup(spaceId, groupId);
	if (change.name !== undefined) await updateChannelGroupName(group, cleanGroupName(change.name));
	if (change.index !== undefined) {
		const view = await readSpaceChannels(spaceId);
		const order = view.groups.map((item) => item.id).filter((id) => id !== groupId);
		order.splice(Math.max(0, Math.min(change.index, order.length)), 0, groupId);
		await writeChannelOrder(spaceId, order, view.channels.map(({ id, groupId: home }) => ({ id, groupId: home })));
	}
	return readSpaceChannels(spaceId);
}

export async function removeChannelGroup(spaceId: string, groupId: string): Promise<SpaceChannels> {
	await deleteChannelGroupRecord(await existingGroup(spaceId, groupId));
	return readSpaceChannels(spaceId);
}

export async function createChannel(spaceId: string, input: { name: string; description?: string; groupId?: string | null }): Promise<{ channel: Channel; view: SpaceChannels }> {
	await existingSpace(spaceId);
	const name = cleanChannelName(input.name);
	const description = cleanDescription(input.description ?? '');
	const groupId = input.groupId ? (await existingGroup(spaceId, input.groupId)).id : null;
	const view = await readSpaceChannels(spaceId);
	if (view.channels.length >= MAX_CHANNELS) throw new InvalidInputError(`A project can have up to ${MAX_CHANNELS} channels`);
	checkUnique(view, name);
	const id = await insertChannel({ spaceId, groupId, name, description, position: view.channels.length });
	return { channel: (await getChannel(id))!, view: await readSpaceChannels(spaceId) };
}

/**
 * `groupId` and `index` move it: into that group (null for ungrouped), at that place among its channels. Archiving keeps
 * its work where it is; it only stops new work going there.
 */
export async function editChannel(
	spaceId: string,
	channelId: string,
	change: { name?: string; description?: string; archived?: boolean; groupId?: string | null; index?: number },
): Promise<SpaceChannels> {
	const channel = await existingChannel(spaceId, channelId);
	const view = await readSpaceChannels(spaceId);
	const name = change.name === undefined ? undefined : cleanChannelName(change.name);
	if (name !== undefined) checkUnique(view, name, channelId);
	const description = change.description === undefined ? undefined : cleanDescription(change.description);
	const groupId = change.groupId === undefined ? channel.groupId : change.groupId === null ? null : (await existingGroup(spaceId, change.groupId)).id;
	const archivedAt = change.archived === undefined ? undefined : change.archived ? (channel.archivedAt ?? new Date().toISOString()) : null;
	await updateChannelFields(channel, { name, description, archivedAt });
	if (change.groupId !== undefined || change.index !== undefined) {
		const others = view.channels.filter((item) => item.id !== channelId);
		// The dialog's index counts active siblings, not the archived entries kept in the stored order.
		const siblings = others.flatMap((item, at) => (item.groupId === groupId && !item.archivedAt ? [at] : []));
		const wanted = change.index ?? siblings.length;
		// Among its new siblings: before the one at `index`, or after the last of them.
		const at = wanted < siblings.length ? siblings[Math.max(0, wanted)]! : siblings.length ? siblings.at(-1)! + 1 : others.length;
		others.splice(at, 0, { ...channel, groupId });
		await writeChannelOrder(spaceId, view.groups.map((group) => group.id), others);
	}
	return readSpaceChannels(spaceId);
}

/** Its threads and to-dos go back to Unassigned, and nothing else about them changes. */
export async function removeChannel(spaceId: string, channelId: string): Promise<SpaceChannels> {
	await deleteChannelRecord(await existingChannel(spaceId, channelId));
	return readSpaceChannels(spaceId);
}

/**
 * Gives threads and to-dos a channel, or with null takes them back to Unassigned. Every one must be this project's;
 * a home only organizes: no thread starts, stops or changes.
 */
export async function assignToChannel(spaceId: string, channelId: string | null, work: { threads?: string[]; todos?: string[] }): Promise<SpaceChannels> {
	await existingSpace(spaceId);
	if (channelId) await openChannel(spaceId, channelId);
	const threads = [...new Set(work.threads ?? [])];
	const todos = [...new Set(work.todos ?? [])];
	for (const id of threads) {
		const thread = await getSessionRecord(id);
		if (!thread || thread.spaceId !== spaceId) throw new NotFoundError('A thread you picked is not in this project');
	}
	for (const id of todos) {
		const todo = await getSpaceTodo(id);
		if (!todo || todo.spaceId !== spaceId) throw new NotFoundError('A to-do you picked is not in this project');
	}
	await writeHomes(spaceId, channelId, { threads, todos });
	return readSpaceChannels(spaceId);
}

/** The thread already started. A failed placement leaves it Unassigned, never an invitation to start it again. */
export async function placeStartedThread(spaceId: string, threadId: string, source: { todoId: string } | { channelId: string }): Promise<void> {
	try {
		const home = 'channelId' in source ? source.channelId : await todoHome(source.todoId);
		if (!home) return;
		await writeHomes(spaceId, home, { threads: [threadId], todos: [] });
	} catch (error) {
		logProblem('warn', 'Thread started but could not be assigned to its channel', error, threadId);
	}
}
