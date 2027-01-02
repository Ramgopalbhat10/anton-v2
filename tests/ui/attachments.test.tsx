import { expect, it } from 'vitest';
import { hold, imageFromBase64, readAttachments } from '@/lib/attachments';

const NOTHING = { images: [], files: [] };
const MB = 1024 * 1024;
/** Base64 for `bytes` zero bytes. */
const picture = (name: string, bytes: number) => imageFromBase64('A'.repeat((bytes * 4) / 3), name);

it('holds images past the total size of a message as files, and still takes a smaller one that fits', () => {
	const held = hold(NOTHING, [picture('a.png', 9 * MB), picture('b.png', 9 * MB), picture('c.png', 3 * MB), picture('d.png', 1.5 * MB)]);
	expect(held.images.map((image) => image.filename)).toEqual(['a.png', 'b.png', 'd.png']);
	expect(held.files.map((file) => [file.name, file.size])).toEqual([['c.png', 3 * MB]]);
});

it('adds only as many as there is room for, and none when a message is over the limit', () => {
	const added = [picture('a.png', 3), picture('b.png', 3)];
	expect(hold(NOTHING, added, 1).images).toHaveLength(1);
	expect(hold(NOTHING, added, -1)).toMatchObject(NOTHING);
});

it('reads the first ten files that fit, in the order picked', async () => {
	const files = Array.from({ length: 12 }, (_, i) => new File(['x'], i % 2 ? `${i}.png` : `${i}.txt`, { type: i % 2 ? 'image/png' : 'text/plain' }));
	const { picked, rejected } = await readAttachments(files);
	expect(picked.map((item) => ('data' in item ? item.filename : item.name))).toEqual(files.slice(0, 10).map((file) => file.name));
	expect(rejected).toBe('Up to 10 files per message.');
});
