import { useQuery } from '@tanstack/react-query';
import { Blocks, ChevronDown, ExternalLink, Moon, Trophy } from '@/lib/icons';
import { Fragment, useState } from 'react';
import { Caption, Card, CardSection, Segmented, SegmentedItem } from '@/components/kit/instrument';
import { Badge, EmptyState, Icon, InfoTip, Spinner } from '@/components/kit/signal';
import { api } from '@/lib/api';
import type { SkillDetail, SkillInsights, SkillRow } from '@/lib/api/plugins';
import { creditText, dollars, mergedText, tokens } from '@/lib/format';
import { SkillEvals } from './skill-evals';
import { cn } from '@/lib/utils';

const DAYS = [7, 30, 90] as const;
const LIFT_MIN_TASKS = 10;

type Ratio = { hits: number; of: number };

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const percent = (ratio: Ratio) => (ratio.of ? `${Math.round((100 * ratio.hits) / ratio.of)}%` : '–');

/** What a skill's windows cost, and per whole pull request it built. */
export function costText(row: SkillRow): { text: string; title: string } {
	const per = row.costPerCredit === null ? 'none of its code merged yet' : `${dollars(row.costPerCredit)} per pull request's worth of merged code`;
	return { text: dollars(row.spend), title: `Model calls while it was loaded, split with other skills loaded at the same time: ${per}` };
}

export function liftText(row: SkillRow): { text: string; title: string } {
	const { used, unused, value } = row.lift;
	const counts = `Merged ${used.hits} of ${used.of} tasks that used it, and ${unused.hits} of ${unused.of} that had it available and didn't`;
	if (value === null) return { text: '–', title: `${counts}. Shown from ${LIFT_MIN_TASKS} tasks each way.` };
	const points = Math.round(value * 100);
	return { text: `${points > 0 ? '+' : ''}${points} pts`, title: `${counts}. A skill picked for harder tasks can show a smaller boost while still helping.` };
}

const CODE_MERGED_INFO =
	"Its share of the new lines in merged pull requests, added up. Each line goes to the skills loaded when it was written, split equally when several were loaded, so skills always loaded together show the same numbers. 0.15 of 1 PR means 15% of one pull request's lines.";
const SPEND_INFO = 'What the model calls cost while it was loaded. When several skills were loaded at once, each is charged an equal part, so four loaded together each show a quarter.';

function Head({ label, info, right, first, last }: { label: string; info: string; right?: boolean; first?: boolean; last?: boolean }) {
	return (
		<th className={cn('pb-1.5 font-medium', first ? 'pl-4' : 'pl-2', last ? 'pr-4' : 'pr-2', right && 'text-right')}>
			<span className="inline-flex items-center gap-1">
				{label}
				<InfoTip label={`About ${label.toLowerCase()}`}>{info}</InfoTip>
			</span>
		</th>
	);
}

const repoName = (fullName: string) => fullName.split('/').pop() ?? fullName;

/** A repository skill names its repository; an installed one says so. */
export function sourceText(row: Pick<SkillRow, 'source' | 'repoNames'>): string {
	if (row.source !== 'repo') return 'installed';
	if (!row.repoNames.length) return 'repo';
	return row.repoNames.length === 1 ? repoName(row.repoNames[0]!) : `${repoName(row.repoNames[0]!)} +${row.repoNames.length - 1}`;
}

function sharedText(names: string[]): string {
	const shown = names.slice(0, 3).join(', ');
	return `shared with ${shown}${names.length > 3 ? ` and ${names.length - 3} more` : ''}`;
}

