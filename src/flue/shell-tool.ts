import { randomBytes } from 'node:crypto';
import { Type } from 'typebox';
import type { Sandbox } from '@flue/runtime';
import { quote } from '../core/shell.ts';
import type { Tool } from './sandbox-tools.ts';

/** In a 20-task benchmark the 422 commands that named no timeout took 18 s at most; every one past a minute named its own. */
export const COMMAND_TIMEOUT_MS = 3 * 60_000;
/** Where a command's whole output is kept in the machine, so the agent can read what its result leaves out. */
export const OUTPUT_DIR = '/tmp/anton-out';
/** A longer result comes back as its start and end. In that run 38 of 901 results were past 16KB, about 124K tokens resent with every later step. */
export const INLINE_BYTES = 16 * 1024;
/** The start: a compiler's first error. */
export const HEAD_BYTES = 6 * 1024;
/** The end, the larger part: test runners print their failures and summary last, and npm its error after them. */
export const TAIL_BYTES = INLINE_BYTES - HEAD_BYTES;
/** The oldest dropped first. Only cut outputs are kept at all. */
export const KEEP_OUTPUTS = 30;
const KILL_GRACE_S = 5;
/** The machine's own limit, past the command's: the script still prints what the command wrote once it stops it. */
const BACKSTOP_MS = 30_000;

/** Raw output with ANSI/CR up to this size is sent whole so cleaning happens before deciding whether to cut at 16KB. */
export const RAW_CLEAN_BYTES = 256 * 1024;
const RAW_HEAD_BYTES = HEAD_BYTES * 3;
const RAW_TAIL_BYTES = TAIL_BYTES * 3;

const BashParams = Type.Object({
	command: Type.String({ description: 'Bash command to execute' }),
	timeout: Type.Optional(Type.Number({ description: 'Timeout in seconds' })),
});

const DESCRIPTION =
	'Execute a bash command. Returns stdout and stderr together, in the order they were written. ' +
	`Output past ${INLINE_BYTES / 1024}KB comes back as its start and end, and the whole is saved to a file the result names. ` +
	`Without a timeout (in seconds), a command stops after ${COMMAND_TIMEOUT_MS / 60_000} minutes.`;

type Run = { file: string; nonce: string };

/**
 * Output goes to a file and the script stops the command at its limit, so what it wrote is still there to show. The
 * subshell has its own process group (`set -m`; job control is off inside it), which a stop takes down whole.
 */
export function shellScript(command: string, seconds: number, run: Run, dir = OUTPUT_DIR, graceSeconds = KILL_GRACE_S): string {
	const out = quote(run.file);
	const stop = quote(`${run.file}.stop`);
	return [
		`__anton_cmd=${quote(command)}`,
		`if ! { mkdir -p ${quote(dir)} && : > ${out}; } 2>/dev/null; then eval "$__anton_cmd"; exit; fi`,
		// The shell's own words go nowhere from here: with job control on, bash before 5.3 reports each job's end ("[1]+ Done ...") on stderr.
		'exec 2>/dev/null',
		'set -m',
		`( set +m; eval "$__anton_cmd" ) > ${out} 2>&1 &`,
		'__anton_pid=$!',
		// Past the grace, whatever in the group outlived the TERM (npm and test runners can) gets KILL: it would otherwise run on unseen.
		`( sleep ${seconds}; : > ${stop}; kill -TERM -- -$__anton_pid; __i=0; while [ $__i -lt ${graceSeconds} ] && kill -0 -- -$__anton_pid; do sleep 1; __i=$((__i + 1)); done; kill -KILL -- -$__anton_pid ) > /dev/null 2>&1 &`,
		'__anton_watch=$!',
		"trap 'kill -TERM -- -$__anton_pid 2>/dev/null' TERM INT HUP",
		'wait $__anton_pid; __anton_code=$?',
		// The subshell dies at the TERM while what it ran may not: once stopped, the watcher is left to finish the group.
		`if [ -e ${stop} ]; then wait $__anton_watch; else kill -- -$__anton_watch 2>/dev/null; fi`,
		'set +m',
		'__anton_stopped=0',
		`if [ -e ${stop} ]; then __anton_stopped=1; __anton_code=124; rm -f ${stop}; fi`,
		`__anton_bytes=$(wc -c < ${out}); __anton_lines=$(wc -l < ${out})`,
		[
			`if [ "$__anton_bytes" -le ${INLINE_BYTES} ]; then cat ${out}`,
			`elif [ "$__anton_bytes" -le ${RAW_CLEAN_BYTES} ] && LC_ALL=C grep -q "$(printf '[\\r\\033]')" ${out}; then cat ${out}`,
			`elif LC_ALL=C grep -q "$(printf '[\\r\\033]')" ${out}; then head -c ${RAW_HEAD_BYTES + 1} ${out}; printf '\\n%s\\n' ${run.nonce}; tail -c ${RAW_TAIL_BYTES + 1} ${out}`,
			`else head -c ${HEAD_BYTES + 1} ${out}; printf '\\n%s\\n' ${run.nonce}; tail -c ${TAIL_BYTES + 1} ${out}; fi`,
		].join('; '),
		`printf '\\n%s %s %s %s %s\\n' ${run.nonce} "$__anton_code" "$__anton_stopped" "$__anton_bytes" "$__anton_lines"`,
		// A whole result needs no file; one a process left behind still writes to is emptied before it goes, so it frees its space.
		`if [ "$__anton_bytes" -le ${INLINE_BYTES} ]; then : > ${out}; rm -f ${out}; fi`,
		`( cd ${quote(dir)} && ls -1t | grep '\\.log$' | tail -n +${KEEP_OUTPUTS + 1} | while read -r old; do : > "$old"; rm -f "$old"; done ) 2>/dev/null`,
		'exit $__anton_code',
	].join('\n');
}

