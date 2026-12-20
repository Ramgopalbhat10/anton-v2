import { PrStatus } from '@/components/marks/pr-status';
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, CalendarClock, ChevronDown, CircleDot, Clock, Filter, Github, GitPullRequest, LayoutDashboard, ListChecks, MessageSquare, Pencil, Play, Plus, Tag, Trash2 } from '@/lib/icons';
import { useState } from 'react';
import { Caption, Card, Chip, Pips } from '@/components/kit/instrument';
import { Glyph, type GlyphKind, glyphKind, KIND_LABEL, STATE_COLOR } from '@/components/marks/thread-glyph';
import { ModelPicker } from '@/components/composer/model-picker';
import { useModelName, useModels } from '@/lib/models';
import { nextRunText, ScheduleEditor, whenItRuns } from '@/components/settings/schedule-editor';
import { Btn, EmptyState, Icon, IconBtn, Switch } from '@/components/kit/signal';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectSeparator, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { BurnCard, ProjectPulse, ScheduleTimeline, WaitTracks } from '@/components/projects/project-viz';
import { NextSteps, useOpenThread } from '@/components/projects/thread-card';
import { ThreadStateIcon } from '@/components/projects/thread-state-icon';
import { Library as LibraryView } from '@/components/workspace/library-tab';
import { type LibrarySource, type Place, spacePlace, taskPlace } from '@/lib/library';
import { api } from '@/lib/api';
import type { Automation } from '@/lib/api/projects';
import type { ModelChoice } from '@/lib/api/plans';
import type { Output } from '@/lib/api/outputs';
import { repoShort, type Session } from '@/lib/api/sessions';
import type { Space } from '@/lib/api/spaces';
import { age, until } from '@/lib/format';
import { shownPaths, threadFolders } from '@/lib/project-library';
import { storedOutputsQuery } from '@/lib/thread-outputs';
import { stateOf } from '@/lib/spaces';
import { ChoiceLogo, useProjectAuto } from './project-auto';
import { AUTO_MODEL } from '../../../core/auto-models';
import { cn } from '@/lib/utils';
import { defaultSchedule, type Frequency, type Schedule, scheduleProblem } from '../../../core/schedule';

export function ProjectActivity({ space, threads }: { space: Space; threads: Session[] }) {
	const ready = threads.filter((thread) => ['review', 'landing'].includes(stateOf(thread)));
	const openThread = useOpenThread();
	if (threads.length === 0) {
		return (
			<EmptyState
				icon={LayoutDashboard}
				title="Nothing to track yet"
				body="Threads show here as they start: what needs you first, then what is working, then pull requests ready for review."
				className="mt-10"
			/>
		);
	}
	return (
		<div className="flex flex-col gap-3">
			<ProjectPulse space={space} threads={threads} />
			<WaitTracks threads={threads} />
			<ScheduleTimeline threads={threads} />
			{ready.length ? (
				<Card icon={GitPullRequest} title="Ready for review" sub={`${ready.length} pull request${ready.length === 1 ? '' : 's'}`}>
					<div className="flex flex-col">
						{ready.map((thread) => {
							const runs = thread.pullRequest?.runs ?? [];
							return (
								<div key={thread.id} className="flex items-center gap-2.5 border-t border-(--line) px-4 py-2">
									<ThreadStateIcon thread={thread} size={13} />
									<button type="button" onClick={() => openThread(thread, thread.prUrl ? 'PR' : 'Changes')} className="flex min-w-0 flex-1 flex-col text-left outline-none">
										<span className="truncate text-body hover:underline">{thread.title}</span>
										<span className="flex items-center gap-2">
											<PrStatus thread={thread} full />
											{runs.length ? (
												<Pips label={`${runs.length} checks`} items={runs.map((run) => ({ tone: run.status === 'passed' ? 'success' : run.status === 'failed' ? 'danger' : 'neutral', title: run.name }))} />
											) : null}
										</span>
									</button>
									<NextSteps thread={thread} size="xs" />
								</div>
							);
						})}
					</div>
				</Card>
			) : null}
			<BurnCard space={space} />
		</div>
	);
}

const FROM_THREADS = 'From threads';
const LISTED_THREADS = 24;

type Entry = { place: Place; agentPath: string; threadId?: string; remove: () => Promise<unknown> };