function Funnel({ funnel }: { funnel: SkillDetail['funnel'] }) {
	const steps = [
		{ label: 'Available', value: funnel.offered, unit: 'task' },
		{ label: 'You asked for it', value: funnel.requested, unit: 'task' },
		{ label: 'Loaded', value: funnel.invoked, unit: 'task' },
		{ label: 'Changed code', value: funnel.used, unit: 'task' },
		{ label: 'Code merged', value: funnel.shaped, unit: 'PR' },
	];
	const top = Math.max(1, ...steps.map((step) => step.value));
	return (
		<ol aria-label="From offered to merged" className="m-0 grid list-none grid-cols-2 gap-2 p-0 @lg:grid-cols-5">
			{steps.map((step) => (
				<li key={step.label} className="flex min-w-0 flex-col gap-1">
					<Caption>{step.label}</Caption>
					<span className="in-num text-body text-(--text)">{plural(step.value, step.unit)}</span>
					<span aria-hidden className="h-1.5 rounded-full bg-(--bg-active)">
						<span className="block h-full rounded-full bg-(--accent)" style={{ width: `${(100 * step.value) / top}%` }} />
					</span>
				</li>
			))}
		</ol>
	);
}

type Kpi = { label: string; value: string; sub?: string; info: string };

/** One skill's numbers as KPI cards, each with what it counts behind an info icon; a card with nothing to say is left out. */
function Facts({ row, skill }: { row: SkillRow; skill: string }) {
	const kpis: Array<Kpi | null> = [
		row.requests.of
			? { label: 'You asked for it', value: plural(row.requests.of, 'time'), sub: `loaded ${percent(row.requests)} of those`, info: `Messages where you typed /${skill}, and how often that actually loaded it.` }
			: null,
		row.subagent ? { label: 'Loaded by a subagent', value: plural(row.subagent, 'time'), info: 'Times a subagent loaded it on its own while working on part of a task.' } : null,
		{ label: row.repos === 1 ? 'Repository' : 'Repositories', value: row.repoNames.map(repoName).join(', ') || '–', sub: `active ${row.weeksActive} of the last ${plural(row.weeks, 'week')}`, info: `Where tasks loaded it${row.repoNames.length ? `: ${row.repoNames.join(', ')}` : ''}, and in how many weeks it was loaded at least once.` },
		row.coUsed.length ? { label: 'Often loaded with', value: row.coUsed.join(', '), info: 'Skills most often loaded in the same tasks.' } : null,
		row.scriptRuns ? { label: 'Scripts run', value: String(row.scriptRuns), sub: row.failedScripts ? `${row.failedScripts} failed` : 'none failed', info: 'Times the agent ran a script that ships with the skill.' } : null,
		row.spend
			? {
					label: 'Cost while loaded',
					value: dollars(row.spend),
					sub: row.costPerCredit !== null ? `${dollars(row.costPerCredit)} per PR's worth merged` : undefined,
					info: 'Model calls made while it was loaded, split equally with any other skills loaded at the same time.',
				}
			: null,
		row.windowMinutes ? { label: 'Stays loaded', value: row.windowMinutes < 1 ? '<1 min' : `${Math.round(row.windowMinutes)} min`, sub: 'on average', info: 'From the moment it loads until the conversation is compacted or the subagent that loaded it finishes.' } : null,
		row.loadTokens ? { label: 'Size when loaded', value: `${tokens(row.loadTokens)} tokens`, info: 'About how many tokens its instructions add to the conversation when it loads.' } : null,
		row.idleListingTokens
			? { label: 'Wasted listing', value: `${tokens(row.idleListingTokens)} tokens`, info: 'Its name and description go with every model call. This is what that cost in tasks that never used it.' }
			: null,
	];
	return (
		<dl aria-label="Details" className="m-0 grid grid-cols-2 gap-2 @lg:grid-cols-4">
			{kpis.map((kpi) =>
				kpi ? (
					<div key={kpi.label} className="flex min-w-0 flex-col gap-0.5 rounded-control border border-(--line) bg-(--bg-surface) px-3 py-2">
						<dt className="flex min-w-0 items-center gap-1 text-micro text-(--text-3)">
							<span className="truncate">{kpi.label}</span>
							<InfoTip label={`About ${kpi.label.toLowerCase()}`}>{kpi.info}</InfoTip>
						</dt>
						<dd className="m-0 flex min-w-0 flex-col">
							<span className="in-num truncate text-body text-(--text)" title={kpi.value}>
								{kpi.value}
							</span>
							{kpi.sub ? <span className="truncate text-micro text-(--text-3)">{kpi.sub}</span> : null}
						</dd>
					</div>
				) : null,
			)}
		</dl>
	);
}