type Ending = { code: number; stopped: boolean; bytes: number; lines: number };

export function parseRun(stdout: string, nonce: string): { shown: string; ending: Ending | null } {
	const at = stdout.lastIndexOf(`\n${nonce} `);
	if (at < 0) return { shown: stdout, ending: null };
	const [code, stopped, bytes, lines] = stdout.slice(at + nonce.length + 2).trim().split(/\s+/).map(Number);
	return { shown: stdout.slice(0, at), ending: { code, stopped: stopped === 1, bytes, lines } };
}

const count = (text: string, char: string) => text.split(char).length - 1;

function sliceHeadBytes(text: string, maxBytes: number): string {
	const buf = Buffer.from(text);
	if (buf.length <= maxBytes) return text;
	let end = maxBytes;
	while (end > 0 && (buf[end]! & 0xc0) === 0x80) end -= 1;
	return buf.subarray(0, end).toString('utf8');
}

function sliceTailBytes(text: string, maxBytes: number): string {
	const buf = Buffer.from(text);
	if (buf.length <= maxBytes) return text;
	let start = buf.length - maxBytes;
	while (start < buf.length && (buf[start]! & 0xc0) === 0x80) start += 1;
	return buf.subarray(start).toString('utf8');
}

function size(bytes: number): string {
	if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
	return `${(bytes / 1024).toFixed(1)} KB`;
}

/** Each part comes a byte longer than it is shown, so a line that ends exactly at the cut is kept. */
export function startAndEnd(head: string, tail: string, bytes: number, lines: number, file: string | null): string {
	const end = head.lastIndexOf('\n');
	const start = tail.indexOf('\n');
	const shownHead = end >= 0 ? head.slice(0, end) : head;
	const shownTail = start >= 0 ? tail.slice(start + 1) : tail;
	const headLines = end >= 0 ? count(shownHead, '\n') + 1 : 0;
	const left = Math.max(0, lines - headLines - count(shownTail, '\n'));
	const leftBytes = Math.max(0, bytes - Buffer.byteLength(shownHead) - (end >= 0 ? 1 : 0) - Buffer.byteLength(shownTail));
	const where = file ? ` The whole output is in ${file}; grep or read it for the rest.` : '';
	return `${shownHead}\n[${left.toLocaleString('en-US')} lines (${size(leftBytes)}) cut here.${where}]\n${shownTail}`;
}

export function cutInMemory(output: string, file: string | null = null, rawBytes?: number, rawLines?: number): string {
	const bytes = Buffer.from(output);
	if (bytes.length <= INLINE_BYTES) return output;
	const head = sliceHeadBytes(output, HEAD_BYTES + 1);
	const tail = sliceTailBytes(output, TAIL_BYTES + 1);
	return startAndEnd(head, tail, rawBytes ?? bytes.length, rawLines ?? count(output, '\n'), file);
}

export function stoppedNote(seconds: number, named: boolean): string {
	if (named) return `[anton] Command timed out after ${seconds} seconds.`;
	return (
		`[anton] Stopped after ${COMMAND_TIMEOUT_MS / 60_000} minutes, the time a command gets when it names no timeout. ` +
		'For a command that needs longer, pass timeout (in seconds), or start it with run_in_background (if you have it) and go on working.'
	);
}