export function ProjectFiles({ space, threads }: { space: Space; threads: Session[] }) {
	const queryClient = useQueryClient();
	const files = useQuery({ queryKey: ['space-files', space.id], queryFn: () => api.spaceFiles(space.id) });
	const recent = threads.slice(0, LISTED_THREADS);
	const outputs = useQueries({ queries: recent.map((thread) => storedOutputsQuery(thread.id)) });
	const listed: Output[] = [];
	const entries = new Map<string, Entry>();
	for (const file of files.data?.files ?? []) {
		listed.push({ path: file.path, size: file.size, mtimeMs: Date.parse(file.modifiedAt) });
		entries.set(file.path, {
			place: spacePlace(space.id, file.path),
			agentPath: `../project-files/${file.path}`,
			remove: () => api.deleteSpaceFile(space.id, file.path),
		});
	}
	// A folder per thread, named for it, with its files one click inside (threadFolders, shownPaths).
	const folders = threadFolders(recent);
	recent.forEach((thread, index) => {
		const saved = outputs[index]?.data?.outputs ?? [];
		const shown = shownPaths(saved.map((output) => output.path));
		for (const output of saved) {
			const path = `${FROM_THREADS}/${folders.get(thread.id)}/${shown.get(output.path) ?? output.path}`;
			listed.push({ ...output, path });
			entries.set(path, { place: taskPlace(thread.id, output.path), agentPath: `outputs/${output.path}`, threadId: thread.id, remove: () => api.deleteOutput(thread.id, output.path) });
		}
	});
	const library: LibrarySource = {
		files: files.data ? listed : undefined,
		error: files.error,
		place: (path) => entries.get(path)?.place ?? spacePlace(space.id, path),
		agentPath: (path) => entries.get(path)?.agentPath ?? `../project-files/${path}`,
		upload: (file) => api.uploadSpaceFile(space.id, file),
		remove: async (path) => {
			const entry = entries.get(path);
			if (!entry) return;
			if (entry.threadId) {
				await queryClient.cancelQueries({ queryKey: ['stored-outputs', entry.threadId] });
				const prev = queryClient.getQueryData<{ outputs: Output[] }>(['stored-outputs', entry.threadId]);
				if (prev) {
					queryClient.setQueryData<{ outputs: Output[] }>(['stored-outputs', entry.threadId], {
						outputs: prev.outputs.filter((item) => `outputs/${item.path}` !== entry.agentPath),
					});
				}
				try {
					await entry.remove();
				} catch (error) {
					if (prev) queryClient.setQueryData(['stored-outputs', entry.threadId], prev);
					throw error;
				}
				return;
			}
			await queryClient.cancelQueries({ queryKey: ['space-files', space.id] });
			const prev = queryClient.getQueryData<{ files: Array<{ path: string; size: number; modifiedAt: string }> }>(['space-files', space.id]);
			if (prev) {
				queryClient.setQueryData(['space-files', space.id], { files: prev.files.filter((file) => file.path !== path) });
			}
			try {
				await entry.remove();
			} catch (error) {
				if (prev) queryClient.setQueryData(['space-files', space.id], prev);
				throw error;
			}
		},
		refresh: () => {
			void queryClient.invalidateQueries({ queryKey: ['space-files', space.id] });
		},
		addedTo: 'the project files',
		empty: `Files you add here are for every thread, which finds them in ../project-files. What the threads save shows under ${FROM_THREADS}.`,
	};
	return <LibraryView library={library} />;
}

