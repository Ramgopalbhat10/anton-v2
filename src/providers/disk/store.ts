import { mkdir, open, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseByteRange } from '../../core/byte-range.ts';
import type { ObjectStore } from '../../core/ports.ts';

/** For development and tests. */
export function diskStore(dir: string): ObjectStore {
	const fileFor = (key: string) => path.join(dir, ...key.split('/'));

	async function walk(folder: string): Promise<string[]> {
		const entries = await readdir(folder, { withFileTypes: true }).catch(() => []);
		const nested = await Promise.all(
			entries.map((entry) => {
				const full = path.join(folder, entry.name);
				return entry.isDirectory() ? walk(full) : Promise.resolve([full]);
			}),
		);
		return nested.flat();
	}

	return {
		name: 'disk',
		async put(key, body) {
			const file = fileFor(key);
			await mkdir(path.dirname(file), { recursive: true });
			await writeFile(file, body);
		},
		get: (key) => readFile(fileFor(key)).then((buffer) => new Uint8Array(buffer), () => null),
		async getRange(key, range) {
			const handle = await open(fileFor(key), 'r').catch(() => null);
			if (!handle) return null;
			try {
				const info = await handle.stat();
				if (!info.isFile()) return null;
				const parsed = parseByteRange(range, info.size);
				if (parsed.kind === 'invalid') return null;
				if (parsed.kind === 'unsatisfiable') return { status: 416, total: info.size };
				const length = parsed.end - parsed.start + 1;
				const buf = Buffer.allocUnsafe(length);
				let filled = 0;
				while (filled < length) {
					const { bytesRead } = await handle.read(buf, filled, length - filled, parsed.start + filled);
					if (bytesRead === 0) break;
					filled += bytesRead;
				}
				if (filled === 0) return { status: 416, total: info.size };
				return {
					status: 206,
					bytes: new Uint8Array(buf.buffer, buf.byteOffset, filled),
					start: parsed.start,
					end: parsed.start + filled - 1,
					total: info.size,
				};
			} finally {
				await handle.close();
			}
		},
		remove: (key) => rm(fileFor(key), { force: true }),
		has: (key) => stat(fileFor(key)).then(() => true, () => false),
		async list(prefix) {
			const files = await walk(fileFor(prefix));
			return Promise.all(
				files.map(async (file) => {
					const info = await stat(file);
					return { key: path.relative(dir, file).split(path.sep).join('/'), size: info.size, modifiedAt: info.mtimeMs };
				}),
			);
		},
	};
}