function Detail({ skill, days }: { skill: string; days: number }) {
	const detail = useQuery({ queryKey: ['skill-detail', skill, days], queryFn: () => api.skillDetail(skill, days), staleTime: 60_000 });
	if (detail.isPending) return <Spinner size={12} />;
	if (detail.isError) return <p role="alert" className="m-0 text-small text-(--bad)">Could not load {skill}: {detail.error.message}</p>;
	const data = detail.data;
	const row = data.row;
	return (
		<div className="@container flex flex-col gap-4">
			<Funnel funnel={data.funnel} />
			{row ? <Facts row={row} skill={skill} /> : null}
			{data.pulls.length ? (
				<div className="flex flex-col gap-1.5">
					<Caption>Merged pull requests with its code, and its share of each one's new lines</Caption>
					<ul className="m-0 flex list-none flex-col gap-1 p-0">
						{data.pulls.map((pull) => (
							<li key={pull.url} className="flex min-w-0 items-center gap-2 text-small">
								<Badge tone={pull.outcome === 'merged' ? 'merged' : 'neutral'}>{pull.outcome === 'merged' ? 'Merged' : 'Closed'}</Badge>
								<a href={pull.url} target="_blank" rel="noreferrer" className="min-w-0 flex-1 truncate text-(--text) hover:underline">
									{pull.title}
								</a>
								{pull.sharedWith.length ? (
									<span className="max-w-[45%] shrink truncate text-micro text-(--text-3)" title={`The lines written while it was loaded were split equally with ${pull.sharedWith.join(', ')}`}>
										{sharedText(pull.sharedWith)}
									</span>
								) : null}
								<span className="in-num shrink-0 text-(--text-3)" title={`${pull.lines} of its new lines written while it was loaded${pull.byFile ? ', some counted by file' : ''}`}>
									{Math.round(pull.share * 100)}%
								</span>
								<Icon icon={ExternalLink} size={12} className="shrink-0 text-(--text-4)" />
							</li>
						))}
					</ul>
				</div>
			) : null}
			{data.versions.length > 1 ? (
				<div className="flex flex-col gap-1.5">
					<Caption>Versions, newest first</Caption>
					<table className="w-full border-collapse text-small">
						<thead>
							<tr className="in-caption text-left">
								<th className="pb-1 font-medium">Version</th>
								<th className="pb-1 text-right font-medium">Tasks</th>
								<th className="pb-1 text-right font-medium">Merged PRs</th>
								<th className="pb-1 text-right font-medium">Code merged</th>
							</tr>
						</thead>
						<tbody>
							{data.versions.map((version) => (
								<tr key={version.version} className="border-t border-(--line)">
									<td className="py-1.5 font-mono text-(--text-2)" title={version.firstSeen ? `First seen ${new Date(version.firstSeen).toLocaleDateString()}` : undefined}>
										{version.version ? version.version.slice(0, 8) : 'unknown'}
									</td>
									<td className="in-num py-1.5 text-right text-(--text-2)">{version.tasks}</td>
									<td className="in-num py-1.5 text-right text-(--text-2)">{version.mergedShaped}</td>
									<td className="in-num py-1.5 text-right text-(--text)">{creditText(version.credit)} PRs</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			) : null}
			{data.problems.length ? (
				<div className="flex flex-col gap-1.5">
					<Caption>Problems the agent reported while it was loaded</Caption>
					<ul className="m-0 flex list-disc flex-col gap-1 pl-4 text-small text-(--text-2)">
						{data.problems.map((problem) => (
							<li key={`${problem.sessionId}:${problem.at}`}>{problem.text}</li>
						))}
					</ul>
				</div>
			) : null}
			<SkillEvals skill={skill} />
		</div>
	);
}

function Leaderboard({ data, days }: { data: SkillInsights; days: number }) {
	const [open, setOpen] = useState<string | null>(null);
	const top = Math.max(0.0001, ...data.skills.map((row) => row.credit));
	return (
		<Card icon={Trophy} title="Skills that built the most" sub={`last ${days} days`}>
			<CardSection ruled={false} className="pt-1">
				<div className="-mx-4 overflow-x-auto">
					<table className="w-full min-w-[800px] border-collapse text-small">
						<thead>
							<tr className="in-caption text-left">
								<Head label="Skill" info="Where it comes from: the repository whose .agents/skills folder holds it, or installed for skills you added as plugins, which any repository can use." first />
								<Head label="Code merged" info={CODE_MERGED_INFO} />
								<Head label="Tasks" info="Tasks that loaded it." right />
								<Head label="Pick rate" info="How often the agent loaded it when it was available to a task." right />
								<Head label="You asked" info="Times you asked for it by typing /name in a message." right />
								<Head label="Merge boost" info="How much more often tasks that used it got merged than tasks that could have used it and didn't. Shown once each side has 10 tasks." right />
								<Head label="Findings" info="High and critical review findings on the merged pull requests it has code in." right />
								<Head label="Spend" info={SPEND_INFO} right last />
							</tr>
						</thead>
						<tbody>
							{data.skills.map((row) => {
								const expanded = open === row.skill;
								const lift = liftText(row);
								const cost = costText(row);
								return (
									<Fragment key={row.skill}>
										<tr className={cn('border-t border-(--line)', expanded && 'bg-(--bg-hover)')}>
											<td className="max-w-[240px] px-4 py-2">
												<button
													type="button"
													aria-expanded={expanded}
													onClick={() => setOpen(expanded ? null : row.skill)}
													className="flex max-w-full items-center gap-1.5 rounded-inner text-left text-(--text) outline-none focus-visible:shadow-(--focus)"
												>
													<Icon icon={ChevronDown} size={12} className={cn('shrink-0 text-(--text-3) transition-transform', expanded && 'rotate-180')} />
													<span className="shrink-0">{row.skill}</span>
													{row.source ? (
														<span className="min-w-0 shrink truncate text-micro text-(--text-3)" title={row.source === 'repo' ? `In ${row.repoNames.join(', ') || 'a repository'}` : 'Installed, for any repository'}>
															{sourceText(row)}
														</span>
													) : null}
												</button>
											</td>
											<td className="px-2 py-2">
												<span className="flex items-center gap-2">
													<span aria-hidden className="h-1.5 w-20 shrink-0 rounded-full bg-(--bg-active)">
														<span className="block h-full rounded-full bg-(--accent)" style={{ width: `${(100 * row.credit) / top}%` }} />
													</span>
													<span className="in-num whitespace-nowrap text-(--text)" title={`${row.linesMerged} merged lines written while it was loaded${row.byFile ? ', some counted by file' : ''}`}>
														{mergedText(row)}
													</span>
												</span>
											</td>
											<td className="in-num px-2 py-2 text-right text-(--text-2)">{row.tasksUsing}</td>
											<td className="in-num px-2 py-2 text-right text-(--text-2)" title={`${row.tasksUsing} of ${row.tasksOffered} tasks`}>
												{percent({ hits: row.tasksUsing, of: row.tasksOffered })}
											</td>
											<td className="in-num px-2 py-2 text-right text-(--text-2)">{row.named}</td>
											<td className="in-num px-2 py-2 text-right text-(--text-2)" title={lift.title}>
												{lift.text}
											</td>
											<td className="in-num px-2 py-2 text-right text-(--text-2)">
												{row.severeFindings}
												{row.problems ? <span className="ml-1.5 text-(--warn)" title={`${plural(row.problems, 'problem')} reported while active`}>· {row.problems}</span> : null}
											</td>
											<td className="in-num px-4 py-2 text-right text-(--text-2)" title={cost.title}>
												{cost.text}
											</td>
										</tr>
										{expanded ? (
											<tr className="bg-(--bg-hover)">
												<td colSpan={8} className="px-4 pt-1 pb-4">
													<Detail skill={row.skill} days={days} />
												</td>
											</tr>
										) : null}
									</Fragment>
								);
							})}
						</tbody>
					</table>
				</div>
			</CardSection>
		</Card>
	);
}

function Dormant({ data, onFind }: { data: SkillInsights; onFind: (name: string) => void }) {
	if (!data.dormant.length) return null;
	return (
		<Card icon={Moon} title="Offered but never used" sub={plural(data.dormant.length, 'skill')}>
			<CardSection ruled={false} className="pt-1">
				<p className="m-0 text-small text-(--text-3)">
					Each one's name and description ride along with every model call{data.totals.idleListingTokens ? `: ${tokens(data.dormant.reduce((sum, item) => sum + item.idleListingTokens, 0))} tokens in the last ${data.days} days` : ''}. Turn off the ones you no longer want.
				</p>
				<ul className="m-0 flex list-none flex-col p-0">
					{data.dormant.map((item) => (
						<li key={item.skill} className="flex min-w-0 items-center gap-2 border-t border-(--line) py-2 text-small">
							<span className="min-w-0 flex-1 truncate text-(--text)">{item.skill}</span>
							<span className="shrink-0 text-(--text-3)" title={`About ${tokens(item.listingTokens)} tokens on each model call`}>
								offered in {plural(item.tasksOffered, 'task')}
								{item.idleListingTokens ? ` · ${tokens(item.idleListingTokens)} tokens` : ''}
							</span>
							{item.source === 'installed' ? (
								<button type="button" className="shrink-0 rounded-inner text-(--accent-text) outline-none hover:underline focus-visible:shadow-(--focus)" onClick={() => onFind(item.skill)}>
									Find in Installed
								</button>
							) : (
								<span className="shrink-0 text-(--text-3)">in the repository</span>
							)}
						</li>
					))}
				</ul>
			</CardSection>
		</Card>
	);
}

/** Settings › Skills › Usage: which skills build what you ship, and which only cost a listing line. */
export function SkillUsageTab({ onFind }: { onFind: (name: string) => void }) {
	const [days, setDays] = useState<number>(30);
	const insights = useQuery({ queryKey: ['skill-insights', days], queryFn: () => api.skillInsights(days), staleTime: 60_000 });
	const data = insights.data;
	return (
		<div className="@container flex flex-col gap-4">
			<div className="flex flex-wrap items-center justify-between gap-3">
				{data ? (
					<p className="m-0 text-small text-(--text-2)">
						{plural(data.totals.tasks, 'task')}, {data.totals.tasksWithSkills} used a skill. {data.totals.mergedWithSkills} of {plural(data.totals.mergedPrs, 'merged pull request')} had code written with a skill loaded, {creditText(data.totals.credit)} PRs' worth in all{data.totals.spend ? `, for ${dollars(data.totals.spend)} of model calls` : ''}.
					</p>
				) : (
					<span />
				)}
				<Segmented label="Period" role="radiogroup">
					{DAYS.map((entry) => (
						<SegmentedItem key={entry} role="radio" size="sm" on={days === entry} onClick={() => setDays(entry)}>
							{entry} days
						</SegmentedItem>
					))}
				</Segmented>
			</div>
			{insights.isPending ? (
				<Spinner size={12} />
			) : insights.isError || !data ? (
				<p role="alert" className="m-0 text-small text-(--bad)">Could not load skill usage: {insights.error?.message}</p>
			) : !data.skills.length && !data.dormant.length ? (
				<EmptyState icon={Blocks} title={`No skills used in the last ${days} days`} body="This fills in as tasks activate skills and their pull requests merge." />
			) : (
				<>
					{data.skills.length ? <Leaderboard data={data} days={days} /> : null}
					<Dormant data={data} onFind={onFind} />
				</>
			)}
		</div>
	);
}
