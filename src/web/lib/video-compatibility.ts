import { FFmpeg } from '@ffmpeg/ffmpeg';
import classWorkerURL from '@ffmpeg/ffmpeg/worker?worker&url';
import coreURL from '@ffmpeg/core?url';
import wasmURL from '@ffmpeg/core/wasm?url';

const MAX_BYTES = 64 * 1024 * 1024;

async function readVideo(url: string, signal: AbortSignal): Promise<Uint8Array> {
	const response = await fetch(url, { signal });
	if (!response.ok || !response.body) throw new Error('Could not read the video');
	if (Number(response.headers.get('Content-Length')) > MAX_BYTES) {
		await response.body.cancel();
		throw new RangeError('The video is too large to convert');
	}
	let size = 0;
	const chunks: Uint8Array[] = [];
	const reader = response.body.getReader();
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			size += value.byteLength;
			if (size > MAX_BYTES) {
				await reader.cancel();
				throw new RangeError('The video is too large to convert');
			}
			chunks.push(value);
		}
	} finally {
		reader.releaseLock();
	}
	const input = new Uint8Array(size);
	let offset = 0;
	for (const chunk of chunks) {
		input.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return input;
}

export async function convertVideo(url: string, cancelled: AbortSignal): Promise<Blob> {
	const signal = AbortSignal.any([cancelled, AbortSignal.timeout(120_000)]);
	const input = await readVideo(url, signal);
	signal.throwIfAborted();
	const ffmpeg = new FFmpeg();
	const stop = () => ffmpeg.terminate();
	signal.addEventListener('abort', stop, { once: true });
	const absolute = (asset: string) => new URL(asset, location.href).href;
	try {
		await ffmpeg.load({ classWorkerURL: absolute(classWorkerURL), coreURL: absolute(coreURL), wasmURL: absolute(wasmURL) });
		await ffmpeg.writeFile('input', input);
		const success = await ffmpeg.exec([
			'-max_alloc', String(128 * 1024 * 1024), '-protocol_whitelist', 'file', '-i', 'input', '-map', '0:V:0', '-map', '0:a:0?',
			'-vf', 'scale=min(1280\\,iw):min(720\\,ih):force_original_aspect_ratio=decrease:force_divisible_by=2',
			'-c:v', 'libvpx', '-pix_fmt', 'yuv420p', '-deadline', 'realtime', '-cpu-used', '8', '-b:v', '1M',
			'-c:a', 'libopus', '-ac', '2', '-b:a', '96k', '-fs', String(MAX_BYTES), 'preview.webm',
		]);
		if (success !== 0) throw new Error('Conversion failed');
		const output = await ffmpeg.readFile('preview.webm');
		if (typeof output === 'string' || !output.byteLength) throw new Error('No converted video');
		if (output.byteLength >= MAX_BYTES) throw new RangeError('The converted video is too large');
		return new Blob([output as Uint8Array<ArrayBuffer>], { type: 'video/webm' });
	} finally {
		signal.removeEventListener('abort', stop);
		stop();
	}
}
