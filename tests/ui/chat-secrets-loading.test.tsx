import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { renderWithQueries, session } from './render';

/* The form's code arrives only when `arrive` is called, so the tests run in order: the first ones before it does. */
const gate = vi.hoisted(() => {
	let arrive = () => {};
	const arrived = new Promise<void>((resolve) => (arrive = resolve));
	return { arrived, arrive: () => arrive() };
});
vi.mock('@/components/composer/chat-secrets-form', async (original) => {
	await gate.arrived;
	return original();
});

const { Composer } = await import('@/components/composer/composer');

const KEY = 'sk_test_example9f2c71d04b';

function setup() {
	renderWithQueries(<Composer sessionId="s1" onSend={vi.fn(async () => undefined)} onStop={vi.fn(async () => undefined)} />, [
		[['session', 's1'], session({})],
		[['models'], { models: [], default: '' }],
		[['budget', 's1'], { limits: { dailyUsd: null, taskUsd: null }, today: 0, task: 0, blocked: null }],
		[['files', 's1'], { source: 'base', at: null, paths: [], changes: [] }],
		[['commands'], { commands: [] }],
		[['connectors'], { accounts: [], mailboxes: [], mcpServers: [], composio: { configured: false, keyFromEnv: false, accounts: [] } }],
		[['chat-secrets', 's1'], { names: ['OLD'] }],
	]);
	return screen.getByRole('textbox');
}
const dialog = () => screen.queryByRole('dialog', { name: 'Secrets for this chat' });

it('says a pasted key was taken out, and can put it back, before the form has loaded', async () => {
	const box = setup();
	fireEvent.paste(box, { clipboardData: { getData: () => `Use ${KEY}`, files: [] } });
	expect(box.textContent).toBe('Use STRIPE_KEY');
	expect(screen.getByText(/The key is out of your message/)).toBeTruthy();
	expect(screen.getByLabelText('Name of the secret STRIPE_KEY')).toBeTruthy();
	await userEvent.click(screen.getByRole('button', { name: 'Keep it as text' }));
	expect(box.textContent).toBe(`Use ${KEY}`);
});

it('can be closed while the form loads, and puts the cursor in it if it is open once it has', async () => {
	const box = setup();
	await userEvent.click(screen.getByRole('button', { name: '1 secret in this chat' }));
	expect(dialog()).toBeTruthy();
	await userEvent.keyboard('{Escape}');
	await waitFor(() => expect(dialog()).toBeNull());
	expect(document.activeElement).toBe(box);

	await userEvent.click(screen.getByRole('button', { name: '1 secret in this chat' }));
	const open = dialog()!;
	expect(open.contains(document.activeElement)).toBe(true);
	await act(async () => gate.arrive());
	const name = await within(open).findByLabelText('Name');
	await waitFor(() => expect(document.activeElement).toBe(name));
});
