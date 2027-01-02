import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MessageQueue, QueuedMessage } from '../../src/core/queued-messages';
import { renderWithQueries, session } from './render';

const api = vi.hoisted(() => ({
	queue: vi.fn(),
	queueMessage: vi.fn(),
	editQueued: vi.fn(),
	removeQueued: vi.fn(),
	orderQueue: vi.fn(),
	sendQueued: vi.fn(),
	holdQueued: vi.fn(async () => undefined),
	attachToTask: vi.fn(),
	chatSecrets: vi.fn(async () => ({ names: [] as string[] })),
	saveChatSecrets: vi.fn(),
	commands: vi.fn(async () => ({ commands: [] })),
}));
vi.mock('@/lib/api', async (original) => {
	const actual = await original<typeof import('@/lib/api')>();
	return { ...actual, api: { ...actual.api, attachToTask: api.attachToTask, commands: api.commands, chatSecrets: api.chatSecrets, saveChatSecrets: api.saveChatSecrets } };
});
vi.mock('@/lib/api/queue', async (original) => ({ ...(await original<typeof import('@/lib/api/queue')>()), queueApi: api }));

const { Composer } = await import('@/components/composer/composer');

const queued = (id: string, text: string, patch: Partial<QueuedMessage> = {}): QueuedMessage => ({
	id, text, message: text, element: false, files: [], images: [], error: null, sending: false, unsure: false, createdAt: '', ...patch,
});

function setup(queue: MessageQueue = { messages: [], held: null }, props: { busy?: boolean } = {}) {
	let server = queue;
	api.queue.mockImplementation(async () => server);
	const onSend = vi.fn(async () => undefined);
	const view = renderWithQueries(<Composer sessionId="s1" busy={props.busy ?? true} onSend={onSend} onStop={vi.fn()} />, [
		[['session', 's1'], session({ projectId: null, working: props.busy ?? true })],
		[['models'], { models: [], default: 'm' }],
		[['budget', 's1'], { limits: { dailyUsd: null, taskUsd: null }, today: 0, task: 0, blocked: null }],
		[['todos', 's1'], { list: null }],
		[['findings', 's1'], { findings: [] }],
		[['queue', 's1'], queue],
		[['chat-secrets', 's1'], { names: [] }],
	]);
	const box = () => document.querySelector<HTMLElement>('.sg-draft')!;
	/** The server's queue moves on, by a change made here or by itself. */
	const moves = (next: MessageQueue) => (server = next);
	const answers = (next: MessageQueue) => async () => moves(next);
	return { ...view, onSend, box, answers, moves };
}
const KEY = 'sk_test_example9f2c71d04b';
const paste = (element: HTMLElement, text: string) => fireEvent.paste(element, { clipboardData: { getData: () => text, files: [] } });
const open = () => fireEvent.click(screen.getByRole('button', { name: /^Queued:/ }));

beforeEach(() => {
	vi.clearAllMocks();
	api.holdQueued.mockImplementation(async () => undefined);
});
afterEach(() => void vi.useRealTimers());

