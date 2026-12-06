import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ChartColumn, FolderGit2, GitPullRequest, Link2, MessageSquare, RefreshCw, ShieldCheck, SlidersHorizontal } from '@/lib/icons';
import { type FormEvent, memo, useCallback, useDeferredValue, useEffect, useMemo, useState } from 'react';
import { BranchArt } from '@/components/marks/illustrations';
import { Count, Segmented, SegmentedItem } from '@/components/kit/instrument';
import { MenuButton } from '@/components/kit/nav';
import { PR_ICON, PrFlag, prColor } from '@/components/marks/pr-status';
import { ReviewWorkspace } from '@/components/review/review-workspace';
import { ReviewRulesView } from '@/components/review/review-rules';
import { ReviewInsightsView } from '@/components/review/review-insights';
import { SEVERITY, SeverityBars } from '@/components/workspace/bugs';
import { FIELD } from '@/components/settings/parts';
import { Badge, Btn, EmptyState, FilterChip, FilterMenu, Icon, IconBtn, SearchField, Spinner } from '@/components/kit/signal';
import { api } from '@/lib/api';
import type { Severity } from '@/lib/api/findings';
import type { PullRequestState, ReviewItem } from '@/lib/api/workspace';
import { age } from '@/lib/format';
import { cn } from '@/lib/utils';

/** The queue's sections, in the order they are read: what waits on a person first, what only waits on CI last. */
type Section = 'asked' | 'bugs' | 'failing' | 'checking' | 'ready' | 'unknown' | 'merged' | 'closed';

const SECTIONS: Record<Section, { label: string; help: string }> = {
	asked: { label: 'Asked of you', help: 'GitHub lists you as a requested reviewer.' },
	bugs: { label: 'Bugs to settle', help: "Anton's reviews found problems nobody has settled yet." },
	failing: { label: 'Failing or conflicting', help: 'Anton sends failed checks and merge conflicts on its own pull requests to the agent, unless follow-ups are off for the repository.' },
	checking: { label: 'Checks running', help: 'Waiting on CI.' },
	ready: { label: 'Ready', help: 'Checks passed or there are none, and no bugs wait on you.' },
	unknown: { label: 'Could not check', help: 'GitHub did not answer for these.' },
	merged: { label: 'Merged', help: '' },
	closed: { label: 'Closed', help: '' },
};

const OPEN_ORDER: Section[] = ['asked', 'bugs', 'failing', 'checking', 'ready', 'unknown'];

const isDone = (item: ReviewItem) => item.group === 'merged' || item.group === 'closed';
const openBugs = (item: ReviewItem) => Object.values(item.review.open).reduce((sum, count) => sum + count, 0);
const worst = (item: ReviewItem): Severity | null => (['critical', 'high', 'medium', 'low'] as const).find((severity) => item.review.open[severity] > 0) ?? null;

export function sectionOf(item: ReviewItem): Section {
	if (item.group === 'merged' || item.group === 'closed') return item.group;
	if (item.reasons.includes('requested')) return 'asked';
	if (openBugs(item) > 0) return 'bugs';
	return item.group;
}

const TABS = [
	{ id: 'open', label: 'Open' },
	{ id: 'done', label: 'Done' },
] as const;
type TabId = (typeof TABS)[number]['id'];

/** Whose pull requests to show: all, the ones asked of you, or yours (opened by you or by Anton for you). */
type Whose = 'all' | 'asked' | 'yours';

function checksText(item: ReviewItem): string {
	if (item.checks) {
		const { passed, failed, pending } = item.checks;
		const parts = [failed && `${failed} failed`, pending && `${pending} running`, passed && `${passed} passed`].filter(Boolean);
		return parts.length ? parts.join(', ') : 'no checks';
	}
	return item.group === 'failing' ? (item.conflicts ? 'conflicts' : 'checks failing') : item.group === 'checking' ? 'checks running' : 'checks passed';
}

