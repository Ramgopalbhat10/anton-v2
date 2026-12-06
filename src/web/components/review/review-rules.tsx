import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, FolderGit2, Gauge, Minus, Plus, ShieldCheck } from '@/lib/icons';
import { MAX_REVIEW_RUNS } from '../../../core/review-rules';
import { useState } from 'react';
import { Btn, IconBtn, Spinner, Switch } from '@/components/kit/signal';
import { StatusDot } from '@/components/kit/instrument';
import { Block, FIELD, Note, PageHeading, SaveState, Select, SettingRow } from '@/components/settings/parts';
import { api } from '@/lib/api';
import type { Severity } from '@/lib/api/findings';
import type { Reasoning } from '@/lib/api/plans';
import type { ReviewRule, ReviewRules } from '@/lib/api/workspace';

export const RULES_KEY = ['general-settings', 'review-rules'] as const;

const EFFORTS: Array<{ value: Reasoning | null; label: string }> = [
	{ value: null, label: "The reviewer model's own" },
	{ value: 'low', label: 'Low' },
	{ value: 'medium', label: 'Medium' },
	{ value: 'high', label: 'High' },
	{ value: 'xhigh', label: 'Extra high' },
];

const GATES: Array<{ value: Severity; label: string }> = [
	{ value: 'critical', label: 'Critical findings' },
	{ value: 'high', label: 'High or worse' },
	{ value: 'medium', label: 'Medium or worse' },
	{ value: 'low', label: 'Any finding' },
];

/** How many times automatic pull request reviews run: a −/+ stepper that the arrow keys also move. */
function ReviewCount({ value, disabled, onChange }: { value: number; disabled?: boolean; onChange: (value: number) => void }) {
	const set = (next: number) => onChange(Math.min(MAX_REVIEW_RUNS, Math.max(1, next)));
	return (
		<div className="flex items-center gap-1">
			<IconBtn icon={Minus} size="sm" label="Fewer reviews" disabled={disabled || value <= 1} onClick={() => set(value - 1)} />
			<span
				role="spinbutton"
				tabIndex={0}
				aria-label="Pull request reviews"
				aria-valuemin={1}
				aria-valuemax={MAX_REVIEW_RUNS}
				aria-valuenow={value}
				aria-valuetext={value === 1 ? 'Once' : `${value} times`}
				className="min-w-14 rounded-control px-1 text-center text-body tabular-nums text-(--text) outline-none focus-visible:shadow-(--focus)"
				onKeyDown={(event) => {
					if (disabled) return;
					const step = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1 }[event.key];
					if (step) {
						event.preventDefault();
						set(value + step);
					} else if (event.key === 'Home' || event.key === 'End') {
						event.preventDefault();
						set(event.key === 'Home' ? 1 : MAX_REVIEW_RUNS);
					}
				}}
			>
				{value === 1 ? 'Once' : `${value} times`}
			</span>
			<IconBtn icon={Plus} size="sm" label="More reviews" disabled={disabled || value >= MAX_REVIEW_RUNS} onClick={() => set(value + 1)} />
		</div>
	);
}

/** One per line or comma; blanks and repeats dropped. */
export const listOf = (text: string) => [...new Set(text.split(/[\n,]/).map((entry) => entry.trim()).filter(Boolean))];

/** A list typed as text: kept as typed while focused, read back as a list on every change. */
function ListField({ label, value, placeholder, rows = 1, onChange }: { label: string; value: string[]; placeholder: string; rows?: number; onChange: (next: string[]) => void }) {
	const [text, setText] = useState(() => value.join(rows > 1 ? '\n' : ', '));
	const props = {
		value: text,
		'aria-label': label,
		placeholder,
		onChange: (event: { target: { value: string } }) => {
			setText(event.target.value);
			onChange(listOf(event.target.value));
		},
	};
	return rows > 1 ? (
		<textarea {...props} rows={rows} className="sg-field w-[280px] max-w-full resize-y px-2 py-1.5 font-mono text-small" />
	) : (
		<input {...props} className={`${FIELD} w-[280px] max-w-full`} />
	);
}

