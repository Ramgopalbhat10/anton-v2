import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CircleDot, Clock, Pencil, Play, Plus, Trash2 } from '@/lib/icons';
import { useState } from 'react';
import { ModelPicker } from '@/components/composer/model-picker';
import { useModels } from '@/lib/models';
import { nextRunText, ScheduleEditor, whenItRuns } from '@/components/settings/schedule-editor';
import { Btn, Icon, IconBtn, Spinner, Switch } from '@/components/kit/signal';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { api, SAFETY_NET_MS } from '@/lib/api';
import type { Automation, AutomationInput } from '@/lib/api/projects';
import type { ModelChoice } from '@/lib/api/plans';
import { age } from '@/lib/format';
import { cn } from '@/lib/utils';
import { AUTO_MODEL } from '../../../core/auto-models';
import { defaultSchedule, type Schedule, scheduleProblem } from '../../../core/schedule';

const queryKey = (projectId: string) => ['automations', projectId];

function useRefresh(projectId: string) {
	const queryClient = useQueryClient();
	return () => {
		void queryClient.invalidateQueries({ queryKey: queryKey(projectId) });
		void queryClient.invalidateQueries({ queryKey: ['sessions'] });
	};
}

function summary(automation: Automation): string {
	return automation.kind === 'issues' ? `Open issues labeled “${automation.label}”` : whenItRuns(automation);
}

function lastRun(automation: Automation): string {
	const picked = automation.kind === 'issues' ? ` · ${automation.seen.length} ${automation.seen.length === 1 ? 'issue' : 'issues'} picked up` : '';
	const ran = automation.lastRunAt && age(automation.lastRunAt);
	const next = automation.enabled && automation.schedule ? ` · ${nextRunText(automation)}` : '';
	return `${ran ? `Last run ${ran === 'now' ? 'just now' : `${ran} ago`}` : 'Not run yet'}${picked}${next}`;
}

function AutomationRow({ automation }: { automation: Automation }) {
	const queryClient = useQueryClient();
	const key = queryKey(automation.projectId);
	const refresh = useRefresh(automation.projectId);
	const toggle = useMutation({
		mutationFn: (enabled: boolean) => api.setAutomationEnabled(automation.id, enabled),
		onMutate: async (enabled) => {
			await queryClient.cancelQueries({ queryKey: key });
			const prev = queryClient.getQueryData<{ automations: Automation[] }>(key);
			if (prev) {
				queryClient.setQueryData<{ automations: Automation[] }>(key, {
					automations: prev.automations.map((item) => (item.id === automation.id ? { ...item, enabled } : item)),
				});
			}
			return prev;
		},
		onError: (_, __, prev) => {
			if (prev !== undefined) queryClient.setQueryData(key, prev);
		},
		onSuccess: () => void queryClient.invalidateQueries({ queryKey: key }),
	});
	const run = useMutation({ mutationFn: () => api.runAutomation(automation.id), onSettled: refresh });
	const remove = useMutation({
		mutationFn: () => api.deleteAutomation(automation.id),
		onMutate: async () => {
			await queryClient.cancelQueries({ queryKey: key });
			const prev = queryClient.getQueryData<{ automations: Automation[] }>(key);
			if (prev) {
				queryClient.setQueryData<{ automations: Automation[] }>(key, {
					automations: prev.automations.filter((item) => item.id !== automation.id),
				});
			}
			return prev;
		},
		onError: (_, __, prev) => {
			if (prev !== undefined) queryClient.setQueryData(key, prev);
		},
		onSuccess: () => void queryClient.invalidateQueries({ queryKey: key }),
	});
	const [editing, setEditing] = useState(false);
	const error = automation.lastError ?? (run.error ?? toggle.error ?? remove.error)?.message;
	if (editing) return <AutomationForm projectId={automation.projectId} automation={automation} onDone={() => setEditing(false)} />;
	return (
		<div className="flex flex-col gap-1.5 rounded-card bg-(--bg-panel) px-3 py-2.5">
			<div className="flex items-center gap-2">
				<Icon icon={automation.kind === 'issues' ? CircleDot : Clock} size={14} className="text-(--text-3)" />
				<span className={cn('min-w-0 flex-1 truncate text-body', automation.enabled ? 'text-(--text)' : 'text-(--text-3)')}>
					{summary(automation)}
				</span>
				<Switch checked={automation.enabled} disabled={toggle.isPending} onChange={(enabled) => toggle.mutate(enabled)} label={<span className="sr-only">Enabled</span>} />
				<Btn size="xs" variant="ghost" icon={Play} disabled={run.isPending} onClick={() => run.mutate()}>
					{run.isPending ? 'Running…' : 'Run now'}
				</Btn>
				<IconBtn icon={Pencil} size="sm" label="Edit automation" onClick={() => setEditing(true)} />
				<IconBtn icon={Trash2} size="sm" label="Delete automation" disabled={remove.isPending} onClick={() => remove.mutate()} />
			</div>
			{automation.prompt ? <p className="m-0 line-clamp-2 text-small leading-[18px] text-(--text-2)">{automation.prompt}</p> : null}
			<div className="text-micro text-(--text-4)">
				{lastRun(automation)}
				{automation.model ? ` · ${automation.model === AUTO_MODEL ? 'Auto' : automation.model.replace(/^openrouter\//, '')}` : ''}
				{automation.planFirst ? ' · plans first' : ''}
			</div>
			{error ? <div className="text-small text-(--bad)">{error}</div> : null}
		</div>
	);
}