/** The icon's colour is the pull request's own state; conflicts and failing checks read in the meta line. */
function rowState(item: ReviewItem): PullRequestState | null {
	if (item.group === 'merged' || item.group === 'closed') return item.group;
	if (item.group === 'unknown') return null;
	return item.draft ? 'draft' : 'open';
}

/** Anton's reading of the pull request, in a word: reviewing, the worst open bug, clean, or behind. */
function ReviewMark({ item }: { item: ReviewItem }) {
	const { state, fixing } = item.review;
	const bugs = openBugs(item);
	const severity = worst(item);
	if (state === 'running') {
		return (
			<span className="inline-flex items-center gap-1 text-(--accent-text)">
				<Spinner size={10} />
				Reviewing
			</span>
		);
	}
	if (severity) {
		return (
			<span className="inline-flex items-center gap-1" title={`${bugs} open, the worst ${SEVERITY[severity].label.toLowerCase()}${fixing ? `; Anton is fixing ${fixing}` : ''}`}>
				<SeverityBars severity={severity} size={10} decorative />
				<span className="in-num">{bugs}</span> {bugs === 1 ? 'bug' : 'bugs'}
			</span>
		);
	}
	if (state === 'outdated') return <span className="text-(--text-3)">new commits</span>;
	if (state === 'reviewed') {
		return (
			<span className="inline-flex items-center gap-1 text-(--ok)">
				<Icon icon={ShieldCheck} size={11} />
				clean
			</span>
		);
	}
	return null;
}

const ReviewRow = memo(function ReviewRow({ item, selected, onSelect }: { item: ReviewItem; selected: boolean; onSelect: (url: string) => void }) {
	const state = rowState(item);
	const open = !isDone(item);
	return (
		<button
			type="button"
			aria-current={selected || undefined}
			onClick={() => onSelect(item.url)}
			className={cn(
				'cv-row-tall flex min-h-[56px] w-full items-start gap-2.5 px-3.5 py-2.5 text-left outline-none transition-colors duration-(--t-fast) hover:bg-(--bg-hover) focus-visible:shadow-(--focus-inset)',
				selected && 'bg-(--bg-active)',
			)}
		>
			<span className="mt-0.5 inline-flex shrink-0" style={{ color: prColor(state) }}>
				<Icon icon={PR_ICON[state ?? 'open']} size={15} />
			</span>
			<span className="flex min-w-0 flex-1 flex-col gap-0.5">
				<span className="flex min-w-0 items-center gap-1.5">
					<span className="truncate text-body font-medium text-(--text)">{item.title}</span>
					{item.reviewing ? <Badge tone="accent">Reviewing @{item.reviewing}</Badge> : null}
					{item.draft ? <PrFlag tone="draft">Draft</PrFlag> : null}
					{open && item.conflicts ? <PrFlag tone="conflicts">Conflicts</PrFlag> : null}
				</span>
				<span className="flex min-w-0 items-center gap-1 truncate text-small text-(--text-3)">
					<span className="truncate">
						<span className="in-num">#{item.number}</span> {item.repo}
						{item.author && item.reasons.includes('requested') ? <span> · {item.author}</span> : null}
						<span className="text-(--text-4)"> · </span>
						{open ? checksText(item) : item.group}
					</span>
					{item.comments ? (
						<span className="inline-flex shrink-0 items-center gap-1">
							<span className="text-(--text-4)">·</span>
							<Icon icon={MessageSquare} size={11} className="text-(--text-4)" />
							{item.comments}
						</span>
					) : null}
				</span>
			</span>
			<span className="flex shrink-0 flex-col items-end gap-0.5 pt-0.5 text-micro text-(--text-4)">
				<span className="in-num">{age(item.updatedAt)}</span>
				<ReviewMark item={item} />
			</span>
		</button>
	);
});

