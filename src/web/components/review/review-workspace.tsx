import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { ChevronLeft, ChevronRight, Github, MessageSquare, RotateCw, Scale, ShieldCheck, Wrench, X } from '@/lib/icons';
import { type ReactNode, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Markdown } from '@/components/content/markdown';
import { Count, Segmented, SegmentedItem } from '@/components/kit/instrument';
import { Btn, EmptyState, Icon, IconBtn, Spinner } from '@/components/kit/signal';
import { ResizeHandle, useStoredState } from '@/components/kit/split-pane';
import { BugsList, fixesMessage, isFlag, SEVERITY, SeverityBars, useFindings } from '@/components/workspace/bugs';
import { DiffList } from '@/components/workspace/diff-list';
import { Ask, Brief, useBrief, Walkthrough } from '@/components/review/review-brief';
import { MergeBox } from '@/components/workspace/pr-merge';
import { BranchChip, Checks, Commits, Discussion, Loading, StatePill, threadsOf } from '@/components/workspace/pr-tab';
import { api } from '@/lib/api';
import type { Finding, Severity } from '@/lib/api/findings';
import type { AskTurn, PullRequestDetail, ReviewItem, ReviewVerdict } from '@/lib/api/workspace';
import { addToComposer } from '@/lib/composer-inbox';
import { parsePatch } from '@/lib/diff';
import { age } from '@/lib/format';
import { createDiffFilesLoader } from '@/lib/pierre-diffs';
import { type ReviewComment, useReviewComments } from '@/lib/review';
import { cn } from '@/lib/utils';
import { useViewed } from '@/lib/viewed';
import { focusChange, useFocusedChange } from '@/lib/workspace';

type Drafts = ReturnType<typeof useReviewComments>;

type Section = 'brief' | 'walkthrough' | 'changes' | 'ask' | 'description' | 'discussion' | 'commits' | 'checks';

const SEVERITIES: Severity[] = ['critical', 'high', 'medium', 'low'];

const pullKey = (url: string) => ['review-pull', url] as const;

/** Its findings, those found before it opened included: they belong to the pull request the task works on. */
const ofPull = (findings: Finding[], url: string) => findings.filter((finding) => finding.prUrl === url || finding.prUrl === null);

const isOpen = (pull: PullRequestDetail | undefined) => pull?.state === 'open' || pull?.state === 'draft';

/** Wide enough for the review beside the change: Tailwind's `xl`. Narrower, it sits under the title, before the change. */
const WIDE = '(min-width: 1280px)';
const wideMedia = () => (typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia(WIDE) : null);
function subscribeWide(change: () => void) {
	const media = wideMedia();
	media?.addEventListener('change', change);
	return () => media?.removeEventListener('change', change);
}

const getWideSnapshot = () => wideMedia()?.matches ?? true;

function useWide(): boolean {
	return useSyncExternalStore(subscribeWide, getWideSnapshot);
}

/** The reader's column at its widest, its padding included. */
const READER = 960;
const RAIL_MIN = 320;
/** The least it starts at, so a tight row keeps the width it had before it could be dragged. */
const RAIL_START = 360;
const RAIL_MAX = 760;
/** Room the reader keeps however wide the rail is dragged. */
const READER_MIN = 560;

/**
 * The rail's width: what was dragged to, else the room the reader leaves, within its bounds. The bounds give way to the
 * reader on a row too narrow for both.
 */
export function railWidth(row: number, chosen: number | null): { width: number; max: number } {
	const max = Math.max(RAIL_MIN, Math.min(RAIL_MAX, row - READER_MIN));
	const wanted = chosen !== null && Number.isFinite(chosen) ? chosen : Math.max(RAIL_START, row - READER);
	return { width: Math.round(Math.min(max, Math.max(RAIL_MIN, wanted))), max };
}

function useRowWidth() {
	const row = useRef<HTMLDivElement>(null);
	const [width, setWidth] = useState(0);
	useLayoutEffect(() => {
		const element = row.current;
		if (!element || typeof ResizeObserver !== 'function') return;
		const measure = () => setWidth(Math.round(element.getBoundingClientRect().width));
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(element);
		return () => observer.disconnect();
	}, []);
	return [row, width] as const;
}

