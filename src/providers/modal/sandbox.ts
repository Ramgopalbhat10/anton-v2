import { randomUUID } from 'node:crypto';
import type { App, Image, ModalClient, Sandbox } from 'modal';
import type { Acquired, AcquireRequest, ExecOptions, ExecResult, Machine, MachineOrigin, Pty, SandboxProvider, SandboxResources } from '../../core/ports.ts';
import { fileError } from '../../core/machine-fs.ts';
import { quote } from '../../core/shell.ts';
import { DESKTOP_PACKAGES, selkiesInstallCommand } from '../../core/desktop.ts';

export type ModalOptions = {
	app: string;
	baseImage: string;
	/** Installed into every new image so the screenshot tool starts fast. */
	browserPackage: string;
	fileApi?: boolean;
};

type State = { sandboxId: string };

const ROOT = '/workspace';
const TAG = 'anton-task';
/** Modal caches the image after the first build. */
const toolchain = (browserPackage: string) => [
	'RUN apt-get update && apt-get install -y --no-install-recommends curl git ripgrep python3 python3-pip python3-venv ca-certificates procps less && rm -rf /var/lib/apt/lists/*',
	'RUN command -v corepack >/dev/null && corepack enable || true',
	// Images without Node skip the browser; the screenshot tool then says what is missing.
	`RUN command -v npm >/dev/null && npm install -g ${browserPackage} && playwright install --with-deps chromium || true`,
	// The desktop for the Computer panel; it starts only when the panel or the agent first needs it.
	`RUN apt-get update && apt-get install -y --no-install-recommends ${DESKTOP_PACKAGES.join(' ')} && rm -rf /var/lib/apt/lists/*`,
	`RUN ${selkiesInstallCommand()}`,
	`RUN mkdir -p ${ROOT}/outputs`,
];

type TaggedSandbox = { sandboxId: string; getTags(): Promise<Record<string, string>> };

const TAG_READS_AT_ONCE = 8;

/** Immutable per sandbox id: caches tag lookups across polls, prunes exited sandboxes, and retries failed reads. */
export async function collectRunningKeys(
	sandboxes: readonly TaggedSandbox[],
	cache: Map<string, string | null>,
	tag = TAG,
): Promise<Set<string>> {
	const liveIds = new Set(sandboxes.map((sandbox) => sandbox.sandboxId));
	for (const id of cache.keys()) if (!liveIds.has(id)) cache.delete(id);
	const uncached = sandboxes.filter((sandbox) => !cache.has(sandbox.sandboxId));
	let next = 0;
	await Promise.all(
		Array.from({ length: Math.min(TAG_READS_AT_ONCE, uncached.length) }, async () => {
			while (next < uncached.length) {
				const sandbox = uncached[next++]!;
				try {
					const tags = await sandbox.getTags();
					cache.set(sandbox.sandboxId, tags[tag] ?? null);
				} catch {
					// Leave uncached so transient RPC errors retry on the next poll.
				}
			}
		}),
	);
	const keys = new Set<string>();
	for (const sandbox of sandboxes) {
		const key = cache.get(sandbox.sandboxId);
		if (key) keys.add(key);
	}
	return keys;
}

