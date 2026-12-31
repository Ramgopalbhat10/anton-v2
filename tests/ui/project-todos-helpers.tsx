import { createFlueClient, type FlueConversationMessage, type FlueConversationSettlement } from '@flue/sdk';
import { useFlueAgent } from '@flue/react';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider, useParams } from '@tanstack/react-router';
import { act, render } from '@testing-library/react';
import type { ComponentProps, ReactNode } from 'react';
import { vi } from 'vitest';
import type { AppNotification } from '@/lib/api/notify';
import type { ModelInfo } from '@/lib/api/plans';
import type { Session } from '@/lib/api/sessions';
import type { Channel, Space, SpaceChannels, SpaceTodo } from '@/lib/api/spaces';
import type { DigestSettings, DigestView } from '../../src/core/project-digest';
import { TooltipProvider } from '@/components/ui/tooltip';
import { Thread } from '@/components/thread/thread';
import { useOlderTurns, useWindowedClient } from '@/lib/conversation-window';
import { taskQueries } from '@/lib/task-queries';
import { taskStatus } from '@/lib/working';
import { useTodoSaves } from '@/components/projects/todo-saves';
import { ProjectBoard as Board } from '@/components/projects/project-board';
import { ProjectPage } from '@/components/projects/project-page';
import { session } from './render';

export const space: Space = {
	id: 'space_1',
	name: 'Billing',
	icon: null,
	goal: 'Ship billing v2',
	instructions: '',
	memory: '',
	coordinatorModel: null,
	coordinatorReasoning: null,
	threadModel: null,
	threadReasoning: null,
	agentModels: { explorer: null, tester: null, browser: null, computer: null, reviewer: null, prePushReviewer: null },
	maxParallel: 3,
	autonomy: 'start',
	state: 'active',
	repoIds: ['p1', 'p2'],
	repos: [
		{ id: 'p1', repoFullName: 'acme/api', defaultBranch: 'main' },
		{ id: 'p2', repoFullName: 'acme/web', defaultBranch: 'main' },
	],
	counts: { waiting: 0, working: 1, queued: 0, review: 0, landing: 0, idle: 0, resolved: 0 },
	threads: 1,
	activeAt: '2026-10-03T00:00:00Z',
	createdAt: '2026-10-01T00:00:00Z',
	updatedAt: '2026-10-03T00:00:00Z',
};

export function makeTodo(patch: Partial<SpaceTodo>): SpaceTodo {
	return {
		id: 'todo_1',
		spaceId: 'space_1',
		title: 'Fix OAuth redirect',
		description: 'Preserve return URL after login.',
		attachments: [],
		threadModel: null,
		repos: [],
		runOn: 'sandbox',
		status: 'open',
		assignee: null,
		createdBy: 'user',
		threads: 0,
		createdAt: '2026-10-02T00:00:00Z',
		updatedAt: '2026-10-02T00:00:00Z',
		completedAt: null,
		...patch,
	};
}

export const threads: Session[] = [
	session({
		id: 'thread_1',
		spaceId: 'space_1',
		projectId: 'p1',
		repo: 'acme/api',
		title: 'Add invoices table',
		threadState: 'working',
		working: true,
		status: 'running',
	}),
];

export function ProjectBoard({ todos, ...props }: Omit<ComponentProps<typeof Board>, 'saves'> & { todos: SpaceTodo[] }) {
	const saves = useTodoSaves(props.space.id, todos);
	return <Board {...props} saves={saves} />;
}

export function StartedThreadRoute() {
	const { threadId } = useParams({ from: '/projects/$spaceId/threads/$threadId' });
	const path = `/api/agents/coder/${threadId}`;
	const client = useWindowedClient(path);
	const agent = useOlderTurns(path, client, useFlueAgent({ client }));
	const current = useQuery(taskQueries.session(threadId));
	const working = current.data?.working ?? false;
	return <Thread sessionId={threadId} agent={{ ...agent, status: taskStatus(agent.status, working) }} />;
}

export function renderWithRouter(ui: () => ReactNode, path = '/', threadComponent: () => ReactNode = () => null) {
	const root = createRootRoute({ component: ui });
	const tree = root.addChildren([
		createRoute({ getParentRoute: () => root, path: '/', component: () => null }),
		createRoute({ getParentRoute: () => root, path: '/projects', component: () => null }),
		createRoute({ getParentRoute: () => root, path: '/projects/$spaceId', component: ProjectPage }),
		createRoute({ getParentRoute: () => root, path: '/projects/$spaceId/threads/$threadId', component: threadComponent }),
	]);
	const router = createRouter({ routeTree: tree, history: createMemoryHistory({ initialEntries: [path] }) });
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	render(
		<QueryClientProvider client={client}>
			<TooltipProvider>
				<RouterProvider router={router} />
			</TooltipProvider>
		</QueryClientProvider>,
	);
	return router;
}

