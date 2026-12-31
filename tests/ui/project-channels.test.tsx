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