function KindChoice({ value, onChange }: { value: Automation['kind']; onChange: (kind: Automation['kind']) => void }) {
	return (
		<ToggleGroup type="single" size="sm" aria-label="Starts" value={value} onValueChange={(next) => next && onChange(next as Automation['kind'])}>
			<ToggleGroupItem value="issues" className="text-small">
				From labeled issues
			</ToggleGroupItem>
			<ToggleGroupItem value="schedule" className="text-small">
				On a schedule
			</ToggleGroupItem>
		</ToggleGroup>
	);
}

function AutomationForm({ projectId, automation, onDone }: { projectId: string; automation?: Automation; onDone: () => void }) {
	const refresh = useRefresh(projectId);
	const models = useModels();
	const [kind, setKind] = useState<Automation['kind']>(automation?.kind ?? 'issues');
	const [label, setLabel] = useState(automation?.label ?? 'anton');
	const [schedule, setSchedule] = useState<Schedule>(automation?.schedule ?? defaultSchedule());
	const [prompt, setPrompt] = useState(automation?.prompt ?? '');
	const [choice, setChoice] = useState<ModelChoice | null>(automation?.model ? { model: automation.model, reasoning: automation.reasoning } : null);
	const [planFirst, setPlanFirst] = useState(automation?.planFirst ?? false);
	const model = choice ?? { model: models.data?.default ?? '', reasoning: null };
	const input: AutomationInput = {
		kind,
		label: kind === 'issues' ? label.trim() : null,
		schedule: kind === 'schedule' ? schedule : null,
		prompt,
		model: choice?.model ?? null,
		reasoning: choice?.reasoning ?? null,
		planFirst,
	};
	const ready = kind === 'issues' ? Boolean(input.label) : !scheduleProblem(schedule) && prompt.trim() !== '';
	const add = useMutation({
		mutationFn: () => (automation ? api.editAutomation(automation.id, input) : api.addAutomation(projectId, input)),
		onSuccess: () => {
			refresh();
			onDone();
		},
	});
	return (
		<form
			className="flex flex-col gap-2.5 rounded-card border border-(--line) p-3"
			onSubmit={(event) => {
				event.preventDefault();
				if (ready) add.mutate();
			}}
		>
			<KindChoice value={kind} onChange={setKind} />
			{kind === 'issues' ? (
				<label className="flex items-center gap-2 text-small text-(--text-2)">
					Label
					<Input value={label} onChange={(event) => setLabel(event.target.value)} placeholder="anton" className="w-[180px] text-body md:text-body" />
				</label>
			) : (
				<ScheduleEditor value={schedule} onChange={setSchedule} />
			)}
			<Textarea
				aria-label="Instructions"
				value={prompt}
				onChange={(event) => setPrompt(event.target.value)}
				rows={3}
				placeholder={kind === 'issues' ? 'Extra instructions for every issue (optional)' : 'What the agent should do each time'}
				className="resize-y text-body leading-[19px] md:text-body"
			/>
			<Switch
				checked={planFirst}
				onChange={setPlanFirst}
				label={<span className="text-small text-(--text-2)">Plan first, and wait for my approval before changing code</span>}
			/>
			<div className="flex flex-wrap items-center gap-2">
				<ModelPicker value={model} side="bottom" offerAuto onChange={(change) => setChoice({ ...model, ...change })} />
				<span className="flex-1" />
				<Btn size="sm" variant="ghost" onClick={onDone}>
					Cancel
				</Btn>
				<Btn type="submit" size="sm" variant="primary" disabled={!ready || add.isPending}>
					{automation ? (add.isPending ? 'Saving…' : 'Save automation') : add.isPending ? 'Adding…' : 'Add automation'}
				</Btn>
			</div>
			{add.isError ? <div className="text-small text-(--bad)">{add.error.message}</div> : null}
		</form>
	);
}

/** Each change saves at once, apart from the settings form. */
export function Automations({ projectId }: { projectId: string }) {
	const [adding, setAdding] = useState(false);
	const list = useQuery({ queryKey: queryKey(projectId), queryFn: () => api.automations(projectId), refetchInterval: SAFETY_NET_MS });
	if (list.isPending) return <Spinner size={12} />;
	if (list.isError) return <p className="m-0 text-small text-(--bad)">{list.error.message}</p>;
	return (
		<div className="flex flex-col gap-2">
			{list.data.automations.map((automation) => (
				<AutomationRow key={automation.id} automation={automation} />
			))}
			{adding ? (
				<AutomationForm projectId={projectId} onDone={() => setAdding(false)} />
			) : (
				<Btn size="sm" variant="ghost" icon={Plus} className="self-start" onClick={() => setAdding(true)}>
					Add an automation
				</Btn>
			)}
		</div>
	);
}
