import type { UseFlueAgentResult } from '@flue/react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useOlderTurns, WINDOW_TURNS, windowedFetch } from '@/lib/conversation-window';
import { prefetchWindow } from '@/lib/early-window';
import type { FlueClient } from '@flue/sdk';

type Message = UseFlueAgentResult['messages'][number];

const message = (id: string, role: 'user' | 'assistant' = id.startsWith('u') ? 'user' : 'assistant', parts: Message['parts'] = []) =>
	({ id, role, parts, display: 'visible' }) as unknown as Message;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const agentWith = (messages: Message[]) => ({ messages, status: 'ready', settlements: [] }) as unknown as UseFlueAgentResult;
const client = { attachmentUrl: (id: string) => `/files/${id}` } as unknown as FlueClient;

afterEach(() => vi.unstubAllGlobals());

describe('opening a conversation', () => {
	it('takes the window its route started reading, once, and reads again itself after that', async () => {
		const early = vi.fn(async (_input: RequestInfo | URL) => json({ messages: [message('u7'), message('a7')], window: { before: 'u7', total: 20 } }));
		prefetchWindow('/api/agents/coder/early', early as typeof fetch);
		prefetchWindow('/api/agents/coder/early', early as typeof fetch);
		expect(early.mock.calls.map(([input]) => String(input))).toEqual([`/api/agents/coder/early?view=history&turns=${WINDOW_TURNS}`]);
		const base = vi.fn(async (_input: RequestInfo | URL) => json({ messages: [message('u7'), message('a7'), message('u8')], window: { before: 'u7', total: 21 } }));
		const fetcher = windowedFetch('/api/agents/coder/early', base as typeof fetch);
		const first = (await (await fetcher('http://localhost/api/agents/coder/early?view=history')).json()) as { messages: Message[] };
		expect(first.messages.map((each) => each.id)).toEqual(['u7', 'a7']);
		expect(base).not.toHaveBeenCalled();
		await fetcher('http://localhost/api/agents/coder/early?view=history');
		expect(base.mock.calls.map(([input]) => String(input))).toEqual([`http://localhost/api/agents/coder/early?view=history&turns=${WINDOW_TURNS}&from=u7`]);
	});

	it('starts no early read once the page has read the window itself', async () => {
		const base = vi.fn(async (_input: RequestInfo | URL) => json({ messages: [message('u1')], window: { before: null, total: 1 } }));
		await windowedFetch('/api/agents/coder/late', base as typeof fetch)('http://localhost/api/agents/coder/late?view=history');
		const early = vi.fn(async (_input: RequestInfo | URL) => json({}));
		prefetchWindow('/api/agents/coder/late', early as typeof fetch);
		expect(early).not.toHaveBeenCalled();
	});

	it('lets go of an early read no page took', async () => {
		vi.useFakeTimers();
		try {
			const unread = json({ messages: [] });
			const cancel = vi.spyOn(unread.body!, 'cancel');
			prefetchWindow('/api/agents/coder/left', (async () => unread) as typeof fetch);
			await vi.advanceTimersByTimeAsync(10_000);
			expect(cancel).toHaveBeenCalledTimes(1);
			const base = vi.fn(async (_input: RequestInfo | URL) => json({ messages: [message('u1')], window: { before: null, total: 1 } }));
			await windowedFetch('/api/agents/coder/left', base as typeof fetch)('http://localhost/api/agents/coder/left?view=history');
			expect(base).toHaveBeenCalledTimes(1);
		} finally {
			vi.useRealTimers();
		}
	});

	it('reads for itself when the early read failed', async () => {
		prefetchWindow('/api/agents/coder/failed', (async () => json({ error: 'busy' }, 503)) as typeof fetch);
		const base = vi.fn(async (_input: RequestInfo | URL) => json({ messages: [message('u1')], window: { before: null, total: 1 } }));
		await windowedFetch('/api/agents/coder/failed', base as typeof fetch)('http://localhost/api/agents/coder/failed?view=history');
		expect(base).toHaveBeenCalledTimes(1);
	});

	it('asks for the latest turns, then starts a read again at the same message', async () => {
		const asked: string[] = [];
		const base = vi.fn(async (input: RequestInfo | URL) => {
			asked.push(String(input));
			return json({ messages: [message('u5'), message('a5')], window: { before: 'u5', total: 12 } });
		});
		const fetcher = windowedFetch('/api/agents/coder/t1', base as typeof fetch);
		await fetcher('http://localhost/api/agents/coder/t1?view=history');
		await fetcher('http://localhost/api/agents/coder/t1?view=history');
		expect(asked[0]).toBe(`http://localhost/api/agents/coder/t1?view=history&turns=${WINDOW_TURNS}`);
		expect(asked[1]).toBe(`http://localhost/api/agents/coder/t1?view=history&turns=${WINDOW_TURNS}&from=u5`);
	});

	it('leaves the live updates, sends and other conversations alone', async () => {
		const base = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => json({}));
		const fetcher = windowedFetch('/api/agents/coder/t1', base as typeof fetch);
		await fetcher('http://localhost/api/agents/coder/t1?view=updates&offset=1');
		await fetcher('http://localhost/api/agents/coder/t1', { method: 'POST', body: '{}' });
		await fetcher('http://localhost/api/agents/coder/t2?view=history');
		expect(base.mock.calls.map(([input]) => String(input))).toEqual([
			'http://localhost/api/agents/coder/t1?view=updates&offset=1',
			'http://localhost/api/agents/coder/t1',
			'http://localhost/api/agents/coder/t2?view=history',
		]);
	});

	it('reads the whole history, as before, when the window fails on the server', async () => {
		const base = vi.fn(async (input: RequestInfo | URL) => (String(input).includes('turns=') ? json({ error: 'boom' }, 500) : json({ messages: [message('u0')] })));
		const response = await windowedFetch('/api/agents/coder/t3', base as typeof fetch)('http://localhost/api/agents/coder/t3?view=history');
		expect(base).toHaveBeenCalledTimes(2);
		expect(String(base.mock.calls[1][0])).toBe('http://localhost/api/agents/coder/t3?view=history');
		expect(((await response.json()) as { messages: Message[] }).messages[0].id).toBe('u0');
	});

	it('passes a refusal through for Flue to report', async () => {
		const response = await windowedFetch('/api/agents/coder/t4', (async () => json({ error: 'not found' }, 404)) as typeof fetch)('http://localhost/api/agents/coder/t4?view=history');
		expect(response.status).toBe(404);
	});
});

