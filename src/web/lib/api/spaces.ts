import type { AttachedFile } from '../../../core/attachments';
import type { Channel, ChannelGroup, ChannelSettings, SpaceChannels } from '../../../core/space-channels';
import type { SpaceTodo, TodoAttachment } from '../../../core/space-todos';
import type { DigestSettings, DigestView } from '../../../core/project-digest';
import { json, post, request } from './http';
import type { Reasoning } from './plans';
import type { Automation, AutomationInput } from './projects';
import type { RunOn, Session } from './sessions';
import type { AutoOverride, HelperAgent } from './settings';

export type { Channel, ChannelGroup, ChannelSettings, SpaceChannels, SpaceTodo, TodoAttachment };

/** In the order a project lists its threads. */
export const THREAD_STATES = ['waiting', 'working', 'queued', 'review', 'landing', 'idle', 'resolved'] as const;
export type ThreadState = (typeof THREAD_STATES)[number];

export type Autonomy = 'start' | 'propose';
export type SpaceState = 'active' | 'paused' | 'archived';

/** A project: a coordinator conversation over parallel threads, each a task on one of its repositories. */
export type Space = {
	id: string;
	name: string;
	icon: string | null;
	goal: string;
	instructions: string;
	memory: string;
	coordinatorModel: string | null;
	coordinatorReasoning: Reasoning | null;
	threadModel: string | null;
	threadReasoning: Reasoning | null;
	agentModels: Record<HelperAgent, { model: string; reasoning: Reasoning | null } | null>;
	/** Absent from a server without Auto. */
	autoModels?: AutoOverride;
	maxParallel: number;
	autonomy: Autonomy;
	state: SpaceState;
	repoIds: string[];
	/** Absent from an older server. */
	alwaysOnSkills?: string[];
	repos: Array<{ id: string; repoFullName: string; defaultBranch: string }>;
	counts: Record<ThreadState, number>;
	threads: number;
	activeAt: string;
	createdAt: string;
	updatedAt: string;
};

export type SpaceInput = { name: string; icon?: string | null; goal?: string; repoIds?: string[]; instructions?: string; autonomy?: Autonomy; maxParallel?: number };
export type SpaceChange = Partial<
	Pick<Space, 'name' | 'icon' | 'goal' | 'instructions' | 'memory' | 'coordinatorModel' | 'coordinatorReasoning' | 'threadModel' | 'threadReasoning' | 'agentModels' | 'autoModels' | 'maxParallel' | 'autonomy' | 'state' | 'repoIds' | 'alwaysOnSkills'>
>;
/** `projectId` null starts a thread with no repository, a chat. */
export type ThreadInput = { id?: string; title?: string; brief: string; projectId?: string | null; repo?: string; model?: string; reasoning?: Reasoning; planMode?: boolean; channelId?: string | null };
export type SpaceFile = { path: string; size: number; modifiedAt: string };
export type SpaceUsage = {
	today: number;
	month: number;
	byThread: Array<{ id: string; title: string; tokens: number; cost: number }>;
	byModel: Array<{ key: string | null; tokens: number; cost: number }>;
	daily: Array<{ day: string; tokens: number; cost: number }>;
};

