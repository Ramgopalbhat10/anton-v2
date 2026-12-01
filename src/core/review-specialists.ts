/**
 * Extra passes a pull request review makes when the change touches their files: a checklist a specialist would bring to
 * that kind of code. Only the passes whose paths the change touches go into the review's message, so a change to one CSS
 * file never carries the migrations checklist.
 */
export type Specialist = { id: string; name: string; paths: RegExp[]; guide: string };

export const SPECIALISTS: Specialist[] = [
	{
		id: 'security',
		name: 'Security',
		paths: [/(^|\/)(auth|login|session|oauth|permissions?|acl|crypto|secrets?|tokens?|middleware|webhooks?)[^/]*(\/|\.|$)/i, /(^|\/)(routes?|api|handlers?|controllers?)\//i, /\.(env|pem)$|dockerfile$/i],
		guide:
			'It touches authentication, request handling or secrets. Check every new or changed entry point for who may call it and what it trusts: authorization on each route, input checked before it reaches a query, a shell, a file path or a URL fetch, secrets kept out of logs and responses, and tokens compared in constant time and scoped as narrowly as before.',
	},
	{
		id: 'migrations',
		name: 'Migrations',
		paths: [/(^|\/)(migrations?|migrate|schema|db|database|prisma|alembic)\//i, /\.(sql|prisma)$/i, /(^|\/)schema\.[a-z]+$/i],
		guide:
			'It changes a database schema or migration. Check that it runs on a database that already holds rows (defaults for new non-null columns, no rewrite of a large table under a lock), that it is ordered after the migrations it depends on and never edits one already applied, that the code reading the old shape still works while it runs, and how it is undone.',
	},
	{
		id: 'accessibility',
		name: 'Accessibility',
		paths: [/\.(tsx|jsx|vue|svelte|html|astro)$/i],
		guide:
			'It changes interface markup. Check that each control is a real button, link or input (or has the role and keyboard handling of one), has a name a screen reader can read, takes focus in a sensible order with a visible ring, and that meaning never rests on colour alone. Report only what the change adds or breaks.',
	},
	{
		id: 'concurrency',
		name: 'Concurrency',
		paths: [/(^|\/)(workers?|queues?|jobs?|cron|scheduler|locks?)[^/]*(\/|\.|$)/i],
		guide:
			'It touches background work. Check what happens when two runs overlap or one is retried after a crash: work done twice, a lock never released, a job lost between its read and its write, and timeouts that leave state half-changed.',
	},
];

export function specialistsFor(paths: string[]): Specialist[] {
	return SPECIALISTS.filter((specialist) => paths.some((path) => specialist.paths.some((pattern) => pattern.test(path))));
}

/** The passes for a review's message, or null when the change touches none of their files. */
export function specialistMessage(paths: string[]): string | null {
	const passes = specialistsFor(paths);
	if (passes.length === 0) return null;
	return ['After your own review, make these passes over the parts of the change they cover, and report what they find like any other finding:', ...passes.map((pass) => `- ${pass.name}: ${pass.guide}`)].join('\n');
}
