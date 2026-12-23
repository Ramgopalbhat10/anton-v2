import assert from 'node:assert/strict';
import type { Machine } from '../src/core/ports.ts';

export const modes = ['rg', 'bgrep', 'fresh', 'reuse'] as const;
export type Mode = (typeof modes)[number];

// xargs maps both misses and errors to 123. Check each batch before xargs
// discards its status, and the initial file listing before grep can mask it.
const checkFiltered = `rg() {
    command rg "$@"
    local status=$?
    if (( status > 1 )); then echo "rg exit $status" >&2; fi
}
export -f rg
`;

export function variant(machine: Machine, mode: Mode, bin: string, cache: string): Machine {
	const env = {
		PATH: mode === 'rg' ? process.env.PATH! : `${bin}:${process.env.PATH}`,
		BGREP_CACHE: mode === 'fresh' || mode === 'reuse' ? '1' : '0',
		BGREP_CACHE_DIR: cache,
	};
	return {
		...machine,
		async exec(command, options) {
			const cap = /\| head -n (\d+)$/.exec(command);
			if (command.includes(' | xargs ')) {
				const batched = command.replace("xargs -d '\\n' -r rg ", `xargs -d '\\n' -r bash -c 'rg "$@"' rg `);
				assert.notEqual(batched, command, 'Unexpected search batch command');
				command = checkFiltered + batched;
			}
			const result = await machine.exec(`set -o pipefail\n${command}`, { ...options, env });
			if (!result.stderr && (result.exitCode === 0 || (cap && result.exitCode === 1))) return result;
			// Only a full head buffer explains SIGPIPE from rg or the listing filters.
			const capped = cap && Buffer.from(result.stdout).toString().split('\n').length > Number(cap[1]);
			const errors = capped ? result.stderr.replace(/^rg exit 141\n/gm, '') : result.stderr;
			assert.equal(errors, '', errors);
			assert.ok(result.exitCode === 0 || (capped && result.exitCode === 141), `pipeline exit ${result.exitCode}`);
			return result;
		},
	};
}