describe('Message queue', () => {
	it('queues on Enter while Anton works, and says how many wait', async () => {
		const { box, onSend, answers } = setup();
		api.queueMessage.mockImplementation(answers({ messages: [queued('q1', 'Add a test')], held: null }));
		await userEvent.type(box(), 'Add a test{Enter}');
		expect(await screen.findByRole('button', { name: 'Queued: 1 message' })).toBeTruthy();
		expect(api.queueMessage).toHaveBeenCalledWith('s1', { text: 'Add a test', message: 'Add a test', context: '', files: [], images: [] });
		expect(onSend).not.toHaveBeenCalled();
		expect(box().textContent).toBe('');
	});

	it('sends into the reply in progress from the menu beside Send, or with Ctrl+Enter', async () => {
		const { box, onSend } = setup();
		await userEvent.type(box(), 'Stop using mocks');
		await userEvent.click(screen.getByRole('button', { name: 'More ways to send' }));
		await userEvent.click(await screen.findByRole('menuitem', { name: /^Send now/ }));
		await waitFor(() => expect(onSend).toHaveBeenCalledWith('Stop using mocks', []));
		await userEvent.type(box(), 'And this{Control>}{Enter}{/Control}');
		await waitFor(() => expect(onSend).toHaveBeenLastCalledWith('And this', []));
		expect(api.queueMessage).not.toHaveBeenCalled();
	});

	it('saves a pasted key before the message that names it is queued', async () => {
		const order: string[] = [];
		const { box } = setup();
		api.saveChatSecrets.mockImplementation(async (_id: string, env: object) => (order.push('saved'), { names: Object.keys(env) }));
		api.queueMessage.mockImplementation(async () => void order.push('queued'));
		paste(box(), `Use ${KEY}`);
		await userEvent.type(box(), '{Enter}');
		await waitFor(() => expect(order).toEqual(['saved', 'queued']));
		expect(api.saveChatSecrets).toHaveBeenCalledWith('s1', { STRIPE_KEY: KEY });
		expect(api.queueMessage).toHaveBeenCalledWith('s1', expect.objectContaining({ text: 'Use STRIPE_KEY' }));
	});

	it("keeps a draft's pasted key apart from one pasted into a queued message", async () => {
		const other = 'sk_live_another1234567';
		const { box, answers } = setup({ messages: [queued('q1', 'Fix it')], held: null });
		api.saveChatSecrets.mockImplementation(async (_id: string, env: object) => ({ names: Object.keys(env) }));
		api.editQueued.mockImplementation(answers({ messages: [queued('q1', 'Fix it')], held: null }));
		const chips = () => screen.queryAllByLabelText(/^Name of the secret/).map((item) => (item as HTMLInputElement).value);
		paste(box(), KEY);
		open();
		fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
		await waitFor(() => expect(box().textContent).toBe('Fix it'));
		expect(chips()).toEqual([]);
		paste(box(), ` ${other}`);
		expect(chips()).toEqual(['STRIPE_KEY_2']);
		// Escape on a name being changed puts the name back, and leaves the edit open.
		await userEvent.type(screen.getByLabelText('Name of the secret STRIPE_KEY_2'), 'X{Escape}');
		expect(chips()).toEqual(['STRIPE_KEY_2']);
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));
		await waitFor(() => expect(box().textContent).toBe('STRIPE_KEY'));
		expect(api.saveChatSecrets.mock.calls).toEqual([['s1', { STRIPE_KEY_2: other }]]);
		expect(api.editQueued).toHaveBeenCalledWith('s1', 'q1', expect.objectContaining({ text: expect.stringContaining('STRIPE_KEY_2') }));
		expect(chips()).toEqual(['STRIPE_KEY']);
	});

	describe('a pasted key that leaves the words of the edit as they were', () => {
		const words = 'Use STRIPE_KEY';
		const chips = () => screen.queryAllByLabelText(/^Name of the secret/).map((item) => (item as HTMLInputElement).value);
		const pasteOver = async (box: () => HTMLElement) => {
			await waitFor(() => expect(box().textContent).toBe(words));
			await userEvent.click(box());
			window.getSelection()!.selectAllChildren(box());
			paste(box(), `Use ${KEY}`);
			await waitFor(() => expect(chips()).toEqual(['STRIPE_KEY']));
			expect(box().textContent).toBe(words);
		};

		it('is saved when you move on to another message', async () => {
			const both = [queued('q1', words), queued('q2', 'Second')];
			const { box, answers } = setup({ messages: both, held: null });
			api.saveChatSecrets.mockImplementation(async (_id: string, env: object) => ({ names: Object.keys(env) }));
			api.editQueued.mockImplementation(answers({ messages: both, held: null }));
			open();
			fireEvent.click(screen.getAllByRole('button', { name: 'Edit' })[0]!);
			await pasteOver(box);
			open();
			fireEvent.click(screen.getAllByRole('button', { name: 'Edit' })[1]!);
			await waitFor(() => expect(box().textContent).toBe('Second'));
			expect(api.saveChatSecrets.mock.calls).toEqual([['s1', { STRIPE_KEY: KEY }]]);
			expect(chips()).toEqual([]);
		});

		it('stays with the draft when the message has left the queue', async () => {
			const { box, client } = setup({ messages: [queued('q1', words)], held: null });
			await userEvent.type(box(), 'my draft');
			open();
			fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
			await pasteOver(box);
			client.setQueryData(['queue', 's1'], { messages: [], held: null });
			expect(await screen.findByText('That message has left the queue, so your edit is a new draft.')).toBeTruthy();
			expect(box().textContent).toBe(`${words}\n\nmy draft`);
			expect(chips()).toEqual(['STRIPE_KEY']);
		});
	});

	it('only sends when Anton is free, with no menu', async () => {
		const { box, onSend } = setup(undefined, { busy: false });
		expect(screen.queryByRole('button', { name: 'More ways to send' })).toBeNull();
		await userEvent.type(box(), 'Hello{Enter}');
		await waitFor(() => expect(onSend).toHaveBeenCalledWith('Hello', []));
	});

	it('puts a message that could not be queued back in the composer', async () => {
		const { box } = setup();
		api.queue.mockImplementation(() => new Promise(() => {}));
		api.queueMessage.mockRejectedValueOnce(new Error('Up to 50 messages can wait.'));
		await userEvent.type(box(), 'One more{Enter}');
		expect(await screen.findByText('Not queued: Up to 50 messages can wait.')).toBeTruthy();
		expect(box().textContent).toBe('One more');
	});

	it('edits a queued message in the composer, holding it meanwhile, then gives the draft back', async () => {
		const file = { name: 'plan.pdf', path: 'uploads/plan.pdf', size: 10, kind: 'PDF', place: 'task' as const };
		const { box, answers } = setup({ messages: [queued('q1', 'Fix it', { files: [file, { ...file, name: 'old.pdf', path: 'uploads/old.pdf' }], images: [{ id: 'i1', filename: 'a.png', mimeType: 'image/png', size: 3 }] })], held: null });
		api.editQueued.mockImplementation(answers({ messages: [queued('q1', 'Fix it well')], held: null }));
		await userEvent.type(box(), 'my draft');
		open();
		fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
		await waitFor(() => expect(box().textContent).toBe('Fix it'));
		expect(screen.queryByRole('list', { name: 'Queued messages' })).toBeNull();
		expect(api.holdQueued).toHaveBeenCalledWith('s1', 'q1', true);
		fireEvent.click(screen.getByRole('button', { name: 'Remove old.pdf' }));
		await userEvent.type(box(), ' well{Enter}');
		await waitFor(() => expect(box().textContent).toBe('my draft'));
		expect(api.editQueued).toHaveBeenCalledWith('s1', 'q1', { text: 'Fix it well', message: 'Fix it well', context: '', files: [], images: [], keepFiles: ['uploads/plan.pdf'], keepImages: ['i1'], keepElement: false });
		expect(api.holdQueued).toHaveBeenLastCalledWith('s1', 'q1', false);
		expect(api.queueMessage).not.toHaveBeenCalled();
	});

	it('keeps the edit open and says why when its images are too large together', async () => {
		const { box } = setup({ messages: [queued('q1', 'Fix it', { images: [{ id: 'i1', filename: 'a.png', mimeType: 'image/png', size: 3 }] })], held: null });
		api.editQueued.mockRejectedValue(new Error('Remove images to save (up to 20 MB of images per message).'));
		open();
		fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
		await waitFor(() => expect(box().textContent).toBe('Fix it'));
		await userEvent.type(box(), ' well{Enter}');
		expect(await screen.findByText('Not saved: Remove images to save (up to 20 MB of images per message).')).toBeTruthy();
		expect(box().textContent).toBe('Fix it well');
		expect(screen.getByRole('button', { name: 'Remove a.png' })).toBeTruthy();
	});

	it('checks the pictures fit before it uploads anything, and keeps the edit when you pick another message', async () => {
		const MB = 1024 * 1024;
		const images = [1, 2, 3, 4].map((n) => ({ id: `i${n}`, filename: `kept-${n}.png`, mimeType: 'image/png', size: 4.5 * MB }));
		const report = { name: 'report.txt', path: 'uploads/report.txt', size: 8, kind: 'Text', place: 'task' as const };
		const { box } = setup({ messages: [queued('q1', 'Fix it', { files: [report], images }), queued('q2', 'Second')], held: null });
		open();
		fireEvent.click(screen.getAllByRole('button', { name: 'Edit' })[0]!);
		await waitFor(() => expect(box().textContent).toBe('Fix it'));
		const files = [new File(['edited'], 'report.txt', { type: 'text/plain' }), new File([new Uint8Array(4.5 * MB)], 'fifth.png', { type: 'image/png' })];
		fireEvent.paste(box(), { clipboardData: { files, getData: () => '' } });
		expect(await screen.findByText('Remove images to save (up to 20 MB of images per message).')).toBeTruthy();
		await userEvent.type(box(), '{Enter}');
		expect(api.attachToTask).not.toHaveBeenCalled();
		open();
		fireEvent.click(screen.getAllByRole('button', { name: 'Edit' })[1]!);
		expect(box().textContent).toBe('Fix it');
		expect(screen.getByRole('button', { name: 'Remove fifth.png' })).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Remove kept-1.png' }));
		await waitFor(() => expect(screen.queryByText(/Remove images to save/)).toBeNull());
	});

	it("uploads a new file beside one a waiting message carries, not over it", async () => {
		const report = { name: 'report.txt', path: 'uploads/report.txt', size: 8, kind: 'Text', place: 'task' as const };
		const { box } = setup({ messages: [queued('q1', 'Fix it', { files: [report] })], held: null });
		api.attachToTask.mockImplementation(async (_id: string, file: File) => ({ name: file.name, path: `uploads/${file.name}`, size: file.size, kind: 'Text', text: await file.text(), cut: null }));
		api.editQueued.mockRejectedValue(new Error('offline'));
		const attach = () => fireEvent.paste(box(), { clipboardData: { files: [new File(['edited'], 'report.txt', { type: 'text/plain' })], getData: () => '' } });
		attach();
		await screen.findByRole('button', { name: 'Remove report.txt' });
		await userEvent.type(box(), 'another{Enter}');
		await waitFor(() => expect(api.queueMessage).toHaveBeenCalled());
		open();
		fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
		await waitFor(() => expect(box().textContent).toBe('Fix it'));
		// Taken off the edit, it still belongs to the message until the edit is saved.
		fireEvent.click(screen.getByRole('button', { name: 'Remove report.txt' }));
		attach();
		await screen.findByRole('button', { name: 'Remove report.txt' });
		await userEvent.type(box(), '{Enter}');
		await screen.findByText('Not saved: offline');
		const uploads = api.attachToTask.mock.calls.map((call) => call[1] as File);
		expect(uploads.map((file) => file.name)).toEqual(['report-2.txt', 'report-2.txt']);
		expect(await uploads[1]!.text()).toBe('edited');
	});

	it('leaves the message as it was on Escape', async () => {
		const { box } = setup({ messages: [queued('q1', 'Fix it')], held: null });
		await userEvent.type(box(), 'my draft');
		open();
		fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
		await userEvent.type(box(), ' differently{Escape}');
		expect(box().textContent).toBe('my draft');
		expect(api.editQueued).not.toHaveBeenCalled();
	});

	it('saves the edit when you move on to another message, and still gives the draft back', async () => {
		const both = [queued('q1', 'First'), queued('q2', 'Second')];
		const { box, answers } = setup({ messages: both, held: null });
		api.editQueued.mockImplementation(answers({ messages: [queued('q1', 'First!'), both[1]!], held: null }));
		await userEvent.type(box(), 'my draft');
		open();
		fireEvent.click(screen.getAllByRole('button', { name: 'Edit' })[0]!);
		await waitFor(() => expect(box().textContent).toBe('First'));
		await userEvent.type(box(), '!');
		open();
		fireEvent.click(screen.getAllByRole('button', { name: 'Edit' })[1]!);
		await waitFor(() => expect(box().textContent).toBe('Second'));
		expect(api.editQueued).toHaveBeenCalledWith('s1', 'q1', expect.objectContaining({ text: 'First!' }));
		await userEvent.type(box(), '{Escape}');
		expect(box().textContent).toBe('my draft');
		expect(api.editQueued).toHaveBeenCalledTimes(1);
	});

	it('keeps an edit as a draft when the message has left the queue', async () => {
		const { box, client } = setup({ messages: [queued('q1', 'Fix it')], held: null });
		open();
		fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
		await userEvent.type(box(), ' well');
		client.setQueryData(['queue', 's1'], { messages: [], held: null });
		expect(await screen.findByText('That message has left the queue, so your edit is a new draft.')).toBeTruthy();
		expect(box().textContent).toBe('Fix it well');
		expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
	});

	it('keeps the edit, and says so, when holding the message fails', async () => {
		vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'], shouldAdvanceTime: true });
		const { box } = setup({ messages: [queued('q1', 'Fix it')], held: null });
		await userEvent.type(box(), 'my draft');
		open();
		fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
		await userEvent.type(box(), ' well');
		api.holdQueued.mockRejectedValueOnce(new Error('Failed to fetch'));
		await act(() => vi.advanceTimersByTimeAsync(46_000));
		expect(screen.getByText(/^This message may be sent while you edit it: Failed to fetch/)).toBeTruthy();
		expect(box().textContent).toBe('Fix it well');
		expect(screen.getByRole('button', { name: 'Save' })).toBeTruthy();
		await act(() => vi.advanceTimersByTimeAsync(46_000));
		expect(screen.queryByText(/^This message may be sent/)).toBeNull();
		await userEvent.type(box(), '{Escape}');
		expect(box().textContent).toBe('my draft');
	});

	it('keeps an edit as a draft when holding the message finds it gone', async () => {
		vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'], shouldAdvanceTime: true });
		const { box, moves } = setup({ messages: [queued('q1', 'Fix it')], held: null });
		await userEvent.type(box(), 'my draft');
		open();
		fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
		await userEvent.type(box(), ' well');
		moves({ messages: [], held: null });
		api.holdQueued.mockRejectedValueOnce(new Error('That message is no longer in the queue.'));
		await act(() => vi.advanceTimersByTimeAsync(46_000));
		expect(await screen.findByText('That message has left the queue, so your edit is a new draft.')).toBeTruthy();
		expect(box().textContent).toBe('Fix it well\n\nmy draft');
	});

	it('keeps what was attached to an edit, with its words, when the message has left the queue', async () => {
		const { box, client, container } = setup({ messages: [queued('q1', 'Fix it')], held: null });
		open();
		fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
		await userEvent.upload(container.querySelector<HTMLInputElement>('input[type=file]')!, new File(['x'], 'notes.txt', { type: 'text/plain' }));
		expect(await screen.findByText('notes.txt')).toBeTruthy();
		client.setQueryData(['queue', 's1'], { messages: [], held: null });
		expect(await screen.findByText('That message has left the queue, so your edit is a new draft.')).toBeTruthy();
		expect(box().textContent).toBe('Fix it');
		expect(screen.getByText('notes.txt')).toBeTruthy();
	});

	it('never puts back a message that went while its answer was on the way', async () => {
		const { box, client, moves } = setup();
		let answer = (_: MessageQueue) => {};
		api.queueMessage.mockImplementation(() => new Promise<MessageQueue>((resolve) => (answer = resolve)));
		await userEvent.type(box(), 'Quick one{Enter}');
		await waitFor(() => expect(api.queueMessage).toHaveBeenCalled());
		moves({ messages: [], held: null });
		await act(() => client.invalidateQueries({ queryKey: ['queue', 's1'] }));
		await act(async () => answer({ messages: [queued('q1', 'Quick one')], held: null }));
		await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
		expect(screen.queryByRole('button', { name: /^Queued:/ })).toBeNull();
	});

	it('offers to send again, not to send, one that may already be in the chat', async () => {
		setup({ messages: [queued('q1', 'Next', { unsure: true, error: 'This may already be in the chat.' }), queued('q2', 'Later')], held: 'unsent' }, { busy: false });
		open();
		const [first, second] = within(screen.getByRole('list', { name: 'Queued messages' })).getAllByRole('listitem');
		expect(within(first!).getByRole('button', { name: 'Send again' })).toBeTruthy();
		expect(within(first!).queryByRole('button', { name: 'Send now' })).toBeNull();
		expect(within(second!).getByRole('button', { name: 'Send now' })).toBeTruthy();
		expect(screen.queryByRole('button', { name: 'Send next' })).toBeNull();
	});

	it('sends, removes and reorders from the drawer', async () => {
		const both = { messages: [queued('q1', 'First'), queued('q2', 'Second')], held: null };
		const { answers } = setup(both);
		open();
		expect(screen.getByText('Sent one at a time as each reply ends')).toBeTruthy();
		api.orderQueue.mockImplementation(answers({ ...both, messages: [both.messages[1]!, both.messages[0]!] }));
		fireEvent.keyDown(screen.getByRole('button', { name: /^Move “First”/ }), { key: 'ArrowDown' });
		await waitFor(() => expect(within(screen.getByRole('list', { name: 'Queued messages' })).getAllByRole('listitem')[0]!.textContent).toContain('Second'));
		expect(api.orderQueue).toHaveBeenCalledWith('s1', ['q2', 'q1']);
		api.sendQueued.mockImplementation(answers({ messages: [both.messages[0]!], held: null }));
		fireEvent.click(screen.getAllByRole('button', { name: 'Send now' })[0]!);
		await waitFor(() => expect(screen.queryByText('Second')).toBeNull());
		expect(api.sendQueued).toHaveBeenCalledWith('s1', 'q2');
		api.removeQueued.mockImplementation(answers({ messages: [], held: null }));
		fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
		await waitFor(() => expect(screen.queryByRole('button', { name: /^Queued:/ })).toBeNull());
	});

	it('says what it waits for when held, and sends the next one on your word', async () => {
		const { answers } = setup({ messages: [queued('q1', 'Next', { error: 'Not sent: The spending cap is reached.' }), queued('q2', 'Later')], held: 'asked' }, { busy: false });
		api.sendQueued.mockImplementation(answers({ messages: [queued('q2', 'Later')], held: null }));
		fireEvent.click(screen.getByRole('button', { name: 'Queued: 2 messages, waiting for you' }));
		expect(screen.getByText('Anton asked you something first')).toBeTruthy();
		expect(screen.getByText('Not sent: The spending cap is reached.')).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Send next' }));
		await waitFor(() => expect(api.sendQueued).toHaveBeenCalledWith('s1', 'q1'));
	});
});
