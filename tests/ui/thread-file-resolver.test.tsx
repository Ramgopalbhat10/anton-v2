import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Session } from '@/lib/api/sessions';
import { useThreadFileResolver } from '@/lib/thread-outputs';

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
const thread = (id: string, createdAt: string, lastReply: string) => ({ id, spaceId: 'space_1', createdAt, lastReply, cut: ['lastReply'] }) as unknown as Session;

afterEach(() => vi.unstubAllGlobals());

describe('matching a copied file path to a thread', () => {
	it('reads the project’s whole replies, since the task list cuts them, and finds the newest thread that named the file', async () => {
		const asked: string[] = [];
		vi.stubGlobal(
			'fetch',
			vi.fn(async (input: RequestInfo | URL) => {
				const url = String(input);
				asked.push(url);
				if (url.endsWith('/api/spaces/space_1/replies')) return json({ replies: [{ id: 't2', lastReply: `Done. The chart is in ${'x'.repeat(700)} ../outputs/chart.png` }, { id: 't1', lastReply: 'Saved ../outputs/chart.png' }] });
				return json({ outputs: [] });
			}),
		);
		const threads = [thread('t1', '2026-12-01T00:00:00Z', 'Saved ../outputs/chart.png'), thread('t2', '2026-12-02T00:00:00Z', 'Done. The chart is in xxxx')];
		const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
		const wrapper = ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client }, children);
		const { result } = renderHook(() => useThreadFileResolver('space_1', threads), { wrapper });
		// Before the whole replies arrive, the cut ones still serve.
		expect(result.current('../outputs/chart.png')).toEqual({ sessionId: 't1', path: 'chart.png' });
		await waitFor(() => expect(result.current('../outputs/chart.png')).toEqual({ sessionId: 't2', path: 'chart.png' }));
		expect(asked.filter((url) => url.endsWith('/replies'))).toHaveLength(1);
	});
});