/** One pull request, read as a review: the change on the left, Anton's review, the bugs and your own verdict beside it. */
export function ReviewWorkspace({ item, viewer, onBack }: { item: ReviewItem; viewer: string | null; onBack: () => void }) {
	const [section, setSection] = useState<Section>('brief');
	const [turns, setTurns] = useState<AskTurn[]>([]);
	const [quote, setQuote] = useState<string | null>(null);
	// One set of drafts for the diff that takes them and the review that sends them.
	const drafts = useReviewComments(`pr:${item.url}`);
	const detail = useQuery({ queryKey: pullKey(item.url), queryFn: () => api.reviewPull(item.url), staleTime: 30_000 });
	const pull = detail.data;
	const brief = useBrief(item.url, pull, section === 'brief' || section === 'walkthrough');
	const loadDiffFiles = useDiffFiles(item.url);
	const wide = useWide();
	const [row, rowWidth] = useRowWidth();
	const [chosen, setChosen] = useStoredState<number | null>('anton.review.rail-width', null);
	const railSize = railWidth(rowWidth || 1440, chosen);
	const showLine = (path: string, line?: number | null, side?: 'old' | 'new' | null, thread?: string) => {
		setSection('changes');
		focusChange(item.url, path, line ?? undefined, side ?? 'new', thread);
	};
	const rail = (narrow: boolean) => (
		<>
			<AntonReview item={item} pull={pull} onJump={(finding) => finding.path && showLine(finding.path, finding.line)} />
			{pull && item.sessionId && !item.reviewing && isOpen(pull) ? (
				<RailCard title="Merge">
					<MergeBox sessionId={item.sessionId} pull={pull} ownWork compact />
				</RailCard>
			) : null}
			{pull && isOpen(pull) ? <YourReview url={item.url} pull={pull} viewer={viewer} drafts={drafts} folded={narrow} /> : null}
		</>
	);
	return (
		<div className="flex min-h-0 min-w-0 flex-1 flex-col">
			<header className="flex h-11 shrink-0 items-center gap-2 border-b border-(--line) pr-3 pl-2 md:pl-4">
				<IconBtn icon={ChevronLeft} size="sm" label="Back to the list" className="md:hidden" onClick={onBack} />
				<nav aria-label="The pull request picked" className="flex min-w-0 items-center gap-1.5 text-body text-(--text-3)">
					<span className="truncate">{item.repo}</span>
					{item.number ? (
						<>
							<Icon icon={ChevronRight} size={12} className="shrink-0 text-(--text-4)" />
							<span className="in-num shrink-0 font-medium text-(--text)">#{item.number}</span>
						</>
					) : null}
				</nav>
				<span className="min-w-2 flex-1" />
				{item.sessionId ? (
					<Link to="/agents/$sessionId" params={{ sessionId: item.sessionId }} search={{ app: 'code' }} className="sg-btn sg-btn--ghost sg-btn--sm shrink-0">
						<Icon icon={MessageSquare} size={13} />
						<span className="max-sm:hidden">Open task</span>
					</Link>
				) : null}
				<a href={item.url} target="_blank" rel="noreferrer" className="sg-btn sg-btn--ghost sg-btn--sm shrink-0">
					<Icon icon={Github} size={13} />
					<span className="max-sm:hidden">GitHub</span>
				</a>
			</header>
			<div ref={row} className="flex min-h-0 flex-1">
				<main className="min-h-0 min-w-0 flex-1 overflow-y-auto">
					<div className="flex w-full max-w-[960px] flex-col gap-4 px-5 py-6 md:px-8">
						<Reader item={item} pull={pull} error={detail.error} section={section} onSection={setSection} onJump={showLine} drafts={drafts} chapters={brief.view?.brief?.chapters.length} rail={wide ? null : <div className="in-card divide-y divide-(--line)">{rail(true)}</div>}>
							{pull ? (
								<>
									{section === 'brief' ? <Brief state={brief} pull={pull} onFile={(path) => showLine(path)} onWalkthrough={() => setSection('walkthrough')} /> : null}
									{section === 'walkthrough' ? (
										<Walkthrough
											url={item.url}
											pull={pull}
											state={brief}
											drafts={isOpen(pull) ? drafts : undefined}
											loadDiffFiles={loadDiffFiles}
											onAsk={(text) => {
												setQuote(text);
												setSection('ask');
											}}
										/>
									) : null}
									{section === 'changes' ? <Changes url={item.url} pull={pull} drafts={drafts} loadDiffFiles={loadDiffFiles} /> : null}
									{section === 'ask' ? <Ask url={item.url} sessionId={item.sessionId && !item.reviewing ? item.sessionId : null} turns={turns} onTurns={setTurns} quote={quote} onQuote={setQuote} /> : null}
								</>
							) : null}
						</Reader>
					</div>
				</main>
				{wide ? (
					<>
						<ResizeHandle
							label="Resize the review"
							width={railSize.width}
							min={RAIL_MIN}
							max={railSize.max}
							initial={railSize.width}
							grows="left"
							onResize={setChosen}
							onReset={() => setChosen(null)}
							className="z-[2] -mx-[5px]"
						/>
						<aside aria-label="Review" className="flex shrink-0 flex-col divide-y divide-(--line) overflow-y-auto bg-(--bg-panel)" style={{ width: railSize.width }}>
							{rail(false)}
						</aside>
					</>
				) : null}
			</div>
		</div>
	);
}

