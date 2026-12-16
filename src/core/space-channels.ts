import type { Reasoning } from './ports.ts';

/** A section of a project's channels. It only orders them: no agent, context or policy of its own. */
export type ChannelGroup = { id: string; spaceId: string; name: string; position: number };

export type ChannelAutonomy = 'start' | 'propose';

/**
 * A topic in a project that its threads and to-dos can live in, with a coordinator of its own (the agent instance named
 * by the channel's id). Archived, it takes no new work but keeps what it has, and its threads report to the project's
 * coordinator. Null settings follow the project.
 */
export type Channel = {
	id: string;
	spaceId: string;
	groupId: string | null;
	name: string;
	description: string;
	position: number;
	archivedAt: string | null;
	/** Read after the project's, by the channel's coordinator and its threads. */
	instructions: string;
	memory: string;
	coordinatorModel: string | null;
	coordinatorReasoning: Reasoning | null;
	autonomy: ChannelAutonomy | null;
	/** Threads of this channel working at once, within the project's own limit. */
	maxParallel: number | null;
};

export type ChannelSettings = Pick<Channel, 'instructions' | 'memory' | 'coordinatorModel' | 'coordinatorReasoning' | 'autonomy' | 'maxParallel'>;

export const MAX_CHANNEL_INSTRUCTIONS = 8_000;
export const MAX_CHANNEL_MEMORY = 8_000;
export const MAX_CHANNEL_PARALLEL = 10;

/** A coordinator's agent instance id is its project's id, or a channel's: channel ids carry this prefix. */
export const isChannelId = (id: string) => id.startsWith('ch_');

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

/** A new channel's: everything follows the project. */
export const PROJECT_DEFAULTS: ChannelSettings = { instructions: '', memory: '', coordinatorModel: null, coordinatorReasoning: null, autonomy: null, maxParallel: null };