export function ProjectPullRequests({ threads }: { threads: Session[] }) {
	const openThread = useOpenThread();
	const withPr = threads.filter((thread) => thread.prUrl);
	if (withPr.length === 0) return <EmptyState icon={GitPullRequest} title="No pull requests yet" body="When a thread opens one, it shows here with its checks." className="mt-10" />;
	return (
		<Card icon={GitPullRequest} title="Pull requests" sub={`${withPr.length}`}>
			<div className="flex flex-col">
				{withPr.map((thread) => {
					const runs = thread.pullRequest?.runs ?? [];
					return (
						<div key={thread.id} className="flex items-center gap-2.5 border-t border-(--line) px-4 py-2.5">
							<ThreadStateIcon thread={thread} size={12} />
							<button type="button" onClick={() => openThread(thread, 'PR')} className="flex min-w-0 flex-1 flex-col gap-0.5 text-left outline-none">
								<span className="truncate text-body text-(--text)">{thread.title}</span>
								<span className="flex items-center gap-2">
									<Caption>{repoShort(thread)}</Caption><PrStatus thread={thread} full />
									{runs.length ? (
										<Pips
											label={`${runs.length} checks`}
											items={runs.map((run) => ({ tone: run.status === 'passed' ? 'success' : run.status === 'failed' ? 'danger' : 'neutral', title: run.name }))}
										/>
									) : null}
								</span>
							</button>
							<NextSteps thread={thread} size="xs" />
						</div>
					);
				})}
			</div>
		</Card>
	);
}

/** Chats, for a routine without a repository: a Select item needs a value, and '' is its own. */
const NO_REPO = 'none';

const RUNS_SHOWN = 14;

const RUN_COLOR: Record<GlyphKind, string> = {
	...STATE_COLOR,
	resolved: 'color-mix(in oklab, var(--ok) 62%, var(--bg-overlay))',
	idle: 'color-mix(in oklab, var(--ok) 40%, var(--bg-active))',
};

function RunStrip({ runs }: { runs: Session[] }) {
	const open = useOpenThread();
	const shown = runs.slice(-RUNS_SHOWN);
	return (
		<span role="group" aria-label="Recent runs" className="flex h-3.5 items-stretch gap-[2px]">
			{Array.from({ length: RUNS_SHOWN - shown.length }, (_, index) => (
				<span key={`empty-${index}`} aria-hidden className="w-1 rounded-mark bg-(--bg-active)" />
			))}
			{shown.map((thread) => {
				const kind = glyphKind(thread);
				return (
					<button
						key={thread.id}
						type="button"
						onClick={() => open(thread)}
						title={`${thread.title}: ${KIND_LABEL[kind]}`}
						aria-label={`${thread.title}: ${KIND_LABEL[kind]}`}
						className={cn('w-1 rounded-mark outline-none hover:brightness-150 focus-visible:shadow-(--focus)', kind === 'working' && 'in-sweep')}
						style={{ background: RUN_COLOR[kind] }}
					/>
				);
			})}
		</span>
	);
}

const FREQUENCY_WORD: Record<Frequency, string> = { hourly: 'Hourly', daily: 'Daily', weekdays: 'Weekdays', weekly: 'Weekly', monthly: 'Monthly', cron: 'Cron' };

function routineName(automation: Automation): string {
	if (automation.title) return automation.title;
	if (automation.kind === 'issues') return `Issues labeled “${automation.label}”`;
	return automation.prompt.split('\n')[0].trim() || whenItRuns(automation);
}

const Flow = () => <Icon icon={ArrowRight} size={11} className="text-(--text-3)" />;