type ExecResult = Awaited<ReturnType<Sandbox['exec']>>;

/** Strips terminal escape sequences (CSI, OSC) and collapses carriage-return progress redraws while preserving newlines. */
export function cleanTerminalOutput(output: string): string {
	const stripped = output
		.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')
		.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
		.replace(/\r\n/g, '\n');
	if (!stripped.includes('\r')) return stripped;
	return stripped
		.split('\n')
		.map((line) => {
			if (!line.includes('\r')) return line;
			const segments = line.split('\r').filter((segment) => segment.length > 0);
			return segments[segments.length - 1] ?? '';
		})
		.join('\n');
}

/** In the shape Flue's `bash` gave: the exit code on a line of its own unless 0. */
export function shellResult(command: string, result: ExecResult, run: Run, seconds: number, named: boolean) {
	const { shown, ending } = parseRun(result.stdout, run.nonce);
	const exitCode = ending?.code ?? result.exitCode;
	const rawCut = Boolean(ending && ending.bytes > INLINE_BYTES);
	let body = shown;
	let wasCut = false;
	if (ending && rawCut) {
		const split = shown.indexOf(`\n${run.nonce}\n`);
		if (split < 0) {
			const cleaned = cleanTerminalOutput(shown);
			if (Buffer.byteLength(cleaned) <= INLINE_BYTES) {
				body = cleaned;
			} else {
				body = cutInMemory(cleaned, run.file, ending.bytes, ending.lines);
				wasCut = true;
			}
		} else {
			const head = sliceHeadBytes(cleanTerminalOutput(shown.slice(0, split)), HEAD_BYTES + 1);
			const tail = sliceTailBytes(cleanTerminalOutput(shown.slice(split + run.nonce.length + 2)), TAIL_BYTES + 1);
			body = startAndEnd(head, tail, ending.bytes, ending.lines, run.file);
			wasCut = true;
		}
	} else if (!ending) {
		const cleaned = cleanTerminalOutput(shown);
		body = cutInMemory(cleaned);
		wasCut = body !== cleaned;
	} else {
		body = cleanTerminalOutput(shown);
	}
	// Without its last line the script was stopped by the machine's own limit, which is past the command's.
	const stopped = ending ? ending.stopped : exitCode === 124;
	const note = stopped ? stoppedNote(seconds, named) + (ending ? '' : ` What it wrote is in ${run.file}.`) : '';
	// Without the output's own last line end, a note or the reply clock follows it on the next line.
	body = body.replace(/\n$/, '');
	const stderr = result.stderr ? cleanTerminalOutput(result.stderr) : '';
	const output = (body + (note ? `\n${note}` : '') + (stderr ? `\n${stderr}` : '')).trim();
	return {
		content: [{ type: 'text' as const, text: exitCode === 0 ? output || '(no output)' : `${output || '(no output)'}\n\nCommand exited with code ${exitCode}` }],
		// Not `output`: Flue would show that in the conversation in place of the text above.
		details: { command, exitCode, ...(wasCut || !ending ? { file: run.file } : {}) },
	};
}

export type ShellToolOptions = {
	dir?: string;
	id?: () => string;
	graceSeconds?: number;
};

const freshId = () => randomBytes(6).toString('hex');

/**
 * Flue's `bash` kept the last 2,000 lines or 50KB, which cut the first compiler error, and gave no output at its timeout.
 * Only this tool's commands run through `shellScript`; every other `exec` is as it was.
 */
export function createShellTool(sandbox: Sandbox, options: ShellToolOptions = {}): Tool {
	const dir = options.dir ?? OUTPUT_DIR;
	const id = options.id ?? freshId;
	const graceSeconds = options.graceSeconds ?? KILL_GRACE_S;
	return {
		name: 'bash',
		label: 'Run Command',
		description: DESCRIPTION,
		parameters: BashParams,
		async execute(_toolCallId, params, signal) {
			signal?.throwIfAborted();
			const input = params as { command: string; timeout?: number };
			const named = typeof input.timeout === 'number' && Number.isFinite(input.timeout) && input.timeout > 0;
			const seconds = named ? Math.max(1, Math.ceil(input.timeout!)) : COMMAND_TIMEOUT_MS / 1000;
			const name = id();
			const run = { file: `${dir}/${name}.log`, nonce: `__anton_${name}_${freshId()}__` };
			const result = await sandbox.exec(shellScript(input.command, seconds, run, dir, graceSeconds), { timeoutMs: (seconds + graceSeconds) * 1000 + BACKSTOP_MS, signal });
			return shellResult(input.command, result, run, seconds, named);
		},
	};
}
