/** A section of a project's channels. It only orders them: no agent, context or policy of its own. */
export type ChannelGroup = { id: string; spaceId: string; name: string; position: number };

/** A topic in a project that its threads and to-dos can live in. Archived, it takes no new work but keeps what it has. */
export type Channel = {
	id: string;
	spaceId: string;
	groupId: string | null;
	name: string;
	description: string;
	position: number;
	archivedAt: string | null;
};

/**
 * How a project's work is organized: its groups and channels in order, and each thread's and to-do's channel by id.
 * Work missing from `threads` or `todos` is Unassigned.
 */
export type SpaceChannels = {
	groups: ChannelGroup[];
	channels: Channel[];
	threads: Record<string, string>;
	todos: Record<string, string>;
};

export const MAX_CHANNEL_NAME = 60;
export const MAX_CHANNEL_DESCRIPTION = 500;
export const MAX_GROUP_NAME = 60;
/** Groups and channels a project can have; enough for any one person's topics. */
export const MAX_CHANNELS = 200;
export const MAX_GROUPS = 50;
/** Threads and to-dos one move can carry. */
export const MAX_ASSIGN = 500;

/** As written, without a leading `#` and with runs of spaces as one. */
export const channelName = (name: string) => name.trim().replace(/^#+/, '').replace(/\s+/g, ' ').trim();
