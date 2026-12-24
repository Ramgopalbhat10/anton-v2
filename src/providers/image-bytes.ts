import type { ImageReference } from '../core/ports.ts';

export function detectImageMime(bytes: Uint8Array): string {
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
	return 'image/png';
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
	return detectImageMime(bytes);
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

export function parseDataImageUrl(url: string): { bytes: Uint8Array; mimeType: string } | null {
	const match = /^data:(image\/[a-z0-9.+-]+);base64,(.+)$/i.exec(url.trim());
	if (!match) return null;
	const bytes = new Uint8Array(Buffer.from(match[2], 'base64'));
	if (!bytes.length) return null;
	return { bytes, mimeType: match[1].toLowerCase() };
}

export function aspectRatioToOpenAiSize(aspectRatio: string | undefined): string | undefined {
	switch (aspectRatio) {
		case '1:1':
			return '1024x1024';
		case '3:2':
		case '4:3':
		case '16:9':
		case '21:9':
			return '1536x1024';
		case '2:3':
		case '3:4':
		case '9:16':
			return '1024x1536';
		default:
			return undefined;
	}
}
