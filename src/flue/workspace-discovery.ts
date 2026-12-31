import { posix } from 'node:path';
import type { FileStat, SandboxDriver } from '@flue/runtime';
import type { Machine } from '../core/ports.ts';
import { quote, text } from '../core/shell.ts';

/*
 * At each reply's start the runtime reads the workspace for its prompt (`discoverSessionContext`): AGENTS.md, CLAUDE.md,
 * `.agents/skills/<name>/SKILL.md` and the working folder's listing, one call at a time. On a machine each call is a
 * command, about a second on Modal, so a chat's or review's reply waited 4 to 10 s before its first model call (prod,
 * Dec 2026). One command reads them all at the first of those calls, and the others are answered from it.
 * Each answer is what the driver's own call gives (the same commands, the file's bytes decoded the same way); anything
 * it holds no answer for goes to the driver. It ends at the listing (the last read), at any other call, or after
 * `SNAPSHOT_MS`, so a file changed later is never answered from it.
 */

const SNAPSHOT_MS = 30_000;
const END = '__anton_discovery_end__';

type Snapshot = {
	exists: Map<string, boolean>;
	files: Map<string, string>;
	listings: Map<string, string[]>;
	stats: Map<string, FileStat>;
};

const decode = (value: string) => Buffer.from(value, 'base64');

export function discoveryScript(cwd: string): string {
	const skills = posix.join(cwd, '.agents/skills');
	return [
		'b() { printf %s "$1" | base64 -w0; }',
		'e() { if test -e "$1"; then printf \'E %s 1\\n\' "$(b "$1")"; else printf \'E %s 0\\n\' "$(b "$1")"; fi; }',
		'f() { if test -f "$1" && test -r "$1"; then printf \'F %s %s %s\\n\' "$(b "$1")" "$(wc -c < "$1" | tr -d \' \')" "$(base64 -w0 < "$1")"; fi; }',
		'l() { if o=$(ls -A1 -- "$1" 2>/dev/null); then printf \'L %s %s\\n\' "$(b "$1")" "$(printf %s "$o" | base64 -w0)"; fi; }',
		's() { if o=$(stat -L -c \'%F|%s|%Y\' -- "$1" 2>/dev/null && { test -L "$1" && echo link || echo plain; }); then printf \'S %s %s\\n\' "$(b "$1")" "$(printf %s "$o" | base64 -w0)"; fi; }',
		`for n in AGENTS.md CLAUDE.md; do p=${quote(cwd)}/$n; e "$p"; f "$p"; done`,
		`k=${quote(skills)}; e "$k"`,
		'if test -d "$k"; then l "$k"; ls -A1 -- "$k" 2>/dev/null | while IFS= read -r d; do s "$k/$d"; e "$k/$d/SKILL.md"; f "$k/$d/SKILL.md"; done; fi',
		`l ${quote(cwd)}`,
		`echo ${END}`,
	].join('\n');
}

/** Null unless the output is whole: a provider can stop collecting output it is still sending. */
export function parseDiscovery(out: string): Snapshot | null {
	const lines = out.split('\n');
	if (!lines.includes(END)) return null;
	const snapshot: Snapshot = { exists: new Map(), files: new Map(), listings: new Map(), stats: new Map() };
	for (const line of lines) {
		const [kind, encoded, first, second] = line.split(' ');
		if (!encoded) continue;
		const path = posix.normalize(decode(encoded).toString('utf8'));
		if (kind === 'E') snapshot.exists.set(path, first === '1');
		else if (kind === 'F') {
			const bytes = decode(second ?? '');
			if (bytes.length === Number(first)) snapshot.files.set(path, text(bytes));
		} else if (kind === 'L') {
			snapshot.listings.set(path, decode(first ?? '').toString('utf8').split('\n').filter(Boolean));
		} else if (kind === 'S') {
			const [fields, link] = decode(first ?? '').toString('utf8').trim().split('\n');
			const [type, size, mtime] = fields.split('|');
			snapshot.stats.set(path, {
				isFile: type.startsWith('regular'),
				isDirectory: type === 'directory',
				isSymbolicLink: link === 'link',
				size: Number(size),
				mtime: new Date(Number(mtime) * 1000),
			});
		}
	}
	return snapshot;
}

/**
 * The working folder's listing as the conversation's first reply saw it. Flue puts the listing in the system prompt, so
 * a file the agent added at the top level changed the prompt at the next reply and every provider read the whole
 * conversation again uncached (12 of December's 50 prompt changes in prod). Only the runtime's discovery read is
 * answered from it; the agent's own reads of the folder are always live.
 */
export type ListingPin = { pinned(): readonly string[] | null; keep(listing: string[]): void };

/** The driver, with the reply start's workspace reads answered from one command. */
export function withDiscoverySnapshot(driver: SandboxDriver, machine: Machine, cwd: string, now: () => number = Date.now, listing?: ListingPin): SandboxDriver {
	const root = posix.normalize(cwd);
	const trigger = posix.join(root, 'AGENTS.md');
	let snapshot: Promise<Snapshot | null> | null = null;
	let open = true;
	let until = 0;
	const close = () => {
		open = false;
		snapshot = null;
	};
	async function answer<T>(path: string, pick: (found: Snapshot, path: string) => T | undefined, first = false): Promise<T | undefined> {
		if (!open) return undefined;
		if (!snapshot) {
			// Only the runtime's first read starts it, so any other use of the sandbox never pays for it.
			if (!first || path !== trigger) {
				close();
				return undefined;
			}
			until = now() + SNAPSHOT_MS;
			snapshot = machine
				.exec(discoveryScript(root), { plain: true })
				.then((result) => (result.exitCode === 0 ? parseDiscovery(text(result.stdout)) : null))
				.catch(() => null);
		}
		const found = await snapshot;
		if (!found || now() > until) {
			close();
			return undefined;
		}
		return pick(found, path);
	}
	const passing = <A extends unknown[], R>(call: (...args: A) => Promise<R>) => (...args: A): Promise<R> => {
		close();
		return call(...args);
	};
	return {
		exec: passing(driver.exec),
		readFileBuffer: passing(driver.readFileBuffer),
		writeFile: passing(driver.writeFile),
		mkdir: passing(driver.mkdir),
		rm: passing(driver.rm),
		async exists(path) {
			const key = posix.normalize(path);
			return (await answer(key, (found) => found.exists.get(key), true)) ?? driver.exists(path);
		},
		async readFile(path) {
			const key = posix.normalize(path);
			return (await answer(key, (found) => found.files.get(key))) ?? driver.readFile(path);
		},
		async stat(path) {
			const key = posix.normalize(path);
			return (await answer(key, (found) => found.stats.get(key))) ?? driver.stat(path);
		},
		async readdir(path) {
			const key = posix.normalize(path);
			const discovering = key === root && open && snapshot !== null;
			const listed = await answer(key, (found) => found.listings.get(key));
			// The working folder's listing is the runtime's last read.
			if (key === root) close();
			if (!discovering || !listing) return listed ?? driver.readdir(path);
			const pinned = listing.pinned();
			if (pinned) return [...pinned];
			const live = listed ?? (await driver.readdir(path));
			listing.keep(live);
			return live;
		},
	};
}