export const later = <T,>() => {
	let resolve!: (value: T) => void;
	let reject!: (error: Error) => void;
	const promise = new Promise<T>((yes, no) => {
		resolve = yes;
		reject = no;
	});
	return { promise, resolve, reject };
};

export function coordinatorConversation() {
	let onChange = () => {};
	let snapshot: { phase: 'absent' | 'live'; conversation?: { messages: FlueConversationMessage[]; settlements: FlueConversationSettlement[] } } = { phase: 'absent' };
	const refresh = vi.fn();
	const send = vi.fn(async () => ({ submissionId: 'joined' }));
	vi.mocked(createFlueClient).mockReturnValue({
		send,
		observe: () => ({
			getSnapshot: () => snapshot,
			subscribe: (listener: () => void) => {
				onChange = listener;
				return () => {};
			},
			refresh,
			close: () => {},
		}),
	} as never);
	const publish = (messages: FlueConversationMessage[], settlements: FlueConversationSettlement[] = []) =>
		act(() => {
			snapshot = { phase: 'live', conversation: { messages, settlements } };
			onChange();
		});
	return { publish, refresh, send };
}

export function createProjectTodosApiStubs() {
	return {
		spaceTodos: vi.fn(async (_spaceId: string) => ({ todos: [] as SpaceTodo[] })),
		space: vi.fn(async (_spaceId: string) => space),
		spaces: vi.fn(async () => ({ spaces: [space] })),
		sessions: vi.fn(async () => ({ sessions: threads })),
		models: vi.fn(async () => ({ models: [] as ModelInfo[], default: '' })),
		runners: vi.fn(async () => ({ sandbox: 'modal', host: true })),
		subscriptions: vi.fn(async () => ({ subscriptions: [] })),
		commands: vi.fn(async () => ({ commands: [] })),
		budget: vi.fn(async () => ({ blocked: null })),
		spaceUsage: vi.fn(async () => ({ today: 0, month: 0, byThread: [], byModel: [], daily: [] })),
		storedOutputs: vi.fn(async () => ({ outputs: [] })),
		health: vi.fn(async () => ({ ok: true, openRouter: true })),
		now: vi.fn(async () => ({ now: null })),
		waiting: vi.fn(async () => ({ messages: [] })),
		joins: vi.fn(async () => ({ joins: [] })),
		subagents: vi.fn(async () => ({ runs: [] })),
		files: vi.fn(async () => ({ source: 'saved', at: null, paths: [], changes: [] })),
		sessionSkills: vi.fn(async () => ({ skills: [] })),
		fallbackModel: vi.fn(async () => ({ fallback: null })),
		scripts: vi.fn(async () => ({ scripts: {} })),
		todos: vi.fn(async () => ({ list: null })),
		notifications: vi.fn(async () => ({ notifications: [] as AppNotification[], unread: { 'needs-you': 0, replies: 0, done: 0, failures: 0, sandboxes: 0 } })),
		session: vi.fn(async (id: string) => session({ id, spaceId: 'space_1', working: true, threadState: 'working' })),
		createSpaceTodo: vi.fn(async (_spaceId: string, input: Pick<SpaceTodo, 'title' | 'threadModel'>) => makeTodo({ id: 'todo_new', ...input })),
		editSpaceTodo: vi.fn(async (_spaceId: string, todoId: string, change: Record<string, unknown>) => makeTodo({ id: todoId, ...change })),
		deleteSpaceTodo: vi.fn(async () => undefined),
		startSpaceTodo: vi.fn(async (): Promise<{ todo: SpaceTodo; thread?: Session; threads?: Session[]; submissionId?: string }> => ({ todo: makeTodo({ id: 'todo_open', status: 'in_progress' }) })),
		spaceChannels: vi.fn(async (_spaceId: string): Promise<SpaceChannels> => ({ groups: [], channels: [], threads: {}, todos: {} })),
		projectDigest: vi.fn<(_spaceId: string) => Promise<DigestView>>(),
		configureDigest: vi.fn<(_spaceId: string, settings: DigestSettings) => Promise<DigestView>>(),
		postDigest: vi.fn<(_spaceId: string) => Promise<DigestView>>(),
		assignChannel: vi.fn(async (_spaceId: string, _channelId: string | null, _work: { threads: string[]; todos: string[] }): Promise<SpaceChannels> => ({ groups: [], channels: [], threads: {}, todos: {} })),
		createChannel: vi.fn(async (_spaceId: string, _input: { name: string; groupId?: string | null }) => ({ channel: null as unknown as Channel, view: { groups: [], channels: [], threads: {}, todos: {} } as SpaceChannels })),
		createChannelGroup: vi.fn<(_spaceId: string, input: { name: string }) => Promise<SpaceChannels>>(),
		editChannelGroup: vi.fn<(_spaceId: string, id: string, input: { name: string }) => Promise<SpaceChannels>>(),
		deleteChannel: vi.fn(async (_spaceId: string, _channelId: string): Promise<SpaceChannels> => ({ groups: [], channels: [], threads: {}, todos: {} })),
		editChannel: vi.fn(async (_spaceId: string, _channelId: string, _change: Record<string, unknown>): Promise<SpaceChannels> => ({ groups: [], channels: [], threads: {}, todos: {} })),
		editSpace: vi.fn(async (_spaceId: string, _change: Record<string, unknown>) => ({}) as never),
		startThread: vi.fn(async (_spaceId: string, input: { title?: string; brief: string; channelId?: string | null }) => session({ id: 'thread_suggested', spaceId: 'space_1', title: input.title ?? 'Suggested', threadState: 'working', working: true })),
		attachToProject: vi.fn(async (_spaceId: string, file: File) => ({ name: file.name, path: file.name, kind: 'Text', size: file.size, text: 'hello', cut: null })),
	};
}

