import { useMutation, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Caption, Segmented, SegmentedItem } from '@/components/kit/instrument';
import { Badge, Btn, Spinner } from '@/components/kit/signal';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { api as sharedApi } from '@/lib/api';
import type { EvalRunView, SkillEvalView } from '@/lib/api/plugins';
import { api } from '@/lib/api/skill-evals';
import { dollars } from '@/lib/format';
import { cn } from '@/lib/utils';

const SIZES = [4, 6, 10] as const;
/** Fewer merged pull requests than this and a replay has too little to sample, so the section stays hidden. */
export const REPLAY_MIN_PRS = 5;

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

type Eval = SkillEvalView['evals'][number];

/** "Won 4 of 6 · 1 tie": how the arm with the skill did against the arm without it. */
export function evalResultText(summary: Eval['summary']): string {
	if (!summary.judged) return 'No pair judged yet';
	const ties = summary.ties ? ` · ${plural(summary.ties, 'tie')}` : '';
	return `With it won ${summary.withWins} of ${summary.judged}, without it ${summary.withoutWins}${ties}`;
}

const STATUS: Record<EvalRunView['status'], string> = {
	queued: 'Queued',
	running: 'Running both',
	judging: 'Being judged',
	waiting_you: 'Your pick',
	done: 'Decided',
	failed: 'Failed',
};

function Patch({ label, patch, cost }: { label: string; patch: string | null; cost: number | null }) {
	return (
		<div className="flex min-w-0 flex-1 flex-col gap-1">
			<Caption>
				{label}
				{cost !== null ? ` · ${dollars(cost)}` : ''}
			</Caption>
			<pre className="m-0 max-h-72 min-h-16 overflow-auto rounded-inner border border-(--line) bg-(--bg) p-2 font-mono text-micro leading-4 text-(--text-2)">
				{(patch || '(no change)').split('\n').map((line, index) => (
					<span key={index} className={cn('block whitespace-pre', line.startsWith('+') && !line.startsWith('+++') && 'text-(--ok)', line.startsWith('-') && !line.startsWith('---') && 'text-(--bad)')}>
						{line || ' '}
					</span>
				))}
			</pre>
		</div>
	);
}

function verdictText(run: EvalRunView): string {
	if (run.verdict === 'tie') return 'Tie';
	return run.verdict === 'with' ? 'With it was better' : 'Without it was better';
}

function Run({ run }: { run: EvalRunView }) {
	const [open, setOpen] = useState(run.status === 'waiting_you');
	const judge = useMutation({ mutationFn: (pick: 'A' | 'B' | 'tie') => api.judgeEvalRun(run.id, pick) });
	const side = (isWith: boolean | null) => (isWith === null ? '' : isWith ? ' (with it)' : ' (without it)');
	return (
		<li className="flex flex-col gap-2 border-t border-(--line) py-2">
			<div className="flex min-w-0 items-center gap-2 text-small">
				<button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="min-w-0 flex-1 truncate rounded-inner text-left text-(--text) outline-none hover:underline focus-visible:shadow-(--focus)">
					{run.position + 1}. {run.prompt || '(no prompt)'}
				</button>
				{run.caseKind === 'golden' ? <Badge tone="neutral">Your test</Badge> : null}
				{run.grader === 'you' ? <Badge tone="neutral">You judge</Badge> : null}
				<Badge tone={run.status === 'waiting_you' ? 'warning' : run.status === 'failed' ? 'danger' : run.verdict === 'with' ? 'success' : 'neutral'}>
					{run.status === 'done' ? verdictText(run) : STATUS[run.status]}
				</Badge>
			</div>
			{open ? (
				<div className="flex flex-col gap-2">
					{run.reason ? <p className="m-0 text-small text-(--text-2)">{run.reason}</p> : null}
					{run.error ? <p className="m-0 text-small text-(--warn)">{run.error}</p> : null}
					{run.withActivated === false ? <p className="m-0 text-small text-(--text-3)">The run offered the skill never activated it, so this pair says little about it.</p> : null}
					{run.a.patch !== null || run.b.patch !== null ? (
						<div className="flex flex-col gap-2 @lg:flex-row">
							<Patch label={`A${side(run.a.isWith)}`} patch={run.a.patch} cost={run.a.cost} />
							<Patch label={`B${side(run.b.isWith)}`} patch={run.b.patch} cost={run.b.cost} />
						</div>
					) : null}
					{run.status === 'waiting_you' ? (
						<div className="flex flex-wrap items-center gap-2">
							<span className="text-small text-(--text-2)">Which change does the task better?</span>
							{(['A', 'B', 'tie'] as const).map((pick) => (
								<Btn key={pick} size="sm" variant={pick === 'tie' ? 'ghost' : 'secondary'} disabled={judge.isPending} onClick={() => judge.mutate(pick)}>
									{pick === 'tie' ? 'Neither' : pick}
								</Btn>
							))}
							{judge.isError ? <span role="alert" className="text-small text-(--bad)">{judge.error.message}</span> : null}
						</div>
					) : null}
				</div>
			) : null}
		</li>
	);
}