/** A stopped task comes back from the exit snapshot Modal takes when its sandbox ends. */
export function modalSandboxProvider(options: ModalOptions): SandboxProvider {
	let clientPromise: Promise<ModalClient> | undefined;
	const getClient = () => (clientPromise ??= import('modal').then(({ ModalClient }) => new ModalClient()));
	const sandboxKeys = new Map<string, string | null>();
	let app: Promise<App> | undefined;
	const appRef = () => (app ??= getClient().then((client) => client.apps.fromName(options.app, { createIfMissing: true })));
	const nameFor = (key: string) => `task-${key}`;

	async function create(key: string, image: Image, ports: number[], resources: SandboxResources): Promise<Sandbox> {
		const client = await getClient();
		const sandbox = await client.sandboxes.create(await appRef(), image, {
			// Unset lets Modal pick, which is gVisor; a VM brings its own kernel for Docker and FUSE at the same price.
			...(resources.runtime === 'vm' ? { runtime: 'vm' as const } : {}),
			encryptedPorts: ports,
			name: nameFor(key),
			tags: { [TAG]: key },
			workdir: ROOT,
			timeoutMs: resources.lifetimeMs,
			idleTimeoutMs: resources.idleTimeoutMs,
			cpu: resources.cpu,
			memoryMiB: resources.memoryMiB,
			...(resources.regions.length ? { regions: resources.regions } : {}),
			...(resources.allowedDomains.length ? { outboundDomainAllowlist: resources.allowedDomains } : {}),
			experimentalOptions: { enable_exit_snapshot: true },
		});
		sandboxKeys.set(sandbox.sandboxId, key);
		return sandbox;
	}

	async function findRunning(key: string): Promise<Sandbox | null> {
		const client = await getClient();
		const sandbox = await client.sandboxes.fromName(options.app, nameFor(key)).catch(() => null);
		return sandbox && (await sandbox.poll()) === null ? sandbox : null;
	}

	async function exitImage(state: State | null): Promise<Image | null> {
		if (!state) return null;
		const client = await getClient();
		const previous = await client.sandboxes.fromId(state.sandboxId).catch(() => null);
		return previous?.experimentalGetExitSnapshot({ timeoutMs: 120_000 }).catch(() => null) ?? null;
	}

	/** Best first. */
	async function startingImage(state: State | null, request: AcquireRequest): Promise<[Image, MachineOrigin]> {
		const resumed = await exitImage(state);
		if (resumed) return [resumed, 'resumed'];
		const client = await getClient();
		if (request.image) {
			// Images belong to one Modal workspace: after a token for another workspace, or the image's deletion, the
			// prepared image is gone for good. Starting from the base still works; the caller sees 'base' and drops it.
			const prepared = await client.images.fromId(request.image).catch((error: unknown) => {
				console.error(`[modal] prepared image ${request.image} is unusable, starting from the base image: ${error instanceof Error ? error.message : String(error)}`);
				return null;
			});
			if (prepared) return [prepared, 'image'];
		}
		const base = client.images.fromRegistry(request.baseImage ?? options.baseImage);
		return [base.dockerfileCommands(toolchain(options.browserPackage)), 'base'];
	}

	function acquired(sandbox: Sandbox, origin: MachineOrigin): Acquired {
		return { machine: modalMachine(sandbox, options.fileApi), origin, state: JSON.stringify({ sandboxId: sandbox.sandboxId } satisfies State) };
	}

	return {
		name: 'modal',
		async acquire(request) {
			const running = await findRunning(request.key);
			if (running) return acquired(running, 'live');
			const [startImage, origin] = await startingImage(request.state ? (JSON.parse(request.state) as State) : null, request);
			return acquired(await create(request.key, startImage, request.ports, request.resources), origin);
		},
		async find(key) {
			const running = await findRunning(key);
			return running && modalMachine(running, options.fileApi);
		},
		rootOf: () => ROOT,
		async running() {
			const client = await getClient();
			const sandboxes: Sandbox[] = [];
			for await (const sandbox of client.sandboxes.list({ appId: (await appRef()).appId })) sandboxes.push(sandbox);
			return collectRunningKeys(sandboxes, sandboxKeys);
		},
		async stop(state) {
			const { sandboxId } = JSON.parse(state) as State;
			sandboxKeys.delete(sandboxId);
			const client = await getClient();
			const sandbox = await client.sandboxes.fromId(sandboxId).catch(() => null);
			// Wait for shutdown, so a stopped task never reads as running.
			await sandbox?.terminate({ wait: true });
		},
		async snapshot(machine) {
			const client = await getClient();
			// A machine's id is its sandbox id, so wrapped machines snapshot too.
			const sandbox = await client.sandboxes.fromId(machine.id);
			const image = await sandbox.snapshotFilesystem({ timeoutMs: 300_000, ttlMs: null });
			return image.imageId;
		},
	};
}