const PULL_LINK = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)(?:[/?#].*)?$/;

/** A pull request opened by its link alone: read from GitHub, with nothing started until you ask for a review. */
export function linkedItem(link: string): ReviewItem | null {
	const match = PULL_LINK.exec(link.trim());
	if (!match) return null;
	return {
		sessionId: null,
		title: `${match[1]} #${match[2]}`,
		repo: match[1],
		url: `https://github.com/${match[1]}/pull/${match[2]}`,
		number: Number(match[2]),
		author: null,
		group: 'unknown',
		draft: false,
		reviewing: null,
		conflicts: false,
		checks: null,
		comments: 0,
		additions: null,
		deletions: null,
		reasons: [],
		createdAt: new Date().toISOString(),
		updatedAt: new Date().toISOString(),
		review: { state: 'none', head: null, reviews: 0, open: { critical: 0, high: 0, medium: 0, low: 0 }, fixing: 0, verdict: null },
	};
}

function OpenByLink({ onOpen, onClose }: { onOpen: (item: ReviewItem) => void; onClose: () => void }) {
	const [link, setLink] = useState('');
	const [wrong, setWrong] = useState(false);
	const submit = (event: FormEvent) => {
		event.preventDefault();
		const item = linkedItem(link);
		if (!item) return setWrong(true);
		setLink('');
		onOpen(item);
		onClose();
	};
	return (
		<div className="flex shrink-0 flex-col border-b border-(--line)">
			<form className="flex h-11 items-center gap-2 px-3" onSubmit={submit}>
				<Icon icon={Link2} size={13} className="shrink-0 text-(--text-3)" />
				<input
					autoFocus
					value={link}
					onChange={(event) => {
						setLink(event.target.value);
						setWrong(false);
					}}
					onKeyDown={(event) => event.key === 'Escape' && onClose()}
					placeholder="https://github.com/owner/repo/pull/12"
					aria-label="Pull request link"
					className={`${FIELD} min-w-0 flex-1 font-mono text-small`}
				/>
				<Btn type="submit" variant="primary" size="sm" disabled={!link.trim()}>
					Open
				</Btn>
			</form>
			{wrong ? <p className="m-0 px-3 pb-2 text-small text-(--bad)">Paste a GitHub pull request link, such as https://github.com/owner/repo/pull/12</p> : null}
		</div>
	);
}

/** Rules and Insights take the pull request's place beside the list. `?view=rules` opens one, as Settings links it. */
type View = 'rules' | 'insights';
const viewFromAddress = (): View | null => {
	const view = typeof window === 'undefined' ? null : new URLSearchParams(window.location.search).get('view');
	return view === 'rules' || view === 'insights' ? view : null;
};

/** Whether the list and the pull request fit side by side: the width the layout's `md:` classes split at. */
const sideBySide = () => typeof window.matchMedia !== 'function' || window.matchMedia('(min-width: 768px)').matches;

export function ReviewsPage() {
	const queryClient = useQueryClient();
	// Pull request state lives on GitHub, which tells Anton nothing, so this asks again every few minutes.
	const reviews = useQuery({ queryKey: ['reviews'], queryFn: api.reviews, refetchInterval: 5 * 60_000 });
	const [tab, setTab] = useState<TabId>('open');
	const [whose, setWhose] = useState<Whose>('all');
	const [repo, setRepo] = useState<string | null>(null);
	const [search, setSearch] = useState('');
	const [selected, setSelected] = useState<string | null>(null);
	const [linking, setLinking] = useState(false);
	const [linked, setLinked] = useState<ReviewItem | null>(null);
	const [view, setView] = useState<View | null>(viewFromAddress);
	const pick = useCallback((url: string) => {
		setView(null);
		setSelected(url);
	}, []);
	const items = useMemo(() => reviews.data?.reviews ?? [], [reviews.data]);
	const viewer = reviews.data?.viewer ?? null;

	const deferredSearch = useDeferredValue(search);
	const repos = useMemo(() => [...new Set(items.map((item) => item.repo))].sort(), [items]);
	const filtered = useMemo(() => {
		const words = deferredSearch.trim().toLowerCase();
		return items.filter((item) => {
			if (repo && item.repo !== repo) return false;
			if (whose === 'asked' && !item.reasons.includes('requested')) return false;
			if (whose === 'yours' && !(item.reasons.includes('authored') || (item.reasons.includes('anton') && !item.reviewing))) return false;
			if (!words) return true;
			return `${item.title} #${item.number} ${item.repo} ${item.author ?? ''}`.toLowerCase().includes(words);
		});
	}, [items, repo, whose, deferredSearch]);

	const sections = useMemo(() => {
		const visible = filtered.filter((item) => (tab === 'done' ? isDone(item) : !isDone(item)));
		const order: Section[] = tab === 'done' ? ['merged', 'closed'] : OPEN_ORDER;
		return order.map((section) => ({ section, rows: visible.filter((item) => sectionOf(item) === section) })).filter((entry) => entry.rows.length > 0);
	}, [filtered, tab]);
	const flat = useMemo(() => sections.flatMap((entry) => entry.rows), [sections]);

	// Beside the list the workspace always shows a pull request: the chosen one, or the first the tab has.
	// Where the two cannot sit side by side the list comes first, and a pull request opens when picked.
	useEffect(() => {
		setSelected((current) => (current !== null && (flat.some((item) => item.url === current) || current === linked?.url) ? current : sideBySide() ? (flat[0]?.url ?? null) : null));
	}, [flat, linked]);

	const counts = useMemo(() => ({ open: filtered.filter((item) => !isDone(item)).length, done: filtered.filter(isDone).length }), [filtered]);
	const asked = useMemo(() => items.filter((item) => !isDone(item) && item.reasons.includes('requested')).length, [items]);
	// A pasted pull request the list also has opens as the list's row, with what Anton knows of it.
	const current = items.find((item) => item.url === selected) ?? (linked?.url === selected ? linked : null);

	return (
		<div className="flex min-h-0 flex-1">
			<div className={cn('flex min-h-0 min-w-0 flex-col bg-(--bg-panel) md:w-[380px] md:shrink-0 md:shadow-[-1px_0_0_var(--line)_inset]', current || view ? 'max-md:hidden' : 'max-md:flex-1')}>
				<header className="flex h-11 shrink-0 items-center gap-2 border-b border-(--line) pr-2 pl-2 md:pl-4">
					<MenuButton />
					<nav aria-label="Where you are" className="flex min-w-0 shrink-0 items-center text-body">
						<span className="font-medium text-(--text)">Reviews</span>
					</nav>
					<div className="min-w-0 flex-1 overflow-x-auto [scrollbar-width:none]">
						<Segmented label="Pull requests by state" className="ml-1">
							{TABS.map((entry) => (
								<SegmentedItem key={entry.id} size="sm" on={tab === entry.id} onClick={() => setTab(entry.id)}>
									{entry.label}
									<Count>{counts[entry.id]}</Count>
								</SegmentedItem>
							))}
						</Segmented>
					</div>
					<IconBtn
						icon={RefreshCw}
						size="sm"
						label="Check GitHub again"
						disabled={reviews.isFetching}
						onClick={() => void queryClient.invalidateQueries({ queryKey: ['reviews'] })}
					/>
					<IconBtn icon={Link2} size="sm" label="Open a pull request by its link" onClick={() => setLinking((open) => !open)} className={cn(linking && 'bg-(--bg-active) text-(--text)')} />
					<IconBtn icon={SlidersHorizontal} size="sm" label="Review rules" aria-pressed={view === 'rules'} onClick={() => setView(view === 'rules' ? null : 'rules')} className={cn(view === 'rules' && 'bg-(--bg-active) text-(--text)')} />
					<IconBtn icon={ChartColumn} size="sm" label="Review insights" aria-pressed={view === 'insights'} onClick={() => setView(view === 'insights' ? null : 'insights')} className={cn(view === 'insights' && 'bg-(--bg-active) text-(--text)')} />
				</header>
				{linking ? (
					<OpenByLink
						onClose={() => setLinking(false)}
						onOpen={(item) => {
							if (!items.some((known) => known.url === item.url)) setLinked(item);
							pick(item.url);
						}}
					/>
				) : null}
				<div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-(--line) px-3 py-2">
					<FilterChip size="sm" label="Asked of you" on={whose === 'asked'} count={asked || undefined} onToggle={() => setWhose(whose === 'asked' ? 'all' : 'asked')} />
					<FilterChip size="sm" label="Yours" on={whose === 'yours'} onToggle={() => setWhose(whose === 'yours' ? 'all' : 'yours')} />
					{/* Held, disabled, while the list loads, so the search beside it does not wrap to a new line when it turns up. */}
					{reviews.isPending || repos.length > 1 ? (
						<FilterMenu
							disabled={reviews.isPending}
							icon={FolderGit2}
							label="Repository"
							anyLabel="Every repository"
							value={repo}
							valueLabel={repo}
							options={repos.map((name) => ({ id: name, label: name, hint: items.filter((item) => item.repo === name && !isDone(item)).length }))}
							onPick={setRepo}
						/>
					) : null}
					<SearchField size="sm" value={search} onChange={setSearch} placeholder="Filter" label="Filter pull requests" className="min-w-[120px] flex-1" />
				</div>
				<div className="min-h-0 flex-1 overflow-y-auto">
					{reviews.isPending ? (
						<div className="p-4">
							<Spinner size={13} />
						</div>
					) : reviews.isError ? (
						<p className="m-0 p-4 text-small text-(--bad)">Could not load pull requests: {reviews.error.message}</p>
					) : items.length === 0 ? (
						<div className="p-4">
							<EmptyState
								art={<BranchArt className="w-full max-w-[320px]" />}
								title="No pull requests yet"
								body="Pull requests asked of you, the ones you open, and the ones Anton opens or reviews show up here, with Anton's review beside each."
							/>
						</div>
					) : flat.length === 0 ? (
						<div className="p-4">
							<EmptyState icon={GitPullRequest} title={tab === 'done' ? 'Nothing merged or closed' : 'Nothing open here'} body={search || repo || whose !== 'all' ? 'Clear the filters to see the rest.' : undefined} />
						</div>
					) : (
						sections.map(({ section, rows }) => (
							<section key={section} aria-label={SECTIONS[section].label}>
								<div className="flex items-center gap-1.5 px-3.5 pt-3 pb-1 text-micro font-medium text-(--text-3)" title={SECTIONS[section].help || undefined}>
									{SECTIONS[section].label}
									<span className="in-num">{rows.length}</span>
								</div>
								<div className="flex flex-col">
									{rows.map((item, index) => (
										<div key={item.url} className={cn(index > 0 && 'border-t border-(--line)')}>
											<ReviewRow item={item} selected={!view && item.url === selected} onSelect={pick} />
										</div>
									))}
								</div>
							</section>
						))
					)}
				</div>
				{/* Below the list, so the rows stay put when a later check brings it or takes it away. */}
				{reviews.data?.inboxError ? (
					<p className="m-0 shrink-0 border-t border-(--line) px-3.5 py-2 text-small text-(--warn)" title={reviews.data.inboxError}>
						GitHub's search did not answer, so pull requests asked of you may be missing.
					</p>
				) : null}
			</div>
			{view === 'rules' ? (
				<ReviewRulesView onBack={() => setView(null)} />
			) : view === 'insights' ? (
				<ReviewInsightsView onBack={() => setView(null)} />
			) : current ? (
				<ReviewWorkspace key={current.url} item={current} viewer={viewer} onBack={() => setSelected(null)} />
			) : flat.length ? (
				<div className="hidden min-h-0 min-w-0 flex-1 items-center justify-center md:flex">
					<EmptyState icon={GitPullRequest} title="Nothing selected" body="Pick a pull request on the left to read the change, Anton's review and its bugs, and post your own review." />
				</div>
			) : (
				<div className="hidden min-h-0 min-w-0 flex-1 md:block" />
			)}
		</div>
	);
}
