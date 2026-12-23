import { withAgentNote } from '../../core/attachments';

/** A key taken out of a message before it is sent. `raw` is what was pasted at each place `name` now stands, in order. */
export type DraftSecret = { name: string; value: string; raw: string[] };

/** Keys whose shape says what they are, each with the name it gets. The first that fits names it. */
const KEYS: Array<[RegExp, string]> = [
	[/^[sr]k_(?:test|live)_/, 'STRIPE_KEY'],
	[/^whsec_/, 'STRIPE_WEBHOOK_SECRET'],
	[/^sk-ant-/, 'ANTHROPIC_API_KEY'],
	[/^sk-or-/, 'OPENROUTER_API_KEY'],
	[/^sk-/, 'OPENAI_API_KEY'],
	[/^gh[pousr]_|^github_pat_/, 'GITHUB_TOKEN'],
	[/^glpat-/, 'GITLAB_TOKEN'],
	[/^xox[abprs]-|^xapp-/, 'SLACK_TOKEN'],
	[/^AKIA/, 'AWS_ACCESS_KEY_ID'],
	[/^AIza/, 'GOOGLE_API_KEY'],
	[/^hf_/, 'HF_TOKEN'],
	[/^npm_/, 'NPM_TOKEN'],
	[/^SG\./, 'SENDGRID_API_KEY'],
	[/^eyJ/, 'ACCESS_TOKEN'],
];
const KEY =
	/\b(?:[sr]k_(?:test|live)_\w{10,}|whsec_[\w+/=]{16,}|sk-[\w-]{20,}|gh[pousr]_\w{20,}|github_pat_\w{20,}|glpat-[\w-]{16,}|xox[abprs]-[\w-]{16,}|xapp-[\w-]{16,}|AKIA[0-9A-Z]{16}|AIza[\w-]{35}|hf_[A-Za-z0-9]{20,}|npm_[A-Za-z0-9]{30,}|SG\.[\w-]{16,}\.[\w-]{16,}|eyJ[\w-]{8,}\.eyJ[\w-]{8,}\.[\w-]{16,})/g;

/** `STRIPE_KEY=…` on a line of its own. Only names that say they hold a secret, so settings stay in the message. */
const ASSIGNED = /^[ \t]*(?:export[ \t]+)?([A-Z][A-Z0-9_]*)[ \t]*=[ \t]*(\S+)[ \t]*$/gm;
const SECRET_NAME = /(?:^|_)(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|PASS|PAT)(?:_|$)/;
/** A reference, a path, a call or a stand-in rather than a value. */
const NOT_A_VALUE = /^(?:[$<{[./~]|https?:|process\.|os\.|your|xxx|change)|[()]|\.\.\.|…/i;
const unquoted = (value: string) => value.trim().replace(/^(['"])(.*)\1$/, '$2');
const isValue = (value: string) => value.length >= 8 && /\d/.test(value) && !NOT_A_VALUE.test(value);

/** The longest name the server takes. */
const MAX_NAME = 100;

/** What is typed as a name, as an environment variable's: capitals, digits and _. */
export const envName = (typed: string): string => typed.toUpperCase().replace(/[^A-Z0-9_]/g, '_').replace(/^[0-9]+/, '').slice(0, MAX_NAME);

/** The lines of a .env file, their names as written, since a program reads them by that. */
export function parseEnv(text: string): Record<string, string> {
	const found: Record<string, string> = {};
	for (const line of text.split('\n')) {
		const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.+?)\s*$/.exec(line);
		const value = match ? unquoted(match[2]) : '';
		if (match && value && match[1].length <= MAX_NAME) found[match[1]] = value;
	}
	return found;
}

/** Takes the keys out of pasted text, leaving a name for each. `taken` are names in use, which a guessed name never repeats. */
export function takeSecrets(text: string, taken: string[], drafted: DraftSecret[] = []): { text: string; found: DraftSecret[] } {
	const found = new Map<string, DraftSecret>();
	const known = () => [...found.values(), ...drafted];
	// A name given twice keeps its last value, as in a .env file.
	const keep = (value: string, raw: string, name: string) => {
		const before = known().find((secret) => secret.name === name)?.raw ?? [];
		found.set(name, { name, value, raw: [...before, raw] });
		return name;
	};
	const guess = (key: string) => {
		const same = known().find((secret) => secret.value === key);
		if (same) return keep(key, key, same.name);
		const base = KEYS.find(([shape]) => shape.test(key))?.[1] ?? 'API_KEY';
		const used = new Set([...taken, ...known().map((secret) => secret.name)]);
		let name = base;
		for (let next = 2; used.has(name); next++) name = `${base}_${next}`;
		return keep(key, key, name);
	};
	const left = text
		.replace(ASSIGNED, (line: string, name: string, quoted: string) => {
			const value = unquoted(quoted);
			return SECRET_NAME.test(name) && name.length <= MAX_NAME && isValue(value) ? keep(value, line, name) : line;
		})
		.replace(KEY, (key) => (/\d/.test(key) ? guess(key) : key));
	return { text: left, found: [...found.values()] };
}

export const renameIn = (text: string, from: string, to: string): string => text.replace(new RegExp(`\\b${from}\\b`, 'g'), to);

/** Puts back what was pasted, at the last mentions: "set STRIPE_KEY to" often comes before the key. */
export function backAsText(text: string, secrets: DraftSecret[]): string {
	return secrets.reduce((out, { name, raw }) => {
		const mention = new RegExp(`\\b${name}\\b`, 'g');
		const typed = (out.match(mention)?.length ?? 0) - raw.length;
		let at = 0;
		return out.replace(mention, () => raw[at++ - typed] ?? name);
	}, text);
}

/** Tells the agent which secrets this chat has, by name. It goes with each message, so it holds after a compaction and once one is added or removed. */
export function withSecretNames(message: string, names: string[]): string {
	if (!names.length || !message) return message;
	return withAgentNote(
		message,
		`The user gave this chat its own secrets, set as environment variables for the commands you run in the workspace: ${names.join(', ')}. Use them there by name ("$${names[0]}"), not through http_request. Never print their values or write them to a file.`,
	);
}
