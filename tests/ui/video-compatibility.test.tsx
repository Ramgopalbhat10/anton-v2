import { afterEach, describe, expect, it, vi } from 'vitest';
import { convertVideo } from '@/lib/video-compatibility';

const MAX_BYTES = 64 * 1024 * 1024;

describe('convertVideo (mediabunny + WebCodecs)', () => {
	const originalFetch = globalThis.fetch;
	const originalDecoder = globalThis.VideoDecoder;
	const originalEncoder = globalThis.VideoEncoder;

	afterEach(() => {
		globalThis.fetch = originalFetch;
		globalThis.VideoDecoder = originalDecoder;
		globalThis.VideoEncoder = originalEncoder;
		vi.restoreAllMocks();
	});

	it('rejects with RangeError and cancels the body when Content-Length exceeds 64 MiB', async () => {
		const cancel = vi.fn().mockResolvedValue(undefined);
		const body = { cancel, getReader: vi.fn() } as unknown as ReadableStream<Uint8Array>;
		globalThis.fetch = vi.fn().mockResolvedValue({
			ok: true,
			headers: new Headers({ 'Content-Length': String(MAX_BYTES + 1) }),
			body,
		} as Response);

		const controller = new AbortController();
		await expect(convertVideo('https://example.test/huge.mov', controller.signal)).rejects.toBeInstanceOf(RangeError);
		expect(cancel).toHaveBeenCalledTimes(1);
		expect(body.getReader).not.toHaveBeenCalled();
	});

	it('rejects with RangeError when streamed chunks exceed 64 MiB without Content-Length', async () => {
		let reads = 0;
		const chunk = new Uint8Array(32 * 1024 * 1024 + 1);
		const body = new ReadableStream<Uint8Array>({
			pull(stream) {
				if (reads < 2) {
					reads += 1;
					stream.enqueue(chunk);
				} else {
					stream.close();
				}
			},
		});
		globalThis.fetch = vi.fn().mockResolvedValue({
			ok: true,
			headers: new Headers(),
			body,
		} as Response);

		const controller = new AbortController();
		await expect(convertVideo('https://example.test/stream.mov', controller.signal)).rejects.toBeInstanceOf(RangeError);
		expect(reads).toBe(2);
	});

	it('rejects cleanly when aborted during fetch or before conversion', async () => {
		const controller = new AbortController();
		globalThis.fetch = vi.fn((_url, init) => {
			return new Promise<Response>((_resolve, reject) => {
				init?.signal?.addEventListener('abort', () => {
					reject(init.signal?.reason ?? new DOMException('Aborted', 'AbortError'));
				});
			});
		});

		const promise = convertVideo('https://example.test/video.mov', controller.signal);
		controller.abort();
		await expect(promise).rejects.toThrow();
	});

	it('fails with a non-RangeError when WebCodecs is unavailable', async () => {
		const body = new ReadableStream<Uint8Array>({
			start(stream) {
				stream.enqueue(new Uint8Array([0, 0, 0, 1]));
				stream.close();
			},
		});
		globalThis.fetch = vi.fn().mockResolvedValue({
			ok: true,
			headers: new Headers({ 'Content-Length': '4' }),
			body,
		} as Response);
		// Ensure WebCodecs globals are absent in test/unsupported browser environments.
		Object.defineProperty(globalThis, 'VideoDecoder', { value: undefined, configurable: true, writable: true });
		Object.defineProperty(globalThis, 'VideoEncoder', { value: undefined, configurable: true, writable: true });

		const controller = new AbortController();
		let caught: unknown;
		try {
			await convertVideo('https://example.test/small.mov', controller.signal);
		} catch (error) {
			caught = error;
		}
		expect(caught).toBeInstanceOf(Error);
		expect(caught).not.toBeInstanceOf(RangeError);
		expect((caught as Error).message).toMatch(/not supported/i);
	});
});