export function resetProjectTodosApi(api: ReturnType<typeof createProjectTodosApiStubs>) {
	vi.clearAllMocks();
	localStorage.clear();
	sessionStorage.clear();
	api.spaceTodos.mockResolvedValue({ todos: [] });
	api.spaceChannels.mockResolvedValue({ groups: [], channels: [], threads: {}, todos: {} });
	api.runners.mockResolvedValue({ sandbox: 'modal', host: true });
	api.space.mockResolvedValue(space);
	api.spaces.mockResolvedValue({ spaces: [space] });
	api.sessions.mockResolvedValue({ sessions: threads });
	api.models.mockResolvedValue({ models: [], default: '' });
	api.subscriptions.mockResolvedValue({ subscriptions: [] });
	api.commands.mockResolvedValue({ commands: [] });
	api.budget.mockResolvedValue({ blocked: null });
	api.spaceUsage.mockResolvedValue({ today: 0, month: 0, byThread: [], byModel: [], daily: [] });
	api.storedOutputs.mockResolvedValue({ outputs: [] });
	api.health.mockResolvedValue({ ok: true, openRouter: true });
	api.now.mockResolvedValue({ now: null });
	api.waiting.mockResolvedValue({ messages: [] });
	api.joins.mockResolvedValue({ joins: [] });
	api.subagents.mockResolvedValue({ runs: [] });
	api.files.mockResolvedValue({ source: 'saved', at: null, paths: [], changes: [] });
	api.sessionSkills.mockResolvedValue({ skills: [] });
	api.fallbackModel.mockResolvedValue({ fallback: null });
	api.scripts.mockResolvedValue({ scripts: {} });
	api.todos.mockResolvedValue({ list: null });
	api.notifications.mockResolvedValue({ notifications: [], unread: { 'needs-you': 0, replies: 0, done: 0, failures: 0, sandboxes: 0 } });
	api.session.mockImplementation(async (id: string) => session({ id, spaceId: 'space_1', working: true, threadState: 'working' }));
	api.createSpaceTodo.mockImplementation(async (_spaceId: string, input: Pick<SpaceTodo, 'title' | 'threadModel'>) => makeTodo({ id: 'todo_new', ...input }));
	api.editSpaceTodo.mockImplementation(async (_spaceId: string, todoId: string, change: Record<string, unknown>) => makeTodo({ id: todoId, ...change }));
	api.deleteSpaceTodo.mockResolvedValue(undefined);
	api.startSpaceTodo.mockImplementation(async () => ({ todo: makeTodo({ id: 'todo_open', status: 'in_progress' }) }));
	api.assignChannel.mockResolvedValue({ groups: [], channels: [], threads: {}, todos: {} });
	api.createChannel.mockResolvedValue({ channel: null as unknown as Channel, view: { groups: [], channels: [], threads: {}, todos: {} } });
	api.deleteChannel.mockResolvedValue({ groups: [], channels: [], threads: {}, todos: {} });
	api.editChannel.mockResolvedValue({ groups: [], channels: [], threads: {}, todos: {} });
	api.editSpace.mockResolvedValue({} as never);
	api.startThread.mockImplementation(async (_spaceId: string, input: { title?: string; brief: string; channelId?: string | null }) => session({ id: 'thread_suggested', spaceId: 'space_1', title: input.title ?? 'Suggested', threadState: 'working', working: true }));
	api.attachToProject.mockImplementation(async (_spaceId: string, file: File) => ({ name: file.name, path: file.name, kind: 'Text', size: file.size, text: 'hello', cut: null }));
}
