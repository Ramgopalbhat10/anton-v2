import { createFlueClient, type FlueConversationMessage, type FlueConversationPart, type FlueConversationSettlement } from '@flue/sdk';
import { useFlueAgent } from '@flue/react';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { createMemoryHistory, createRootRoute, createRoute, createRouter, Outlet, RouterProvider, useParams } from '@tanstack/react-router';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ComponentProps, ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Session } from '@/lib/api/sessions';
import type { Channel, Space, SpaceChannels, SpaceTodo } from '@/lib/api/spaces';
import type { ModelInfo } from '@/lib/api/plans';
import { TooltipProvider } from '@/components/ui/tooltip';
import { Thread } from '@/components/thread/thread';
import { useOlderTurns, useWindowedClient } from '@/lib/conversation-window';
import { taskQueries } from '@/lib/task-queries';
import { taskStatus } from '@/lib/working';
import { useSpaceTodos } from '@/lib/spaces';
import { useTodoSaves } from '@/components/projects/todo-saves';
import { ProjectDrafts } from '@/components/projects/project-drafts';
import { ProjectSidebarBody } from '@/components/projects/project-sidebar-body';
import { session } from './render';
import { todoStartMessage } from '../../src/core/space-todos';
import { PROJECT_DEFAULTS } from '../../src/core/space-channels';
import type { DigestSettings, DigestView } from '../../src/core/project-digest';
import { handoffMessage, handoffReceipt } from '../../src/core/channel-handoff';
import type { AppNotification } from '@/lib/api/notify';

const api = vi.hoisted(() => ({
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
}));
vi.mock('@/lib/api', async (original) => ({ ...(await original<typeof import('@/lib/api')>()), api }));
vi.mock('@flue/sdk', async (original) => ({ ...(await original<typeof import('@flue/sdk')>()), createFlueClient: vi.fn() }));
vi.mock('@/components/shell/task-workspace', async (original) => ({
	...(await original<typeof import('@/components/shell/task-workspace')>()),
	TaskWorkspace: ({ leading, onPanelsChange, panels }: ComponentProps<typeof import('@/components/shell/task-workspace').TaskWorkspace>) => (
		<>{leading}<button onClick={() => onPanelsChange(panels)}>Open panel</button></>
	),
}));

const { ProjectBoard: Board } = await import('@/components/projects/project-board');
const { ProjectPage, ThreadPage } = await import('@/components/projects/project-page');
const { NextSteps } = await import('@/components/projects/thread-card');
const { RETURN_FROM_THREAD } = await import('@/components/projects/workspace-views');

function ProjectBoard({ todos, ...props }: Omit<ComponentProps<typeof Board>, 'saves'> & { todos: SpaceTodo[] }) {
	const saves = useTodoSaves(props.space.id, todos);
	return <Board {...props} saves={saves} />;
}