function EvalBlock({ item, skill }: { item: Eval; skill: string }) {
	const stop = useMutation({ mutationFn: () => api.stopSkillEval(item.id) });
	const draft = useMutation({ mutationFn: () => api.draftSkillFix(item.id) });
	const [copied, setCopied] = useState(false);
	const { summary } = item;
	const fix = draft.data?.draft ?? item.draftFix;
	return (
		<div className="flex flex-col gap-1.5">
			<div className="flex flex-wrap items-center gap-2 text-small">
				<span className="text-(--text)">{evalResultText(summary)}</span>
				{summary.finished ? (
					<span className="text-(--text-3)">
						· loaded in {summary.activated} of {summary.finished} runs that had it · {dollars(summary.costWith)} with, {dollars(summary.costWithout)} without
					</span>
				) : null}
				<span className="flex-1" />
				{item.status === 'running' ? (
					<Btn size="sm" variant="ghost" disabled={stop.isPending} onClick={() => stop.mutate()}>
						Stop
					</Btn>
				) : (
					<span className="text-(--text-3)">{item.status === 'stopped' ? 'Stopped' : 'Finished'}</span>
				)}
			</div>
			{summary.weak ? (
				<div className="flex flex-col gap-1.5 rounded-inner border border-(--line) p-2.5">
					<p className="m-0 text-small text-(--text-2)">
						{skill} did not win more pairs than it lost. A revised SKILL.md, drafted from the pairs it did not win, is a place to start.
					</p>
					{fix ? (
						<>
							<pre className="m-0 max-h-80 overflow-auto rounded-inner bg-(--bg) p-2 font-mono text-micro leading-4 whitespace-pre-wrap text-(--text-2)">{fix}</pre>
							<div>
								<Btn
									size="sm"
									onClick={() =>
										void navigator.clipboard.writeText(fix).then(() => {
											setCopied(true);
											setTimeout(() => setCopied(false), 1500);
										})
									}
								>
									{copied ? 'Copied' : 'Copy SKILL.md'}
								</Btn>
							</div>
						</>
					) : (
						<div className="flex items-center gap-2">
							<Btn size="sm" disabled={draft.isPending} onClick={() => draft.mutate()}>
								{draft.isPending ? 'Drafting…' : 'Draft a fix'}
							</Btn>
							{draft.isError ? <span role="alert" className="text-small text-(--bad)">{draft.error.message}</span> : null}
						</div>
					)}
				</div>
			) : null}
			<ul aria-label="Replayed pairs" className="m-0 flex list-none flex-col p-0">
				{item.runs.map((run) => (
					<Run key={run.id} run={run} />
				))}
			</ul>
		</div>
	);
}