describe('scrolling up to older turns', () => {
	const open = async (path: string, live: Message[], before: string | null) => {
		await windowedFetch(path, (async () => json({ messages: live, window: { before, total: 40 } })) as typeof fetch)(`http://localhost${path}?view=history`);
		return renderHook(({ agent }) => useOlderTurns(path, client, agent), { initialProps: { agent: agentWith(live) } });
	};

	it('says there is more only when the opened window left turns out', async () => {
		const short = await open('/api/agents/coder/short', [message('u0'), message('a0')], null);
		expect(short.result.current.older?.more).toBe(false);
		const long = await open('/api/agents/coder/long', [message('u8'), message('a8')], 'u8');
		expect(long.result.current.older?.more).toBe(true);
	});

	it('puts each page in front, in order, with its files read through the conversation, and stops at the start', async () => {
		const path = '/api/agents/coder/pages';
		const pages: Record<string, unknown> = {
			u8: { messages: [message('u6'), message('a6', 'assistant', [{ type: 'file', id: 'f1', mediaType: 'image/png' }] as unknown as Message['parts'])], before: 'u6' },
			u6: { messages: [message('u4'), message('a4')], before: null },
		};
		const asked: string[] = [];
		vi.stubGlobal('fetch', async (url: string) => {
			asked.push(url);
			return json(pages[new URL(url, 'http://localhost').searchParams.get('before')!]);
		});
		const view = await open(path, [message('u8'), message('a8')], 'u8');
		act(() => view.result.current.older!.load());
		await waitFor(() => expect(view.result.current.messages.map((m) => m.id)).toEqual(['u6', 'a6', 'u8', 'a8']));
		expect((view.result.current.messages[1].parts[0] as { url?: string }).url).toBe('/files/f1');
		expect(view.result.current.older?.more).toBe(true);
		act(() => view.result.current.older!.load());
		await waitFor(() => expect(view.result.current.messages.map((m) => m.id)).toEqual(['u4', 'a4', 'u6', 'a6', 'u8', 'a8']));
		expect(view.result.current.older?.more).toBe(false);
		expect(asked).toEqual([`${path}/older?before=u8&turns=${WINDOW_TURNS}`, `${path}/older?before=u6&turns=${WINDOW_TURNS}`]);
	});

	it('keeps the pages while the conversation grows, and never shows a message twice', async () => {
		const path = '/api/agents/coder/grow';
		vi.stubGlobal('fetch', async () => json({ messages: [message('u6'), message('a6')], before: 'u6' }));
		const view = await open(path, [message('u8'), message('a8')], 'u8');
		act(() => view.result.current.older!.load());
		await waitFor(() => expect(view.result.current.messages).toHaveLength(4));
		view.rerender({ agent: agentWith([message('u8'), message('a8'), message('u9'), message('a9')]) });
		expect(view.result.current.messages.map((m) => m.id)).toEqual(['u6', 'a6', 'u8', 'a8', 'u9', 'a9']);
		view.rerender({ agent: agentWith([message('a6'), message('u8'), message('a8')]) });
		// Started elsewhere: the pages no longer join up, so only the live conversation shows.
		expect(view.result.current.messages.map((m) => m.id)).toEqual(['a6', 'u8', 'a8']);
		expect(view.result.current.older?.more).toBe(false);
	});

	it('stops when the conversation changed under the page, and offers a retry when a page fails', async () => {
		vi.stubGlobal('fetch', async () => json({ error: 'gone' }, 409));
		const gone = await open('/api/agents/coder/gone', [message('u8'), message('a8')], 'u8');
		act(() => gone.result.current.older!.load());
		await waitFor(() => expect(gone.result.current.older?.more).toBe(false));
		expect(gone.result.current.older?.failed).toBe(false);

		vi.stubGlobal('fetch', async () => json({ error: 'boom' }, 502));
		const broken = await open('/api/agents/coder/broken', [message('u8'), message('a8')], 'u8');
		act(() => broken.result.current.older!.load());
		await waitFor(() => expect(broken.result.current.older?.failed).toBe(true));
		expect(broken.result.current.older?.more).toBe(true);
		expect(broken.result.current.messages.map((m) => m.id)).toEqual(['u8', 'a8']);
	});
});

describe('tools the lean harness calls through call_tool', () => {
	it('draw as the tool they called, and keep one object per message across renders', async () => {
		const { toBlocks } = await import('@/components/thread/blocks');
		const called = message('a1', 'assistant', [
			{ type: 'dynamic-tool', toolName: 'call_tool', toolCallId: 't1', state: 'output-available', input: { name: 'show', arguments: { title: 'Plan' } }, output: { ok: true } },
		] as unknown as Message['parts']);
		const plain = message('u1');
		const agent = agentWith([plain, called]);
		const { result, rerender } = renderHook(() => useOlderTurns('/api/agents/coder/lean', client, agent));
		const shown = result.current.messages[1];
		expect(result.current.messages[0]).toBe(plain);
		expect(shown.parts[0]).toMatchObject({ toolName: 'show', input: { title: 'Plan' } });
		expect(toBlocks(shown.parts).map((block) => block.kind)).toEqual(['show']);
		rerender();
		expect(result.current.messages[1]).toBe(shown);
	});
});