const space: Space = {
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

function makeTodo(patch: Partial<SpaceTodo>): SpaceTodo {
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

const threads: Session[] = [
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

function StartedThreadRoute() {
	const { threadId } = useParams({ from: '/projects/$spaceId/threads/$threadId' });
	const path = `/api/agents/coder/${threadId}`;
	const client = useWindowedClient(path);
	const agent = useOlderTurns(path, client, useFlueAgent({ client }));
	const current = useQuery(taskQueries.session(threadId));
	const working = current.data?.working ?? false;
	return <Thread sessionId={threadId} agent={{ ...agent, status: taskStatus(agent.status, working) }} />;
}

function renderWithRouter(ui: () => ReactNode, path = '/', threadComponent: () => ReactNode = () => null) {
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

beforeEach(() => {
	vi.clearAllMocks();
	localStorage.clear();
	sessionStorage.clear();
	api.spaceTodos.mockResolvedValue({ todos: [] });
	api.spaceChannels.mockResolvedValue({ groups: [], channels: [], threads: {}, todos: {} });
	api.runners.mockResolvedValue({ sandbox: 'modal', host: true });
});

const later = <T,>() => {
	let resolve!: (value: T) => void;
	let reject!: (error: Error) => void;
	const promise = new Promise<T>((yes, no) => {
		resolve = yes;
		reject = no;
	});
	return { promise, resolve, reject };
};

function coordinatorConversation() {
	let onChange = () => {};
	let snapshot: { phase: 'absent' | 'live'; conversation?: { messages: FlueConversationMessage[]; settlements: FlueConversationSettlement[] } } = { phase: 'absent' };
	const refresh = vi.fn();
	const send = vi.fn(async () => ({ submissionId: 'joined' }));
	vi.mocked(createFlueClient).mockReturnValue({ send, observe: () => ({
		getSnapshot: () => snapshot,
		subscribe: (listener: () => void) => { onChange = listener; return () => {}; },
		refresh,
		close: () => {},
	}) } as never);
	const publish = (messages: FlueConversationMessage[], settlements: FlueConversationSettlement[] = []) => act(() => {
		snapshot = { phase: 'live', conversation: { messages, settlements } };
		onChange();
	});
	return { publish, refresh, send };
}

it.each([
	['paused', 'Paused', 'pause'],
	['archived', 'Archived', 'file-archive'],
] as const)('gives a %s project a distinct compact status icon and label', async (state, label, icon) => {
	api.space.mockResolvedValueOnce({ ...space, state });
	coordinatorConversation();
	renderWithRouter(() => <Outlet />, '/projects/space_1');
	const breadcrumb = within(await screen.findByRole('navigation', { name: 'Where you are' }));
	const status = breadcrumb.getByTitle(label);
	expect(status.textContent).toBe(label);
	expect(status.querySelector(`svg.icon-${icon}`)?.getAttribute('aria-hidden')).toBe('true');
});

it('opens the coordinator during a delayed handoff, makes failure retryable, and tracks the accepted submission', async () => {
	const item = makeTodo({ id: 'todo_open', title: 'Backlog item', description: '' });
	api.spaceTodos.mockResolvedValue({ todos: [item] });
	localStorage.setItem('anton.project-panel.space_1', JSON.stringify({ open: false, view: 'board' }));
	let reject!: (error: Error) => void;
	let accept!: (result: { todo: SpaceTodo; submissionId: string }) => void;
	api.startSpaceTodo
		.mockImplementationOnce(() => new Promise((_resolve, fail) => { reject = fail; }))
		.mockImplementationOnce(() => new Promise((resolve) => { accept = resolve; }));
	const { publish, refresh, send } = coordinatorConversation();
	renderWithRouter(() => <Outlet />, '/projects/space_1');
	const actions = await screen.findByRole('button', { name: 'Actions for Backlog item' });
	expect(screen.queryByRole('button', { name: 'Hide the coordinator' })).toBeNull();
	await userEvent.click(actions);
	await userEvent.click(await screen.findByRole('menuitem', { name: 'Hand to the coordinator' }));
	expect(await screen.findByRole('button', { name: 'Hide the coordinator' })).toBeTruthy();
	expect(screen.getByText('Handing “Backlog item” to the coordinator').closest('[role=status]')).toBeTruthy();
	expect(api.startSpaceTodo).toHaveBeenCalledExactlyOnceWith('space_1', item.id, 'coordinator');
	expect(actions.hasAttribute('disabled')).toBe(true);
	await act(() => reject(new Error('Could not connect')));
	expect(screen.getByRole('alert').textContent).toContain('Could not hand off “Backlog item”: Could not connect');
	expect(screen.queryByText('Handing “Backlog item” to the coordinator')).toBeNull();
	await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
	expect(screen.getByText('Handing “Backlog item” to the coordinator')).toBeTruthy();
	const assigned: SpaceTodo = { ...item, status: 'in_progress', assignee: 'coordinator' };
	api.spaceTodos.mockResolvedValue({ todos: [assigned] });
	await act(() => accept({ todo: assigned, submissionId: 'handoff' }));
	expect(refresh).toHaveBeenCalledTimes(1);
	expect(screen.getByText('Waiting for the coordinator to pick up “Backlog item”')).toBeTruthy();
	const brief = todoStartMessage(item);
	const message: FlueConversationMessage = { id: 'message', role: 'user', purpose: 'user', display: 'visible', submissionId: 'handoff', parts: [{ type: 'text', state: 'done', text: brief }] };
	await publish([message], [{ submissionId: 'unrelated', outcome: 'completed' }]);
	expect(screen.queryByText('Waiting for the coordinator to pick up “Backlog item”')).toBeNull();
	expect(screen.getAllByText(brief)).toHaveLength(1);
	expect(screen.getByText('The coordinator is reading')).toBeTruthy();
	const reply: FlueConversationMessage = { id: 'reply', role: 'assistant', purpose: 'assistant', display: 'visible', submissionId: 'handoff', parts: [] };
	await publish([message, reply]);
	expect(screen.getByText('The coordinator is thinking')).toBeTruthy();
	for (const toolName of ['read_project_file', 'read_thread', 'suggest_threads']) {
		await publish([message, { ...reply, parts: [{ type: 'dynamic-tool', toolName, toolCallId: toolName, state: 'input-available', input: {} }] }]);
		expect(screen.getByText('The coordinator is thinking')).toBeTruthy();
	}
	await publish([message, { ...reply, parts: [{ type: 'dynamic-tool', toolName: 'start_thread', toolCallId: 'start', state: 'input-available', input: { title: 'Start billing work' } }] }]);
	expect(screen.getByText('Start billing work')).toBeTruthy();
	expect(screen.getByText('Starting')).toBeTruthy();
	expect(screen.queryByText('The coordinator is thinking')).toBeNull();
	const followUp: FlueConversationMessage = { ...message, id: 'joined-message', submissionId: 'joined', parts: [{ type: 'text', state: 'done', text: 'Also run the tests.' }] };
	const launching: FlueConversationMessage = { ...reply, parts: [{ type: 'dynamic-tool', toolName: 'start_thread', toolCallId: 'start', state: 'output-available', input: { title: 'Start billing work' }, output: 'Started [id:thread-not-yet-listed]' }] };
	await publish([message, launching]);
	await userEvent.type(screen.getByRole('textbox', { name: 'Add to what the coordinator is doing' }), 'Also run the tests.{Enter}');
	expect(send).toHaveBeenCalledOnce();
	expect(screen.getByText('Also run the tests.')).toBeTruthy();
	expect(screen.getByText('Starting')).toBeTruthy();
	await publish([message, launching, followUp]);
	expect(screen.getAllByText('Also run the tests.')).toHaveLength(1);
	expect(screen.getByText('Starting')).toBeTruthy();
	expect(screen.queryByText('The coordinator is reading')).toBeNull();
	await publish([message, { ...reply, parts: [
		{ type: 'dynamic-tool', toolName: 'start_thread', toolCallId: 'start', state: 'output-available', input: { title: 'Start billing work' }, output: 'Started [id:thread_1]' },
		{ type: 'text', state: 'done', text: 'Done for now.' },
	] }, followUp], [{ submissionId: 'handoff', outcome: 'completed' }, { submissionId: 'joined', outcome: 'completed', answeredBySubmissionId: 'handoff' }]);
	const dock = within(screen.getByRole('complementary', { name: 'Coordinator' }));
	expect(dock.getByRole('article', { name: 'Add invoices table' })).toBeTruthy();
	expect(dock.queryByText('Starting')).toBeNull();
	expect(screen.getByText('Done for now.')).toBeTruthy();
	expect(screen.queryByRole('button', { name: 'Stop the coordinator' })).toBeNull();
	expect(screen.queryByText('The coordinator is thinking')).toBeNull();
});

it.each(['explicit', 'inferred'] as const)('keeps a joined to-do and attachment above the right thread action with an %s ID through finish and settlement', async (mode) => {
	const first = makeTodo({ id: 'todo_aaaaaaaa', title: 'Add invoices to billing', description: '' });
	const second = makeTodo({ id: 'todo_bbbbbbbb', title: 'Make the invoice preview taller', description: '' });
	const nextThread = session({ ...threads[0], id: 'thread_2', title: 'Fill the invoice preview' });
	api.sessions.mockResolvedValueOnce({ sessions: [...threads, nextThread] });
	api.spaceTodos.mockResolvedValue({ todos: [first, second] });
	if (mode === 'explicit') api.startSpaceTodo.mockResolvedValueOnce({ todo: { ...first, status: 'in_progress' }, submissionId: 'first' });
	api.startSpaceTodo.mockResolvedValueOnce({ todo: { ...second, status: 'in_progress' }, submissionId: 'second' });
	const { publish } = coordinatorConversation();
	renderWithRouter(() => <Outlet />, '/projects/space_1');
	const handOff = async (todo: SpaceTodo) => {
		await userEvent.click(await screen.findByRole('button', { name: `Actions for ${todo.title}` }));
		await userEvent.click(await screen.findByRole('menuitem', { name: 'Hand to the coordinator' }));
		await screen.findByText(`Waiting for the coordinator to pick up “${todo.title}”`);
	};
	const userMessage = (todo: SpaceTodo, submissionId: string): FlueConversationMessage => ({
		id: `user-${submissionId}`, role: 'user', purpose: 'user', display: 'visible', submissionId,
		parts: [{ type: 'text', state: 'done', text: todoStartMessage(todo) }],
	});
	const u1 = userMessage(first, 'first');
	const firstText = mode === 'explicit' ? todoStartMessage(first) : first.title;
	u1.parts = [{ type: 'text', state: 'done', text: firstText }];
	const u2 = userMessage(second, 'second');
	u2.parts.push({ type: 'file', mediaType: 'image/png', filename: 'preview.png', url: '/preview.png' });
	const reply: FlueConversationMessage = {
		id: 'reply', role: 'assistant', purpose: 'assistant', display: 'visible', submissionId: 'first',
		metadata: { startedAt: 42 },
		parts: [{ type: 'dynamic-tool', toolName: 'start_thread', toolCallId: 'c1', state: 'output-available', input: mode === 'explicit' ? { todo_id: '[todo:aaaaaaaa]' } : {}, output: 'Started [id:thread_1]' }],
	};
	if (mode === 'explicit') await handOff(first);
	await publish([u1, reply]);
	await handOff(second);
	const rejected: FlueConversationPart = {
		type: 'dynamic-tool', toolName: 'start_thread', toolCallId: 'wrong-brief', state: 'output-error',
		input: { todo_id: second.id, title: 'Start the billing work again', request: first.title }, errorText: 'Request is not the user’s words for this to-do',
	};
	const earlierCalls = mode === 'explicit' ? [...reply.parts, rejected] : reply.parts;
	const tool = { type: 'dynamic-tool', toolName: 'start_thread', toolCallId: 'c2', state: 'input-available', input: { ...(mode === 'explicit' ? { todo_id: second.id } : {}), title: nextThread.title } } as const;
	const resolved = { ...tool, state: 'output-available', output: { output: 'Started [id:thread_2]', todoId: second.id } } as const;
	await publish([u1, { ...reply, parts: [...earlierCalls, mode === 'explicit' ? tool : resolved] }, u2]);
	const dock = within(screen.getByRole('complementary', { name: 'Coordinator' }));
	const brief1 = dock.getByText(firstText);
	const row1 = dock.getByRole('article', { name: threads[0].title });
	const brief2 = dock.getByText(todoStartMessage(second));
	const image = dock.getByRole('button', { name: 'Open preview.png' });
	const before = (node: Node, other: Node) => expect(node.compareDocumentPosition(other) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
	before(brief1, row1);
	before(row1, image);
	before(image, brief2);
	before(brief2, dock.getByText(nextThread.title));
	if (mode === 'explicit') {
		expect(dock.getByText('Starting')).toBeTruthy();
		before(dock.getByText('Could not start “Start the billing work again”'), image);
	}

	const answered: FlueConversationMessage = { ...reply, parts: [...earlierCalls, resolved, { type: 'text', state: 'done', text: 'Both threads are underway.' }] };
	const assertFinalOrder = () => {
		const row2 = dock.getByRole('article', { name: nextThread.title });
		expect(dock.getByText(todoStartMessage(second))).toBe(brief2);
		before(row1, image);
		if (mode === 'explicit') before(dock.getByText('Could not start “Start the billing work again”'), image);
		before(image, brief2);
		before(brief2, row2);
		before(row2, dock.getByText('Both threads are underway.'));
		expect(dock.queryByText('Starting')).toBeNull();
	};
	await publish([u1, answered, u2]);
	assertFinalOrder();
	const finished = { ...answered, metadata: { ...reply.metadata, completedAt: 84, usage: {} } };
	await publish([u1, finished, u2]);
	assertFinalOrder();
	const hostSettled: FlueConversationSettlement = { submissionId: 'first', outcome: 'completed' };
	await publish([u1, finished, u2], [hostSettled]);
	assertFinalOrder();
	await publish([u1, finished, u2], [
		hostSettled,
		{ submissionId: 'second', outcome: 'completed', answeredBySubmissionId: 'first' },
	]);
	assertFinalOrder();
});

it.each([
	{ outcome: 'failed', error: { message: 'The provider could not render the reply' }, text: 'The coordinator failed while working on “Backlog item”: The provider could not render the reply' },
	{ outcome: 'aborted', error: undefined, text: 'The coordinator stopped while working on “Backlog item”.' },
] as const)('explains an accepted handoff that settled $outcome without a transcript marker, then gives way to the marker', async ({ outcome, error, text }) => {
	const item = makeTodo({ id: 'todo_open', title: 'Backlog item' });
	const assigned = { ...item, status: 'in_progress', assignee: 'coordinator', updatedAt: '2026-10-04T00:00:00Z' } as const;
	api.spaceTodos.mockResolvedValue({ todos: [item] });
	api.startSpaceTodo.mockImplementationOnce(async () => {
		api.spaceTodos.mockResolvedValue({ todos: [assigned] });
		return { todo: assigned, submissionId: 'handoff' };
	});
	const { publish } = coordinatorConversation();
	renderWithRouter(() => <Outlet />, '/projects/space_1');
	await userEvent.click(await screen.findByRole('button', { name: 'Actions for Backlog item' }));
	await userEvent.click(await screen.findByRole('menuitem', { name: 'Hand to the coordinator' }));
	await screen.findByText('Waiting for the coordinator to pick up “Backlog item”');
	const status = within(screen.getByRole('navigation', { name: 'Where you are' })).getByTitle('Coordinating');
	expect(status.textContent).toBe('Coordinating');
	expect(status.querySelector('svg.icon-loader')?.getAttribute('aria-hidden')).toBe('true');
	const marker = (id: string, body: string): FlueConversationMessage => ({
		id: `entry_submission_${outcome === 'aborted' ? 'aborted' : 'interrupted'}_${id}`,
		role: 'system', purpose: 'advisory', display: 'diagnostic', settlement: { outcome },
		...(outcome === 'aborted' ? { signal: { attributes: { submissionId: id, kind: 'dispatch', reason: 'aborted' } } } : { submissionId: id }),
		parts: [{ type: 'text', state: 'done', text: body }],
	});
	const unrelated = marker('unrelated', 'The runtime explained another submission.');
	const settlements = [{ submissionId: 'handoff', outcome, error }];
	await publish([unrelated], settlements);
	expect(screen.getByRole('alert').textContent).toContain(text);
	expect(screen.queryByText('Waiting for the coordinator to pick up “Backlog item”')).toBeNull();
	expect(screen.getByRole('button', { name: 'Try again' }).hasAttribute('disabled')).toBe(true);
	await publish([unrelated, marker('handoff', 'The runtime explained the outcome.')], settlements);
	expect(screen.getAllByText('The runtime explained the outcome.')).toHaveLength(1);
	expect(screen.queryByText(text)).toBeNull();
});

it('blocks dock retry while the same to-do is starting a thread, even if the board is remounted', async () => {
	const item = makeTodo({ id: 'todo_open', title: 'Backlog item' });
	const starting = later<Awaited<ReturnType<typeof api.startSpaceTodo>>>();
	api.spaceTodos.mockResolvedValue({ todos: [item] });
	api.startSpaceTodo.mockRejectedValueOnce(new Error('Could not connect')).mockReturnValueOnce(starting.promise);
	coordinatorConversation();
	renderWithRouter(() => <Outlet />, '/projects/space_1');
	const action = 'Actions for Backlog item';
	await userEvent.click(await screen.findByRole('button', { name: action }));
	await userEvent.click(await screen.findByRole('menuitem', { name: 'Hand to the coordinator' }));
	const retry = await screen.findByRole('button', { name: 'Try again' });
	expect(retry.hasAttribute('disabled')).toBe(false);
	await userEvent.click(screen.getByRole('button', { name: action }));
	await userEvent.click(await screen.findByRole('menuitem', { name: 'Start a thread' }));
	await waitFor(() => expect(retry.hasAttribute('disabled')).toBe(true));
	await userEvent.click(retry);
	expect(api.startSpaceTodo.mock.calls).toEqual([['space_1', item.id, 'coordinator'], ['space_1', item.id, 'thread']]);
	await userEvent.click(screen.getByRole('tab', { name: 'Activity' }));
	expect(retry.hasAttribute('disabled')).toBe(true);
	await userEvent.click(screen.getByRole('tab', { name: 'Board' }));
	expect(screen.getByRole('button', { name: action }).hasAttribute('disabled')).toBe(true);
	await act(() => starting.reject(new Error('Could not start the thread')));
	await waitFor(() => expect(retry.hasAttribute('disabled')).toBe(false));
});

it('disables dock retry through attachment upload and editing, retries the saved to-do, and disables retry when it is done', async () => {
	const item = makeTodo({ id: 'todo_open', title: 'Backlog item' });
	api.spaceTodos.mockResolvedValue({ todos: [item] });
	api.startSpaceTodo.mockRejectedValueOnce(new Error('Could not connect')).mockRejectedValueOnce(new Error('Could not connect'));
	const upload = later<Awaited<ReturnType<typeof api.attachToProject>>>();
	api.attachToProject.mockReturnValueOnce(upload.promise);
	const patch = later<SpaceTodo>();
	api.editSpaceTodo.mockReturnValueOnce(patch.promise);
	coordinatorConversation();
	renderWithRouter(() => <Outlet />, '/projects/space_1');
	await userEvent.click(await screen.findByRole('button', { name: 'Actions for Backlog item' }));
	await userEvent.click(await screen.findByRole('menuitem', { name: 'Hand to the coordinator' }));
	const retryButton = await screen.findByRole('button', { name: 'Try again' });
	const card = within(screen.getByRole('article', { name: 'Backlog item' }));
	await userEvent.click(card.getByRole('button', { name: /Backlog item Preserve/ }));
	const dialog = await screen.findByRole('dialog', { name: 'Edit to-do' });
	const edit = within(dialog);
	await userEvent.clear(edit.getByRole('textbox', { name: 'Title' }));
	await userEvent.type(edit.getByRole('textbox', { name: 'Title' }), 'Revised brief');
	await userEvent.upload(dialog.querySelector<HTMLInputElement>('input[type=file]')!, new File(['Updated'], 'details.txt', { type: 'text/plain' }));
	await userEvent.click(edit.getByRole('button', { name: 'Save' }));
	expect(api.attachToProject).toHaveBeenCalledTimes(1);
	expect(api.editSpaceTodo).not.toHaveBeenCalled();
	expect(retryButton.hasAttribute('disabled')).toBe(true);
	await userEvent.click(retryButton);
	expect(api.startSpaceTodo).toHaveBeenCalledTimes(1);

	// Leaving the board does not lose the save in progress or make dock retry available.
	await userEvent.click(screen.getByRole('tab', { name: 'Activity' }));
	expect(retryButton.hasAttribute('disabled')).toBe(true);
	const attachment = { name: 'details.txt', path: 'details.txt', kind: 'Text', size: 7 };
	await act(() => upload.resolve({ ...attachment, text: 'Updated', cut: null }));
	expect(api.editSpaceTodo).toHaveBeenCalledWith('space_1', item.id, { title: 'Revised brief', description: item.description, attachments: [attachment] });
	expect(retryButton.hasAttribute('disabled')).toBe(true);
	const saved = { ...item, title: 'Revised brief', updatedAt: '2026-10-04T00:00:00Z', attachments: [attachment] };
	api.spaceTodos.mockResolvedValue({ todos: [saved] });
	await act(() => patch.resolve(saved));
	await waitFor(() => expect(retryButton.hasAttribute('disabled')).toBe(false));
	await userEvent.click(retryButton);
	expect(await screen.findByText('Could not hand off “Revised brief”: Could not connect')).toBeTruthy();
	expect(api.startSpaceTodo).toHaveBeenCalledTimes(2);
	await userEvent.click(screen.getByRole('tab', { name: 'Board' }));
	await userEvent.click(await screen.findByRole('button', { name: 'Actions for Revised brief' }));
	await userEvent.click(await screen.findByRole('menuitem', { name: 'Mark done' }));
	await waitFor(() => expect(screen.getByRole('button', { name: 'Try again' }).hasAttribute('disabled')).toBe(true));
});

describe('the To do column on the project board', () => {
	it('lists open to-dos and those waiting on the coordinator, and counts the done ones', async () => {
		const onOpenCoordinator = vi.fn();
		renderWithRouter(() => (
			<ProjectBoard
				space={space}
				threads={threads}
				todos={[
					makeTodo({ id: 'todo_open', title: 'Backlog item' }),
					makeTodo({ id: 'todo_coord', title: 'Handed over', status: 'in_progress', assignee: 'coordinator' }),
					makeTodo({ id: 'todo_thread', title: 'Being worked', status: 'in_progress', assignee: 'thread', threads: 1 }),
					makeTodo({ id: 'todo_done', title: 'Shipped', status: 'done', threads: 1 }),
				]}
				onNewThread={() => undefined}
				onOpenCoordinator={onOpenCoordinator}
				onHandTodo={() => undefined}
			/>
		));
		const column = await screen.findByRole('region', { name: 'To do' });
		expect(within(column).getByText('Backlog item')).toBeTruthy();
		expect(within(column).getByText('Handed over')).toBeTruthy();
		expect(within(column).queryByText('Being worked')).toBeNull();
		expect(within(column).queryByText('Shipped')).toBeNull();
		expect(within(column).getByText('1 done')).toBeTruthy();
		await userEvent.click(within(column).getByRole('button', { name: 'With the coordinator' }));
		expect(onOpenCoordinator).toHaveBeenCalledTimes(1);
	});

	it('creates work only from To do; the thread-state columns have no add button', async () => {
		renderWithRouter(() => <ProjectBoard space={space} threads={threads} todos={[]} onNewThread={() => undefined} onOpenCoordinator={() => undefined} onHandTodo={() => undefined} />);
		const todo = await screen.findByRole('region', { name: 'To do' });
		expect(within(todo).getByRole('button', { name: 'New to-do' })).toBeTruthy();
		for (const name of ['Needs you', 'Working', 'Ready for review', 'Done']) {
			const column = screen.getByRole('region', { name });
			expect(within(column).queryByRole('button', { name: /^New / })).toBeNull();
		}
	});

	it('adds a to-do, and starts one as a thread or hands it to the coordinator', async () => {
		const onHandTodo = vi.fn();
		renderWithRouter(() => (
			<ProjectBoard space={space} threads={threads} todos={[makeTodo({ id: 'todo_open', title: 'Backlog item' })]} onNewThread={() => undefined} onOpenCoordinator={() => undefined} onHandTodo={onHandTodo} />
		));
		const column = await screen.findByRole('region', { name: 'To do' });

		await userEvent.click(within(column).getByRole('button', { name: 'New to-do' }));
		await userEvent.type(await screen.findByRole('textbox', { name: 'Title' }), 'Write the docs');
		await userEvent.type(screen.getByRole('textbox', { name: 'Description' }), 'For the new CLI');
		await userEvent.click(screen.getByRole('button', { name: 'Add to-do' }));
		await waitFor(() => expect(api.createSpaceTodo).toHaveBeenCalledWith('space_1', { title: 'Write the docs', description: 'For the new CLI', attachments: [], threadModel: null, repos: [], runOn: 'sandbox' }));

		await userEvent.click(within(column).getByRole('button', { name: 'Actions for Backlog item' }));
		await userEvent.click(await screen.findByRole('menuitem', { name: 'Hand to the coordinator' }));
		expect(onHandTodo).toHaveBeenCalledExactlyOnceWith('todo_open');

		await userEvent.click(within(column).getByRole('button', { name: 'Actions for Backlog item' }));
		await userEvent.click(await screen.findByRole('menuitem', { name: 'Start a thread' }));
		await waitFor(() => expect(api.startSpaceTodo).toHaveBeenCalledWith('space_1', 'todo_open', 'thread'));
	});

	it('shows the initial message and attachments immediately when starting a thread from a to-do', async () => {
		const handingBrief = [
			'Prorate mid-cycle plan changes',
			'<attachment name="plan-change.png" path="plan-change.png" kind="PNG image" size="2048" library="project">\nAn image.\n</attachment>',
			'<attachment name="proration-rules.md" path="proration-rules.md" kind="Markdown" size="120" library="project">\n# Rules\n</attachment>',
		].join('\n\n');
		const item = makeTodo({
			id: 'todo_start_thread',
			title: 'Prorate mid-cycle plan changes',
			attachments: [
				{ name: 'plan-change.png', path: 'plan-change.png', kind: 'PNG image', size: 2048 },
				{ name: 'proration-rules.md', path: 'proration-rules.md', kind: 'Markdown', size: 120 },
			],
		});
		const startedThread = session({
			id: 'thread_started',
			spaceId: 'space_1',
			title: 'Prorate mid-cycle plan changes',
			working: true,
			status: 'stopped',
			threadState: 'working',
			brief: null,
			handingBrief,
		});
		api.spaceTodos.mockResolvedValue({ todos: [item] });
		api.startSpaceTodo.mockResolvedValueOnce({
			todo: { ...item, status: 'in_progress', assignee: 'thread', threads: 1 },
			thread: startedThread,
		});
		api.session.mockResolvedValue({ ...startedThread, handingBrief: null });
		coordinatorConversation();
		renderWithRouter(() => <Outlet />, '/projects/space_1', StartedThreadRoute);

		await userEvent.click(await screen.findByRole('button', { name: 'Actions for Prorate mid-cycle plan changes' }));
		await userEvent.click(await screen.findByRole('menuitem', { name: 'Start a thread' }));

		expect(await screen.findByText('Prorate mid-cycle plan changes')).toBeTruthy();
		expect(screen.getByRole('img', { name: 'plan-change.png' }).getAttribute('src')).toBe('/api/spaces/space_1/file?path=plan-change.png');
		expect(screen.getByText('proration-rules.md')).toBeTruthy();
		expect(screen.getByText('Preparing the response')).toBeTruthy();
	});

	it("attaches files to a to-do in the project's Library, shows them on its card, and lets an edit drop one", async () => {
		renderWithRouter(() => (
			<ProjectBoard
				space={space}
				threads={threads}
				todos={[
					makeTodo({
						id: 'todo_files',
						title: 'Fix the toolbar',
						attachments: [
							{ name: 'toolbar.png', path: 'toolbar.png', kind: 'PNG image', size: 2048 },
							{ name: 'notes.md', path: 'notes.md', kind: 'Markdown', size: 120 },
						],
					}),
				]}
				onNewThread={() => undefined}
				onOpenCoordinator={() => undefined}
				onHandTodo={() => undefined}
			/>
		));
		const column = await screen.findByRole('region', { name: 'To do' });
		expect(within(column).getByText('2 files')).toBeTruthy();

		await userEvent.click(within(column).getByRole('button', { name: 'New to-do' }));
		await userEvent.type(await screen.findByRole('textbox', { name: 'Title' }), 'Read the log');
		const picker = document.querySelector<HTMLInputElement>('input[type="file"]')!;
		await userEvent.upload(picker, new File(['hello'], 'crash.log', { type: 'text/plain' }));
		expect(await screen.findByText('crash.log')).toBeTruthy();
		await userEvent.click(screen.getByRole('button', { name: 'Add to-do' }));
		await waitFor(() =>
			expect(api.createSpaceTodo).toHaveBeenCalledWith('space_1', { title: 'Read the log', description: '', attachments: [{ name: 'crash.log', path: 'crash.log', kind: 'Text', size: 5 }], threadModel: null, repos: [], runOn: 'sandbox' }),
		);
		expect(api.attachToProject).toHaveBeenCalledTimes(1);

		await userEvent.click(within(column).getAllByRole('button', { name: /Fix the toolbar/ })[0]!);
		// A saved picture shows as its thumbnail from the Library, a document as its chip.
		expect((await screen.findByRole('img', { name: 'toolbar.png' })).getAttribute('src')).toBe('/api/spaces/space_1/file?path=toolbar.png');
		expect(screen.queryByRole('img', { name: 'notes.md' })).toBeNull();
		await userEvent.click(await screen.findByRole('button', { name: 'Remove notes.md' }));
		await userEvent.click(screen.getByRole('button', { name: 'Save' }));
		await waitFor(() =>
			expect(api.editSpaceTodo).toHaveBeenCalledWith('space_1', 'todo_files', {
				title: 'Fix the toolbar',
				description: 'Preserve return URL after login.',
				attachments: [{ name: 'toolbar.png', path: 'toolbar.png', kind: 'PNG image', size: 2048 }],
			}),
		);
		expect(api.attachToProject).toHaveBeenCalledTimes(1);
	});

	describe('saves in the background', () => {
		/** The board as the project page draws it: from the to-do list the server keeps. */
		function LiveBoard() {
			const { todos } = useSpaceTodos('space_1');
			return <ProjectBoard space={space} threads={threads} todos={todos} onNewThread={() => undefined} onOpenCoordinator={() => undefined} onHandTodo={() => undefined} />;
		}

		it('edits a to-do without resending its delisted model', async () => {
			const threadModel = { model: 'openrouter/test/delisted#sort=latency', reasoning: 'low' } as const;
			const item = makeTodo({ threadModel });
			api.spaceTodos.mockResolvedValue({ todos: [item] });
			api.editSpaceTodo.mockImplementationOnce(async (_spaceId, _todoId, change) => {
				if (Object.hasOwn(change, 'threadModel')) throw new Error('Unknown model');
				return { ...item, ...change, updatedAt: '2026-10-04T00:00:00Z' };
			});
			renderWithRouter(() => <LiveBoard />);
			await userEvent.click(await screen.findByRole('button', { name: /^Fix OAuth redirect/ }));
			const edit = within(await screen.findByRole('dialog', { name: 'Edit to-do' }));
			const picker = edit.getByRole('button', { name: /^Main thread model/ });
			await userEvent.click(picker);
			await userEvent.click(await screen.findByRole('combobox', { name: 'Search models' }));
			expect(await screen.findByText('No models match.')).toBeTruthy();
			await userEvent.keyboard('{Escape}');
			expect(picker.textContent).toContain('openrouter/test/delisted');
			const title = edit.getByRole('textbox', { name: 'Title' });
			await userEvent.clear(title);
			await userEvent.type(title, 'Tidy the redirect');
			await userEvent.click(edit.getByRole('button', { name: 'Save' }));
			await waitFor(() => expect(api.editSpaceTodo).toHaveBeenCalledWith('space_1', item.id, { title: 'Tidy the redirect', description: item.description, attachments: [] }));
			await userEvent.click(await screen.findByRole('button', { name: /^Tidy the redirect/ }));
			expect(within(await screen.findByRole('dialog', { name: 'Edit to-do' })).getByRole('button', { name: /^Main thread model/ }).textContent).toContain('openrouter/test/delisted');
		});

		it('sets a model and effort when adding a to-do, then reopens and clears the saved choice', async () => {
			const model: ModelInfo = { id: 'openrouter/test/model', name: 'Compact model', vendor: 'Test', description: '', createdAt: 0, contextLength: 128000, maxOutput: null, price: { input: 1, output: 2 }, vision: false, reasoning: ['low', 'high'], defaultReasoning: 'high' };
			api.models.mockResolvedValueOnce({ models: [model], default: model.id });
			renderWithRouter(() => <LiveBoard />);
			await userEvent.click(await screen.findByRole('button', { name: 'New to-do' }));
			await userEvent.type(screen.getByRole('textbox', { name: 'Title' }), 'Pick a model');
			const trigger = screen.getByRole('button', { name: /^Main thread model/ });
			expect(trigger.textContent).toContain('Project default');
			await userEvent.click(trigger);
			await userEvent.click(await screen.findByRole('option', { name: /Compact model/ }));
			fireEvent.change(screen.getByRole('slider', { name: 'Thinking' }), { target: { value: '0' } });
			await userEvent.keyboard('{Escape}');
			expect(trigger.textContent).toContain('Compact model');
			await userEvent.click(screen.getByRole('button', { name: 'Add to-do' }));
			await waitFor(() => expect(api.createSpaceTodo).toHaveBeenCalledWith('space_1', expect.objectContaining({ threadModel: { model: model.id, reasoning: 'low' } })));
			await userEvent.click(await screen.findByRole('button', { name: /^Pick a model/ }));
			const edit = within(await screen.findByRole('dialog', { name: 'Edit to-do' }));
			expect(edit.getByRole('button', { name: /^Main thread model/ }).textContent).toContain('Compact model');
			await userEvent.click(edit.getByRole('button', { name: 'Use project default' }));
			expect(edit.getByRole('button', { name: /^Main thread model/ }).textContent).toContain('Project default');
			await userEvent.click(edit.getByRole('button', { name: 'Save' }));
			await waitFor(() => expect(api.editSpaceTodo).toHaveBeenCalledWith('space_1', 'todo_new', expect.objectContaining({ threadModel: null })));
		});

		it('tags a to-do with repositories from its chip, shows them on its card, and clears them back to Anton picking', async () => {
			renderWithRouter(() => <LiveBoard />);
			await userEvent.click(await screen.findByRole('button', { name: 'New to-do' }));
			await userEvent.type(screen.getByRole('textbox', { name: 'Title' }), 'Fix both ends');
			const chip = screen.getByRole('button', { name: 'Repositories: Anton picks' });
			expect(chip.textContent).toContain('Anton picks');
			await userEvent.click(chip);
			// The menu stays open, so several can be ticked; they keep the project's order.
			await userEvent.click(await screen.findByRole('menuitemcheckbox', { name: 'acme/web' }));
			await userEvent.click(screen.getByRole('menuitemcheckbox', { name: 'acme/api' }));
			expect(screen.getByRole('menuitemcheckbox', { name: 'acme/api' }).getAttribute('aria-checked')).toBe('true');
			await userEvent.keyboard('{Escape}');
			expect(screen.getByRole('button', { name: 'Repositories: acme/api, acme/web' }).textContent).toContain('2 repositories');
			await userEvent.click(screen.getByRole('button', { name: 'Add to-do' }));
			await waitFor(() => expect(api.createSpaceTodo).toHaveBeenCalledWith('space_1', expect.objectContaining({ title: 'Fix both ends', repos: ['p1', 'p2'] })));
			const column = await screen.findByRole('region', { name: 'To do' });
			expect(within(column).getByText('api, web')).toBeTruthy();

			await userEvent.click(await screen.findByRole('button', { name: /^Fix both ends/ }));
			const edit = within(await screen.findByRole('dialog', { name: 'Edit to-do' }));
			await userEvent.click(edit.getByRole('button', { name: 'Repositories: acme/api, acme/web' }));
			await userEvent.click(await screen.findByRole('menuitem', { name: 'Let Anton pick' }));
			await userEvent.click(edit.getByRole('button', { name: 'Save' }));
			await waitFor(() => expect(api.editSpaceTodo).toHaveBeenCalledWith('space_1', 'todo_new', expect.objectContaining({ repos: [] })));
		});

		it('lets a to-do choose Run on This server or Sandbox, shows it on the card, and hides the option when host is unavailable', async () => {
			renderWithRouter(() => <LiveBoard />);
			await userEvent.click(await screen.findByRole('button', { name: 'New to-do' }));
			await userEvent.type(screen.getByRole('textbox', { name: 'Title' }), 'Inspect local socket');
			const chip = await screen.findByRole('button', { name: 'Run on: Sandbox' });
			expect(chip.textContent).toContain('Sandbox');
			await userEvent.click(chip);
			expect((await screen.findByRole('menuitemradio', { name: /Sandbox · Modal/ })).getAttribute('aria-checked')).toBe('true');
			expect(screen.getByText(/not isolated from that machine/)).toBeTruthy();
			await userEvent.click(screen.getByRole('menuitemradio', { name: 'This server' }));
			expect(screen.getByRole('button', { name: 'Run on: This server' }).textContent).toContain('This server');
			await userEvent.click(screen.getByRole('button', { name: 'Add to-do' }));
			await waitFor(() => expect(api.createSpaceTodo).toHaveBeenCalledWith('space_1', expect.objectContaining({ title: 'Inspect local socket', runOn: 'host' })));
			const column = await screen.findByRole('region', { name: 'To do' });
			expect(within(column).getByText('This server')).toBeTruthy();

			await userEvent.click(await screen.findByRole('button', { name: /^Inspect local socket/ }));
			const edit = within(await screen.findByRole('dialog', { name: 'Edit to-do' }));
			await userEvent.click(edit.getByRole('button', { name: 'Run on: This server' }));
			await userEvent.click(await screen.findByRole('menuitemradio', { name: /Sandbox · Modal/ }));
			await userEvent.click(edit.getByRole('button', { name: 'Save' }));
			await waitFor(() => expect(api.editSpaceTodo).toHaveBeenCalledWith('space_1', 'todo_new', expect.objectContaining({ runOn: 'sandbox' })));
		});

		it('hides the Run on option when every task already runs locally', async () => {
			api.runners.mockResolvedValue({ sandbox: 'local', host: false });
			renderWithRouter(() => <LiveBoard />);
			await userEvent.click(await screen.findByRole('button', { name: 'New to-do' }));
			await screen.findByRole('textbox', { name: 'Title' });
			await waitFor(() => expect(api.runners).toHaveBeenCalled());
			expect(screen.queryByRole('button', { name: /^Run on:/ })).toBeNull();
		});

		it('shows a new to-do the moment it is added, then the saved one in its place, once', async () => {
			const saved = makeTodo({ id: 'todo_new', title: 'Write the docs', description: '' });
			const create = later<SpaceTodo>();
			api.createSpaceTodo.mockReturnValueOnce(create.promise);
			renderWithRouter(() => <LiveBoard />);
			const column = await screen.findByRole('region', { name: 'To do' });
			await userEvent.click(within(column).getByRole('button', { name: 'New to-do' }));
			await userEvent.type(await screen.findByRole('textbox', { name: 'Title' }), 'Write the docs');
			await userEvent.click(screen.getByRole('button', { name: 'Add to-do' }));

			// The dialog is gone and the card is up while the server has not answered.
			expect(screen.queryByRole('dialog')).toBeNull();
			expect(within(column).getByText('Write the docs')).toBeTruthy();
			expect(within(column).getByText('Saving…')).toBeTruthy();

			api.spaceTodos.mockResolvedValue({ todos: [saved] });
			create.resolve(saved);
			await waitFor(() => expect(within(column).queryByText('Saving…')).toBeNull());
			expect(within(column).getAllByText('Write the docs')).toHaveLength(1);
			expect(within(column).getByRole('button', { name: 'Actions for Write the docs' }).hasAttribute('disabled')).toBe(false);
		});

		it('keeps a to-do the server refused, and saves it on Retry', async () => {
			api.createSpaceTodo.mockRejectedValueOnce(new Error('Network down'));
			renderWithRouter(() => <LiveBoard />);
			const column = await screen.findByRole('region', { name: 'To do' });
			await userEvent.click(within(column).getByRole('button', { name: 'New to-do' }));
			await userEvent.type(await screen.findByRole('textbox', { name: 'Title' }), 'Flaky one');
			await userEvent.click(screen.getByRole('button', { name: 'Add to-do' }));

			expect(await within(column).findByText(/Not saved: Network down/)).toBeTruthy();
			await userEvent.click(within(column).getByRole('button', { name: 'Retry' }));
			await waitFor(() => expect(api.createSpaceTodo).toHaveBeenCalledTimes(2));
			await waitFor(() => expect(within(column).queryByRole('alert')).toBeNull());
			expect(within(column).getByText('Flaky one')).toBeTruthy();
		});

		it('marks done and deletes at once, and puts a card back when the server refuses', async () => {
			api.spaceTodos.mockResolvedValue({ todos: [makeTodo({ id: 'todo_a', title: 'First' }), makeTodo({ id: 'todo_b', title: 'Second' })] });
			const done = later<SpaceTodo>();
			api.editSpaceTodo.mockReturnValueOnce(done.promise);
			api.deleteSpaceTodo.mockRejectedValueOnce(new Error('Locked'));
			renderWithRouter(() => <LiveBoard />);
			const column = await screen.findByRole('region', { name: 'To do' });
			await within(column).findByText('First');

			await userEvent.click(within(column).getByRole('button', { name: 'Actions for First' }));
			await userEvent.click(await screen.findByRole('menuitem', { name: 'Mark done' }));
			expect(within(column).queryByText('First')).toBeNull();
			expect(within(column).getByText('1 done')).toBeTruthy();
			expect(api.editSpaceTodo).toHaveBeenCalledWith('space_1', 'todo_a', { status: 'done' });

			await userEvent.click(within(column).getByRole('button', { name: 'Actions for Second' }));
			await userEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
			// Gone at once, then back with the reason when the delete fails.
			expect(await within(column).findByText(/Change not saved: Locked/)).toBeTruthy();
			expect(within(column).getByText('Second')).toBeTruthy();

			api.spaceTodos.mockResolvedValue({ todos: [makeTodo({ id: 'todo_a', title: 'First', status: 'done' }), makeTodo({ id: 'todo_b', title: 'Second' })] });
			done.resolve(makeTodo({ id: 'todo_a', title: 'First', status: 'done', updatedAt: '2026-10-04T00:00:00Z' }));
			await waitFor(() => expect(within(column).getByText('1 done')).toBeTruthy());
			expect(within(column).queryByText('First')).toBeNull();
		});
	});

	it('offers a to-do on an empty project', async () => {
		renderWithRouter(() => <ProjectBoard space={space} threads={[]} todos={[]} onNewThread={() => undefined} onOpenCoordinator={() => undefined} onHandTodo={() => undefined} />);
		await userEvent.click(await screen.findByRole('button', { name: 'New to-do' }));
		expect(await screen.findByRole('textbox', { name: 'Title' })).toBeTruthy();
	});

	it('shows repo and file tooltips on their exact triggers and a model icon popover beside the repo', async () => {
		const model: ModelInfo = {
			id: 'openrouter/anthropic/claude-sonnet-4',
			name: 'Anthropic Claude Sonnet 4',
			vendor: 'Anthropic',
			description: 'Balanced coding model.',
			createdAt: 0,
			contextLength: 200_000,
			maxOutput: 64_000,
			price: { input: 3, output: 15 },
			vision: true,
			reasoning: ['low', 'medium', 'high'],
			defaultReasoning: 'medium',
		};
		api.models.mockResolvedValue({ models: [model], default: model.id });
		renderWithRouter(() => (
			<ProjectBoard
				space={space}
				threads={threads}
				todos={[
					makeTodo({
						id: 'todo_meta',
						title: 'Audit tooltips',
						repos: ['p1', 'p2'],
						threadModel: { model: `${model.id}#via=anthropic`, reasoning: 'high' },
						attachments: [
							{ name: 'before.png', path: 'before.png', kind: 'PNG image', size: 1024 },
							{ name: 'after.png', path: 'after.png', kind: 'PNG image', size: 2048 },
						],
					}),
					makeTodo({
						id: 'todo_delisted',
						title: 'Legacy model task',
						repos: [],
						threadModel: { model: 'openrouter/test/retired#sort=latency', reasoning: null },
					}),
					makeTodo({
						id: 'todo_stale_effort',
						title: 'Stale effort task',
						repos: [],
						threadModel: { model: model.id, reasoning: 'xhigh' },
					}),
				]}
				onNewThread={() => undefined}
				onOpenCoordinator={() => undefined}
				onHandTodo={() => undefined}
			/>
		));

		const column = await screen.findByRole('region', { name: 'To do' });
		const card = within(column).getByRole('article', { name: 'Audit tooltips' });

		// Only the icon shows on the card; the model's name stays inside the popover.
		expect(within(card).queryByText('Claude Sonnet 4')).toBeNull();
		const repoTrigger = within(card).getByText('api, web').closest('[tabindex="0"]') as HTMLElement;
		const filesTrigger = within(card).getByText('2 files').closest('[tabindex="0"]') as HTMLElement;
		expect(repoTrigger.className).toContain('inline-flex');
		expect(filesTrigger.className).toContain('inline-flex');

		await userEvent.hover(repoTrigger);
		await waitFor(() => expect(screen.getByRole('tooltip').textContent).toContain('acme/api\nacme/web'));
		await userEvent.keyboard('{Escape}');
		await waitFor(() => expect(screen.queryByRole('tooltip')).toBeNull());

		await userEvent.hover(filesTrigger);
		await waitFor(() => expect(screen.getByRole('tooltip').textContent).toContain('before.png\nafter.png'));
		await userEvent.keyboard('{Escape}');
		await waitFor(() => expect(screen.queryByRole('tooltip')).toBeNull());

		// Model icon sits right next to the repo trigger in the same row and opens its detail popover on hover without stealing existing focus.
		const modelTrigger = await within(card).findByRole('button', { name: /Main thread model: Claude Sonnet 4, effort High, via anthropic/ });
		expect(modelTrigger.parentElement).toBe(repoTrigger.parentElement);
		filesTrigger.focus();
		expect(document.activeElement).toBe(filesTrigger);
		await userEvent.hover(modelTrigger);
		await waitFor(() => {
			const dialog = screen.getByRole('dialog', { name: 'Claude Sonnet 4 model details' });
			expect(within(dialog).getByText('Claude Sonnet 4')).toBeTruthy();
			expect(within(dialog).getByText('openrouter/anthropic/claude-sonnet-4')).toBeTruthy();
			expect(within(dialog).getByText('High')).toBeTruthy();
			expect(within(dialog).getByText('200K')).toBeTruthy();
			expect(within(dialog).getByText('$3.00 in · $15.00 out per 1M tokens')).toBeTruthy();
			expect(within(dialog).getByText('via anthropic')).toBeTruthy();
			expect(within(dialog).getByText('Balanced coding model.')).toBeTruthy();
		});
		expect(document.activeElement).toBe(filesTrigger);
		await userEvent.unhover(modelTrigger);
		await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Claude Sonnet 4 model details' })).toBeNull());
		expect(document.activeElement).toBe(filesTrigger);

		// Keyboard activation opens the popover, restores focus on Escape, and resumes Tab / Shift+Tab navigation from the trigger.
		modelTrigger.focus();
		await userEvent.keyboard('{Enter}');
		expect(await screen.findByRole('dialog', { name: 'Claude Sonnet 4 model details' })).toBeTruthy();
		expect(modelTrigger.getAttribute('aria-expanded')).toBe('true');
		await userEvent.keyboard('{Escape}');
		await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Claude Sonnet 4 model details' })).toBeNull());
		expect(modelTrigger.getAttribute('aria-expanded')).toBe('false');
		expect(document.activeElement).toBe(modelTrigger);

		await userEvent.keyboard('{Enter}');
		expect(await screen.findByRole('dialog', { name: 'Claude Sonnet 4 model details' })).toBeTruthy();
		await userEvent.tab();
		await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Claude Sonnet 4 model details' })).toBeNull());
		expect(document.activeElement).toBe(filesTrigger);

		modelTrigger.focus();
		await userEvent.keyboard(' ');
		expect(await screen.findByRole('dialog', { name: 'Claude Sonnet 4 model details' })).toBeTruthy();
		await userEvent.tab({ shift: true });
		await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Claude Sonnet 4 model details' })).toBeNull());
		expect(document.activeElement).toBe(repoTrigger);

		// A saved effort the catalog no longer supports falls back to the model's current default.
		const staleCard = within(column).getByRole('article', { name: 'Stale effort task' });
		const staleTrigger = await within(staleCard).findByRole('button', { name: /Main thread model: Claude Sonnet 4, effort Med by default$/ });
		await userEvent.hover(staleTrigger);
		await waitFor(() => {
			const dialog = screen.getByRole('dialog', { name: 'Claude Sonnet 4 model details' });
			expect(within(dialog).getByText('Med by default')).toBeTruthy();
		});
		await userEvent.unhover(staleTrigger);
		await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Claude Sonnet 4 model details' })).toBeNull());

		// A delisted model with no tagged repo still renders its icon and fallback details on hover.
		const delistedCard = within(column).getByRole('article', { name: 'Legacy model task' });
		const delistedTrigger = await within(delistedCard).findByRole('button', { name: /Main thread model: retired, effort The model default, sorted by latency/ });
		await userEvent.hover(delistedTrigger);
		await waitFor(() => {
			const dialog = screen.getByRole('dialog', { name: 'retired model details' });
			expect(within(dialog).getByText('openrouter/test/retired')).toBeTruthy();
			expect(within(dialog).getByText('The model default')).toBeTruthy();
			expect(within(dialog).getByText('sorted by latency')).toBeTruthy();
		});
	});
});

describe('workspace views', () => {
	const listed = [
		...threads,
		session({ id: 'thread_2abcdefgh', spaceId: 'space_1', projectId: 'p2', repo: 'acme/web', title: 'Pricing page', threadState: 'waiting', asking: 'Keep old prices?' }),
	];

	beforeEach(() => {
		api.space.mockResolvedValue(space);
		api.sessions.mockResolvedValue({ sessions: listed });
		api.spaceTodos.mockResolvedValue({ todos: [makeTodo({ id: 'todo_invoice1x', title: 'Invoice emails' })] });
	});

	it('opens Classic by default and List from the address, showing to-dos and threads in the board’s groups', async () => {
		coordinatorConversation();
		renderWithRouter(() => <Outlet />, '/projects/space_1?view=list');
		const table = await screen.findByRole('table', { name: 'Work in Billing' });
		for (const name of [/^To do\s*1$/, /^Needs you\s*1$/, /^Working\s*1$/]) expect(within(table).getByRole('columnheader', { name })).toBeTruthy();
		expect(within(table).getByRole('button', { name: 'Invoice emails' })).toBeTruthy();
		expect(within(table).getByRole('button', { name: 'Pricing page' })).toBeTruthy();
		expect(screen.getByRole('button', { name: 'Workspace view: List' })).toBeTruthy();
		// The project's resources stay a tab away; the first tab is the view's own work.
		const tabs = screen.getByRole('tablist', { name: 'Project views' });
		expect(within(tabs).getByRole('tab', { name: 'List', selected: true })).toBeTruthy();
		await userEvent.click(within(tabs).getByRole('tab', { name: 'Activity' }));
		await waitFor(() => expect(screen.queryByRole('table', { name: 'Work in Billing' })).toBeNull());
		// Picking a view shows its work, not the resource tab left open.
		await userEvent.click(screen.getByRole('button', { name: 'Workspace view: List' }));
		await userEvent.click(await screen.findByRole('menuitemradio', { name: /Classic/ }));
		expect(await screen.findByRole('region', { name: 'To do' })).toBeTruthy();
		expect(within(tabs).getByRole('tab', { name: 'Board', selected: true })).toBeTruthy();
		// The dock header carries no model badge: the composer's picker shows and sets that model.
		const dock = screen.getByRole('complementary', { name: 'Coordinator' });
		const dockBar = within(dock).getByRole('heading', { name: 'Coordinator' }).parentElement as HTMLElement;
		expect(within(dockBar).queryByText('cheap')).toBeNull();
	});

	it('opens a linked view on its work, even when a resource tab was left open', async () => {
		localStorage.setItem('anton.project-panel.space_1', JSON.stringify({ open: false, view: 'files' }));
		coordinatorConversation();
		renderWithRouter(() => <Outlet />, '/projects/space_1?view=list');
		expect(await screen.findByRole('table', { name: 'Work in Billing' })).toBeTruthy();
		expect(within(screen.getByRole('tablist', { name: 'Project views' })).getByRole('tab', { name: 'List', selected: true })).toBeTruthy();
	});

	it("links to the Inbox on this project's rows, counting the unread ones that need you", async () => {
		const ask = (id: string, spaceId: string, read = false): AppNotification => ({ id, kind: 'question', category: 'needs-you', sessionId: id, spaceId, title: id, body: 'Which?', url: '/', createdAt: '2026-12-15T00:00:00Z', read });
		api.notifications.mockResolvedValueOnce({
			notifications: [ask('a', 'space_1'), ask('b', 'space_1'), ask('c', 'space_1', true), ask('d', 'space_2')],
			unread: { 'needs-you': 3, replies: 0, done: 0, failures: 0, sandboxes: 0 },
		});
		coordinatorConversation();
		renderWithRouter(() => <Outlet />, '/projects/space_1');
		const link = await screen.findByRole('link', { name: 'Inbox, 2 need you' });
		expect(link.getAttribute('href')).toBe('/inbox?from=space_1');
	});

	it('opens a linked view on its work even when this tab showed that view before', async () => {
		sessionStorage.setItem('anton.project-origin.space_1', 'list');
		localStorage.setItem('anton.project-panel.space_1', JSON.stringify({ open: false, view: 'files' }));
		coordinatorConversation();
		renderWithRouter(() => <Outlet />, '/projects/space_1?view=list');
		expect(await screen.findByRole('table', { name: 'Work in Billing' })).toBeTruthy();
	});

	it('returns to an explicit List visit on Escape even when Classic is the default', async () => {
		coordinatorConversation();
		renderWithRouter(() => <Outlet />, '/projects/space_1?view=list', ThreadPage);
		await userEvent.click(await screen.findByRole('button', { name: 'Pricing page' }));
		expect((await screen.findByTitle('Back to the list (Esc)')).getAttribute('href')).toBe('/projects/space_1?view=list');
		await userEvent.keyboard('{Escape}');
		expect(await screen.findByRole('table', { name: 'Work in Billing' })).toBeTruthy();
	});

	it('retains the workspace origin when consuming the requested review panel', async () => {
		localStorage.setItem('anton.project-workspace.space_1', JSON.stringify({ version: 1, defaultView: 'list' }));
		const thread = session({ id: 'thread_review', title: 'Review invoices', spaceId: 'space_1', threadState: 'review' });
		coordinatorConversation();
		const router = renderWithRouter(() => <><NextSteps thread={thread} /><Outlet /></>, '/projects/space_1?view=classic', ThreadPage);
		await userEvent.click(await screen.findByRole('button', { name: 'Review' }));
		await screen.findByRole('button', { name: 'Open panel' });
		expect(router.state.location.search).toMatchObject({ panel: 'Changes' });
		await userEvent.click(screen.getByRole('button', { name: 'Open panel' }));
		await waitFor(() => expect(router.state.location.search).not.toHaveProperty('panel'));
		expect(screen.getByTitle('Back to the coordinator (Esc)').getAttribute('href')).toBe('/projects/space_1?view=classic');
	});

	it('keeps the resource tab you left when coming back from a thread, by its back link or the browser', async () => {
		coordinatorConversation();
		const router = renderWithRouter(() => <Outlet />, '/projects/space_1?view=classic');
		const tabs = await screen.findByRole('tablist', { name: 'Project views' });
		await userEvent.click(within(tabs).getByRole('tab', { name: 'Files' }));

		await act(() => router.navigate({ to: '/projects/$spaceId/threads/$threadId', params: { spaceId: 'space_1', threadId: 'thread_1' } }));
		await waitFor(() => expect(screen.queryByRole('tablist', { name: 'Project views' })).toBeNull());
		await act(() => router.navigate({ to: '/projects/$spaceId', params: { spaceId: 'space_1' }, search: { view: 'classic' }, state: RETURN_FROM_THREAD }));
		expect(within(await screen.findByRole('tablist', { name: 'Project views' })).getByRole('tab', { name: 'Files', selected: true })).toBeTruthy();

		await act(() => router.navigate({ to: '/projects/$spaceId/threads/$threadId', params: { spaceId: 'space_1', threadId: 'thread_1' } }));
		await waitFor(() => expect(screen.queryByRole('tablist', { name: 'Project views' })).toBeNull());
		await act(async () => router.history.back());
		expect(within(await screen.findByRole('tablist', { name: 'Project views' })).getByRole('tab', { name: 'Files', selected: true })).toBeTruthy();
	});

	it('shows the project’s slots in use, and filters the board by search and repository', async () => {
		coordinatorConversation();
		renderWithRouter(() => <Outlet />, '/projects/space_1');
		await screen.findByRole('region', { name: 'To do' });
		expect(screen.getByText('1 of 3 slots in use')).toBeTruthy();

		await userEvent.type(screen.getByPlaceholderText('Search the board'), 'pricing');
		expect(within(screen.getByRole('region', { name: 'Needs you' })).getByText('Pricing page')).toBeTruthy();
		expect(within(screen.getByRole('region', { name: 'Working' })).queryByText('Add invoices table')).toBeNull();
		expect(within(screen.getByRole('region', { name: 'To do' })).queryByText('Invoice emails')).toBeNull();
		await userEvent.clear(screen.getByPlaceholderText('Search the board'));

		await userEvent.click(screen.getByRole('button', { name: /^Repository/ }));
		await userEvent.click(await screen.findByRole('menuitem', { name: /^api/ }));
		expect(within(screen.getByRole('region', { name: 'Working' })).getByText('Add invoices table')).toBeTruthy();
		expect(within(screen.getByRole('region', { name: 'Needs you' })).queryByText('Pricing page')).toBeNull();
		// A to-do with no repository tagged is not in any one repository.
		expect(within(screen.getByRole('region', { name: 'To do' })).queryByText('Invoice emails')).toBeNull();

		await userEvent.type(screen.getByPlaceholderText('Search the board'), 'nothing like this');
		await userEvent.click(await screen.findByRole('button', { name: 'Clear filters' }));
		expect(within(screen.getByRole('region', { name: 'To do' })).getByText('Invoice emails')).toBeTruthy();
		expect(within(screen.getByRole('region', { name: 'Needs you' })).getByText('Pricing page')).toBeTruthy();
	});

	it('counts every working thread against the slots, even above a lowered limit', async () => {
		api.space.mockResolvedValue({ ...space, maxParallel: 1 });
		api.sessions.mockResolvedValue({ sessions: [...listed, session({ id: 'thread_3abcdefgh', spaceId: 'space_1', projectId: 'p2', repo: 'acme/web', title: 'Checkout', threadState: 'working', working: true, status: 'running' })] });
		coordinatorConversation();
		renderWithRouter(() => <Outlet />, '/projects/space_1');
		expect(await screen.findByText('2 of 1 slot in use')).toBeTruthy();
	});

	it('groups the board into a lane per repository, and keeps the grouping for the project', async () => {
		coordinatorConversation();
		renderWithRouter(() => <Outlet />, '/projects/space_1');
		await screen.findByRole('region', { name: 'To do' });
		await userEvent.click(screen.getByRole('button', { name: /^Group/ }));
		await userEvent.click(await screen.findByRole('menuitem', { name: 'Repository' }));

		const api_ = await screen.findByRole('region', { name: 'api' });
		expect(within(within(api_).getByRole('group', { name: 'Working' })).getByText('Add invoices table')).toBeTruthy();
		const web = screen.getByRole('region', { name: 'web' });
		expect(within(within(web).getByRole('group', { name: 'Needs you' })).getByText('Pricing page')).toBeTruthy();
		const none = screen.getByRole('region', { name: 'No repository' });
		expect(within(within(none).getByRole('group', { name: 'To do' })).getByText('Invoice emails')).toBeTruthy();
		expect(JSON.parse(localStorage.getItem('anton.project-board.space_1')!)).toEqual({ version: 1, groupBy: 'repo' });
	});

	it('selects board cards and hands the coordinator references to them without sending', async () => {
		const { send } = coordinatorConversation();
		renderWithRouter(() => <Outlet />, '/projects/space_1');
		await screen.findByRole('region', { name: 'To do' });
		await userEvent.click(screen.getByRole('button', { name: 'Select' }));
		const selection = screen.getByRole('region', { name: 'Selection' });
		expect(within(selection).getByRole('button', { name: 'Ask Anton' }).hasAttribute('disabled')).toBe(true);

		await userEvent.click(screen.getByRole('checkbox', { name: 'Select Invoice emails' }));
		await userEvent.click(screen.getByRole('checkbox', { name: 'Select Pricing page' }));
		expect(selection.textContent).toContain('2 selected');
		await userEvent.type(screen.getByPlaceholderText('Search the board'), 'pricing');
		expect(selection.textContent).toContain('1 hidden by the filter');

		await userEvent.click(within(selection).getByRole('button', { name: 'Ask Anton' }));
		const composer = await screen.findByRole('textbox', { name: 'Tell the coordinator what Billing needs' });
		await waitFor(() => expect(composer.textContent).toContain('About these 2 items:'));
		expect(composer.textContent).toContain('- To-do [todo:invoice1] "Invoice emails"');
		expect(composer.textContent).toContain('- Thread [thread_2] "Pricing page"');
		expect(send).not.toHaveBeenCalled();

		await userEvent.click(within(selection).getByRole('button', { name: 'Stop selecting' }));
		expect(screen.queryByRole('region', { name: 'Selection' })).toBeNull();
		expect(screen.queryByRole('checkbox', { name: 'Select Pricing page' })).toBeNull();
		expect(screen.getByRole('button', { name: 'Pricing page: Needs you' })).toBeTruthy();
	});

	it('switches views through the address and opens the bare project in the default you set', async () => {
		coordinatorConversation();
		const router = renderWithRouter(() => <Outlet />, '/projects/space_1');
		await userEvent.click(await screen.findByRole('button', { name: 'Workspace view: Classic' }));
		await userEvent.click(await screen.findByRole('menuitemradio', { name: /List/ }));
		await screen.findByRole('table', { name: 'Work in Billing' });
		expect(router.state.location.search).toEqual({ view: 'list' });
		expect(JSON.parse(localStorage.getItem('anton.project-workspace.space_1') ?? 'null')).toBeNull();
		await userEvent.click(screen.getByRole('button', { name: 'Workspace view: List' }));
		await userEvent.click(await screen.findByRole('menuitem', { name: 'Open Billing in List by default' }));
		expect(JSON.parse(localStorage.getItem('anton.project-workspace.space_1')!)).toEqual({ version: 1, defaultView: 'list' });
		await act(() => router.navigate({ to: '/projects/$spaceId', params: { spaceId: 'space_1' }, search: {} }));
		expect(await screen.findByRole('table', { name: 'Work in Billing' })).toBeTruthy();
		await act(() => router.navigate({ to: '/projects/$spaceId', params: { spaceId: 'space_1' }, search: { view: 'classic' } as never }));
		expect(await screen.findByRole('tablist', { name: 'Project views' })).toBeTruthy();
		expect(screen.queryByRole('table', { name: 'Work in Billing' })).toBeNull();
	});

	it('hands the coordinator exact references to the selection without sending, and counts what the filter hides', async () => {
		localStorage.setItem('anton.project-panel.space_1', JSON.stringify({ open: false, view: 'board' }));
		const { send } = coordinatorConversation();
		renderWithRouter(() => <Outlet />, '/projects/space_1?view=list');
		await userEvent.click(await screen.findByRole('checkbox', { name: 'Select Invoice emails' }));
		await userEvent.click(screen.getByRole('checkbox', { name: 'Select Pricing page' }));
		const selection = screen.getByRole('region', { name: 'Selection' });
		expect(selection.textContent).toContain('2 selected');
		await userEvent.click(screen.getByRole('radio', { name: /^Working/ }));
		expect(selection.textContent).toContain('2 hidden by the filter');
		await userEvent.click(within(selection).getByRole('button', { name: 'Ask Anton' }));
		const composer = await screen.findByRole('textbox', { name: 'Tell the coordinator what Billing needs' });
		await waitFor(() => expect(composer.textContent).toContain('About these 2 items:'));
		expect(composer.textContent).toContain('- To-do [todo:invoice1] "Invoice emails"');
		expect(composer.textContent).toContain('- Thread [thread_2] "Pricing page"');
		expect(send).not.toHaveBeenCalled();
		await userEvent.click(within(selection).getByRole('button', { name: 'Clear the selection' }));
		expect(screen.queryByRole('region', { name: 'Selection' })).toBeNull();
	});

	it('keeps an unsent New thread brief open while Ask Anton fills the coordinator’s composer', async () => {
		coordinatorConversation();
		renderWithRouter(() => <Outlet />, '/projects/space_1?view=list');
		const table = await screen.findByRole('table', { name: 'Work in Billing' });
		await userEvent.click(screen.getAllByRole('button', { name: 'New thread' })[0]!);
		const brief = await screen.findByRole('textbox', { name: /What should this thread do/ });
		await userEvent.type(brief, 'Unsent brief');
		await userEvent.click(within(table).getByRole('checkbox', { name: 'Select Invoice emails' }));
		await userEvent.click(within(screen.getByRole('region', { name: 'Selection' })).getByRole('button', { name: 'Ask Anton' }));
		const composer = await screen.findByRole('textbox', { name: 'Tell the coordinator what Billing needs' });
		await waitFor(() => expect(composer.textContent).toContain('- To-do [todo:invoice1] "Invoice emails"'));
		expect(screen.getByRole('textbox', { name: /What should this thread do/ }).textContent).toContain('Unsent brief');
	});

	it('keeps a to-do the server refused in the List, and saves it on Retry', async () => {
		api.createSpaceTodo.mockRejectedValueOnce(new Error('Network down'));
		coordinatorConversation();
		renderWithRouter(() => <Outlet />, '/projects/space_1?view=list');
		const table = await screen.findByRole('table', { name: 'Work in Billing' });
		await userEvent.click(screen.getByRole('button', { name: 'New to-do' }));
		await userEvent.type(await screen.findByRole('textbox', { name: 'Title' }), 'Flaky one');
		await userEvent.click(screen.getByRole('button', { name: 'Add to-do' }));
		expect(await within(table).findByText(/Not saved: Network down/)).toBeTruthy();
		await userEvent.click(within(table).getByRole('button', { name: 'Retry' }));
		await waitFor(() => expect(api.createSpaceTodo).toHaveBeenCalledTimes(2));
		await waitFor(() => expect(within(table).queryByRole('alert')).toBeNull());
		expect(within(table).getByRole('button', { name: 'Flaky one' })).toBeTruthy();
	});

	it('tells why a List change was refused, and offers Dismiss', async () => {
		api.deleteSpaceTodo.mockRejectedValueOnce(new Error('Locked'));
		coordinatorConversation();
		renderWithRouter(() => <Outlet />, '/projects/space_1?view=list');
		const table = await screen.findByRole('table', { name: 'Work in Billing' });
		await userEvent.click(within(table).getByRole('button', { name: 'Actions for Invoice emails' }));
		await userEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
		expect(await within(table).findByText(/Change not saved: Locked/)).toBeTruthy();
		await userEvent.click(within(table).getByRole('button', { name: 'Dismiss' }));
		expect(within(table).queryByRole('alert')).toBeNull();
		expect(within(table).getByRole('button', { name: 'Invoice emails' })).toBeTruthy();
	});

	it('does not edit a List to-do until the server has saved it', async () => {
		const created = later<SpaceTodo>();
		api.createSpaceTodo.mockReturnValueOnce(created.promise);
		coordinatorConversation();
		renderWithRouter(() => <Outlet />, '/projects/space_1?view=list');
		const table = await screen.findByRole('table', { name: 'Work in Billing' });
		await userEvent.click(screen.getByRole('button', { name: 'New to-do' }));
		await userEvent.type(await screen.findByRole('textbox', { name: 'Title' }), 'Still saving');
		await userEvent.click(screen.getByRole('button', { name: 'Add to-do' }));
		const title = await within(table).findByRole('button', { name: 'Still saving' });
		expect(title.hasAttribute('disabled')).toBe(true);
		const saved = makeTodo({ id: 'todo_saved123', title: 'Still saving' });
		api.spaceTodos.mockResolvedValue({ todos: [makeTodo({ id: 'todo_invoice1x', title: 'Invoice emails' }), saved] });
		await act(() => created.resolve(saved));
		await waitFor(() => expect(within(table).getByRole('button', { name: 'Still saving' }).hasAttribute('disabled')).toBe(false));
		expect(api.editSpaceTodo).not.toHaveBeenCalled();
	});

	it('starts a to-do from its List row with the board’s actions', async () => {
		coordinatorConversation();
		renderWithRouter(() => <Outlet />, '/projects/space_1?view=list');
		await userEvent.click(await screen.findByRole('button', { name: 'Actions for Invoice emails' }));
		await userEvent.click(await screen.findByRole('menuitem', { name: 'Start a thread' }));
		expect(api.startSpaceTodo).toHaveBeenCalledExactlyOnceWith('space_1', 'todo_invoice1x', 'thread');
	});
});

describe('channels', () => {
	const digest: DigestView = {
		settings: { mode: 'off', timeZone: 'UTC', model: null, excluded: [] },
		posts: [], skippedAt: null, nextAt: null, error: null, defaultModel: 'openrouter/test/cheap',
	};
	const channel = (id: string, name: string, groupId: string | null, position: number): Channel => ({ id, spaceId: 'space_1', groupId, name, description: '', position, archivedAt: null, ...PROJECT_DEFAULTS });
	const organized = (homes: Partial<Pick<SpaceChannels, 'threads' | 'todos'>> = {}): SpaceChannels => ({
		groups: [{ id: 'grp_e', spaceId: 'space_1', name: 'Engineering', position: 0 }],
		channels: [channel('ch_b', 'billing', 'grp_e', 0), channel('ch_r', 'roadmap', null, 1)],
		threads: { thread_1: 'ch_b', ...homes.threads },
		todos: { ...homes.todos },
	});
	const listed = [
		...threads,
		session({ id: 'thread_2abcdefgh', spaceId: 'space_1', projectId: 'p2', repo: 'acme/web', title: 'Pricing page', threadState: 'waiting', asking: 'Keep old prices?' }),
	];
	const pickChannel = async (name: RegExp) => {
		// The board's filter comes first; a New thread form has a channel picker of its own.
		await userEvent.click(screen.getAllByRole('button', { name: /^Channel/ })[0]!);
		await userEvent.click(await screen.findByRole('menuitem', { name }));
	};

	beforeEach(() => {
		api.space.mockResolvedValue(space);
		api.sessions.mockResolvedValue({ sessions: listed });
		api.spaceTodos.mockResolvedValue({ todos: [makeTodo({ id: 'todo_invoice1x', title: 'Invoice emails' })] });
		api.spaceChannels.mockResolvedValue(organized());
		api.projectDigest.mockResolvedValue(digest);
		api.configureDigest.mockImplementation(async (_, settings) => ({ ...digest, settings }));
	});

	it('sets the digest schedule and included channels, then skips a manual check without adding a message', async () => {
		coordinatorConversation();
		renderWithRouter(() => <Outlet />, '/projects/space_1?view=channels');
		await userEvent.click(await screen.findByRole('button', { name: 'Digest: Off' }));
		const form = within(await screen.findByRole('dialog', { name: 'Project digest' }));
		await userEvent.click(form.getByRole('radio', { name: 'Daily at 9:00' }));
		await userEvent.click(form.getByRole('button', { name: 'roadmap' }));
		await userEvent.click(form.getByRole('button', { name: 'Save' }));
		expect(api.configureDigest).toHaveBeenCalledWith('space_1', { mode: 'daily', timeZone: expect.any(String), model: null, excluded: ['ch_r'] });
		await userEvent.click(await screen.findByRole('button', { name: 'Digest: Daily at 9:00' }));
		const next = within(await screen.findByRole('dialog', { name: 'Project digest' }));
		expect(next.getByRole('button', { name: /roadmap/ }).getAttribute('aria-pressed')).toBe('false');
		api.postDigest.mockResolvedValueOnce({ ...digest, settings: api.configureDigest.mock.calls.at(-1)![1], skippedAt: Date.now() });
		await userEvent.click(next.getByRole('button', { name: 'Post now' }));
		expect(await next.findByText('Nothing changed. No model was called.')).toBeTruthy();
		await userEvent.keyboard('{Escape}');
		expect(screen.queryByRole('article', { name: 'Project digest' })).toBeNull();
	});

	it('posts a digest in the project feed with links to the thread and its channel, without putting it in the channel conversation', async () => {
		const { send } = coordinatorConversation();
		api.postDigest.mockResolvedValueOnce({ ...digest, posts: [{ at: Date.now(), model: digest.defaultModel, manual: true, changes: 1,
			summary: 'One decision is holding up invoices.', items: [{ section: 'Needs you', channelId: 'ch_b', channel: 'old', threadId: 'thread_1', title: 'Invoice schema', detail: 'Pick a table name' }],
		}] });
		renderWithRouter(() => <Outlet />, '/projects/space_1?view=channels');
		await userEvent.click(await screen.findByRole('button', { name: 'Digest: Off' }));
		await userEvent.click(await screen.findByRole('button', { name: 'Post now' }));
		const post = within(await screen.findByRole('article', { name: 'Project digest' }));
		expect(post.getByText('One decision is holding up invoices.')).toBeTruthy();
		expect(post.getByRole('link', { name: /Invoice schema/ }).getAttribute('href')).toBe('/projects/space_1/threads/thread_1');
		expect(send).not.toHaveBeenCalled();
		await userEvent.click(post.getByRole('link', { name: '#billing' }));
		await screen.findByRole('heading', { level: 1, name: 'billing' });
		expect(screen.queryByRole('article', { name: 'Project digest' })).toBeNull();
		expect(screen.queryByRole('button', { name: /^Digest:/ })).toBeNull();
	});

	it('opens the project coordinator when switching from an archived List filter to Channels', async () => {
		const view = organized();
		view.channels[0]!.archivedAt = '2026-12-12T00:00:00Z';
		api.spaceChannels.mockResolvedValue(view);
		coordinatorConversation();
		const router = renderWithRouter(() => <Outlet />, '/projects/space_1?view=list');
		await userEvent.click(await screen.findByRole('button', { name: 'Channel' }));
		await userEvent.hover(await screen.findByRole('menuitem', { name: /Archived/ }));
		await userEvent.click(await screen.findByRole('menuitem', { name: /billing/ }));
		await userEvent.click(screen.getByRole('button', { name: 'Workspace view: List' }));
		await userEvent.click(await screen.findByRole('menuitemradio', { name: /Channels/ }));
		await screen.findByRole('complementary', { name: 'Work' });
		expect(screen.getByRole('heading', { level: 1, name: 'Project coordinator' })).toBeTruthy();
		expect(router.state.location.href).toBe('/projects/space_1?view=channels');
	});

	it('does not inherit a previously visited channel when opening a thread directly', async () => {
		coordinatorConversation();
		const router = renderWithRouter(() => <Outlet />, '/projects/space_1?view=channels&channel=ch_b', ThreadPage);
		await screen.findByRole('heading', { level: 1, name: 'billing' });
		await act(() => router.navigate({ to: '/' }));
		await act(() => router.navigate({ to: '/projects/$spaceId/threads/$threadId', params: { spaceId: 'space_1', threadId: 'thread_1' } }));
		const back = await screen.findByTitle('Back to the coordinator (Esc)');
		expect(back.getAttribute('href')).toBe('/projects/space_1');
		await userEvent.keyboard('{Escape}');
		expect(await screen.findByRole('button', { name: 'Workspace view: Classic' })).toBeTruthy();
	});

	it('returns from a Work link to its channel, but not on a later direct visit to the same thread', async () => {
		coordinatorConversation();
		const router = renderWithRouter(() => <Outlet />, '/projects/space_1?view=channels&channel=ch_b', ThreadPage);
		const work = within(await screen.findByRole('complementary', { name: 'Work' }));
		await userEvent.click(await work.findByRole('link', { name: /Add invoices table/ }));
		await userEvent.click(await screen.findByTitle('Back to the coordinator (Esc)'));
		await screen.findByRole('heading', { level: 1, name: 'billing' });
		await act(() => router.navigate({ to: '/projects/$spaceId/threads/$threadId', params: { spaceId: 'space_1', threadId: 'thread_1' } }));
		expect((await screen.findByTitle('Back to the coordinator (Esc)')).getAttribute('href')).toBe('/projects/space_1');
	});

	it('opens the channel conversation and its Work pane directly, without changing the List filter', async () => {
		const saved = JSON.stringify({ version: 1, channel: 'ch_r' });
		localStorage.setItem('anton.project-channel.space_1', saved);
		const view = organized({ todos: { todo_invoice1x: 'ch_b' } });
		Object.assign(view.channels[0]!, { maxParallel: 2, autonomy: 'propose', description: 'Invoices and receipts' });
		api.spaceChannels.mockResolvedValue(view);
		coordinatorConversation();
		const router = renderWithRouter(() => <Outlet />, '/projects/space_1?view=channels&channel=ch_b');
		const work = within(await screen.findByRole('complementary', { name: 'Work' }));
		expect(await work.findByRole('link', { name: /Add invoices table/ })).toBeTruthy();
		expect(work.queryByText('Pricing page')).toBeNull();
		expect(await work.findByText('Invoice emails')).toBeTruthy();
		expect(work.getByText('1 of 2 slots in use')).toBeTruthy();
		expect(screen.getByText('Invoices and receipts')).toBeTruthy();
		expect(screen.getByText('Asks first')).toBeTruthy();
		const banner = screen.getAllByRole('banner').find((el) => within(el).queryByRole('navigation', { name: 'Where you are' }))!;
		expect(within(banner).getByRole('navigation', { name: 'Where you are' })).toBeTruthy();
		expect(within(banner).getByRole('tablist', { name: 'Project views' })).toBeTruthy();
		expect(screen.queryByText(/of \d+ running/)).toBeNull();
		expect(within(banner).queryByText(/cheap/)).toBeNull();
		expect(screen.queryByRole('button', { name: /^Switch channel/ })).toBeNull();
		await userEvent.click(work.getByRole('button', { name: 'Add to-do' }));
		const dialog = within(await screen.findByRole('dialog', { name: 'New to-do' }));
		await userEvent.type(dialog.getByRole('textbox', { name: 'Title' }), 'Add tax');
		await userEvent.click(dialog.getByRole('button', { name: 'Add to-do' }));
		await waitFor(() => expect(api.createSpaceTodo).toHaveBeenCalledWith('space_1', expect.objectContaining({ channelId: 'ch_b' })));
		await userEvent.click(screen.getByRole('button', { name: 'Hide work' }));
		expect(screen.queryByRole('complementary', { name: 'Work' })).toBeNull();
		await userEvent.click(screen.getByRole('button', { name: 'Show work' }));
		expect(await screen.findByRole('complementary', { name: 'Work' })).toBeTruthy();
		await act(() => router.navigate({ to: '/projects/$spaceId', params: { spaceId: 'space_1' }, search: { view: 'channels', channel: 'unassigned' } }));
		expect(await screen.findByRole('textbox', { name: 'Tell the coordinator what Billing needs' })).toBeTruthy();
		const unassigned = within(screen.getByRole('complementary', { name: 'Work' }));
		expect(unassigned.getByText('Pricing page')).toBeTruthy();
		expect(unassigned.queryByText('Add invoices table')).toBeNull();
		expect(router.state.location.search).toMatchObject({ view: 'channels', channel: 'unassigned' });
		expect(localStorage.getItem('anton.project-channel.space_1')).toBe(saved);
	});

	it('switches and manages channels from the phone title', async () => {
		const matchMedia = window.matchMedia.bind(window);
		const media = vi.spyOn(window, 'matchMedia').mockImplementation((query) => matchMedia(query === '(max-width: 699px)' ? 'all' : query));
		try {
			coordinatorConversation();
			const router = renderWithRouter(() => <Outlet />, '/projects/space_1?view=channels&channel=ch_b');
			await userEvent.click(await screen.findByRole('button', { name: 'Switch channel: billing' }));
			await userEvent.click(await screen.findByRole('menuitem', { name: /roadmap/ }));
			expect(await screen.findByRole('heading', { level: 1, name: 'roadmap' })).toBeTruthy();
			expect(router.state.location.search).toMatchObject({ view: 'channels', channel: 'ch_r' });
			await userEvent.click(await screen.findByRole('button', { name: 'Switch channel: roadmap' }));
			await userEvent.click(await screen.findByRole('menuitem', { name: 'Manage channels…' }));
			expect(await screen.findByRole('dialog', { name: 'Channels' })).toBeTruthy();
		} finally {
			media.mockRestore();
		}
	});

	it('opens sidebar channels with live activity, and keeps the draft through a thread visit', async () => {
		api.notifications.mockResolvedValueOnce({
			notifications: [{ id: 'notify', kind: 'question', category: 'needs-you', spaceId: 'space_1', sessionId: 'thread_2abcdefgh', title: 'Pricing page', body: 'Keep old prices?', url: '/projects/space_1/threads/thread_2abcdefgh', read: false, createdAt: '2026-10-02T00:00:00Z' }],
			unread: { 'needs-you': 1, replies: 0, done: 0, failures: 0, sandboxes: 0 },
		});
		api.spaceChannels.mockResolvedValue(organized({ threads: { thread_2abcdefgh: 'ch_r' } }));
		coordinatorConversation();
		const router = renderWithRouter(() => (
			<ProjectDrafts spaceId="space_1">
				<ProjectSidebarBody spaceId="space_1" collapsed={false} onNavigate={() => {}} />
				<Outlet />
			</ProjectDrafts>
		), '/projects/space_1?view=channels', () => <div>Opened a thread</div>);
		const sidebar = within(await screen.findByRole('navigation', { name: 'Project channels' }));
		expect(await sidebar.findByRole('link', { name: /roadmap.*1 waiting on you.*Unread notifications/i })).toBeTruthy();
		await userEvent.click(await sidebar.findByRole('link', { name: /billing.*1 working/i }));
		const composer = await screen.findByRole('textbox', { name: "Tell #billing's coordinator what it needs" });
		await userEvent.type(composer, 'Compare receipts');
		await userEvent.click(within(screen.getByRole('complementary', { name: 'Work' })).getByRole('link', { name: /Add invoices table/ }));
		await screen.findByText('Opened a thread');
		await act(async () => router.history.back());
		expect((await screen.findByRole('textbox', { name: "Tell #billing's coordinator what it needs" })).textContent).toBe('Compare receipts');
	});

	it('offers group and channel management from the visible sidebar plus without hover', async () => {
		const matchMedia = window.matchMedia.bind(window);
		const media = vi.spyOn(window, 'matchMedia').mockImplementation((query) => matchMedia(query === '(hover: none)' ? 'all' : query));
		try {
			renderWithRouter(() => <ProjectSidebarBody spaceId="space_1" onNavigate={() => {}} />, '/projects/space_1?view=channels');
			const sidebar = within(await screen.findByRole('navigation', { name: 'Project channels' }));
			await sidebar.findByRole('link', { name: /billing/ });
			expect(sidebar.queryByRole('button', { name: /Rename|Add group/ })).toBeNull();
			await userEvent.click(sidebar.getByRole('button', { name: 'Manage channels' }));
			const dialog = within(await screen.findByRole('dialog', { name: 'Channels' }));
			expect(dialog.getByRole('button', { name: 'Add group' })).toBeTruthy();
			expect(dialog.getByRole('button', { name: 'Rename Engineering' })).toBeTruthy();
			await userEvent.click(dialog.getByRole('button', { name: 'Actions for #billing' }));
			await userEvent.click(await screen.findByRole('menuitem', { name: 'Rename' }));
			expect(dialog.getByRole('textbox', { name: 'Rename #billing' })).toBeTruthy();
		} finally {
			media.mockRestore();
		}
	});

	it('adds a group and its first channel directly in the sidebar', async () => {
		const view = organized();
		api.spaceChannels.mockResolvedValue({ ...view, groups: [], channels: [] });
		api.createChannelGroup.mockResolvedValueOnce({ ...view, channels: [] });
		api.createChannel.mockResolvedValueOnce({ channel: view.channels[0]!, view });
		renderWithRouter(() => <ProjectSidebarBody spaceId="space_1" onNavigate={() => {}} />, '/projects/space_1?view=channels');
		const sidebar = within(await screen.findByRole('navigation', { name: 'Project channels' }));
		await userEvent.click(sidebar.getByRole('button', { name: 'Add group' }));
		await userEvent.keyboard('Engineering{Enter}');
		expect(api.createChannelGroup).toHaveBeenCalledWith('space_1', { name: 'Engineering' });
		await userEvent.click(await sidebar.findByRole('button', { name: 'Add channel to Engineering' }));
		await userEvent.keyboard('billing{Enter}');
		expect(api.createChannel).toHaveBeenCalledWith('space_1', { name: 'billing', groupId: 'grp_e' });
		expect(await sidebar.findByRole('link', { name: /billing/ })).toBeTruthy();
	});

	it('keeps a sidebar group open through Cancel, Escape and outside clicks while saving, then closes on success', async () => {
		const pending = later<SpaceChannels>();
		const view = organized();
		api.spaceChannels.mockResolvedValue({ ...view, groups: [], channels: [] });
		api.createChannelGroup.mockReturnValueOnce(pending.promise);
		renderWithRouter(() => <ProjectSidebarBody spaceId="space_1" onNavigate={() => {}} />, '/projects/space_1?view=channels');
		const trigger = await screen.findByRole('button', { name: 'Add group' });
		await userEvent.click(trigger);
		const dialog = within(screen.getByRole('dialog', { name: 'Add group' }));
		await userEvent.keyboard('Engineering{Enter}');
		expect(api.createChannelGroup).toHaveBeenCalledWith('space_1', { name: 'Engineering' });
		await userEvent.tab();
		await userEvent.tab({ shift: true });
		await userEvent.keyboard('{Escape}');
		expect(document.activeElement).toBe(trigger);
		await userEvent.tab();
		expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Add channel' }));
		const cancel = dialog.getByRole('button', { name: 'Cancel' });
		await userEvent.click(cancel);
		expect(screen.getByRole('dialog', { name: 'Add group' })).toBeTruthy();
		expect(cancel.hasAttribute('disabled')).toBe(true);
		await userEvent.keyboard('{Escape}');
		await userEvent.click(document.body);
		await userEvent.click(trigger);
		expect(screen.getByRole('button', { name: 'Saving…' }).hasAttribute('disabled')).toBe(true);
		pending.resolve({ ...view, channels: [] });
		await screen.findByRole('button', { name: 'Add channel to Engineering' });
		await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
	});

	it('renames sidebar groups and channels in place without folding or navigating, and keeps failed edits open', async () => {
		const view = organized();
		view.groups[0]!.name = 'Product';
		api.editChannelGroup.mockResolvedValueOnce(view);
		const pending = later<SpaceChannels>();
		api.editChannel.mockReturnValueOnce(pending.promise).mockResolvedValueOnce({ ...view, channels: [channel('ch_b', 'payments', 'grp_e', 0)] });
		const navigate = vi.fn();
		renderWithRouter(() => <ProjectSidebarBody spaceId="space_1" onNavigate={navigate} />, '/projects/space_1?view=channels');
		const sidebar = within(await screen.findByRole('navigation', { name: 'Project channels' }));
		await userEvent.click(await sidebar.findByRole('button', { name: 'Rename group Engineering' }));
		await userEvent.keyboard('Product{Enter}');
		expect(api.editChannelGroup).toHaveBeenCalledWith('space_1', 'grp_e', { name: 'Product' });
		expect((await sidebar.findByRole('button', { name: 'Product' })).getAttribute('aria-expanded')).toBe('true');
		expect(screen.queryByRole('dialog')).toBeNull();
		await userEvent.click(sidebar.getByRole('button', { name: 'Rename #billing' }));
		await userEvent.keyboard('{Escape}');
		expect(sidebar.queryByRole('textbox')).toBeNull();
		expect(document.activeElement).toBe(sidebar.getByRole('button', { name: 'Rename #billing' }));
		await userEvent.click(sidebar.getByRole('button', { name: 'Rename #billing' }));
		await userEvent.keyboard('draft');
		await userEvent.click(document.body);
		expect(sidebar.queryByRole('textbox')).toBeNull();
		expect(sidebar.getByRole('link', { name: /billing/ })).toBeTruthy();
		expect(api.editChannel).not.toHaveBeenCalled();
		await userEvent.click(sidebar.getByRole('button', { name: 'Rename #billing' }));
		await userEvent.keyboard('roadmap{Enter}');
		await userEvent.keyboard('{Escape}');
		await userEvent.click(document.body);
		expect(sidebar.getByRole('button', { name: 'Saving…' }).hasAttribute('disabled')).toBe(true);
		pending.reject(new Error('Channel name already in use'));
		expect((await sidebar.findByRole('alert')).textContent).toBe('Channel name already in use');
		await userEvent.clear(sidebar.getByRole('textbox', { name: 'Rename #billing' }));
		await userEvent.keyboard('payments');
		await userEvent.click(sidebar.getByRole('button', { name: 'Save name' }));
		expect(api.editChannel).toHaveBeenLastCalledWith('space_1', 'ch_b', { name: 'payments' });
		expect(await sidebar.findByRole('link', { name: /payments/ })).toBeTruthy();
		expect(sidebar.queryByRole('textbox')).toBeNull();
		expect(navigate).not.toHaveBeenCalled();
	});

	it('respects the saved List default when the sidebar Coordinator link opens a project from a thread', async () => {
		localStorage.setItem('anton.project-workspace.space_1', JSON.stringify({ version: 1, defaultView: 'list' }));
		coordinatorConversation();
		renderWithRouter(() => <Outlet />, '/projects/space_1/threads/thread_1', () => <ProjectSidebarBody spaceId="space_1" threadId="thread_1" onNavigate={() => {}} />);
		await screen.findByRole('navigation', { name: 'Project channels' });
		await userEvent.click(screen.getByRole('link', { name: 'Coordinator' }));
		expect(await screen.findByRole('button', { name: 'Workspace view: List' })).toBeTruthy();
	});

	it('links a completed project handoff to the receiving coordinator, even after a rename', async () => {
		const { publish } = coordinatorConversation();
		const view = organized();
		view.channels.push(channel('ch_new', 'invoices', null, 2));
		api.spaceChannels.mockResolvedValue(view);
		renderWithRouter(() => <Outlet />, '/projects/space_1?view=channels');
		await screen.findByRole('textbox', { name: 'Tell the coordinator what Billing needs' });
		await publish([
			{ id: 'ask', role: 'user', purpose: 'user', display: 'visible', submissionId: 'sub-h', parts: [{ type: 'text', state: 'done', text: 'Add receipts' }] },
			{ id: 'hand', role: 'assistant', purpose: 'assistant', display: 'visible', submissionId: 'sub-h', parts: [
				{ type: 'dynamic-tool', toolName: 'hand_to_channel', toolCallId: 'old', state: 'output-available', input: { channel: 'invoices', request: 'Add receipts' }, output: 'Handed to #invoices; its coordinator takes it from here and reports in its channel.' },
				{ type: 'dynamic-tool', toolName: 'hand_to_channel', toolCallId: 'give', state: 'output-available', input: { channel: 'invoices', request: 'Add receipts' }, output: handoffReceipt({ id: 'ch_b', name: 'invoices' }) },
			] },
		], [{ submissionId: 'sub-h', outcome: 'completed' }]);
		expect(screen.queryByRole('link', { name: /invoices.*Add receipts/ })).toBeNull();
		await userEvent.click(await screen.findByRole('link', { name: /billing.*Add receipts.*Handed over/ }));
		expect(await screen.findByRole('textbox', { name: "Tell #billing's coordinator what it needs" })).toBeTruthy();
	});

	it('keeps the channel draft across the view switcher and project view tabs, and starts a thread in the displayed channel', async () => {
		localStorage.setItem('anton.project-channel.space_1', JSON.stringify({ version: 1, channel: 'ch_b' }));
		localStorage.setItem('anton.project-panel.space_1', JSON.stringify({ open: true, view: 'board' }));
		coordinatorConversation();
		const router = renderWithRouter(() => <Outlet />, '/projects/space_1?view=list');
		const name = "Tell #billing's coordinator what it needs";
		await userEvent.type(await screen.findByRole('textbox', { name }), 'Keep this draft');
		await userEvent.click(screen.getByRole('button', { name: 'Workspace view: List' }));
		await userEvent.click(await screen.findByRole('menuitemradio', { name: /Channels/ }));
		await screen.findByRole('heading', { level: 1, name: 'billing' });
		expect(router.state.location.search).toMatchObject({ view: 'channels', channel: 'ch_b' });
		await userEvent.click(screen.getByRole('tab', { name: 'Files' }));
		expect(await screen.findByRole('tab', { name: 'Files', selected: true })).toBeTruthy();
		await userEvent.click(screen.getByRole('tab', { name: 'Channels' }));
		expect((await screen.findByRole('textbox', { name })).textContent).toBe('Keep this draft');
		await act(() => router.navigate({ to: '/projects/$spaceId', params: { spaceId: 'space_1' }, search: { view: 'channels', channel: 'ch_r' } }));
		await screen.findByRole('heading', { level: 1, name: 'roadmap' });
		await userEvent.click(screen.getByRole('button', { name: 'Start a thread yourself' }));
		expect(await screen.findByRole('button', { name: 'Channel: #roadmap' })).toBeTruthy();
	});

	it('does not open a coordinator outside the project from a stale channel URL', async () => {
		coordinatorConversation();
		renderWithRouter(() => <Outlet />, '/projects/space_1?view=channels&channel=ch_other');
		await screen.findByText('This channel was archived or removed.');
		expect(createFlueClient).not.toHaveBeenCalled();
		await userEvent.click(screen.getByRole('link', { name: 'Open project coordinator' }));
		expect(await screen.findByRole('textbox', { name: 'Tell the coordinator what Billing needs' })).toBeTruthy();
	});

	it('filters the List by channel or Unassigned, shows each row’s channel, and moves the selection to a channel', async () => {
		coordinatorConversation();
		renderWithRouter(() => <Outlet />, '/projects/space_1?view=list');
		const table = await screen.findByRole('table', { name: 'Work in Billing' });
		await waitFor(() => expect(within(table).getByRole('columnheader', { name: 'Channel' })).toBeTruthy());
		await waitFor(() => expect(within(table).getAllByText('#billing')).toHaveLength(1));

		await pickChannel(/^billing/);
		expect(screen.getByRole('button', { name: 'Channel: #billing' })).toBeTruthy();
		expect(within(table).getByRole('button', { name: 'Add invoices table' })).toBeTruthy();
		expect(within(table).queryByRole('button', { name: 'Pricing page' })).toBeNull();
		expect(JSON.parse(localStorage.getItem('anton.project-channel.space_1')!)).toEqual({ version: 1, channel: 'ch_b' });

		await pickChannel(/^Unassigned/);
		expect(within(table).queryByRole('button', { name: 'Add invoices table' })).toBeNull();
		expect(within(table).getByRole('button', { name: 'Pricing page' })).toBeTruthy();
		expect(within(table).getByRole('button', { name: 'Invoice emails' })).toBeTruthy();

		api.assignChannel.mockResolvedValueOnce(organized({ threads: { thread_2abcdefgh: 'ch_r' } }));
		await userEvent.click(within(table).getByRole('checkbox', { name: 'Select Pricing page' }));
		await userEvent.click(screen.getByRole('button', { name: 'Move to…' }));
		await userEvent.click(await screen.findByRole('menuitem', { name: /^roadmap/ }));
		expect(api.assignChannel).toHaveBeenCalledWith('space_1', 'ch_r', { threads: ['thread_2abcdefgh'], todos: [] });
		expect(await screen.findByText('Moved 1 to #roadmap')).toBeTruthy();
		// It left Unassigned, which the List still shows.
		await waitFor(() => expect(within(table).queryByRole('button', { name: 'Pricing page' })).toBeNull());
	});

	it('groups the Board by channel, and writes a new to-do in the channel it shows', async () => {
		renderWithRouter(() => (
			<ProjectBoard space={space} threads={listed} todos={[makeTodo({ id: 'todo_invoice1x', title: 'Invoice emails' })]} onNewThread={() => undefined} onOpenCoordinator={() => undefined} onHandTodo={() => undefined} />
		));
		await userEvent.click(await screen.findByRole('button', { name: 'Group' }));
		await userEvent.click(await screen.findByRole('menuitem', { name: 'Channel' }));
		const billing = await screen.findByRole('region', { name: 'billing' });
		expect(within(billing).getByText('Add invoices table')).toBeTruthy();
		const unassigned = screen.getByRole('region', { name: 'Unassigned' });
		expect(within(unassigned).getByText('Pricing page')).toBeTruthy();
		expect(within(unassigned).getByText('Invoice emails')).toBeTruthy();
		expect(screen.queryByRole('region', { name: 'roadmap' })).toBeNull();

		await pickChannel(/^roadmap/);
		await userEvent.click(screen.getAllByRole('button', { name: 'New to-do' })[0]!);
		const dialog = await screen.findByRole('dialog', { name: 'New to-do' });
		expect(within(dialog).getByRole('button', { name: 'Channel: #roadmap' })).toBeTruthy();
		await userEvent.type(within(dialog).getByRole('textbox', { name: 'Title' }), 'Draft the Q3 plan');
		await userEvent.click(within(dialog).getByRole('button', { name: 'Add to-do' }));
		await waitFor(() => expect(api.createSpaceTodo).toHaveBeenCalledWith('space_1', expect.objectContaining({ title: 'Draft the Q3 plan', channelId: 'ch_r' })));
		// Shown in its channel while it saves, and once saved.
		expect(await screen.findByText('Draft the Q3 plan')).toBeTruthy();
	});

	it('puts a to-do back in its channel when its edit fails to save', async () => {
		api.editSpaceTodo.mockRejectedValueOnce(new Error('The server is away'));
		coordinatorConversation();
		renderWithRouter(() => <Outlet />, '/projects/space_1?view=list');
		const table = await screen.findByRole('table', { name: 'Work in Billing' });
		await waitFor(() => expect(within(table).getAllByText('#billing')).toHaveLength(1));
		await userEvent.click(within(table).getByRole('button', { name: 'Invoice emails' }));
		const dialog = await screen.findByRole('dialog', { name: 'Edit to-do' });
		await userEvent.click(within(dialog).getByRole('button', { name: 'Channel: none' }));
		await userEvent.click(await screen.findByRole('menuitem', { name: /^roadmap/ }));
		await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
		expect(await screen.findByText(/The server is away/)).toBeTruthy();
		expect(api.editSpaceTodo).toHaveBeenCalledWith('space_1', 'todo_invoice1x', expect.objectContaining({ channelId: 'ch_r' }));
		await waitFor(() => expect(within(table).queryByText('#roadmap')).toBeNull());
		expect(api.assignChannel).not.toHaveBeenCalled();
	});

	it("shows the coordinator of the channel the Board is on, the project coordinator's handoffs in it, and its settings", async () => {
		localStorage.setItem('anton.project-channel.space_1', JSON.stringify({ version: 1, channel: 'ch_b' }));
		localStorage.setItem('anton.project-panel.space_1', JSON.stringify({ open: true, view: 'board' }));
		const { publish } = coordinatorConversation();
		renderWithRouter(() => <Outlet />, '/projects/space_1?view=list');
		expect(await screen.findByRole('heading', { name: 'billing coordinator' })).toBeTruthy();
		expect(vi.mocked(createFlueClient).mock.calls.map(([options]) => (options as { url: string }).url)).toContain('/api/agents/coordinator/ch_b');
		expect(vi.mocked(createFlueClient).mock.calls.map(([options]) => (options as { url: string }).url)).not.toContain('/api/agents/coordinator/space_1');
		const handoff: FlueConversationMessage = {
			id: 'handed',
			role: 'user',
			purpose: 'user',
			display: 'visible',
			submissionId: 'sub-1',
			parts: [{ type: 'text', state: 'done', text: handoffMessage({ request: 'Add a coupon field to checkout', context: 'Plans are v2.' }) }],
		};
		await publish([handoff], [{ submissionId: 'sub-1', outcome: 'completed' }]);
		expect(screen.getByText('Handed over from the project coordinator')).toBeTruthy();
		expect(screen.getByText('Add a coupon field to checkout')).toBeTruthy();
		expect(screen.getByText('Plans are v2.')).toBeTruthy();
		expect(screen.queryByText(/<handoff/)).toBeNull();
		expect(screen.getByRole('textbox', { name: "Tell #billing's coordinator what it needs" })).toBeTruthy();

		api.editChannel.mockResolvedValueOnce(organized());
		await userEvent.click(screen.getByRole('button', { name: '#billing coordinator settings' }));
		const dialog = await screen.findByRole('dialog', { name: 'billing coordinator' });
		await userEvent.type(within(dialog).getByRole('textbox', { name: /^Instructions/ }), 'Use Stripe test mode.');
		await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
		expect(api.editChannel).toHaveBeenCalledWith('space_1', 'ch_b', { instructions: 'Use Stripe test mode.', memory: '', coordinatorModel: null, coordinatorReasoning: null, autonomy: null, maxParallel: null });
		await waitFor(() => expect(screen.queryByRole('dialog', { name: 'billing coordinator' })).toBeNull());

		// Any channel shows the project's coordinator again.
		await pickChannel(/^Any channel/);
		expect(await screen.findByRole('heading', { name: 'Coordinator' })).toBeTruthy();
		expect(vi.mocked(createFlueClient).mock.calls.map(([options]) => (options as { url: string }).url)).toContain('/api/agents/coordinator/space_1');
	});

	it('keeps each channel’s unsent message and files while the pane shows another channel', async () => {
		localStorage.setItem('anton.project-channel.space_1', JSON.stringify({ version: 1, channel: 'ch_b' }));
		localStorage.setItem('anton.project-panel.space_1', JSON.stringify({ open: true, view: 'board' }));
		coordinatorConversation();
		renderWithRouter(() => <Outlet />, '/projects/space_1?view=list');
		const billing = await screen.findByRole('textbox', { name: "Tell #billing's coordinator what it needs" });
		await userEvent.type(billing, 'Half-written for billing');
		fireEvent.paste(billing, { clipboardData: { files: [new File(['%PDF'], 'invoice.pdf', { type: 'application/pdf' })], getData: () => '' } });
		expect(await screen.findByRole('button', { name: 'Remove invoice.pdf' })).toBeTruthy();

		await pickChannel(/roadmap/);
		const roadmap = await screen.findByRole('textbox', { name: "Tell #roadmap's coordinator what it needs" });
		expect(roadmap.textContent ?? (roadmap as HTMLTextAreaElement).value).toBe('');
		expect(screen.queryByRole('button', { name: 'Remove invoice.pdf' })).toBeNull();

		await pickChannel(/billing/);
		const back = await screen.findByRole('textbox', { name: "Tell #billing's coordinator what it needs" });
		expect((back as HTMLTextAreaElement).value ?? back.textContent).toBe('Half-written for billing');
		expect(screen.getByRole('button', { name: 'Remove invoice.pdf' })).toBeTruthy();
	});

	it('gives a send that fails after you switched channels back to its own channel, with its files', async () => {
		localStorage.setItem('anton.project-channel.space_1', JSON.stringify({ version: 1, channel: 'ch_b' }));
		localStorage.setItem('anton.project-panel.space_1', JSON.stringify({ open: true, view: 'board' }));
		coordinatorConversation();
		const upload = later<Awaited<ReturnType<typeof api.attachToProject>>>();
		api.attachToProject.mockReturnValueOnce(upload.promise);
		renderWithRouter(() => <Outlet />, '/projects/space_1?view=list');
		const billing = await screen.findByRole('textbox', { name: "Tell #billing's coordinator what it needs" });
		await userEvent.type(billing, 'Coupon copy');
		fireEvent.paste(billing, { clipboardData: { files: [new File(['%PDF'], 'invoice.pdf', { type: 'application/pdf' })], getData: () => '' } });
		await screen.findByRole('button', { name: 'Remove invoice.pdf' });
		await userEvent.click(screen.getByRole('button', { name: 'Send message' }));
		await waitFor(() => expect(api.attachToProject).toHaveBeenCalled());

		await pickChannel(/roadmap/);
		await screen.findByRole('textbox', { name: "Tell #roadmap's coordinator what it needs" });
		await act(async () => upload.reject(new Error('The upload failed')));

		await pickChannel(/billing/);
		const back = await screen.findByRole('textbox', { name: "Tell #billing's coordinator what it needs" });
		expect((back as HTMLTextAreaElement).value ?? back.textContent).toBe('Coupon copy');
		expect(screen.getByRole('button', { name: 'Remove invoice.pdf' })).toBeTruthy();
		expect(screen.getByRole('alert').textContent).toContain('Not sent: The upload failed');
	});

	it('keeps a picture still being read when you switch channels, for when you come back', async () => {
		localStorage.setItem('anton.project-channel.space_1', JSON.stringify({ version: 1, channel: 'ch_b' }));
		localStorage.setItem('anton.project-panel.space_1', JSON.stringify({ open: true, view: 'board' }));
		coordinatorConversation();
		const readers: Array<() => void> = [];
		class HeldReader {
			result: string | null = null;
			error: Error | null = null;
			onload: (() => void) | null = null;
			onerror: (() => void) | null = null;
			readAsDataURL() {
				readers.push(() => {
					this.result = 'data:image/png;base64,AAAA';
					this.onload?.();
				});
			}
		}
		vi.stubGlobal('FileReader', HeldReader);
		try {
			renderWithRouter(() => <Outlet />, '/projects/space_1?view=list');
			const billing = await screen.findByRole('textbox', { name: "Tell #billing's coordinator what it needs" });
			fireEvent.paste(billing, { clipboardData: { files: [new File(['png'], 'chart.png', { type: 'image/png' })], getData: () => '' } });
			await waitFor(() => expect(readers.length).toBe(1));

			await pickChannel(/roadmap/);
			await screen.findByRole('textbox', { name: "Tell #roadmap's coordinator what it needs" });
			await act(async () => readers[0]!());

			await pickChannel(/billing/);
			await screen.findByRole('textbox', { name: "Tell #billing's coordinator what it needs" });
			expect(await screen.findByRole('button', { name: /^Remove chart\.png/ })).toBeTruthy();
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it('keeps an open New thread form, its brief and files, across channel switches', async () => {
		localStorage.setItem('anton.project-channel.space_1', JSON.stringify({ version: 1, channel: 'ch_b' }));
		localStorage.setItem('anton.project-panel.space_1', JSON.stringify({ open: true, view: 'board' }));
		coordinatorConversation();
		renderWithRouter(() => <Outlet />, '/projects/space_1?view=list');
		await screen.findByRole('heading', { name: 'billing coordinator' });
		await userEvent.click(screen.getByRole('button', { name: 'Start a thread yourself' }));
		const brief = await screen.findByRole('textbox', { name: /What should this thread do/ });
		await userEvent.type(brief, 'Draft the dunning emails');
		fireEvent.paste(brief, { clipboardData: { files: [new File(['notes'], 'dunning.pdf', { type: 'application/pdf' })], getData: () => '' } });
		await screen.findByRole('button', { name: 'Remove dunning.pdf' });

		await pickChannel(/roadmap/);
		await screen.findByRole('heading', { name: 'roadmap coordinator' });
		expect(screen.getByRole('textbox', { name: /What should this thread do/ }).textContent).toContain('Draft the dunning emails');
		expect(screen.getByRole('button', { name: 'Remove dunning.pdf' })).toBeTruthy();

		await pickChannel(/billing/);
		await screen.findByRole('heading', { name: 'billing coordinator' });
		expect(screen.getByRole('textbox', { name: /What should this thread do/ }).textContent).toContain('Draft the dunning emails');
		expect(screen.getByRole('button', { name: 'Remove dunning.pdf' })).toBeTruthy();
		// Cancelled, it is gone: the next New thread starts empty.
		await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
		await userEvent.click(screen.getByRole('button', { name: 'Start a thread yourself' }));
		expect((await screen.findByRole('textbox', { name: /What should this thread do/ })).textContent).toBe('');
		expect(screen.queryByRole('button', { name: 'Remove dunning.pdf' })).toBeNull();
	});

	it("sets a channel's own coordinator model from its composer, not the project's", async () => {
		const pick = (id: string, name: string): ModelInfo => ({ id, name, vendor: 'Test', description: '', createdAt: 0, contextLength: 128000, maxOutput: null, price: { input: 1, output: 2 }, vision: true, reasoning: ['low', 'high'], defaultReasoning: 'low' });
		api.models.mockResolvedValue({ models: [pick('openrouter/test/project', 'Project model'), pick('openrouter/test/billing', 'Billing model')], default: 'openrouter/test/project' });
		const view = organized();
		view.channels[0] = { ...view.channels[0]!, coordinatorModel: 'openrouter/test/billing', coordinatorReasoning: 'high' };
		api.spaceChannels.mockResolvedValue(view);
		api.editChannel.mockResolvedValueOnce(view);
		localStorage.setItem('anton.project-channel.space_1', JSON.stringify({ version: 1, channel: 'ch_b' }));
		localStorage.setItem('anton.project-panel.space_1', JSON.stringify({ open: true, view: 'board' }));
		coordinatorConversation();
		renderWithRouter(() => <Outlet />, '/projects/space_1?view=list');
		await screen.findByRole('textbox', { name: "Tell #billing's coordinator what it needs" });
		const trigger = await screen.findByRole('button', { name: /^Model and reasoning/ });
		await waitFor(() => expect(trigger.textContent).toContain('Billing model'));
		await userEvent.click(trigger);
		await userEvent.click(await screen.findByRole('option', { name: /Project model/ }));
		await waitFor(() => expect(api.editChannel).toHaveBeenCalledWith('space_1', 'ch_b', expect.objectContaining({ coordinatorModel: 'openrouter/test/project' })));
		expect(api.editSpace).not.toHaveBeenCalled();
		api.models.mockResolvedValue({ models: [], default: '' });
	});

	it("starts a thread a channel's coordinator suggested in that channel", async () => {
		localStorage.setItem('anton.project-channel.space_1', JSON.stringify({ version: 1, channel: 'ch_b' }));
		localStorage.setItem('anton.project-panel.space_1', JSON.stringify({ open: true, view: 'board' }));
		const { publish } = coordinatorConversation();
		renderWithRouter(() => <Outlet />, '/projects/space_1?view=list');
		expect(await screen.findByRole('heading', { name: 'billing coordinator' })).toBeTruthy();
		const ask: FlueConversationMessage = { id: 'ask', role: 'user', purpose: 'user', display: 'visible', submissionId: 'sub-s', parts: [{ type: 'text', state: 'done', text: 'Add a coupon field' }] };
		const reply: FlueConversationMessage = {
			id: 'suggest',
			role: 'assistant',
			purpose: 'assistant',
			display: 'visible',
			submissionId: 'sub-s',
			parts: [{ type: 'dynamic-tool', toolName: 'suggest_threads', toolCallId: 'suggest', state: 'output-available', input: { threads: [{ title: 'Coupon field', brief: 'Add a coupon field' }] }, output: 'Shown' }],
		};
		await publish([ask, reply], [{ submissionId: 'sub-s', outcome: 'completed' }]);
		const suggested = within(await screen.findByRole('region', { name: 'Suggested threads' }));
		await userEvent.click(suggested.getAllByRole('button', { name: /^Start/ })[0]!);
		await waitFor(() => expect(api.startThread).toHaveBeenCalledWith('space_1', expect.objectContaining({ title: 'Coupon field', channelId: 'ch_b' })));
		await waitFor(() => expect(screen.queryByRole('region', { name: 'Suggested threads' })).toBeNull());
	});

	it("hands a to-do to its channel's coordinator and opens that channel to show it land", async () => {
		api.spaceTodos.mockResolvedValue({ todos: [makeTodo({ id: 'todo_plan', title: 'Draft the Q3 plan', description: '' })] });
		api.spaceChannels.mockResolvedValue(organized({ todos: { todo_plan: 'ch_r' } }));
		api.startSpaceTodo.mockResolvedValueOnce({ todo: makeTodo({ id: 'todo_plan', title: 'Draft the Q3 plan', status: 'in_progress', assignee: 'coordinator' }), submissionId: 'sub-r', coordinatorId: 'ch_r' } as never);
		coordinatorConversation();
		renderWithRouter(() => <Outlet />, '/projects/space_1');
		expect(await screen.findByRole('heading', { name: 'Coordinator' })).toBeTruthy();
		await userEvent.click(await screen.findByRole('button', { name: 'Actions for Draft the Q3 plan' }));
		await userEvent.click(await screen.findByRole('menuitem', { name: 'Hand to the coordinator' }));
		expect(api.startSpaceTodo).toHaveBeenCalledWith('space_1', 'todo_plan', 'coordinator');
		expect(await screen.findByRole('heading', { name: 'roadmap coordinator' })).toBeTruthy();
		expect(JSON.parse(localStorage.getItem('anton.project-channel.space_1')!)).toEqual({ version: 1, channel: 'ch_r' });
	});

	it('offers channels on an empty project too', async () => {
		renderWithRouter(() => <ProjectBoard space={space} threads={[]} todos={[]} onNewThread={() => undefined} onOpenCoordinator={() => undefined} onHandTodo={() => undefined} />);
		await userEvent.click(await screen.findByRole('button', { name: 'Manage channels' }));
		expect(await screen.findByRole('dialog', { name: 'Channels' })).toBeTruthy();
	});

	it('adds a channel, and deletes one after saying where its work goes', async () => {
		renderWithRouter(() => <ProjectBoard space={space} threads={listed} todos={[]} onNewThread={() => undefined} onOpenCoordinator={() => undefined} onHandTodo={() => undefined} />);
		await userEvent.click(await screen.findByRole('button', { name: /^Channel/ }));
		await userEvent.click(await screen.findByRole('menuitem', { name: 'Manage channels…' }));
		const dialog = await screen.findByRole('dialog', { name: 'Channels' });
		api.createChannel.mockResolvedValueOnce({ channel: channel('ch_d', 'design', null, 2), view: { ...organized(), channels: [...organized().channels, channel('ch_d', 'design', null, 2)] } });
		await userEvent.type(within(dialog).getByRole('textbox', { name: 'New channel name' }), '#design');
		await userEvent.click(within(dialog).getByRole('button', { name: 'Add channel' }));
		expect(api.createChannel).toHaveBeenCalledWith('space_1', { name: '#design', groupId: null });

		await userEvent.click(within(dialog).getByRole('button', { name: 'Actions for #billing' }));
		await userEvent.click(await screen.findByRole('menuitem', { name: 'Delete…' }));
		expect(within(dialog).getByText(/Its 1 item goes to Unassigned/)).toBeTruthy();
		await userEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
		expect(api.deleteChannel).toHaveBeenCalledWith('space_1', 'ch_b');
	});
});
