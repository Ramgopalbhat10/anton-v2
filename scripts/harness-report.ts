import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { createFlueClient } from '@flue/sdk';
import { runTasks } from './tool-mix.ts';

/**
 * What a harness change did to the work, for comparing runs of the same tasks (docs/architecture/auto-models.md):
 * cost, tokens, model calls and time, how much of the reading was a repeat, the Auto advisor's calls and escalations,
 * and the checks' send-backs. Each reply keeps these in its metadata (`harness`, `usage`, `sendBacks`); this reads them
 * from a running Anton, as `tool:mix` does.
 *
 *   npm run harness:report -- --runs before.jsonl --runs after.jsonl   # one column per anton:run --out file
 *   npm run harness:report -- --since 2026-12-01                        # every task made since then
 *   npm run harness:report -- <task id> <task id>
 */

type Tally = { lines: number; repeated: number; fromHelpers: number };
export type ReplyMeta = {
	usage?: { inputTokens?: number; outputTokens?: number; cachedTokens?: number; cost?: number };
	usageParts?: { main?: { calls?: number }; subagents?: { calls?: number } };
	durationMs?: number;
	sendBacks?: Array<{ gate: string }>;
	harness?: {
		reads?: { main: Tally; helpers: Tally };
		consults?: { calls: number; cost: number; failed: number; handOver: boolean };
		auto?: { class: string | null; writer: string; escalation: { to: string; reason: string } | null };
	};
};

export type Column = {
	label: string;
	tasks: number;
	replies: number;
	cost: number;
	input: number;
	cached: number;
	output: number;
	calls: number;
	helperCalls: number;
	minutes: number;
	readLines: number;
	repeatedLines: number;
	fromHelpers: number;
	helperLines: number;
	consults: number;
	consultCost: number;
	escalations: number;
	sendBacks: number;
	classes: Record<string, number>;
};

/** One column from the replies of some tasks, each task's replies in a list. */
export function column(label: string, tasks: ReplyMeta[][]): Column {
	const out: Column = {
		label,
		tasks: tasks.length,
		replies: 0,
		cost: 0,
		input: 0,
		cached: 0,
		output: 0,
		calls: 0,
		helperCalls: 0,
		minutes: 0,
		readLines: 0,
		repeatedLines: 0,
		fromHelpers: 0,
		helperLines: 0,
		consults: 0,
		consultCost: 0,
		escalations: 0,
		sendBacks: 0,
		classes: {},
	};
	for (const replies of tasks) {
		let escalated = false;
		let klass: string | null = null;
		for (const reply of replies) {
			out.replies++;
			out.cost += reply.usage?.cost ?? 0;
			out.input += reply.usage?.inputTokens ?? 0;
			out.cached += reply.usage?.cachedTokens ?? 0;
			out.output += reply.usage?.outputTokens ?? 0;
			out.calls += reply.usageParts?.main?.calls ?? 0;
			out.helperCalls += reply.usageParts?.subagents?.calls ?? 0;
			out.minutes += (reply.durationMs ?? 0) / 60_000;
			out.sendBacks += reply.sendBacks?.length ?? 0;
			const reads = reply.harness?.reads;
			if (reads) {
				out.readLines += reads.main.lines;
				out.repeatedLines += reads.main.repeated;
				out.fromHelpers += reads.main.fromHelpers;
				out.helperLines += reads.helpers.lines;
			}
			out.consults += reply.harness?.consults?.calls ?? 0;
			out.consultCost += reply.harness?.consults?.cost ?? 0;
			if (reply.harness?.auto?.escalation) escalated = true;
			klass = reply.harness?.auto?.class ?? klass;
		}
		if (escalated) out.escalations++;
		if (klass) out.classes[klass] = (out.classes[klass] ?? 0) + 1;
	}
	return out;
}

const pct = (part: number, whole: number) => (whole ? `${((part / whole) * 100).toFixed(1)}%` : '-');
const money = (value: number) => `$${value.toFixed(3)}`;
const big = (value: number) => (value >= 1e6 ? `${(value / 1e6).toFixed(2)}M` : value >= 1e3 ? `${(value / 1e3).toFixed(1)}K` : String(Math.round(value)));

