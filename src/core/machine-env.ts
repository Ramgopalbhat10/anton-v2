import type { Machine } from './ports.ts';

/** A command's own variables win, so a repo setting of the same name never overrides Anton's git credentials. */
export function withEnv(machine: Machine, env: Record<string, string>): Machine {
	return {
		...machine,
		exec: (command, options = {}) => machine.exec(command, { ...options, env: { ...env, ...options.env } }),
		openPty: (options) => machine.openPty({ ...options, env: { ...env, ...options.env } }),
	};
}

/** `withEnv` for variables that can change while the machine runs: read again as each command or terminal starts. */
export function withLiveEnv(machine: Machine, env: () => Promise<Record<string, string>>): Machine {
	return {
		...machine,
		exec: async (command, options = {}) => machine.exec(command, { ...options, env: { ...(await env()), ...options.env } }),
		openPty: async (options) => machine.openPty({ ...options, env: { ...(await env()), ...options.env } }),
	};
}

/** Every command ends when `signal` aborts, as a setup stopped part way must not go on installing. */
export function withSignal(machine: Machine, signal: AbortSignal): Machine {
	return {
		...machine,
		exec: (command, options = {}) => {
			if (signal.aborted) return Promise.reject(signal.reason ?? new Error('The operation was aborted.'));
			return machine.exec(command, { ...options, signal: options.signal ? AbortSignal.any([options.signal, signal]) : signal });
		},
	};
}