function RoutineRow({ automation, space, runs }: { automation: Automation; space: Space; runs: Session[] }) {
	const queryClient = useQueryClient();
	const modelName = useModelName();
	const models = useModels();
	const automationsKey = ['space-automations', space.id];
	const refresh = () => void queryClient.invalidateQueries({ queryKey: automationsKey });
	const toggle = useMutation({
		mutationFn: (enabled: boolean) => api.setAutomationEnabled(automation.id, enabled),
		onMutate: async (enabled) => {
			await queryClient.cancelQueries({ queryKey: automationsKey });
			const prev = queryClient.getQueryData<{ automations: Automation[] }>(automationsKey);
			if (prev) {
				queryClient.setQueryData<{ automations: Automation[] }>(automationsKey, {
					automations: prev.automations.map((item) => (item.id === automation.id ? { ...item, enabled } : item)),
				});
			}
			return prev;
		},
		onError: (_, __, prev) => {
			if (prev !== undefined) queryClient.setQueryData(automationsKey, prev);
		},
		onSuccess: refresh,
	});
	const run = useMutation({ mutationFn: () => api.runAutomation(automation.id), onSettled: refresh });
	const remove = useMutation({
		mutationFn: () => api.deleteAutomation(automation.id),
		onMutate: async () => {
			await queryClient.cancelQueries({ queryKey: automationsKey });
			const prev = queryClient.getQueryData<{ automations: Automation[] }>(automationsKey);
			if (prev) {
				queryClient.setQueryData<{ automations: Automation[] }>(automationsKey, {
					automations: prev.automations.filter((item) => item.id !== automation.id),
				});
			}
			return prev;
		},
		onError: (_, __, prev) => {
			if (prev !== undefined) queryClient.setQueryData(automationsKey, prev);
		},
		onSuccess: refresh,
	});
	const [editing, setEditing] = useState(false);
	const [open, setOpen] = useState(false);
	const repo = space.repos.find((item) => item.id === automation.projectId);
	const model = automation.model ?? space.threadModel ?? models.data?.default ?? null;
	const next = automation.nextRunAt ?? null;
	const last = runs.at(-1);
	const on = automation.enabled;
	if (editing) return <RoutineForm space={space} automation={automation} onDone={() => setEditing(false)} />;
	return (
		<div className="group/routine flex flex-col gap-2 border-t border-(--line) px-4 py-3">
			<div className="flex min-w-0 items-start gap-3">
				<span
					className={cn(
						'mt-px inline-flex size-7 shrink-0 items-center justify-center',
						on ? 'text-(--accent-text)' : 'text-(--text-3)',
					)}
				>
					<Icon icon={automation.kind === 'issues' ? CircleDot : CalendarClock} size={16} />
				</span>
				<div className="flex min-w-0 flex-1 flex-col gap-1">
					<div className="flex min-w-0 items-center gap-1">
						<button
							type="button"
							aria-expanded={open}
							onClick={() => setOpen(!open)}
							className="flex min-w-0 items-center gap-1 rounded-control text-left outline-none focus-visible:shadow-(--focus)"
						>
							<span className={cn('min-w-0 truncate text-body leading-[18px] font-medium', on ? 'text-(--text)' : 'text-(--text-3)')}>{routineName(automation)}</span>
							<Icon icon={ChevronDown} size={12} className={cn('text-(--text-3) transition-transform duration-(--t-fast)', open && 'rotate-180')} />
						</button>
						<span className="flex-1" />
						<span className="hidden shrink-0 items-center gap-0.5 group-focus-within/routine:flex group-hover/routine:flex pointer-coarse:flex">
							<Btn size="xs" variant="ghost" icon={Play} disabled={run.isPending} onClick={() => run.mutate()}>
								Run now
							</Btn>
							<IconBtn icon={Pencil} size="xs" label="Edit routine" onClick={() => setEditing(true)} />
							<IconBtn icon={Trash2} size="xs" label="Delete routine" disabled={remove.isPending} onClick={() => remove.mutate()} />
						</span>
						<Switch checked={on} disabled={toggle.isPending} onChange={(enabled) => toggle.mutate(enabled)} label={<span className="sr-only">Enabled</span>} className="ml-1" />
					</div>
					<div className="flex min-w-0 flex-wrap items-center gap-x-1.5 text-small leading-[17px] text-(--text-3)">
						<span className="truncate">{automation.kind === 'issues' ? 'Checks every 5 minutes' : whenItRuns(automation)}</span>
						<span className="text-(--text-4)">·</span>
						{!on ? (
							<span>Paused</span>
						) : automation.schedule && next ? (
							<span title={nextRunText(automation)}>
								Next <span className="in-num text-(--text)">{until(next)}</span>
							</span>
						) : (
							<span>
								{automation.seen.length} {automation.seen.length === 1 ? 'issue' : 'issues'}
							</span>
						)}
					</div>
				</div>
			</div>
			<div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 pl-10">
				<span className="flex min-w-0 flex-wrap items-center gap-1">
					{automation.kind === 'issues' ? (
						<Chip icon={Tag} mono>
							{automation.label}
						</Chip>
					) : (
						<Chip icon={Clock}>{automation.schedule ? FREQUENCY_WORD[automation.schedule.frequency] : 'Schedule'}</Chip>
					)}
					<Flow />
					{repo ? (
						<Chip icon={Github} mono>
							{repo.repoFullName.split('/').pop()}
						</Chip>
					) : (
						<Chip icon={MessageSquare} className="border-dashed bg-transparent text-(--text-3)">
							no repository
						</Chip>
					)}
					{model ? (
						<span className="inline-flex h-5 min-w-0 items-center gap-1 text-micro text-(--text-2)" title={model}>
							<span aria-hidden className="mr-1 h-3 w-px bg-(--line)" />
							<ChoiceLogo model={model} size={14} />
							<span className="truncate">{model === AUTO_MODEL ? 'Auto' : modelName(model)}</span>
						</span>
					) : null}
					{automation.planFirst ? <Chip icon={ListChecks}>Plans first</Chip> : null}
					{automation.gate ? (
						<Chip icon={Filter} mono>
							{automation.gate.split('/').pop()}
						</Chip>
					) : null}
				</span>
				<span className="ml-auto flex shrink-0 items-center gap-2.5">
					<span className="flex items-center gap-1.5 text-micro text-(--text-3)" title={`${runs.length} run${runs.length === 1 ? '' : 's'}`}>
						{last ? <Glyph kind={glyphKind(last)} size={12} /> : null}
						{automation.lastRunAt ? `${age(automation.lastRunAt) === 'now' ? 'just now' : `${age(automation.lastRunAt)} ago`}` : 'Not run yet'}
					</span>
					<RunStrip runs={runs} />
				</span>
			</div>
			{open && automation.prompt ? <p className="m-0 ml-10 rounded-control bg-(--bg-raised) px-2.5 py-2 text-small leading-[18px] whitespace-pre-wrap text-(--text-2)">{automation.prompt}</p> : null}
			{automation.gate && automation.lastGate && !automation.lastGate.run ? (
				<div className="ml-10 text-small text-(--text-3)">
					Skipped {age(automation.lastGate.at) === 'now' ? 'just now' : `${age(automation.lastGate.at)} ago`}
					{automation.lastGate.reason ? `: ${automation.lastGate.reason}` : ''}
				</div>
			) : null}
			{automation.lastError ? <div className="ml-10 text-small text-(--bad)">{automation.lastError}</div> : null}
			{(run.error ?? toggle.error ?? remove.error) ? <div className="ml-10 text-small text-(--bad)">{(run.error ?? toggle.error ?? remove.error)?.message}</div> : null}
		</div>
	);
}