function Golden({ view, skill }: { view: SkillEvalView; skill: string }) {
	const projects = useQuery({ queryKey: ['projects'], queryFn: sharedApi.projects, staleTime: 60_000 });
	const [adding, setAdding] = useState(false);
	const [projectId, setProjectId] = useState('');
	const [prompt, setPrompt] = useState('');
	const [expectation, setExpectation] = useState('');
	const add = useMutation({
		mutationFn: () => api.addGoldenCase(skill, { projectId, prompt, expectation }),
		onSuccess: () => {
			setAdding(false);
			setPrompt('');
			setExpectation('');
		},
	});
	const remove = useMutation({ mutationFn: (id: string) => api.removeGoldenCase(skill, id) });
	const repoOf = (id: string) => projects.data?.projects.find((project) => project.id === id)?.repoFullName ?? 'a repository';
	return (
		<div className="flex flex-col gap-1.5">
			<div className="flex items-center gap-2">
				<Caption>Your test tasks</Caption>
				<span className="flex-1" />
				{!adding ? (
					<Btn size="sm" variant="ghost" onClick={() => setAdding(true)}>
						Add one
					</Btn>
				) : null}
			</div>
			{view.golden.length ? (
				<ul className="m-0 flex list-none flex-col p-0 text-small">
					{view.golden.map((item) => (
						<li key={item.id} className="flex min-w-0 items-center gap-2 border-t border-(--line) py-1.5">
							<span className="min-w-0 flex-1 truncate text-(--text)" title={item.expectation ?? undefined}>
								{item.prompt}
							</span>
							<span className="shrink-0 text-(--text-3)">{repoOf(item.projectId)}</span>
							<Btn size="sm" variant="ghost" disabled={remove.isPending} onClick={() => remove.mutate(item.id)}>
								Remove
							</Btn>
						</li>
					))}
				</ul>
			) : !adding ? (
				<p className="m-0 text-small text-(--text-3)">A task you write, with what a good result looks like. Each replay runs one beside the real past tasks, as a fixed yardstick.</p>
			) : null}
			{adding ? (
				<form
					className="flex flex-col gap-2"
					onSubmit={(event) => {
						event.preventDefault();
						add.mutate();
					}}
				>
					<Select value={projectId} onValueChange={setProjectId}>
						<SelectTrigger aria-label="Repository" className="w-full text-body">
							<SelectValue placeholder="Repository" />
						</SelectTrigger>
						<SelectContent position="popper">
							{(projects.data?.projects ?? []).map((project) => (
								<SelectItem key={project.id} value={project.id}>
									{project.repoFullName}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
					<Textarea aria-label="Task" value={prompt} onChange={(event) => setPrompt(event.target.value)} rows={3} placeholder="The task, as you would give it" className="resize-y text-body" />
					<Input aria-label="What good looks like" value={expectation} onChange={(event) => setExpectation(event.target.value)} placeholder="What a good result looks like" className="text-body" />
					<div className="flex items-center gap-2">
						<Btn type="submit" size="sm" variant="primary" disabled={!projectId || !prompt.trim() || !expectation.trim() || add.isPending}>
							Save case
						</Btn>
						<Btn size="sm" variant="ghost" onClick={() => setAdding(false)}>
							Cancel
						</Btn>
						{add.isError ? <span role="alert" className="text-small text-(--bad)">{add.error.message}</span> : null}
					</div>
				</form>
			) : null}
		</div>
	);
}

/**
 * Does the skill help, or is it picked for tasks that would ship anyway? Past prompts run again from the same commit,
 * with and without it, and a judge who cannot tell which is which picks the better change.
 */
export function SkillEvals({ skill }: { skill: string }) {
	const view = useQuery({ queryKey: ['skill-evals', skill], queryFn: () => api.skillEvals(skill), staleTime: 30_000 });
	const [size, setSize] = useState<number>(6);
	const start = useMutation({ mutationFn: () => api.startSkillEval(skill, size) });
	if (view.isPending) return <Spinner size={12} />;
	if (view.isError) return <p role="alert" className="m-0 text-small text-(--bad)">Could not load replays: {view.error.message}</p>;
	const data = view.data;
	if (!data.evals.length && data.candidates < REPLAY_MIN_PRS) return null;
	const running = data.evals.some((item) => item.status === 'running');
	const pairs = Math.min(size, data.candidates + data.golden.length);
	return (
		<section aria-label="Does it help?" className="flex flex-col gap-2.5">
			<div className="flex flex-col gap-1">
				<Caption>Does it help? Replay with and without it</Caption>
				<p className="m-0 text-small text-(--text-2)">
					Runs past merged tasks again from the same starting commit, once with {skill} and once without. A judge model that is not told which is which picks the better change, and about one pair in six is left for you to pick. Replays never open pull requests.
				</p>
			</div>
			{!running ? (
				<div className="flex flex-wrap items-center gap-2">
					<Segmented label="Pairs" role="radiogroup">
						{SIZES.map((entry) => (
							<SegmentedItem key={entry} role="radio" size="sm" on={size === entry} onClick={() => setSize(entry)}>
								{entry} pairs
							</SegmentedItem>
						))}
					</Segmented>
					<Btn size="sm" variant="primary" disabled={start.isPending || !data.judge || pairs === 0} onClick={() => start.mutate()}>
						Replay {plural(pairs, 'pair')}
					</Btn>
					<span className="text-small text-(--text-3)">
						{!data.judge
							? 'Turn on the Second opinion model in Settings › General › Background models to judge replays.'
							: pairs === 0
								? 'No merged pull request it shaped to replay yet; add a golden case.'
								: data.pairCost !== null
									? `About ${dollars(data.pairCost * pairs)}: two runs per pair`
									: 'Two runs per pair'}
					</span>
					{start.isError ? <span role="alert" className="text-small text-(--bad)">{start.error.message}</span> : null}
				</div>
			) : null}
			{data.evals.map((item) => (
				<EvalBlock key={item.id} item={item} skill={skill} />
			))}
			<Golden view={data} skill={skill} />
		</section>
	);
}
