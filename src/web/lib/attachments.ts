import { base64Bytes, MAX_ATTACHMENTS, MAX_PICTURES_BYTES } from '../../core/attachments';

/** An image picked for the next message: the bytes for the agent, a URL for the preview, and the original File when read from disk/clipboard. */
export type ImageAttachment = { id: string; filename: string; mimeType: string; data: string; preview: string; file?: File };

export const imageFromBase64 = (data: string, filename: string, mimeType = 'image/png', id: string = crypto.randomUUID()): ImageAttachment => ({
	id,
	filename,
	mimeType,
	data,
	preview: `data:${mimeType};base64,${data}`,
});

export function imageFromDataUrl(url: string, filename: string): ImageAttachment {
	return imageFromBase64(url.slice(url.indexOf(',') + 1), filename, /^data:([^;,]+)/.exec(url)?.[1] ?? 'image/png');
}

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

/** Any other file picked for the next message: uploaded when it is sent, saved where the agent's tools reach it and read as text. */
export type FileAttachment = { id: string; file: File; name: string; size: number };
export const LIMIT_NOTE = `Up to ${MAX_ATTACHMENTS} files per message.`;
/** As the server takes (MAX_UPLOAD_BYTES). */
export const MAX_FILE_BYTES = 20 * 1024 * 1024;

function readAsDataUrl(file: File): Promise<string> {
	return new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => resolve(String(reader.result));
		reader.onerror = () => reject(reader.error ?? new Error('Could not read the file'));
		reader.readAsDataURL(file);
	});
}

/** Whether the model is handed the file as a picture: an image it can see, small enough to send as one. */
export const sentAsImage = (file: File) => IMAGE_TYPES.has(file.type) && file.size <= MAX_IMAGE_BYTES;

export type Held = { images: ImageAttachment[]; files: FileAttachment[] };

const asFile = (file: File, id: string = crypto.randomUUID()): FileAttachment => ({ id, file, name: file.name || 'file', size: file.size });

/** Reads picked, pasted or dropped files in order: images the model sees as images, anything else (and an image too large) as a file. Says why any were left out. */
export async function readAttachments(files: File[]): Promise<{ picked: (ImageAttachment | FileAttachment)[]; rejected: string | null }> {
	const fits = files.filter((file) => file.size <= MAX_FILE_BYTES);
	const kept = fits.slice(0, MAX_ATTACHMENTS);
	const settled = await Promise.allSettled(
		kept.map(async (file) => (sentAsImage(file) ? { ...imageFromDataUrl(await readAsDataUrl(file), file.name || 'image'), file } : asFile(file))),
	);
	const picked = settled.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : []));
	const unreadable = kept.filter((_, index) => settled[index]!.status === 'rejected').map((file) => file.name || 'image');
	const notes: string[] = [];
	if (unreadable.length) notes.push(`Could not read ${unreadable.join(', ')}.`);
	if (fits.length < files.length) notes.push('Files up to 20 MB can be attached.');
	if (kept.length < fits.length) notes.push(LIMIT_NOTE);
	return { picked, rejected: notes.length ? notes.join(' ') : null };
}

export const picturesBytes = (images: ImageAttachment[]) => images.reduce((sum, image) => sum + base64Bytes(image.data.length), 0);

/** Adds the first `room` of `added`. An image that would take the message's pictures past their total size is held as a file, or, for a chat with no Library to open it from, named in `left`. */
export function hold(before: Held, added: (ImageAttachment | FileAttachment)[], room = Infinity, library = true): Held & { left: string[] } {
	const images = [...before.images];
	const files = [...before.files];
	const left: string[] = [];
	let bytes = picturesBytes(images);
	for (const item of added.slice(0, Math.max(0, room))) {
		if (!('data' in item)) files.push(item);
		else if (bytes + picturesBytes([item]) <= MAX_PICTURES_BYTES) {
			bytes += picturesBytes([item]);
			images.push(item);
		} else if (library) files.push(asFile(imageFile(item), item.id));
		else left.push(item.filename);
	}
	return { images, files, left };
}

/** Images as the agent runtime takes them with a message. */
export const deliveredImages = (images: ImageAttachment[]) => images.map(({ data, mimeType, filename }) => ({ type: 'image' as const, data, mimeType, filename }));

export function imageFile(image: ImageAttachment): File {
	if (image.file) {
		return image.file.name === image.filename
			? image.file
			: new File([image.file], image.filename, { type: image.file.type || image.mimeType, lastModified: image.file.lastModified });
	}
	const bytes = Uint8Array.from(atob(image.data), (char) => char.charCodeAt(0));
	return new File([bytes], image.filename, { type: image.mimeType });
}