function RailCard({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
	return (
		<section aria-label={title} className="flex flex-col gap-2.5 px-4 py-3.5">
			<div className="flex min-h-5 items-center gap-2">
				<h3 className="m-0 text-small font-medium text-(--text-2)">{title}</h3>
				<span className="flex-1" />
				{aside}
			</div>
			{children}
		</section>
	);
}

function Reader({
	item,
	pull,
	error,
	section,
	onSection,
	onJump,
	drafts,
	chapters,
	rail,
	children,
}: {
	item: ReviewItem;
	pull: PullRequestDetail | undefined;
	error: Error | null;
	section: Section;
	onSection: (section: Section) => void;
	onJump: (path: string, line?: number | null, side?: 'old' | 'new' | null, thread?: string) => void;
	drafts: Drafts;
	chapters?: number;
	/** The review, where it cannot sit beside the change: between the title and the tabs. */
	rail?: ReactNode;
	/** The sections the workspace draws itself (brief, walkthrough, changes, ask). */
	children?: ReactNode;
}) {
	const title = <h2 className="m-0 text-h2 leading-[26px] font-semibold tracking-[-0.015em] text-pretty text-(--text)">{pull?.title ?? item.title}</h2>;
	if (error) {
		return (
			<>
				{title}
				<EmptyState title="Pull request unavailable" body={error.message} />
			</>
		);
	}
	if (!pull) {
		return (
			<>
				{title}
				<Loading>Reading #{item.number} from GitHub</Loading>
			</>
		);
	}
	const sections: Array<{ id: Section; label: string; count?: number }> = [
		{ id: 'brief', label: 'Brief' },
		{ id: 'walkthrough', label: 'Walkthrough', count: chapters },
		{ id: 'changes', label: 'Changes', count: pull.changedFiles },
		{ id: 'ask', label: 'Ask' },
		{ id: 'description', label: 'Description' },
		{ id: 'discussion', label: 'Discussion', count: pull.discussion.length },
		{ id: 'commits', label: 'Commits', count: pull.commits.length },
		{ id: 'checks', label: 'Checks', count: pull.checks.length },
	];
	return (
		<>
			<div className="flex flex-col gap-2">
				{title}
				<div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-small text-(--text-3)">
					<StatePill state={pull.state} size="sm" />
					<span className="text-(--text-2)">{pull.author}</span>
					<span className="flex min-w-0 items-center gap-1">
						<BranchChip name={pull.baseBranch} />
						<span aria-label="from">←</span>
						<BranchChip name={pull.headBranch} />
					</span>
					<span>opened {age(pull.createdAt)} ago</span>
					<span className="in-num whitespace-nowrap">
						{pull.changedFiles} {pull.changedFiles === 1 ? 'file' : 'files'} <span className="text-(--ok)">+{pull.additions}</span> <span className="text-(--bad)">−{pull.deletions}</span>
					</span>
				</div>
			</div>
			{rail}
			<Segmented label="Pull request" className="max-w-full shrink-0 self-start overflow-x-auto">
				{sections.map((entry) => (
					<SegmentedItem key={entry.id} size="sm" className="shrink-0" on={section === entry.id} onClick={() => onSection(entry.id)}>
						{entry.label}
						{entry.count !== undefined ? <Count className="h-4 min-w-4 px-1">{entry.count}</Count> : null}
					</SegmentedItem>
				))}
			</Segmented>
			{children}
			{section === 'description' ? (
				pull.body ? (
					<div className="in-well px-3.5 py-3 text-body text-(--text-2) [&_.sg-markdown]:text-body [&_.sg-markdown]:leading-[20px] [&_.sg-markdown]:text-inherit">
						<Markdown text={pull.body} />
					</div>
				) : (
					<EmptyState title="No description" body="The pull request was opened without one." />
				)
			) : null}
			{section === 'discussion' ? <Discussion pull={pull} onJump={(entry) => entry.path && onJump(entry.path, entry.line, entry.side, entry.id)} /> : null}
			{section === 'commits' ? <Commits pull={pull} /> : null}
			{section === 'checks' ? <Checks pull={pull} /> : null}
		</>
	);
}

function useDiffFiles(url: string) {
	const queryClient = useQueryClient();
	return useMemo(
		() =>
			createDiffFilesLoader(({ path, prevPath }) => api.reviewPullDiffFiles(url, path, prevPath), {
				onStale: () => void queryClient.invalidateQueries({ queryKey: [...pullKey(url), 'diff'] }),
			}),
		[queryClient, url],
	);
}

/** The diff from GitHub, with your draft line comments on it while the pull request is open, and a Viewed mark on each file. */
function Changes({ url, pull, drafts, loadDiffFiles }: { url: string; pull: PullRequestDetail; drafts: Drafts; loadDiffFiles: ReturnType<typeof useDiffFiles> }) {
	const diff = useQuery({ queryKey: [...pullKey(url), 'diff'], queryFn: () => api.reviewPullDiff(url), staleTime: 60_000 });
	const files = useMemo(() => (diff.data ? parsePatch(diff.data.patch) : []), [diff.data]);
	const viewed = useViewed(`files:${url}`);
	const focused = useFocusedChange(url);
	if (diff.isError) return <EmptyState title="Diff unavailable" body={diff.error.message} />;
	if (!diff.data) return <Loading>Reading the diff from GitHub</Loading>;
	return (
		<DiffList
			files={files}
			empty="This pull request changes no files."
			loadDiffFiles={loadDiffFiles}
			foreign={threadsOf(pull)}
			selected={focused}
			review={isOpen(pull) ? drafts : undefined}
			viewed={viewed}
			fold
		/>
	);
}

const STATE_TEXT = {
	none: 'Anton has not reviewed this pull request.',
	running: 'Anton is reviewing it now.',
	reviewed: 'Anton reviewed the latest commit.',
	outdated: 'New commits since Anton last reviewed it.',
} as const;

/** What Anton made of the pull request: whether it read the latest commit, what it found, and what is left to settle. */
function AntonReview({ item, pull, onJump }: { item: ReviewItem; pull: PullRequestDetail | undefined; onJump: (finding: Finding) => void }) {
	const queryClient = useQueryClient();
	const navigate = useNavigate();
	const refresh = () => void queryClient.invalidateQueries({ queryKey: ['reviews'] });
	const markRunning = async () => {
		await queryClient.cancelQueries({ queryKey: ['reviews'] });
		const prev = queryClient.getQueryData<{ reviews: ReviewItem[] }>(['reviews']);
		if (prev?.reviews) {
			queryClient.setQueryData<{ reviews: ReviewItem[] }>(['reviews'], {
				...prev,
				reviews: prev.reviews.map((entry) => (entry.url === item.url ? { ...entry, review: { ...entry.review, state: 'running' } } : entry)),
			});
		}
		return prev;
	};
	const start = useMutation({
		mutationFn: () => api.reviewAnyPullRequest(item.url),
		onMutate: markRunning,
		onError: (_, __, prev) => {
			if (prev !== undefined) queryClient.setQueryData(['reviews'], prev);
		},
		onSuccess: refresh,
	});
	const again = useMutation({
		mutationFn: () => api.reviewPullRequest(item.sessionId!),
		onMutate: markRunning,
		onError: (_, __, prev) => {
			if (prev !== undefined) queryClient.setQueryData(['reviews'], prev);
		},
		onSuccess: refresh,
	});
	const state = item.review.state;
	const finished = pull?.state === 'merged' || pull?.state === 'closed';
	const head = item.review.head ? item.review.head.slice(0, 7) : null;
	const busy = state === 'running' || start.isPending || again.isPending;
	const action = item.sessionId ? (
		<Btn size="sm" icon={RotateCw} disabled={busy || finished} onClick={() => again.mutate()}>
			{again.isPending ? 'Starting…' : 'Re-review'}
		</Btn>
	) : (
		<Btn size="sm" variant="primary" icon={ShieldCheck} disabled={busy || finished || !pull} onClick={() => start.mutate()}>
			{start.isPending ? 'Starting…' : 'Review with Anton'}
		</Btn>
	);
	const error = start.error ?? again.error;
	return (
		<>
			<RailCard title="Anton's review" aside={action}>
				<p className="m-0 flex items-center gap-2 text-small text-(--text-2)">
					{state === 'running' ? <Spinner size={12} /> : null}
					<span>
						{STATE_TEXT[state]}
						{head && state !== 'none' ? <span className="in-num text-(--text-4)"> Last read {head}.</span> : null}
					</span>
				</p>
				{item.sessionId ? null : (
					<p className="m-0 text-micro text-(--text-3)">A review runs in a task of its own, with the pull request checked out read-only, and posts its findings on GitHub.</p>
				)}
				{start.isSuccess && !item.sessionId ? <p className="m-0 text-micro text-(--text-3)">Started. It shows here as Anton reads it.</p> : null}
				{item.review.verdict && !finished && state !== 'running' ? <ShadowVerdict verdict={item.review.verdict} head={pull?.headSha ?? null} /> : null}
				{error ? <p className="m-0 text-small text-(--bad)">{error.message}</p> : null}
			</RailCard>
			{item.sessionId ? <Bugs sessionId={item.sessionId} item={item} pull={pull} onJump={onJump} onFix={(text) => {
				addToComposer(item.sessionId!, { kind: 'text', text });
				void navigate({ to: '/agents/$sessionId', params: { sessionId: item.sessionId! }, search: { app: 'code' } });
			}} /> : null}
		</>
	);
}

/** Shadow approval: what Anton would do with the pull request after its last review. It only records; it never approves. */
function ShadowVerdict({ verdict, head }: { verdict: NonNullable<ReviewItem['review']['verdict']>; head: string | null }) {
	const stale = Boolean(head && verdict.head && head !== verdict.head);
	return (
		<p className="m-0 flex items-start gap-2 text-small" title="Shadow approval: Anton notes whether it would approve after each review, and never approves or merges. Review rules turn it off.">
			<Icon icon={verdict.approve ? ShieldCheck : Scale} size={13} className={cn('mt-0.5 shrink-0', verdict.approve ? 'text-(--ok)' : 'text-(--text-3)')} />
			<span className="text-(--text-2)">
				{verdict.approve ? 'Anton would approve this.' : `Anton would not approve yet: ${verdict.reasons.join(', ')}.`}
				{stale ? <span className="text-(--text-4)"> That was before the latest commits.</span> : null}
				<span className="text-(--text-4)"> It never approves on its own.</span>
			</span>
		</p>
	);
}

function Bugs({ sessionId, item, pull, onJump, onFix }: { sessionId: string; item: ReviewItem; pull: PullRequestDetail | undefined; onJump: (finding: Finding) => void; onFix: (text: string) => void }) {
	const found = useFindings(sessionId);
	const bugs = ofPull(found.data?.findings ?? [], item.url);
	// Flags are for you to weigh: Fix all and the counts are about the bugs.
	const left = bugs.filter((finding) => finding.status === 'open' && !isFlag(finding));
	const ownWork = !item.reviewing;
	const canFix = ownWork && isOpen(pull);
	if (!found.data) return null;
	if (bugs.length === 0) return null;
	const counts = SEVERITIES.map((severity) => ({ severity, count: left.filter((finding) => finding.severity === severity).length })).filter((entry) => entry.count);
	return (
		<RailCard
			title="Bugs"
			aside={
				canFix && left.length ? (
					<Btn size="xs" variant="ghost" icon={Wrench} onClick={() => onFix(fixesMessage(left))}>
						Fix {left.length === 1 ? 'it' : `all ${left.length}`} in the task
					</Btn>
				) : null
			}
		>
			{counts.length ? (
				<p className="m-0 flex flex-wrap items-center gap-x-3 gap-y-1 text-small text-(--text-2)">
					{counts.map(({ severity, count }) => (
						<span key={severity} className="inline-flex items-center gap-1.5">
							<SeverityBars severity={severity} decorative />
							<span className="in-num">{count}</span> {SEVERITY[severity].label.toLowerCase()}
						</span>
					))}
				</p>
			) : null}
			<BugsList sessionId={sessionId} findings={bugs} canFix={canFix} canPost={isOpen(pull)} onJump={onJump} />
		</RailCard>
	);
}

const VERDICTS: Array<{ id: ReviewVerdict; label: string }> = [
	{ id: 'comment', label: 'Comment' },
	{ id: 'approve', label: 'Approve' },
	{ id: 'request-changes', label: 'Request changes' },
];

/** A draft comment as GitHub takes it: a range ends on its last line. */
export function lineCommentOf(comment: ReviewComment) {
	const ranged = comment.endLine !== undefined && comment.endLine !== comment.line;
	return { path: comment.path, side: comment.side, line: ranged ? comment.endLine! : comment.line, ...(ranged ? { startLine: comment.line } : {}), body: comment.text.trim() };
}

/** Your own review, posted on GitHub as your account: a summary, the line comments drafted on the diff, and a verdict. */
function YourReview({ url, pull, viewer, drafts, folded = false }: { url: string; pull: PullRequestDetail; viewer: string | null; drafts: Drafts; folded?: boolean }) {
	const queryClient = useQueryClient();
	const [writing, setWriting] = useState(false);
	const [body, setBody] = useState('');
	const own = viewer !== null && viewer.toLowerCase() === pull.author.toLowerCase();
	const [verdict, setVerdict] = useState<ReviewVerdict>('comment');
	const submit = useMutation({
		mutationFn: () => api.submitReview({ url, verdict, body, sha: pull.headSha, comments: drafts.comments.map(lineCommentOf) }),
		onSuccess: (fresh) => {
			drafts.clear();
			setBody('');
			setVerdict('comment');
			queryClient.setQueryData(pullKey(url), fresh);
			void queryClient.invalidateQueries({ queryKey: ['reviews'] });
		},
	});
	const empty = verdict !== 'approve' && !body.trim() && drafts.comments.length === 0;
	if (folded && !writing && drafts.comments.length === 0 && !submit.isSuccess) {
		return (
			<RailCard
				title="Your review"
				aside={
					<Btn size="sm" onClick={() => setWriting(true)}>
						Write a review
					</Btn>
				}
			>
				<p className="m-0 text-micro text-(--text-3)">Comment, approve or request changes on GitHub. Line comments you add on the diff gather here.</p>
			</RailCard>
		);
	}
	return (
		<RailCard title="Your review" aside={drafts.comments.length ? <span className="in-num text-micro text-(--text-3)">{drafts.comments.length} line {drafts.comments.length === 1 ? 'comment' : 'comments'}</span> : null}>
			<form
				className="flex flex-col gap-2.5"
				onSubmit={(event) => {
					event.preventDefault();
					if (!empty) submit.mutate();
				}}
			>
				<textarea
					value={body}
					onChange={(event) => {
						setBody(event.target.value);
						submit.reset();
					}}
					rows={3}
					placeholder="Summary for the author"
					aria-label="Review summary"
					className="sg-field min-h-16 resize-y px-2.5 py-2 text-body"
				/>
				{drafts.comments.length ? (
					<ul aria-label="Line comments" className="m-0 flex list-none flex-col gap-1 p-0">
						{drafts.comments.map((comment, at) => (
							<li key={at} className="flex items-start gap-2 rounded-control bg-(--bg-hover) px-2 py-1.5 text-small">
								<span className="min-w-0 flex-1">
									<span className="block truncate text-micro text-(--text-3)">
										{comment.path}:{comment.line}
										{comment.endLine && comment.endLine !== comment.line ? `–${comment.endLine}` : ''}
									</span>
									<span className="line-clamp-2 text-(--text-2)">{comment.text}</span>
								</span>
								<IconBtn icon={X} size="xs" label="Delete comment" onClick={() => drafts.remove(comment)} />
							</li>
						))}
					</ul>
				) : (
					<p className="m-0 text-micro text-(--text-3)">Add line comments on the diff: click a line number, or press c on a focused line.</p>
				)}
				<Segmented label="Verdict" role="radiogroup" className="self-start">
					{VERDICTS.map((option) => {
						const refused = own && option.id !== 'comment';
						return (
							<SegmentedItem key={option.id} role="radio" size="sm" on={verdict === option.id} onClick={() => !refused && setVerdict(option.id)} className={cn(refused && 'opacity-50')}>
								<span title={refused ? 'GitHub does not let you approve or block your own pull request' : undefined}>{option.label}</span>
							</SegmentedItem>
						);
					})}
				</Segmented>
				<div className="flex items-center gap-2">
					<Btn type="submit" size="sm" variant={verdict === 'request-changes' ? 'danger' : 'primary'} disabled={empty || submit.isPending}>
						{submit.isPending ? 'Posting…' : verdict === 'approve' ? 'Approve on GitHub' : verdict === 'request-changes' ? 'Request changes' : 'Post review'}
					</Btn>
					{submit.isSuccess ? <span className="text-small text-(--ok)">Posted</span> : null}
				</div>
				{submit.isError ? <p className="m-0 text-small text-(--bad)">{submit.error.message}</p> : null}
			</form>
		</RailCard>
	);
}
