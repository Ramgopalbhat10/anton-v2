/** Values this short are too likely to be ordinary text (`true`, `3000`) to hide. */
const MIN_LENGTH = 8;

/** Longest first, so a value that contains another is hidden whole. Two sets may give one name different values: both are hidden. */
export function redactor(...secrets: Array<Record<string, string>>): (text: string) => string {
	const entries = secrets
		.flatMap((set) => Object.entries(set))
		.filter(([, value]) => value.length >= MIN_LENGTH)
		.sort(([, a], [, b]) => b.length - a.length);
	return (text) => entries.reduce((out, [name, value]) => out.replaceAll(value, `[${name} hidden]`), text);
}

/** Event payloads can hold raw text, or put the same value inside a JSON string. */
export function redactToolText(secrets: Record<string, string>): (text: string) => string {
	return redactor(secrets, Object.fromEntries(Object.entries(secrets).map(([name, value]) => [name, JSON.stringify(value).slice(1, -1)])));
}
