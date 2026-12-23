import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { splitAttachments, withSecretNames } from '../../src/core/attachments';
import { backAsText, parseEnv, takeSecrets } from '@/lib/secret-text';
import { renderWithQueries, session } from './render';

const api = vi.hoisted(() => ({
	chatSecrets: vi.fn(),
	saveChatSecrets: vi.fn(),
	deleteChatSecret: vi.fn(),
	session: vi.fn(),
	budget: vi.fn(),
	models: vi.fn(),
	commands: vi.fn(),
	connectors: vi.fn(),
	runners: vi.fn(),
	artifacts: vi.fn(),
	wakeSession: vi.fn(async () => ({ waking: true })),
}));
vi.mock('@/lib/api', async (original) => ({ ...(await original<typeof import('@/lib/api')>()), api }));

const { Composer } = await import('@/components/composer/composer');

const KEY = 'sk_test_example9f2c71d04b';

function setup({ names = [] as string[], patch = {}, onSend = vi.fn(async (_text: string, _images: unknown[]) => undefined) } = {}) {
	let saved = names;
	api.saveChatSecrets.mockImplementation(async (_id: string, env: object) => ({ names: (saved = [...new Set([...saved, ...Object.keys(env)])].sort()) }));
	api.deleteChatSecret.mockImplementation(async (_id: string, name: string) => ({ names: (saved = saved.filter((item) => item !== name)) }));
	const view = renderWithQueries(<Composer sessionId="s1" onSend={onSend} onStop={vi.fn(async () => undefined)} />, [
		[['session', 's1'], session(patch)],
		[['models'], { models: [], default: '' }],
		[['budget', 's1'], { limits: { dailyUsd: null, taskUsd: null }, today: 0, task: 0, blocked: null }],
		[['files', 's1'], { source: 'base', at: null, paths: [], changes: [] }],
		[['commands'], { commands: [] }],
		[['connectors'], { accounts: [], mailboxes: [], mcpServers: [], composio: { configured: false, keyFromEnv: false, accounts: [] } }],
		[['chat-secrets', 's1'], { names }],
	]);
	return { ...view, onSend, box: screen.getByRole('textbox') };
}
const paste = (element: HTMLElement, text: string) => fireEvent.paste(element, { clipboardData: { getData: () => text, files: [] } });
const send = () => userEvent.click(screen.getByRole('button', { name: 'Send message' }));

describe('keys in pasted text', () => {
	const names = (text: string, taken: string[] = []) => takeSecrets(text, taken).found.map((secret) => secret.name);

	it('takes keys known by their shape, and .env lines whose name says secret', () => {
		expect(takeSecrets(`curl -u ${KEY}: https://api.stripe.com`, [])).toEqual({ text: 'curl -u STRIPE_KEY: https://api.stripe.com', found: [{ name: 'STRIPE_KEY', value: KEY, raw: [KEY] }] });
		expect(takeSecrets("PORT=3000\nexport SHOP_TOKEN='abc12345'\nMAX_TOKENS=40960000", [])).toEqual({
			text: 'PORT=3000\nSHOP_TOKEN\nMAX_TOKENS=40960000',
			found: [{ name: 'SHOP_TOKEN', value: 'abc12345', raw: ["export SHOP_TOKEN='abc12345'"] }],
		});
		expect(names(`${KEY} and sk_live_another1234567`, ['STRIPE_KEY'])).toEqual(['STRIPE_KEY_2', 'STRIPE_KEY_3']);
		expect(names(`${KEY} then ${KEY}`)).toEqual(['STRIPE_KEY']);
	});

	it('leaves ordinary text, references and stand-ins alone', () => {
		for (const text of ['task-management-and-other-long-words-2', 'sk-learn-pipelines-are-very-useful', 'API_KEY=process.env.API_KEY_2', 'API_KEY=$OTHER_KEY_1', 'API_KEY=your-key-here-1', 'SSH_KEY=~/.ssh/id_ed25519', 'const API_KEY = load(1234567)', 'commit 9fceb02d0ae598e95dc970b74767f19372d61af8'])
			expect(takeSecrets(text, [])).toEqual({ text, found: [] });
	});

	it('puts a key back where it was pasted, and reads a .env file', () => {
		const { text, found } = takeSecrets(KEY, []);
		expect(backAsText(`Set STRIPE_KEY to ${text} please`, found)).toBe(`Set STRIPE_KEY to ${KEY} please`);
		// A key pasted twice, then once more, is one secret and goes back to every place.
		const twice = takeSecrets(`${KEY} ${KEY}`, []);
		const again = takeSecrets(KEY, [], twice.found);
		expect(again.found).toHaveLength(1);
		expect(backAsText(`STRIPE_KEY: ${twice.text} ${again.text}`, again.found)).toBe(`STRIPE_KEY: ${KEY} ${KEY} ${KEY}`);
		expect(parseEnv('# keys\nA=1\nexport b_c="x=y"\nEMPTY=\nnot a line')).toEqual({ A: '1', b_c: 'x=y' });
	});

	it('names the secrets to the agent and not in the thread', () => {
		const sent = withSecretNames('Call it', ['STRIPE_KEY']);
		expect(sent).toContain('STRIPE_KEY');
		expect(splitAttachments(sent).text).toBe('Call it');
		expect(withSecretNames('Call it', [])).toBe('Call it');
	});
});