function RoutineForm({ space, automation, onDone }: { space: Space; automation?: Automation; onDone: () => void }) {
	const queryClient = useQueryClient();
	const [pickedKind, setKind] = useState<Automation['kind']>(automation?.kind ?? 'schedule');
	const [picked, setRepoId] = useState<string | null>(automation ? automation.projectId : null);
	// The first repository until one is picked, so one added later is picked up too; '' starts threads as chats.
	const repoId = picked === '' || space.repos.some((repo) => repo.id === picked) ? picked! : (space.repos[0]?.id ?? '');
	// Labeled issues belong to a repository; without one a routine runs on a schedule.
	const kind = repoId ? pickedKind : 'schedule';
	const [schedule, setSchedule] = useState<Schedule>(automation?.schedule ?? defaultSchedule());
	const [label, setLabel] = useState(automation?.label ?? 'anton');
	const [prompt, setPrompt] = useState(automation?.prompt ?? '');
	const [gate, setGate] = useState(automation?.gate ?? '');
	const models = useModels();
	const [choice, setChoice] = useState<ModelChoice>({ model: automation ? (automation.model ?? '') : (space.threadModel ?? ''), reasoning: automation?.reasoning ?? null });
	const projectAuto = useProjectAuto(space.id);
	const save = useMutation({
		mutationFn: () => {
			const input = {
				projectId: repoId || null,
				kind,
				label: kind === 'issues' ? label : null,
				schedule: kind === 'schedule' ? schedule : null,
				prompt,
				model: choice.model || null,
				reasoning: choice.reasoning,
				planFirst: automation?.planFirst ?? false,
				gate: kind === 'schedule' ? gate.trim() || null : null,
			};
			return automation ? api.editAutomation(automation.id, input) : api.addSpaceAutomation(space.id, input);
		},
		onSuccess: () => {
			void queryClient.invalidateQueries({ queryKey: ['space-automations', space.id] });
			onDone();
		},
	});
	return (
		<form
			className="flex flex-col gap-2 border-t border-(--line) px-4 py-3"
			onSubmit={(event) => {
				event.preventDefault();
				save.mutate();
			}}
		>
			<ToggleGroup type="single" size="sm" aria-label="Starts" value={kind} onValueChange={(next) => next && setKind(next as Automation['kind'])}>
				<ToggleGroupItem value="schedule" className="text-small">
					On a schedule
				</ToggleGroupItem>
				<ToggleGroupItem value="issues" disabled={!repoId} className="text-small">
					From labeled issues
				</ToggleGroupItem>
			</ToggleGroup>
			<div className="flex flex-wrap items-center gap-2">
				{space.repos.length ? (
					<Select value={repoId || NO_REPO} onValueChange={(next) => setRepoId(next === NO_REPO ? '' : next)}>
						<SelectTrigger aria-label="Repository" className="max-w-[260px] min-w-0 text-body">
							<SelectValue />
						</SelectTrigger>
						<SelectContent position="popper">
							{space.repos.map((repo) => (
								<SelectItem key={repo.id} value={repo.id} className="text-body">
									{repo.repoFullName}
								</SelectItem>
							))}
							<SelectSeparator />
							<SelectItem value={NO_REPO} className="text-body">
								No repository
							</SelectItem>
						</SelectContent>
					</Select>
				) : null}
				{kind === 'issues' ? <Input aria-label="Label" value={label} onChange={(event) => setLabel(event.target.value)} placeholder="label" className="w-32 text-body md:text-body" /> : null}
				<ModelPicker value={{ ...choice, model: choice.model || models.data?.default || '' }} onChange={(change) => setChoice((current) => ({ ...current, ...change }))} side="bottom" offerAuto autoView={projectAuto} />
			</div>
			{kind === 'schedule' ? <ScheduleEditor value={schedule} onChange={setSchedule} /> : null}
			<Textarea
				aria-label="Instructions"
				value={prompt}
				onChange={(event) => setPrompt(event.target.value)}
				rows={3}
				placeholder={kind === 'schedule' ? 'What each run should do' : 'Anything to add to each issue (optional)'}
				className="min-h-[72px] text-body md:text-body"
			/>
			{kind === 'schedule' ? (
				<label className="flex flex-col gap-1">
					<span className="text-small text-(--text-2)">Run only when a skill's script says so (optional)</span>
					<Input
						aria-label="Gate"
						value={gate}
						onChange={(event) => setGate(event.target.value)}
						placeholder="skill-name/scripts/gate.js"
						className="font-mono text-small md:text-small"
					/>
				</label>
			) : null}
			<div className="flex items-center gap-2">
				{save.isError ? <span className="min-w-0 flex-1 text-small text-(--bad)">{save.error.message}</span> : <span className="flex-1" />}
				<Btn size="sm" variant="ghost" onClick={onDone}>
					Cancel
				</Btn>
				<Btn type="submit" size="sm" variant="primary" disabled={save.isPending || (kind === 'schedule' && (!prompt.trim() || Boolean(scheduleProblem(schedule))))}>
					{automation ? 'Save routine' : 'Add routine'}
				</Btn>
			</div>
		</form>
	);
}