/**
 * How long the output may stay quiet after the shell exits before Anton stops
 * waiting for it: a server started in the background holds the stream open
 * forever, while a large file still streaming keeps arriving.
 */
const OUTPUT_GRACE_MS = 1000;

function collect(stream: ReadableStream<Uint8Array>): { settle: () => Promise<Uint8Array> } {
	const reader = stream.getReader();
	const chunks: Uint8Array[] = [];
	let lastChunkAt = Date.now();
	let finished = false;
	const done = (async () => {
		for (let next = await reader.read(); !next.done; next = await reader.read()) {
			chunks.push(next.value);
			lastChunkAt = Date.now();
		}
	})()
		.catch(() => undefined)
		.finally(() => (finished = true));
	return {
		async settle() {
			const settleFrom = Date.now();
			while (!finished && Date.now() - Math.max(lastChunkAt, settleFrom) < OUTPUT_GRACE_MS) {
				const wait = OUTPUT_GRACE_MS - (Date.now() - Math.max(lastChunkAt, settleFrom));
				await Promise.race([done, new Promise((resolve) => setTimeout(resolve, Math.max(wait, 10)))]);
			}
			if (!finished) void reader.cancel().catch(() => undefined);
			return new Uint8Array(Buffer.concat(chunks));
		},
	};
}

const EXEC_TAG = 'ANTON_EXEC';

/** Modal cannot cancel an exec, so a stopped command's processes are found by their tag and killed. */
async function killTagged(sandbox: Sandbox, tag: string): Promise<void> {
	const script = `for p in /proc/[0-9]*; do tr '\\0' '\\n' < $p/environ 2>/dev/null | grep -qx ${EXEC_TAG}=${tag} && kill -KILL "\${p#/proc/}"; done`;
	await sandbox
		.exec(['bash', '-c', script])
		.then((process) => process.wait())
		.catch(() => undefined);
}

function reasonOf(error: unknown): string | null {
	if (!(error instanceof Error)) return null;
	if (error.name === 'SandboxFilesystemNotFoundError') return 'No such file or directory';
	if (error.name === 'SandboxFilesystemIsADirectoryError') return 'Is a directory';
	if (error.name === 'SandboxFilesystemNotADirectoryError') return 'Not a directory';
	if (error.name === 'SandboxFilesystemPermissionError') return 'Permission denied';
	return null;
}

/**
 * Through Modal's own file tool rather than `bash -l`. It takes absolute paths only and has a read size limit; anything
 * else goes to the shell. Unlike `cat >`, its write makes missing folders.
 */
function fileApi(sandbox: Sandbox): Pick<Machine, 'readFile' | 'writeFile'> {
	return {
		async readFile(file) {
			if (!file.startsWith('/')) return null;
			try {
				return await sandbox.filesystem.readBytes(file);
			} catch (error) {
				const reason = reasonOf(error);
				if (reason) throw fileError('read', file, reason);
				return null;
			}
		},
		async writeFile(file, content) {
			if (!file.startsWith('/')) return false;
			try {
				await sandbox.filesystem.writeBytes(content, file);
				return true;
			} catch (error) {
				const reason = reasonOf(error);
				if (reason) throw fileError('write', file, reason);
				return false;
			}
		},
	};
}