describe('secrets for one chat', () => {
	beforeEach(() => vi.clearAllMocks());

	it('adds, replaces and removes them in the form opened from the + menu, without sending the message', async () => {
		const { onSend, box } = setup();
		expect(screen.queryByRole('button', { name: /in this chat$/ })).toBeNull();
		await userEvent.type(box, 'Half a message');
		await userEvent.click(screen.getByRole('button', { name: 'Add files, secrets and connectors' }));
		await userEvent.click(await screen.findByRole('menuitem', { name: /Secrets for this chat/ }));
		const form = await screen.findByRole('dialog', { name: 'Secrets for this chat' });
		const name = await within(form).findByLabelText('Name');
		await waitFor(() => expect(document.activeElement).toBe(name));
		await userEvent.type(name, 'stripe key');
		await userEvent.type(within(form).getByLabelText('Value'), `${KEY}{Enter}`);
		await waitFor(() => expect(api.saveChatSecrets).toHaveBeenCalledWith('s1', { STRIPE_KEY: KEY }));
		expect(await within(form).findByRole('button', { name: 'Remove STRIPE_KEY' })).toBeTruthy();
		expect(document.body.textContent).not.toContain(KEY);
		expect(onSend).not.toHaveBeenCalled();

		paste(name, 'SHOP_ID=42\nSHOP_TOKEN="abc"');
		await waitFor(() => expect(api.saveChatSecrets).toHaveBeenLastCalledWith('s1', { SHOP_ID: '42', SHOP_TOKEN: 'abc' }));
		await within(form).findByText('SHOP_ID');
		await userEvent.type(name, 'SHOP_ID');
		expect(within(form).getByRole('button', { name: 'Replace' })).toBeTruthy();
		await userEvent.click(within(form).getByRole('button', { name: 'Remove SHOP_ID' }));
		await waitFor(() => expect(within(form).queryByText('SHOP_ID')).toBeNull());

		await userEvent.keyboard('{Escape}');
		await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
		expect(document.activeElement).toBe(box);
		await userEvent.click(screen.getByRole('button', { name: '2 secrets in this chat' }));
		expect(await screen.findByRole('dialog', { name: 'Secrets for this chat' })).toBeTruthy();
	});

	it('says why one was not added and keeps what was typed', async () => {
		setup({ names: ['OLD'] });
		api.saveChatSecrets.mockRejectedValueOnce(new Error('A secret is up to 16 KB'));
		await userEvent.click(screen.getByRole('button', { name: '1 secret in this chat' }));
		await userEvent.type(await screen.findByLabelText('Name'), 'BIG');
		await userEvent.type(screen.getByLabelText('Value'), 'x{Enter}');
		expect((await screen.findByRole('alert')).textContent).toBe('A secret is up to 16 KB');
		expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('BIG');
	});

	it('takes a pasted key out of the message, saves it, then sends the name', async () => {
		const order: string[] = [];
		const { onSend, box } = setup({ onSend: vi.fn(async () => void order.push('sent')) });
		paste(box, `Use ${KEY}`);
		expect(box.textContent).toBe('Use STRIPE_KEY');
		expect(api.saveChatSecrets).not.toHaveBeenCalled();
		const name = screen.getByLabelText('Name of the secret STRIPE_KEY');
		await userEvent.clear(name);
		await userEvent.type(name, 'pay_key{Enter}');
		expect(box.textContent).toBe('Use PAY_KEY');
		expect(onSend).not.toHaveBeenCalled();
		const save = api.saveChatSecrets.getMockImplementation()!;
		api.saveChatSecrets.mockImplementation(async (...args) => (order.push('saved'), save(...args)));
		await send();
		await waitFor(() => expect(onSend).toHaveBeenCalledWith('Use PAY_KEY', []));
		expect(api.saveChatSecrets).toHaveBeenCalledWith('s1', { PAY_KEY: KEY });
		expect(order).toEqual(['saved', 'sent']);
		expect(screen.queryByLabelText(/^Name of the secret/)).toBeNull();
		expect(await screen.findByRole('button', { name: '1 secret in this chat' })).toBeTruthy();
	});

	it('puts the key back as text when asked, and keeps the draft when it cannot be saved', async () => {
		const { onSend, box } = setup();
		paste(box, KEY);
		await userEvent.click(screen.getByRole('button', { name: 'Keep it as text' }));
		expect(box.textContent).toBe(KEY);
		expect(screen.queryByLabelText(/^Name of the secret/)).toBeNull();

		fireEvent.input(box, { target: { textContent: '' } });
		paste(box, KEY);
		api.saveChatSecrets.mockRejectedValueOnce(new Error('No connection'));
		await send();
		expect(await screen.findByText('Not sent: No connection')).toBeTruthy();
		expect(box.textContent).toContain('STRIPE_KEY');
		expect(screen.getByLabelText('Name of the secret STRIPE_KEY')).toBeTruthy();
		expect(onSend).not.toHaveBeenCalled();
	});

	it("offers none in a review of an outside contributor's code", () => {
		const { box } = setup({ patch: { review: { number: 1, author: 'grace', trusted: false, reviewedHead: null, automatic: false } } });
		expect(screen.getByRole('button', { name: 'Add files and connectors' })).toBeTruthy();
		paste(box, KEY);
		expect(box.textContent).toBe(KEY);
	});
});
