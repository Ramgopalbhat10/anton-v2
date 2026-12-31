import { createFlueClient, type FlueConversationMessage, type FlueConversationPart, type FlueConversationSettlement } from '@flue/sdk';
import { Outlet } from '@tanstack/react-router';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ComponentProps } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppNotification } from '@/lib/api/notify';
import type { ModelInfo } from '@/lib/api/plans';
import type { Session } from '@/lib/api/sessions';
import type { Channel, SpaceChannels, SpaceTodo } from '@/lib/api/spaces';
import { ProjectDrafts } from '@/components/projects/project-drafts';
import { ProjectSidebarBody } from '@/components/projects/project-sidebar-body';
import { todoStartMessage } from '../../src/core/space-todos';
import { PROJECT_DEFAULTS } from '../../src/core/space-channels';
import type { DigestSettings, DigestView } from '../../src/core/project-digest';
import { handoffMessage, handoffReceipt } from '../../src/core/channel-handoff';
import { useSpaceTodos } from '@/lib/spaces';
import { session } from './render';
import {
	coordinatorConversation,
	later,
	makeTodo,
	ProjectBoard,
	renderWithRouter,
	resetProjectTodosApi,
	space,
	StartedThreadRoute,
	threads,
} from './project-todos-helpers';

const api = vi.hoisted(() => ({
	spaceTodos: vi.fn<(_spaceId: string) => Promise<{ todos: SpaceTodo[] }>>(),
	space: vi.fn<(_spaceId: string) => Promise<typeof space>>(),
	spaces: vi.fn<() => Promise<{ spaces: Array<typeof space> }>>(),
	sessions: vi.fn<() => Promise<{ sessions: Session[] }>>(),
	models: vi.fn<() => Promise<{ models: ModelInfo[]; default: string }>>(),
	runners: vi.fn<() => Promise<{ sandbox: string; host: boolean }>>(),
	subscriptions: vi.fn<() => Promise<{ subscriptions: unknown[] }>>(),
	commands: vi.fn<() => Promise<{ commands: unknown[] }>>(),
	budget: vi.fn<() => Promise<{ blocked: unknown }>>(),
	spaceUsage: vi.fn<() => Promise<{ today: number; month: number; byThread: unknown[]; byModel: unknown[]; daily: unknown[] }>>(),
	storedOutputs: vi.fn<() => Promise<{ outputs: unknown[] }>>(),
	health: vi.fn<() => Promise<{ ok: boolean; openRouter: boolean }>>(),
	now: vi.fn<() => Promise<{ now: unknown }>>(),
	waiting: vi.fn<() => Promise<{ messages: unknown[] }>>(),
	joins: vi.fn<() => Promise<{ joins: unknown[] }>>(),
	subagents: vi.fn<() => Promise<{ runs: unknown[] }>>(),
	files: vi.fn<() => Promise<{ source: string; at: unknown; paths: string[]; changes: unknown[] }>>(),
	sessionSkills: vi.fn<() => Promise<{ skills: unknown[] }>>(),
	fallbackModel: vi.fn<() => Promise<{ fallback: unknown }>>(),
	scripts: vi.fn<() => Promise<{ scripts: Record<string, unknown[]> }>>(),
	todos: vi.fn<() => Promise<{ list: unknown }>>(),
	notifications: vi.fn<() => Promise<{ notifications: AppNotification[]; unread: Record<string, number> }>>(),
	session: vi.fn<(id: string) => Promise<Session>>(),
	createSpaceTodo: vi.fn<(_spaceId: string, input: Pick<SpaceTodo, 'title' | 'threadModel'>) => Promise<SpaceTodo>>(),
	editSpaceTodo: vi.fn<(_spaceId: string, todoId: string, change: Record<string, unknown>) => Promise<SpaceTodo>>(),
	deleteSpaceTodo: vi.fn<() => Promise<undefined>>(),
	startSpaceTodo: vi.fn<() => Promise<{ todo: SpaceTodo; thread?: Session; threads?: Session[]; submissionId?: string }>>(),
	spaceChannels: vi.fn<(_spaceId: string) => Promise<SpaceChannels>>(),
	projectDigest: vi.fn<(_spaceId: string) => Promise<DigestView>>(),
	configureDigest: vi.fn<(_spaceId: string, settings: DigestSettings) => Promise<DigestView>>(),
	postDigest: vi.fn<(_spaceId: string) => Promise<DigestView>>(),
	assignChannel: vi.fn<(_spaceId: string, _channelId: string | null, _work: { threads: string[]; todos: string[] }) => Promise<SpaceChannels>>(),
	createChannel: vi.fn<(_spaceId: string, _input: { name: string; groupId?: string | null }) => Promise<{ channel: Channel; view: SpaceChannels }>>(),
	createChannelGroup: vi.fn<(_spaceId: string, input: { name: string }) => Promise<SpaceChannels>>(),
	editChannelGroup: vi.fn<(_spaceId: string, id: string, input: { name: string }) => Promise<SpaceChannels>>(),
	deleteChannel: vi.fn<(_spaceId: string, _channelId: string) => Promise<SpaceChannels>>(),
	editChannel: vi.fn<(_spaceId: string, _channelId: string, _change: Record<string, unknown>) => Promise<SpaceChannels>>(),
	editSpace: vi.fn<(_spaceId: string, _change: Record<string, unknown>) => Promise<never>>(),
	startThread: vi.fn<(_spaceId: string, input: { title?: string; brief: string; channelId?: string | null }) => Promise<Session>>(),
	attachToProject: vi.fn<(_spaceId: string, file: File) => Promise<{ name: string; path: string; kind: string; size: number; text: string; cut: null }>>(),
}));
vi.mock('@/lib/api', async (original) => ({ ...(await original<typeof import('@/lib/api')>()), api }));
vi.mock('@flue/sdk', async (original) => ({ ...(await original<typeof import('@flue/sdk')>()), createFlueClient: vi.fn() }));
vi.mock('@/components/shell/task-workspace', async (original) => ({
	...(await original<typeof import('@/components/shell/task-workspace')>()),
	TaskWorkspace: ({ leading, onPanelsChange, panels }: ComponentProps<typeof import('@/components/shell/task-workspace').TaskWorkspace>) => (
		<>{leading}<button onClick={() => onPanelsChange(panels)}>Open panel</button></>
	),
}));

const { ThreadPage } = await import('@/components/projects/project-page');
const { NextSteps } = await import('@/components/projects/thread-card');
const { RETURN_FROM_THREAD } = await import('@/components/projects/workspace-views');

beforeEach(() => {
	resetProjectTodosApi(api as never);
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