/** The columns side by side, per task where it helps to compare runs of different sizes. */
export function reportText(columns: Column[]): string {
	if (!columns.length) return 'No tasks read.';
	const per = (column: Column, value: number) => (column.tasks ? value / column.tasks : 0);
	const rows: Array<[string, (column: Column) => string]> = [
		['tasks', (c) => String(c.tasks)],
		['cost per task', (c) => money(per(c, c.cost))],
		['input tokens per task', (c) => big(per(c, c.input))],
		['cached share of input', (c) => pct(c.cached, c.input)],
		['output tokens per task', (c) => big(per(c, c.output))],
		['model calls per task', (c) => per(c, c.calls).toFixed(1)],
		['subagent calls per task', (c) => per(c, c.helperCalls).toFixed(1)],
		['minutes per task', (c) => per(c, c.minutes).toFixed(1)],
		['lines read per task', (c) => big(per(c, c.readLines))],
		['read again (own)', (c) => pct(c.repeatedLines, c.readLines)],
		['read again (a subagent had)', (c) => pct(c.fromHelpers, c.readLines)],
		['advisor calls per task', (c) => per(c, c.consults).toFixed(1)],
		['advisor cost per task', (c) => money(per(c, c.consultCost))],
		['tasks escalated', (c) => `${c.escalations}`],
		['send-backs per task', (c) => per(c, c.sendBacks).toFixed(1)],
		['classes', (c) => Object.entries(c.classes).map(([k, n]) => `${k} ${n}`).join(', ') || '-'],
	];
	const widths = [Math.max(...rows.map(([name]) => name.length)), ...columns.map((c) => Math.max(c.label.length, ...rows.map(([, cell]) => cell(c).length)))];
	const line = (cells: string[]) => cells.map((cell, index) => (index ? cell.padStart(widths[index]) : cell.padEnd(widths[0]))).join('  ');
	return [line(['', ...columns.map((c) => c.label)]), ...rows.map(([name, cell]) => line([name, ...columns.map(cell)]))].join('\n');
}

async function repliesOf(base: string, task: string): Promise<ReplyMeta[]> {
	const history = await createFlueClient({ url: `${base}/api/agents/coder/${encodeURIComponent(task)}` })
		.history()
		.catch(() => null);
	return (history?.messages ?? []).filter((message) => message.role === 'assistant' && message.metadata).map((message) => message.metadata as ReplyMeta);
}

async function main(): Promise<void> {
	const { values, positionals } = parseArgs({
		allowPositionals: true,
		options: { url: { type: 'string', default: process.env.ANTON_URL ?? 'http://127.0.0.1:3000' }, since: { type: 'string' }, runs: { type: 'string', multiple: true } },
	});
	const base = values.url!.replace(/\/$/, '');
	const groups: Array<{ label: string; tasks: string[] }> = [];
	for (const file of values.runs ?? []) groups.push({ label: file.replace(/^.*\//, '').replace(/\.jsonl$/, ''), tasks: runTasks(await readFile(file, 'utf8')) });
	if (positionals.length) groups.push({ label: 'tasks', tasks: positionals });
	if (!groups.length) {
		const since = values.since === undefined ? null : new Date(values.since);
		if (since && Number.isNaN(since.getTime())) throw new Error(`Not a date: ${values.since}`);
		const response = await fetch(`${base}/api/sessions`);
		if (!response.ok) throw new Error(`GET /api/sessions: ${response.status} ${await response.text()}`);
		const { sessions } = (await response.json()) as { sessions: Array<{ id: string; createdAt: string }> };
		groups.push({ label: 'all', tasks: sessions.filter((session) => !since || Date.parse(session.createdAt) >= since.getTime()).map((session) => session.id) });
	}
	const columns: Column[] = [];
	for (const group of groups) columns.push(column(group.label, await Promise.all(group.tasks.map((task) => repliesOf(base, task)))));
	console.log(reportText(columns));
}

if (import.meta.url === `file://${process.argv[1]}`) {
	main().catch((error: unknown) => {
		console.error(error instanceof Error ? error.message : error);
		process.exit(1);
	});
}
