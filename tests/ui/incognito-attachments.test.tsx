import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	agent: { messages: [] as unknown[], status: 'idle', sendMessage: vi.fn() },
	api: { chooseIncognito: vi.fn(async () => undefined), closeIncognito: vi.fn(async () => undefined), stopIncognito: vi.fn(async () => undefined), attachIncognito: vi.fn() },
}));
vi.mock('@flue/react', () => ({ useFlueAgent: () => mocks.agent }));
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => vi.fn() }));
vi.mock('@/lib/api', () => ({ api: mocks.api }));
vi.mock('@/lib/flight', () => ({ flyFrom: vi.fn() }));
vi.mock('@/components/composer/model-picker', () => ({ ModelPicker: () => null }));
vi.mock('@/lib/models', () => ({ useModels: () => ({ data: { default: 'test/model', models: [] } }) }));
vi.mock('@/components/marks/mascot', () => ({ Mascot: () => null, useMascotMood: () => 'idle' }));
vi.mock('@/components/composer/composer-plus', () => ({ ComposerPlus: () => null }));
vi.mock('@/components/composer/composer-input', () => ({ ComposerInput: () => <textarea aria-label="Message" /> }));
vi.mock('@/components/thread/thread', () => ({ Thread: () => null }));

const { IncognitoPage } = await import('@/components/pages/incognito');

const photo = (name: string) => new File([new Uint8Array(4.5 * 1024 * 1024)], name, { type: 'image/png' });
const drop = (...files: File[]) => fireEvent.drop(screen.getByRole('textbox', { name: 'Message' }), { dataTransfer: { files, types: ['Files'] } });
const chips = () => screen.queryAllByRole('button', { name: /^Remove / });
const sendButton = () => screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement;

beforeEach(() => {
	vi.clearAllMocks();
	HTMLElement.prototype.getAnimations = () => [];
});

it('leaves out images past the size of a message, by name, as this chat keeps no file the agent could open', async () => {
	mocks.agent.sendMessage.mockResolvedValue(undefined);
	render(<IncognitoPage />);
	drop(...[1, 2, 3, 4, 5].map((n) => photo(`photo-${n}.png`)));
	await waitFor(() => expect(chips()).toHaveLength(4));
	expect(screen.getByText('Left out photo-5.png: up to 20 MB of images per message.')).toBeTruthy();
	fireEvent.click(sendButton());
	await waitFor(() => expect(mocks.agent.sendMessage).toHaveBeenCalledOnce());
	expect(mocks.agent.sendMessage.mock.calls[0]![1].images).toHaveLength(4);
	expect(mocks.api.attachIncognito).not.toHaveBeenCalled();
});

it('puts a failed send back beside newer images, and waits until they fit', async () => {
	let reject!: (error: Error) => void;
	mocks.agent.sendMessage.mockImplementation(() => new Promise((_resolve, fail) => (reject = fail)));
	render(<IncognitoPage />);
	drop(...[1, 2, 3, 4].map((n) => photo(`photo-${n}.png`)));
	await waitFor(() => expect(chips()).toHaveLength(4));
	fireEvent.click(sendButton());
	await waitFor(() => expect(mocks.agent.sendMessage).toHaveBeenCalledOnce());
	drop(photo('newer.png'));
	await waitFor(() => expect(chips()).toHaveLength(1));
	reject(new Error('offline'));
	await waitFor(() => expect(chips()).toHaveLength(5));
	expect(screen.getByText('Remove images to send (up to 20 MB of images per message).')).toBeTruthy();
	expect(sendButton().disabled).toBe(true);
	fireEvent.click(screen.getByRole('button', { name: 'Remove newer.png' }));
	expect(sendButton().disabled).toBe(false);
});