export function ProjectRoutines({ space, threads }: { space: Space; threads: Session[] }) {
	const routines = useQuery({ queryKey: ['space-automations', space.id], queryFn: () => api.spaceAutomations(space.id) });
	const [adding, setAdding] = useState(false);
	const list = routines.data?.automations ?? [];
	const on = list.filter((automation) => automation.enabled).length;
	return (
		<Card
			icon={CalendarClock}
			title="Routines"
			sub={list.length ? `${on} of ${list.length} on` : undefined}
			status={
				adding ? null : (
					<Btn size="xs" variant="secondary" icon={Plus} onClick={() => setAdding(true)}>
						New routine
					</Btn>
				)
			}
		>
			{list.map((automation) => (
				<RoutineRow
					key={automation.id}
					automation={automation}
					space={space}
					runs={threads.filter((thread) => thread.automationId === automation.id).sort((a, b) => a.createdAt.localeCompare(b.createdAt))}
				/>
			))}
			{list.length === 0 && !adding && routines.isSuccess ? (
				<div className="flex items-center gap-2 border-t border-(--line) px-4 py-3">
					<Caption>No routines yet</Caption>
				</div>
			) : null}
			{adding ? <RoutineForm space={space} onDone={() => setAdding(false)} /> : null}
		</Card>
	);
}