/** One rule, as the person edits it. `gate` is false where the git host takes no commit statuses. */
export function RuleForm({ rule, gate, onChange }: { rule: ReviewRule; gate: boolean; onChange: (next: ReviewRule) => void }) {
	const set = (change: Partial<ReviewRule>) => onChange({ ...rule, ...change });
	const [cap, setCap] = useState(rule.spendCap === null ? '' : String(rule.spendCap));
	return (
		<>
			<Block title="Whose pull requests" help="Anton reviews these on its own when they open, and after pushes as often as you allow below.">
				<SettingRow title="Anton's own" help="Pull requests Anton's tasks open.">
					<Switch checked={rule.own} onChange={(own) => set({ own })} label={<span className="sr-only">Anton's own</span>} />
				</SettingRow>
				<SettingRow
					title="Other people's"
					help="By people who can push to the repository, each in a task of its own."
					info="Only pull requests opened or updated after you turn this on, so turning it on for a busy repository eases in. Authors who cannot push to the repository are never reviewed on their own; paste their pull request to review it by hand."
				>
					<Switch checked={rule.others} onChange={(others) => set({ others })} label={<span className="sr-only">Other people's</span>} />
				</SettingRow>
				{rule.others ? (
					<SettingRow title="Only these authors" help="GitHub logins. Empty is anyone who can push.">
						<ListField label="Only these authors" value={rule.authors} placeholder="grace, linus" onChange={(authors) => set({ authors })} />
					</SettingRow>
				) : null}
				<SettingRow title="Drafts" help="Review draft pull requests too.">
					<Switch checked={rule.drafts} onChange={(drafts) => set({ drafts })} label={<span className="sr-only">Drafts</span>} />
				</SettingRow>
			</Block>
			<Block title="Which changes" help="Leave these empty to review every change. Documentation-only changes are skipped either way.">
				<SettingRow title="Only when it touches" help="Paths or globs, one per line: src/**, *.sql, migrations/.">
					<ListField label="Only when it touches" value={rule.paths} placeholder={'src/**\n*.sql'} rows={3} onChange={(paths) => set({ paths })} />
				</SettingRow>
				<SettingRow title="Only with a label" help="Any one of these labels.">
					<ListField label="Only with a label" value={rule.labels} placeholder="needs-review" onChange={(labels) => set({ labels })} />
				</SettingRow>
				<SettingRow title="Never with a label">
					<ListField label="Never with a label" value={rule.skipLabels} placeholder="no-review, wip" onChange={(skipLabels) => set({ skipLabels })} />
				</SettingRow>
			</Block>
			<Block title="How often and how hard">
				<SettingRow
					title="Reviews per pull request"
					help={rule.maxReviews === 1 ? 'Once, when it opens.' : `When it opens, then after pushes, up to ${rule.maxReviews} times.`}
					info="Each review after the first reads only what changed since the last one. A fix that keeps drawing findings then waits for you. Asking for a review by hand works either way."
				>
					<ReviewCount value={rule.maxReviews} onChange={(maxReviews) => set({ maxReviews })} />
				</SettingRow>
				<SettingRow title="Effort" help="How hard the reviewer reasons. Higher finds more and costs more.">
					<div className="w-[220px]">
						<Select label="Effort" icon={Gauge} value={rule.effort} options={EFFORTS} onChange={(effort) => set({ effort })} />
					</div>
				</SettingRow>
				<SettingRow title="Spend cap per pull request" help="Automatic reviews stop once one pull request's reviews have cost this much. Empty is no cap.">
					<label className="flex items-center gap-1.5 text-body text-(--text-3)">
						$
						<input
							inputMode="decimal"
							aria-label="Spend cap in dollars"
							value={cap}
							placeholder="No cap"
							onChange={(event) => {
								setCap(event.target.value);
								const amount = Number(event.target.value);
								set({ spendCap: event.target.value.trim() && Number.isFinite(amount) && amount > 0 ? amount : null });
							}}
							className={`${FIELD} w-24`}
						/>
					</label>
				</SettingRow>
			</Block>
			<Block title="Merge gate and approval">
				<SettingRow
					title="Anton Review status"
					help="A status check on the pull request: pending while Anton reviews, failing while a finding at your level is open."
					info="It blocks merging only where the repository's branch protection requires the Anton Review check. It passes again as findings are fixed or marked invalid."
				>
					<Switch checked={rule.gate} disabled={!gate} onChange={(next) => set({ gate: next })} label={<span className="sr-only">Anton Review status</span>} />
				</SettingRow>
				{!gate ? <Note>This git host takes no status checks.</Note> : null}
				{rule.gate ? (
					<SettingRow title="Fails on">
						<div className="w-[220px]">
							<Select label="Fails on" icon={ShieldCheck} value={rule.gateAt} options={GATES} onChange={(gateAt) => set({ gateAt })} />
						</div>
					</SettingRow>
				) : null}
				<SettingRow
					title="Shadow approval"
					help="After each review, notes whether Anton would approve. It never approves or merges."
					info="It would approve a head with no open finding of medium or worse, no failing check and no conflicts. Insights holds what it would have done against what people merged, so you can see whether to trust it before it ever approves."
				>
					<Switch checked={rule.shadowApprove} onChange={(shadowApprove) => set({ shadowApprove })} label={<span className="sr-only">Shadow approval</span>} />
				</SettingRow>
			</Block>
		</>
	);
}

const DEFAULT = '';

/** Reviews › Rules: one default and, for any repository that wants it, a rule of its own. */
export function ReviewRulesView({ onBack }: { onBack: () => void }) {
	const queryClient = useQueryClient();
	const view = useQuery({ queryKey: RULES_KEY, queryFn: api.reviewRules });
	const [draft, setDraft] = useState<ReviewRules | null>(null);
	const [scope, setScope] = useState<string>(DEFAULT);
	// Fields keep what was typed; a discard starts them again from the saved rules.
	const [version, setVersion] = useState(0);
	const save = useMutation({
		mutationFn: (rules: ReviewRules) => api.saveReviewRules(rules),
		onSuccess: ({ rules }) => {
			queryClient.setQueryData(RULES_KEY, (current: typeof view.data) => (current ? { ...current, rules } : current));
			setDraft(null);
		},
	});
	const rules = draft ?? view.data?.rules ?? null;
	const repos = [...new Set([...(view.data?.repos ?? []).map((repo) => repo.toLowerCase()), ...Object.keys(rules?.repos ?? {})])].sort();
	const edit = (next: ReviewRules) => {
		save.reset();
		setDraft(next);
	};
	const own = scope !== DEFAULT ? rules?.repos[scope] : undefined;
	const shown = scope === DEFAULT ? rules?.default : own;
	return (
		<div className="flex min-h-0 min-w-0 flex-1 flex-col">
			<header className="flex h-11 shrink-0 items-center gap-2 border-b border-(--line) pr-3 pl-2 md:pl-4">
				<IconBtn icon={ChevronLeft} size="sm" label="Back to the list" className="md:hidden" onClick={onBack} />
				<span className="text-body font-medium text-(--text)">Review rules</span>
			</header>
			<main className="min-h-0 flex-1 overflow-y-auto">
				<div className="flex w-full max-w-[760px] flex-col gap-6 px-5 py-6 md:px-8">
					<PageHeading title="Review rules">Which pull requests Anton reviews on its own, how often, how hard and for how much. Asking for a review by hand ignores them.</PageHeading>
					{view.isPending ? (
						<Spinner size={13} />
					) : view.isError || !rules ? (
						<p className="m-0 text-small text-(--bad)">Could not load the rules: {view.error?.message}</p>
					) : (
						<>
							<div className="flex flex-wrap items-end gap-3">
								<div className="w-[300px] max-w-full">
									<Select
										label="Applies to"
										icon={FolderGit2}
										value={scope}
										options={[{ value: DEFAULT, label: 'Every repository (default)' }, ...repos.map((repo) => ({ value: repo, label: rules.repos[repo] ? `${repo} · its own` : repo }))]}
										onChange={setScope}
									/>
								</div>
								{scope !== DEFAULT ? (
									own ? (
										<Btn
											size="sm"
											onClick={() => {
												const { [scope]: _dropped, ...rest } = rules.repos;
												edit({ ...rules, repos: rest });
											}}
										>
											Use the default instead
										</Btn>
									) : null
								) : null}
							</div>
							{shown ? (
								<RuleForm
									key={`${scope} ${version}`}
									rule={shown}
									gate={view.data?.gate ?? false}
									onChange={(next) => edit(scope === DEFAULT ? { ...rules, default: next } : { ...rules, repos: { ...rules.repos, [scope]: next } })}
								/>
							) : (
								<div className="in-card flex flex-col items-start gap-3 px-4 py-3.5">
									<p className="m-0 text-body text-(--text-2)">{scope} follows the default rules.</p>
									<Btn size="sm" variant="primary" onClick={() => edit({ ...rules, repos: { ...rules.repos, [scope]: { ...rules.default } } })}>
										Give it rules of its own
									</Btn>
								</div>
							)}
							{/* The page's own footer after the last card, as in Settings › General, so it never covers one. */}
							<div role="group" aria-label="Save changes" className="flex items-center gap-3 self-stretch border-t border-(--line) pt-4">
								<span className="min-w-0 flex-1 text-small">
									{draft ? (
										<span className="inline-flex items-center gap-1.5 text-(--text-2)">
											<StatusDot tone="accent" />
											Unsaved changes
										</span>
									) : (
										<SaveState pending={save.isPending} success={save.isSuccess} error={save.error} saved="Saved." />
									)}
								</span>
								{draft && save.error ? <span className="text-small text-(--bad)">{save.error.message}</span> : null}
								<Btn
									size="sm"
									variant="ghost"
									disabled={!draft || save.isPending}
									onClick={() => {
										setDraft(null);
										setVersion((count) => count + 1);
										save.reset();
									}}
								>
									Cancel
								</Btn>
								<Btn size="sm" variant="primary" disabled={!draft || save.isPending} onClick={() => draft && save.mutate(draft)}>
									{save.isPending ? 'Saving…' : 'Save'}
								</Btn>
							</div>
						</>
					)}
				</div>
			</main>
		</div>
	);
}
