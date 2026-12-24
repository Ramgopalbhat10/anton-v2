import { InvalidInputError } from '../core/errors.ts';
import type { ImageReference } from '../core/ports.ts';

export const MAX_IMAGE_BYTES = 25 * 1024 * 1024;
export const MAX_IMAGE_JSON_BYTES = 36 * 1024 * 1024;
export const MAX_CATALOG_JSON_BYTES = 4 * 1024 * 1024;
export const MAX_ERROR_BYTES = 8 * 1024;

export const OPENAI_STANDARD_ASPECT_RATIOS = ['1:1', '3:2', '2:3'] as const;

export function detectImageMime(bytes: Uint8Array): string | null {
	if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png';
	if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
	if (
		bytes.length >= 12 &&
		bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
		bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
	) {
		return 'image/webp';
	}
	if (bytes.length >= 4 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) return 'image/gif';
	return null;
}

const FORMAT_MIME: Record<string, string> = {
	png: 'image/png',
	jpeg: 'image/jpeg',
	jpg: 'image/jpeg',
	webp: 'image/webp',
	gif: 'image/gif',
};

export function mimeFromOutputFormat(format: string | undefined, bytes: Uint8Array): string {
	const cleaned = format?.trim().toLowerCase().split(';')[0];
	if (cleaned?.startsWith('image/')) return cleaned;
	if (cleaned && FORMAT_MIME[cleaned]) return FORMAT_MIME[cleaned];
	return detectImageMime(bytes) ?? 'image/png';
}

const MIME_EXT: Record<string, string> = {
	'image/png': 'png',
	'image/jpeg': 'jpg',
	'image/webp': 'webp',
	'image/gif': 'gif',
};

export function extensionForMime(mimeType: string): string {
	return MIME_EXT[mimeType.toLowerCase().split(';')[0]] ?? 'png';
}

export function toDataUrl(reference: ImageReference): string {
	return `data:${reference.mimeType};base64,${Buffer.from(reference.bytes).toString('base64')}`;
}

export function decodeBoundedBase64(
	b64: string,
	maxBytes = MAX_IMAGE_BYTES,
	tooLargeMessage = 'Generated image exceeds the 25 MB limit.',
): Uint8Array {
	const maxChars = Math.ceil(maxBytes / 3) * 4;
	if (b64.length > maxChars) {
		let nonWs = 0;
		for (let i = 0; i < b64.length; i++) {
			const code = b64.charCodeAt(i);
			if (code !== 32 && code !== 10 && code !== 13 && code !== 9 && ++nonWs > maxChars) {
				throw new Error(tooLargeMessage);
			}
		}
	}
	const bytes = new Uint8Array(Buffer.from(b64, 'base64'));
	if (bytes.byteLength > maxBytes) throw new Error(tooLargeMessage);
	return bytes;
}

export function parseDataImageUrl(url: string, maxBytes = MAX_IMAGE_BYTES): { bytes: Uint8Array; mimeType: string } | null {
	const match = /^data:(image\/[a-z0-9.+-]+);base64,(.+)$/i.exec(url.trim());
	if (!match) return null;
	const bytes = decodeBoundedBase64(match[2], maxBytes);
	if (!bytes.length) return null;
	return { bytes, mimeType: match[1].toLowerCase() };
}

export async function readBoundedBytes(response: Response, maxBytes: number, tooLargeMessage: string): Promise<Uint8Array> {
	if (!response.body) return new Uint8Array(0);
	const reader = response.body.getReader();
	const chunks: Uint8Array[] = [];
	let total = 0;
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			total += value.byteLength;
			if (total > maxBytes) {
				await reader.cancel();
				throw new Error(tooLargeMessage);
			}
			chunks.push(value);
		}
	} finally {
		reader.releaseLock();
	}
	return new Uint8Array(Buffer.concat(chunks));
}

export async function readBoundedJson<T>(response: Response, maxBytes: number, tooLargeMessage: string): Promise<T> {
	const bytes = await readBoundedBytes(response, maxBytes, tooLargeMessage);
	try {
		return JSON.parse(Buffer.from(bytes).toString('utf8')) as T;
	} catch {
		throw new InvalidInputError('Provider returned invalid JSON.');
	}
}

export async function readBoundedErrorText(response: Response, maxBytes = MAX_ERROR_BYTES, maxChars = 300): Promise<string> {
	if (!response.body) return '';
	const reader = response.body.getReader();
	const chunks: Uint8Array[] = [];
	let total = 0;
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			total += value.byteLength;
			chunks.push(value);
			if (total >= maxBytes) {
				await reader.cancel();
				break;
			}
		}
	} finally {
		reader.releaseLock();
	}
	return Buffer.concat(chunks).subarray(0, maxBytes).toString('utf8').slice(0, maxChars);
}

export function aspectRatioToOpenAiSize(aspectRatio: string | undefined): string | undefined {
	switch (aspectRatio) {
		case '1:1':
			return '1024x1024';
		case '3:2':
			return '1536x1024';
		case '2:3':
			return '1024x1536';
		default:
			return undefined;
	}
}