export const spacesApi = {
	spaces: () => json<{ spaces: Space[] }>('/api/spaces'),
	space: (id: string) => json<Space>(`/api/spaces/${id}`),
	createSpace: (input: SpaceInput) => post<Space>('/api/spaces', input),
	editSpace: (id: string, change: SpaceChange) => json<Space>(`/api/spaces/${id}`, { method: 'PATCH', body: JSON.stringify(change) }),
	deleteSpace: async (id: string) => void (await request(`/api/spaces/${id}`, { method: 'DELETE' })),
	startThread: (id: string, input: ThreadInput) => post<Session>(`/api/spaces/${id}/threads`, input),
	nudgeThread: (id: string, threadId: string, text: string) => post<Session>(`/api/spaces/${id}/threads/${threadId}/nudge`, { text }),
	spaceTodos: (id: string) => json<{ todos: SpaceTodo[] }>(`/api/spaces/${id}/todos`),
	spaceReplies: (id: string) => json<{ replies: Array<{ id: string; lastReply: string }> }>(`/api/spaces/${id}/replies`),
	createSpaceTodo: (id: string, input: { title: string; description?: string; attachments?: TodoAttachment[]; threadModel?: SpaceTodo['threadModel']; repos?: string[]; runOn?: RunOn; channelId?: string | null }) => post<SpaceTodo>(`/api/spaces/${id}/todos`, input),
	editSpaceTodo: (id: string, todoId: string, change: { title?: string; description?: string; attachments?: TodoAttachment[]; threadModel?: SpaceTodo['threadModel']; repos?: string[]; runOn?: RunOn; status?: 'open' | 'done'; channelId?: string | null }) =>
		json<SpaceTodo>(`/api/spaces/${id}/todos/${todoId}`, { method: 'PATCH', body: JSON.stringify(change) }),
	deleteSpaceTodo: async (id: string, todoId: string) => void (await request(`/api/spaces/${id}/todos/${todoId}`, { method: 'DELETE' })),
	startSpaceTodo: (id: string, todoId: string, target: 'thread' | 'coordinator') => post<{ todo: SpaceTodo; thread?: Session; threads?: Session[]; submissionId?: string; coordinatorId?: string }>(`/api/spaces/${id}/todos/${todoId}/start`, { target }),
	spaceChannels: (id: string) => json<SpaceChannels>(`/api/spaces/${id}/channels`),
	projectDigest: (id: string) => json<DigestView>(`/api/spaces/${id}/digest`),
	configureDigest: (id: string, settings: DigestSettings) => json<DigestView>(`/api/spaces/${id}/digest`, { method: 'PUT', body: JSON.stringify(settings) }),
	postDigest: (id: string) => post<DigestView>(`/api/spaces/${id}/digest`),
	createChannelGroup: (id: string, input: { name: string }) => post<SpaceChannels>(`/api/spaces/${id}/channel-groups`, input),
	editChannelGroup: (id: string, groupId: string, change: { name?: string; index?: number }) =>
		json<SpaceChannels>(`/api/spaces/${id}/channel-groups/${groupId}`, { method: 'PATCH', body: JSON.stringify(change) }),
	deleteChannelGroup: (id: string, groupId: string) => json<SpaceChannels>(`/api/spaces/${id}/channel-groups/${groupId}`, { method: 'DELETE' }),
	createChannel: (id: string, input: { name: string; description?: string; groupId?: string | null }) => post<{ channel: Channel; view: SpaceChannels }>(`/api/spaces/${id}/channels`, input),
	editChannel: (id: string, channelId: string, change: { name?: string; description?: string; archived?: boolean; groupId?: string | null; index?: number } & Partial<ChannelSettings>) =>
		json<SpaceChannels>(`/api/spaces/${id}/channels/${channelId}`, { method: 'PATCH', body: JSON.stringify(change) }),
	deleteChannel: (id: string, channelId: string) => json<SpaceChannels>(`/api/spaces/${id}/channels/${channelId}`, { method: 'DELETE' }),
	/** `channelId` null takes them back to Unassigned. */
	assignChannel: (id: string, channelId: string | null, work: { threads: string[]; todos: string[] }) => post<SpaceChannels>(`/api/spaces/${id}/channels/assign`, { channelId, ...work }),
	spaceUsage: (id: string) => json<SpaceUsage>(`/api/spaces/${id}/usage`),
	spaceAutomations: (id: string) => json<{ automations: Automation[] }>(`/api/spaces/${id}/automations`),
	/** A routine of the project: on one of its repositories, or with `projectId` null on none, starting chats. */
	addSpaceAutomation: (id: string, input: AutomationInput & { projectId: string | null }) => post<Automation>(`/api/spaces/${id}/automations`, input),
	spaceFiles: (id: string) => json<{ files: SpaceFile[] }>(`/api/spaces/${id}/files`),
	uploadSpaceFile: (id: string, file: File) =>
		json<SpaceFile>(`/api/spaces/${id}/files?name=${encodeURIComponent(file.name)}`, {
			method: 'POST',
			body: file,
			headers: { 'Content-Type': file.type || 'application/octet-stream' },
		}),
	attachToProject: (id: string, file: File) =>
		json<AttachedFile>(`/api/spaces/${id}/attachments?name=${encodeURIComponent(file.name)}`, {
			method: 'POST',
			body: file,
			headers: { 'Content-Type': file.type || 'application/octet-stream' },
		}),
	deleteSpaceFile: async (id: string, path: string) => void (await request(spaceFileUrl(id, path), { method: 'DELETE' })),
	spaceFileText: async (id: string, path: string) => (await request(spaceFileUrl(id, path))).text(),
	stopCoordinator: async (id: string) => void (await request(`/api/agents/coordinator/${id}/abort`, { method: 'POST' })),
};

export const spaceFileUrl = (id: string, path: string) => `/api/spaces/${id}/file?path=${encodeURIComponent(path)}`;