export function modalMachine(sandbox: Sandbox, files = false): Machine {
	let tunnelsPromise: Promise<Record<number, { url: string }>> | undefined;
	const getTunnels = () => {
		if (!tunnelsPromise) {
			const pending = (async () => await sandbox.tunnels(10_000))().then(
				(found) => {
					if (Object.keys(found).length === 0 && tunnelsPromise === pending) tunnelsPromise = undefined;
					return found;
				},
				() => {
					if (tunnelsPromise === pending) tunnelsPromise = undefined;
					return {} as Record<number, { url: string }>;
				},
			);
			tunnelsPromise = pending;
		}
		return tunnelsPromise;
	};
	return {
		id: sandbox.sandboxId,
		root: ROOT,
		...(files ? fileApi(sandbox) : {}),
		async exec(command: string, options: ExecOptions = {}): Promise<ExecResult> {
			// Every process the command starts inherits the tag, so Stop can find and end them all.
			const tag = randomUUID();
			const process = await sandbox.exec(['bash', options.plain ? '-c' : '-lc', command], {
				mode: 'binary',
				stdout: 'pipe',
				stderr: 'pipe',
				workdir: options.cwd,
				env: { ...options.env, [EXEC_TAG]: tag },
				timeoutMs: options.timeoutMs,
			});
			const stop = () => void killTagged(sandbox, tag);
			if (options.signal?.aborted) stop();
			options.signal?.addEventListener('abort', stop, { once: true });
			try {
				// Closing the stream sends EOF after the bytes written; closeStdin() would send it at offset 0.
				const stdin = process.stdin.getWriter();
				if (options.stdin) await stdin.write(options.stdin);
				await stdin.close();
				const out = collect(process.stdout);
				const err = collect(process.stderr);
				const exitCode = await process.wait();
				const [stdout, stderr] = await Promise.all([out.settle(), err.settle()]);
				return { stdout, stderr: new TextDecoder().decode(stderr), exitCode };
			} finally {
				options.signal?.removeEventListener('abort', stop);
			}
		},
		async previewUrl(port) {
			return (await getTunnels())[port]?.url ?? null;
		},
		// A connect token, unlike a preview tunnel, refuses anyone without it; it rides in the query, since a socket cannot send headers.
		async socketUrl(port) {
			const { url, token } = await sandbox.createConnectToken({ port });
			return `${url.replace(/^http/, 'ws').replace(/\/$/, '')}/?_modal_connect_token=${encodeURIComponent(token)}`;
		},
		async openPty({ cols, rows, cwd, env }): Promise<Pty> {
			const ttyFile = `/tmp/anton-tty-${randomUUID()}`;
			const process = await sandbox.exec(['bash', '-c', `tty > ${ttyFile}; cd ${quote(cwd)}; exec bash -l`], {
				env,
				pty: true,
				mode: 'binary',
				stdout: 'pipe',
			});
			const writer = process.stdin.getWriter();
			const exitListeners: Array<() => void> = [];
			const resize = async (c: number, r: number) => {
				await sandbox.exec(['bash', '-c', `test -f ${ttyFile} && stty -F "$(cat ${ttyFile})" rows ${r} cols ${c}`]);
			};
			void process.wait().finally(() => exitListeners.forEach((listener) => listener()));
			await resize(cols, rows).catch(() => undefined);
			return {
				write: (data) => void writer.write(data).catch(() => undefined),
				resize,
				onData(listener) {
					void (async () => {
						for await (const chunk of process.stdout as AsyncIterable<Uint8Array>) listener(chunk);
					})().catch(() => undefined);
				},
				onExit: (listener) => exitListeners.push(listener),
				// A program in the foreground (a dev server, an editor) would swallow `exit`, so hang up everything on the terminal.
				close: () => {
					void writer.write(new TextEncoder().encode('\u0004exit\n')).catch(() => undefined);
					void sandbox
						.exec(['bash', '-c', `t=$(cat ${ttyFile} 2>/dev/null) && for p in /proc/[0-9]*; do [ "$(readlink $p/fd/0 2>/dev/null)" = "$t" ] && kill -HUP "\${p#/proc/}"; done; rm -f ${ttyFile}`])
						.catch(() => undefined);
				},
			};
		},
	};
}
