import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import type { Machine } from '../../core/ports.ts';
import { CommandError, quote, text } from '../../core/shell.ts';
import type { MountedSkill } from '../settings/plugins.ts';

/** Beside the working folder, so outside the repository and its pull request. */
export const skillsDir = (machine: Machine) => `${machine.root}/skills`;

const MARKER = '.anton-skills';

/** The largest copy takes a few seconds; short enough not to hold a reply. */
const COPY_MS = 60_000;

const fingerprint = (skills: MountedSkill[]) => {
	const hash = createHash('sha256');
	for (const skill of skills)
		for (const [path, content] of Object.entries(skill.files)) {
			hash.update(`${skill.name}\0${path}\0`);
			hash.update(content);
			hash.update('\0');
		}
	return hash.digest('hex').slice(0, 32);
};

function makeTarHeader(options: { name: string; prefix?: string; size: number; typeflag: '0' | 'x' }): Uint8Array {
	const header = Buffer.alloc(512);
	header.write(options.name, 0, 100, 'utf8');
	header.write('0000644\0', 100, 8, 'ascii');
	header.write('0000000\0', 108, 8, 'ascii');
	header.write('0000000\0', 116, 8, 'ascii');
	header.write(`${options.size.toString(8).padStart(11, '0')}\0`, 124, 12, 'ascii');
	header.write('00000000000\0', 136, 12, 'ascii');
	header.fill(0x20, 148, 156);
	header.write(options.typeflag, 156, 1, 'ascii');
	header.write('ustar\0', 257, 6, 'ascii');
	header.write('00', 263, 2, 'ascii');
	if (options.prefix) header.write(options.prefix, 345, 155, 'utf8');
	let checksum = 0;
	for (let i = 0; i < 512; i += 1) checksum += header[i]!;
	header.write(`${checksum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii');
	return header;
}

function splitUstarPath(filePath: string): { prefix: string; name: string } | null {
	if (!/^[\x01-\x7f]*$/.test(filePath)) return null;
	if (filePath.length <= 100) return { prefix: '', name: filePath };
	for (let slash = filePath.lastIndexOf('/', 155); slash > 0; slash = filePath.lastIndexOf('/', slash - 1)) {
		if (filePath.length - slash - 1 <= 100) {
			return { prefix: filePath.slice(0, slash), name: filePath.slice(slash + 1) };
		}
		break;
	}
	return null;
}

function pad512(length: number): Uint8Array | null {
	const rem = length % 512;
	return rem === 0 ? null : Buffer.alloc(512 - rem);
}

/** Builds a POSIX USTAR/PAX gzipped tar archive in memory so skill files transfer compressed without per-file shell forks. */
export function packTarGz(entries: Array<{ path: string; content: Uint8Array }>): Uint8Array {
	const chunks: Uint8Array[] = [];
	for (let index = 0; index < entries.length; index += 1) {
		const { path, content } = entries[index]!;
		if (!path || path.startsWith('/') || path.includes('\0') || path.split('/').some((seg) => seg === '' || seg === '.' || seg === '..')) {
			throw new Error(`Invalid skill archive path: ${path}`);
		}
		const ustar = splitUstarPath(path);
		if (ustar) {
			chunks.push(makeTarHeader({ name: ustar.name, prefix: ustar.prefix, size: content.byteLength, typeflag: '0' }));
		} else {
			const recordSuffix = ` path=${path}\n`;
			let len = Buffer.byteLength(recordSuffix) + 1;
			let paxPayload: Buffer;
			for (;;) {
				const line = `${len}${recordSuffix}`;
				const actual = Buffer.byteLength(line);
				if (actual === len) {
					paxPayload = Buffer.from(line, 'utf8');
					break;
				}
				len = actual;
			}
			chunks.push(makeTarHeader({ name: `PaxHeader/${index}`, size: paxPayload.byteLength, typeflag: 'x' }), paxPayload);
			const paxPad = pad512(paxPayload.byteLength);
			if (paxPad) chunks.push(paxPad);
			chunks.push(makeTarHeader({ name: `file-${index}`, size: content.byteLength, typeflag: '0' }));
		}
		if (content.byteLength > 0) {
			chunks.push(content);
			const dataPad = pad512(content.byteLength);
			if (dataPad) chunks.push(dataPad);
		}
	}
	chunks.push(Buffer.alloc(1024));
	return new Uint8Array(gzipSync(Buffer.concat(chunks), { level: 6 }));
}

/** Streams a compressed tar archive into a staging folder and swaps it in atomically, so a command never sees half a copy. */
export async function copySkillFiles(machine: Machine, skills: MountedSkill[]): Promise<void> {
	const withFiles = skills.filter((skill) => Object.keys(skill.files).length > 0);
	if (withFiles.length === 0) return;
	const root = skillsDir(machine);
	const mark = fingerprint(withFiles);
	const current = await machine.exec(`cat ${quote(`${root}/${MARKER}`)} 2>/dev/null`, { plain: true });
	if (text(current.stdout).trim() === mark) return;
	const entries: Array<{ path: string; content: Uint8Array }> = [];
	for (const skill of withFiles) {
		for (const [path, content] of Object.entries(skill.files)) {
			const bytes = typeof content === 'string' ? Buffer.from(content) : Buffer.from(content.buffer, content.byteOffset, content.byteLength);
			entries.push({ path: `${skill.name}/${path}`, content: bytes });
		}
	}
	const archive = packTarGz(entries);
	// Written beside the folder and moved into place at the end, so a command never sees half a copy.
	const next = `${root}.next`;
	const command = [
		`rm -rf ${quote(next)}`,
		`mkdir -p ${quote(next)}`,
		`tar -xzf - -C ${quote(next)}`,
		`printf %s ${quote(mark)} > ${quote(`${next}/${MARKER}`)}`,
		`rm -rf ${quote(root)}`,
		`mv ${quote(next)} ${quote(root)}`,
	].join(' && ');
	const result = await machine.exec(command, {
		stdin: archive,
		timeoutMs: COPY_MS,
		plain: true,
	});
	if (result.exitCode !== 0) throw new CommandError('copy the skills into the sandbox', result);
}

const copies = new Map<string, Promise<void>>();

/** Does not hold the sandbox start: a few MB of skills take tens of seconds and most tasks never use them. */
export function copySkillFilesSoon(id: string, machine: Machine, skills: MountedSkill[], onError: (error: unknown) => void): void {
	const copy = copySkillFiles(machine, skills).catch(onError);
	copies.set(id, copy);
	void copy.finally(() => {
		if (copies.get(id) === copy) copies.delete(id);
	});
}

export function skillFilesReady(id: string): Promise<void> {
	return copies.get(id) ?? Promise.resolve();
}
