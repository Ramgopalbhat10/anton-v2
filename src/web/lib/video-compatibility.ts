import {
	BufferSource,
	BufferTarget,
	Conversion,
	Input,
	MATROSKA,
	MP4,
	MPEG_TS,
	OGG,
	Output,
	QTFF,
	QUALITY_MEDIUM,
	WEBM,
	WebMOutputFormat,
} from 'mediabunny';

const MAX_BYTES = 64 * 1024 * 1024;
const INPUT_FORMATS = [MP4, QTFF, MATROSKA, WEBM, OGG, MPEG_TS];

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
	const bytes = await readVideo(url, signal);
	signal.throwIfAborted();
	if (typeof VideoDecoder === 'undefined' || typeof VideoEncoder === 'undefined') {
		throw new Error('Browser video conversion is not supported');
	}
	const input = new Input({ source: new BufferSource(bytes), formats: INPUT_FORMATS });
	const target = new BufferTarget();
	const output = new Output({ format: new WebMOutputFormat(), target });
	let conversion: Conversion | null = null;
	const stop = () => {
		void conversion?.cancel().catch(() => undefined);
	};
	signal.addEventListener('abort', stop, { once: true });
	try {
		conversion = await Conversion.init({
			input,
			output,
			tracks: 'primary',
			showWarnings: false,
			video: (track) => {
				const w = track.displayWidth;
				const h = track.displayHeight;
				const scale = w > 1280 || h > 720 ? Math.min(1280 / w, 720 / h) : 1;
				const width = scale < 1 ? Math.max(2, Math.floor((w * scale) / 2) * 2) : undefined;
				const height = scale < 1 ? Math.max(2, Math.floor((h * scale) / 2) * 2) : undefined;
				return {
					...(width ? { width, height, fit: 'contain' as const } : {}),
					quality: QUALITY_MEDIUM,
				};
			},
			audio: { numberOfChannels: 2, quality: QUALITY_MEDIUM },
		});
		signal.throwIfAborted();
		if (!conversion.isValid) throw new Error('Conversion failed');
		await conversion.execute();
		signal.throwIfAborted();
		const buffer = target.buffer;
		if (!buffer || !buffer.byteLength) throw new Error('No converted video');
		if (buffer.byteLength >= MAX_BYTES) throw new RangeError('The converted video is too large');
		return new Blob([buffer], { type: 'video/webm' });
	} finally {
		signal.removeEventListener('abort', stop);
		input.dispose();
	}
}
