import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { ArrowLeft, ArrowRight, Check, ChevronDown, ChevronLeft, ChevronRight, CircleAlert, CircleCheck, CircleDashed, CircleX, FlaskConical, ListChecks, MessageCircleQuestion, RotateCw, Send, X } from '@/lib/icons';
import { type KeyboardEvent, type ReactNode, useEffect, useId, useMemo, useRef, useState } from 'react';
import { InlineMarkdown, Markdown } from '@/components/content/markdown';
import { Disclosure } from '@/components/kit/disclosure';
import { Btn, EmptyState, Icon, IconBtn } from '@/components/kit/signal';
import { DiffList } from '@/components/workspace/diff-list';
import { Loading } from '@/components/workspace/pr-tab';
import { api } from '@/lib/api';
import type { AskTurn, BriefChapter, BriefView, ClaimVerdict, PullRequestDetail, ReviewBrief } from '@/lib/api/workspace';
import { addToComposer } from '@/lib/composer-inbox';
import { type FileDiff, parsePatch } from '@/lib/diff';
import type { FileDiffContentsLoader } from '@pierre/diffs';
import type { useReviewComments } from '@/lib/review';
import { cn } from '@/lib/utils';
import { useViewed } from '@/lib/viewed';
import { hunkId, splitPatch } from '../../../core/patch-hunks';

type Drafts = ReturnType<typeof useReviewComments>;

const briefKey = (url: string, head: string) => ['review-pull', url, 'brief', head] as const;

const isOpen = (pull: PullRequestDetail) => pull.state === 'open' || pull.state === 'draft';

/**
 * The brief for the pull request's head. While `wanted` (its tab is shown), an open pull request with none for its head
 * gets one written: once per head, so coming back to it costs nothing.
 */
export function useBrief(url: string, pull: PullRequestDetail | undefined, wanted: boolean) {
	const queryClient = useQueryClient();
	const head = pull?.headSha ?? '';
	const view = useQuery({ queryKey: briefKey(url, head), queryFn: () => api.reviewBrief(url, head), enabled: Boolean(pull), staleTime: Infinity });
	const write = useMutation({
		mutationFn: (fresh: boolean) => api.writeReviewBrief(url, fresh),
		onSuccess: (brief) => queryClient.setQueryData<BriefView>(briefKey(url, brief.head), { brief, current: true, available: true }),
	});
	const asked = useRef<string | null>(null);
	const data = view.data;
	const { mutate } = write;
	useEffect(() => {
		if (!wanted || !pull || !data || data.current || !data.available || !isOpen(pull) || asked.current === head) return;
		asked.current = head;
		mutate(false);
	}, [wanted, pull, data, head, mutate]);
	return { view: data, loading: view.isLoading, error: view.error ?? write.error, writing: write.isPending, rewrite: () => write.mutate(true), write: () => write.mutate(false) };
}

export type BriefState = ReturnType<typeof useBrief>;

const CLAIM: Record<ClaimVerdict, { label: string; icon: typeof Check; tone: string }> = {
	done: { label: 'Done', icon: CircleCheck, tone: 'text-(--ok)' },
	partly: { label: 'Partly', icon: CircleAlert, tone: 'text-(--warn)' },
	missing: { label: 'Missing', icon: CircleX, tone: 'text-(--bad)' },
	unclear: { label: "Can't tell", icon: CircleDashed, tone: 'text-(--text-3)' },
};

const RISK = { low: 'text-(--ok)', medium: 'text-(--warn)', high: 'text-(--bad)' } as const;

function Part({ title, icon, children }: { title: string; icon: typeof Check; children: ReactNode }) {
	return (
		<section aria-label={title} className="flex flex-col gap-2">
			<h3 className="m-0 flex items-center gap-1.5 text-small font-medium text-(--text-2)">
				<Icon icon={icon} size={13} className="text-(--text-3)" />
				{title}
			</h3>
			{children}
		</section>
	);
}

const modelName = (model: string) => model.slice(model.lastIndexOf('/') + 1);

function Written({ brief, current, state }: { brief: ReviewBrief; current: boolean; state: BriefState }) {
	return (
		<p className="m-0 flex flex-wrap items-center gap-x-2 gap-y-1 text-micro text-(--text-3)">
			{current ? null : <span className="text-(--warn)">Written for an earlier commit.</span>}
			<span>
				Written for <span className="in-num">{brief.head.slice(0, 7)}</span> by {modelName(brief.model)}
				{brief.cost > 0 ? <span className="in-num"> · ${brief.cost.toFixed(brief.cost < 0.01 ? 3 : 2)}</span> : null}
			</span>
			<Btn size="xs" variant="ghost" icon={RotateCw} disabled={state.writing} onClick={state.rewrite}>
				{state.writing ? 'Writing…' : current ? 'Rewrite' : 'Write for the latest'}
			</Btn>
		</p>
	);
}

/** Holds the brief's tab while it is missing, being written or failed. Null once there is one to show. */
function Waiting({ state, pull, what }: { state: BriefState; pull: PullRequestDetail; what: string }) {
	const { view } = state;
	if (state.writing && !view?.brief) return <Loading>Reading the change to write its {what}. This takes up to a minute.</Loading>;
	if (state.loading || !view) return state.error ? <EmptyState title="Brief unavailable" body={state.error.message} /> : <Loading>Looking for its {what}</Loading>;
	if (view.brief) return null;
	if (state.error) {
		return (
			<EmptyState
				title={`No ${what} yet`}
				body={state.error.message}>
					<Btn size="sm" icon={RotateCw} onClick={state.write}>
						Try again
					</Btn>
			</EmptyState>
		);
	}
	if (!view.available) return <EmptyState title={`No ${what}`} body="Pull request briefs are off: turn them on in Settings › General › Background models." />;
	return (
		<EmptyState
			title={`No ${what} yet`}
			body={isOpen(pull) ? 'Anton writes one when you open the pull request.' : 'Anton writes one for an open pull request on its own; this one is finished.'}
>
			<Btn size="sm" onClick={state.write}>
				Write it
			</Btn>
		</EmptyState>
	);
}

/** What the change does and how far to trust it, before a line of it is read. */
export function Brief({ state, pull, onFile, onWalkthrough }: { state: BriefState; pull: PullRequestDetail; onFile: (path: string) => void; onWalkthrough: () => void }) {
	const waiting = <Waiting state={state} pull={pull} what="brief" />;
	const brief = state.view?.brief;
	if (!brief) return waiting;
	return (
		<div className="flex flex-col gap-5">
			<section aria-label="Summary" className="in-well flex flex-col gap-2 px-3.5 py-3">
				<div className="text-body text-(--text) [&_.sg-markdown]:text-body [&_.sg-markdown]:leading-[20px] [&_.sg-markdown]:text-inherit">
					<Markdown text={brief.summary} />
				</div>
				<p className="m-0 text-small text-(--text-3)">
					<span className={cn('font-medium', RISK[brief.risk])}>{brief.risk[0]!.toUpperCase() + brief.risk.slice(1)} risk.</span> <InlineMarkdown text={brief.riskWhy} />
				</p>
			</section>
			{brief.claims.length ? (
				<Part title="What the description claims" icon={ListChecks}>
					<ul className="m-0 flex list-none flex-col gap-1.5 p-0">
						{brief.claims.map((claim, at) => {
							const mark = CLAIM[claim.verdict];
							return (
								<li key={at} className="flex items-start gap-2 text-small">
									<span className={cn('mt-px inline-flex shrink-0 items-center gap-1 text-micro font-medium', mark.tone)} title={mark.label}>
										<Icon icon={mark.icon} size={13} />
										<span className="w-16">{mark.label}</span>
									</span>
									<span className="min-w-0 flex-1">
										<InlineMarkdown text={claim.claim} className="text-(--text)" />
										{claim.note ? <InlineMarkdown text={claim.note} className="block text-(--text-3)" /> : null}
									</span>
								</li>
							);
						})}
					</ul>
				</Part>
			) : null}
			{brief.untested.length ? (
				<Part title="Changed without a test" icon={FlaskConical}>
					<ul className="m-0 flex list-none flex-col gap-1.5 p-0">
						{brief.untested.map((item, at) => (
							<li key={at} className="flex flex-col text-small">
								<button type="button" onClick={() => onFile(item.path)} className="self-start truncate rounded-mark font-mono text-micro text-(--accent-text) outline-none hover:underline focus-visible:shadow-(--focus)">
									{item.path}
								</button>
								<InlineMarkdown text={item.what} className="text-(--text-2)" />
							</li>
						))}
					</ul>
				</Part>
			) : null}
			{brief.checks.length ? (
				<Part title="Check by hand" icon={Check}>
					<ol className="m-0 flex flex-col gap-1 pl-5 text-small text-(--text-2)">
						{brief.checks.map((check, at) => (
							<li key={at}>
								<InlineMarkdown text={check} />
							</li>
						))}
					</ol>
				</Part>
			) : null}
			<div className="flex flex-wrap items-center gap-3">
				<Btn size="sm" variant="primary" icon={ArrowRight} onClick={onWalkthrough}>
					Read it in {brief.chapters.length} {brief.chapters.length === 1 ? 'chapter' : 'chapters'}
				</Btn>
				<Written brief={brief} current={state.view!.current} state={state} />
			</div>
		</div>
	);
}

/** Each chapter's hunks as a diff of their own: a file's hunks in the order the file has them, the files in the chapter's order. */
export function chapterFiles(chapter: BriefChapter, byId: Map<string, { header: string; hunk: string; index: number }>): FileDiff[] {
	const files = new Map<string, { header: string; hunks: Array<{ index: number; hunk: string }> }>();
	for (const id of chapter.hunks) {
		const found = byId.get(id);
		if (!found) continue;
		const path = id.slice(0, id.lastIndexOf('#'));
		const file = files.get(path) ?? { header: found.header, hunks: [] };
		file.hunks.push({ index: found.index, hunk: found.hunk });
		files.set(path, file);
	}
	const patch = [...files.values()].map((file) => file.header + file.hunks.sort((a, b) => a.index - b.index).map((entry) => entry.hunk).join('')).join('');
	return parsePatch(patch);
}

const typing = (event: KeyboardEvent) => (event.target as HTMLElement).closest('input, textarea, [contenteditable="true"]') !== null;

/** The change in the order the brief chose: one chapter at a time, each marked read as you go (n and p move between them). */
export function Walkthrough({
	url,
	pull,
	state,
	drafts,
	loadDiffFiles,
	onAsk,
}: {
	url: string;
	pull: PullRequestDetail;
	state: BriefState;
	drafts: Drafts | undefined;
	loadDiffFiles: FileDiffContentsLoader;
	onAsk: (quote: string) => void;
}) {
	const diff = useQuery({ queryKey: ['review-pull', url, 'diff'], queryFn: () => api.reviewPullDiff(url), staleTime: 60_000 });
	const read = useViewed(`chapters:${url}`);
	const [at, setAt] = useState(0);
	const [listed, setListed] = useState(false);
	const listId = useId();
	const toggleRef = useRef<HTMLButtonElement>(null);
	const previousRef = useRef<HTMLButtonElement>(null);
	const nextRef = useRef<HTMLButtonElement>(null);
	const brief = state.view?.brief;
	const byId = useMemo(() => {
		const map = new Map<string, { header: string; hunk: string; index: number }>();
		for (const file of splitPatch(diff.data?.patch ?? '')) file.hunks.forEach((hunk, index) => map.set(hunkId(file.path, index), { header: file.header, hunk, index }));
		return map;
	}, [diff.data]);
	const chapters = useMemo(() => (brief ? brief.chapters.map((chapter) => ({ chapter, files: chapterFiles(chapter, byId) })) : []), [brief, byId]);
	if (!brief) return <Waiting state={state} pull={pull} what="walkthrough" />;
	if (diff.isError) return <EmptyState title="Diff unavailable" body={diff.error.message} />;
	if (!diff.data) return <Loading>Reading the diff from GitHub</Loading>;
	const index = Math.min(at, chapters.length - 1);
	const current = chapters[index];
	if (!current) return <EmptyState title="Nothing to walk through" body="The brief found no hunks in this pull request." />;
	const idOf = (n: number) => `${n}:${chapters[n]!.chapter.title}`;
	const contentOf = (n: number) => chapters[n]!.files.map((file) => file.patch).join('');
	// A chevron that reaches an end turns disabled, which would drop its focus to the page: hand focus to the chapter toggle.
	const go = (next: number) => {
		const to = Math.max(0, Math.min(chapters.length - 1, next));
		setAt(to);
		const ending = to === 0 ? previousRef.current : to === chapters.length - 1 ? nextRef.current : null;
		if (ending && ending === document.activeElement) toggleRef.current?.focus();
	};
	const done = chapters.filter((_, n) => read.state(idOf(n), contentOf(n)) === 'viewed').length;
	const quote = `${current.chapter.title}\n\n${contentOf(index)}`.slice(0, 20_000);
	const currentSeen = read.state(idOf(index), contentOf(index)) === 'viewed';
	return (
		<div
			className="flex flex-col gap-4"
			onKeyDown={(event) => {
				if (typing(event) || event.metaKey || event.ctrlKey || event.altKey) return;
				if (event.key === 'n') go(index + 1);
				else if (event.key === 'p') go(index - 1);
				else return;
				event.preventDefault();
			}}
		>
			<nav aria-label="Chapters" className="in-well flex flex-col">
				<div className="flex min-h-9 items-center gap-1 px-1">
					<IconBtn ref={previousRef} icon={ChevronLeft} size="sm" label="Previous chapter" disabled={index === 0} onClick={() => go(index - 1)} />
					<button
						ref={toggleRef}
						type="button"
						aria-expanded={listed}
						aria-controls={listId}
						title={listed ? 'Hide the chapters' : 'Show all chapters'}
						onClick={() => setListed(!listed)}
						className="flex h-7 min-w-0 flex-1 items-center gap-2 rounded-control px-1.5 text-left outline-none hover:bg-(--bg-active) focus-visible:shadow-(--focus)"
					>
						<span className={cn('in-num inline-flex shrink-0 items-center gap-1 text-small', currentSeen ? 'text-(--ok)' : 'text-(--text-3)')}>
							{currentSeen ? <Icon icon={Check} size={12} /> : null}
							{index + 1} of {chapters.length}
						</span>
						<InlineMarkdown text={current.chapter.title} links={false} className="min-w-0 truncate text-body font-medium text-(--text)" />
						<Icon icon={ChevronDown} size={12} className={cn('shrink-0 text-(--text-3) transition-transform duration-(--t-fast)', listed && 'rotate-180')} />
					</button>
					<span className="in-num shrink-0 px-1 text-micro text-(--text-3) max-sm:hidden">
						{done}/{chapters.length} read
					</span>
					<IconBtn ref={nextRef} icon={ChevronRight} size="sm" label="Next chapter" disabled={index === chapters.length - 1} onClick={() => go(index + 1)} />
				</div>
				<Disclosure open={listed} id={listId}>
					<ol className="m-0 flex list-none flex-col gap-0.5 border-t border-(--line) p-1">
						{chapters.map(({ chapter, files }, n) => {
							const seen = read.state(idOf(n), contentOf(n));
							return (
								<li key={n}>
									<button
										type="button"
										aria-current={n === index ? 'step' : undefined}
										onClick={() => {
											go(n);
											setListed(false);
											// The list folds away under the chosen button.
											toggleRef.current?.focus();
										}}
										className={cn(
											'flex w-full items-center gap-2 rounded-control px-2 py-1 text-left text-small outline-none hover:bg-(--bg-active) focus-visible:shadow-(--focus)',
											n === index && 'in-chosen',
										)}
									>
										<span className={cn('in-num w-4 shrink-0 text-micro', seen === 'viewed' ? 'text-(--ok)' : 'text-(--text-4)')}>{seen === 'viewed' ? <Icon icon={Check} size={12} /> : n + 1}</span>
										<InlineMarkdown text={chapter.title} links={false} className={cn('min-w-0 flex-1 truncate', n === index ? 'text-(--text)' : 'text-(--text-2)')} />
										<span className="in-num shrink-0 text-micro text-(--text-4)">
											{files.length} {files.length === 1 ? 'file' : 'files'}
										</span>
									</button>
								</li>
							);
						})}
					</ol>
				</Disclosure>
			</nav>
			{brief.unread || !state.view!.current ? (
				<p className="m-0 -mt-2 flex flex-wrap items-center gap-x-2 text-micro text-(--text-3)">
					{brief.unread ? <span>{brief.unread} hunks were too many to explain and sit in the last chapter.</span> : null}
					{state.view!.current ? null : <span className="text-(--warn)">Written for an earlier commit.</span>}
				</p>
			) : null}
			<section aria-label={`Chapter ${index + 1}: ${current.chapter.title}`} className="flex flex-col gap-2.5">
				<div className="flex flex-wrap items-start gap-2">
					<div className="min-w-0 flex-1">
						{current.chapter.summary ? (
							<p className="m-0 text-small text-(--text-2)">
								<InlineMarkdown text={current.chapter.summary} />
							</p>
						) : null}
					</div>
					<Btn size="sm" variant="ghost" icon={MessageCircleQuestion} onClick={() => onAsk(quote)}>
						Ask about this
					</Btn>
				</div>
				<DiffList key={index} files={current.files} empty="This chapter's hunks are not in the diff any more." loadDiffFiles={loadDiffFiles} review={drafts} />
				<div className="flex flex-wrap items-center gap-2">
					<Btn size="sm" icon={ArrowLeft} disabled={index === 0} onClick={() => go(index - 1)}>
						Previous
					</Btn>
					<Btn
						size="sm"
						variant="primary"
						icon={index === chapters.length - 1 ? Check : ArrowRight}
						onClick={() => {
							read.set(idOf(index), contentOf(index), true);
							go(index + 1);
						}}
					>
						{index === chapters.length - 1 ? 'Mark read' : 'Mark read and next'}
					</Btn>
					<span className="text-micro text-(--text-4) max-sm:hidden">n and p move between chapters; [ and ] between hunks; c comments on a line</span>
				</div>
			</section>
			<Written brief={brief} current={state.view!.current} state={state} />
		</div>
	);
}

const STARTERS = ['What could this break?', 'Where should I start reading?', 'What is not covered by a test?'];

/**
 * Questions about this pull request, answered from its description and diff. On a pull request a task of Anton's works
 * on, a question can go to the task as a request to change it.
 */
export function Ask({
	url,
	sessionId,
	turns,
	onTurns,
	quote,
	onQuote,
}: {
	url: string;
	sessionId: string | null;
	turns: AskTurn[];
	onTurns: (turns: AskTurn[]) => void;
	quote: string | null;
	onQuote: (quote: string | null) => void;
}) {
	const navigate = useNavigate();
	const [question, setQuestion] = useState('');
	const ask = useMutation({
		mutationFn: (text: string) => api.askPullRequest({ url, question: text, quote: quote ?? undefined, history: turns }),
		onSuccess: (answer, text) => {
			onTurns([...turns, { role: 'you', text: quote ? `${text}\n\n(about: ${quote.split('\n')[0]})` : text }, { role: 'anton', text: answer.answer }]);
			setQuestion('');
			onQuote(null);
		},
	});
	const send = (text: string) => text.trim() && !ask.isPending && ask.mutate(text.trim());
	const toTask = (text: string) => {
		addToComposer(sessionId!, { kind: 'text', text: quote ? `${text}\n\nAbout this part of the pull request:\n\n\`\`\`diff\n${quote}\n\`\`\`` : text });
		void navigate({ to: '/agents/$sessionId', params: { sessionId: sessionId! }, search: { app: 'code' } });
	};
	return (
		<div className="flex flex-col gap-3">
			{turns.length ? (
				<ol aria-label="Questions and answers" className="m-0 flex list-none flex-col gap-3 p-0">
					{turns.map((turn, at) => (
						<li key={at} className={cn('text-body', turn.role === 'you' ? 'self-end rounded-card bg-(--bg-hover) px-3 py-2 text-(--text) whitespace-pre-wrap' : 'text-(--text-2)')}>
							{turn.role === 'you' ? turn.text : <Markdown text={turn.text} />}
						</li>
					))}
				</ol>
			) : (
				<div className="flex flex-col gap-2">
					<p className="m-0 text-small text-(--text-3)">Ask about this change. Anton answers from its description and diff, so it can say what the code here does, not how the rest of the repository uses it.</p>
					<div className="flex flex-wrap gap-1.5">
						{STARTERS.map((starter) => (
							<Btn key={starter} size="xs" onClick={() => send(starter)} disabled={ask.isPending}>
								{starter}
							</Btn>
						))}
					</div>
				</div>
			)}
			{ask.isPending ? <Loading>Reading the change</Loading> : null}
			{ask.isError ? <p className="m-0 text-small text-(--bad)">{ask.error.message}</p> : null}
			<form
				className="in-well flex flex-col gap-2 p-2"
				onSubmit={(event) => {
					event.preventDefault();
					send(question);
				}}
			>
				{quote ? (
					<div className="flex items-center gap-2 rounded-control bg-(--bg-hover) px-2 py-1 text-micro text-(--text-2)">
						<span className="min-w-0 flex-1 truncate">About: {quote.split('\n')[0]}</span>
						<IconBtn icon={X} size="xs" label="Leave the quote out" onClick={() => onQuote(null)} />
					</div>
				) : null}
				<textarea
					value={question}
					onChange={(event) => setQuestion(event.target.value)}
					onKeyDown={(event) => {
						if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
							event.preventDefault();
							send(question);
						}
					}}
					rows={2}
					placeholder="Ask about this change"
					aria-label="Ask about this change"
					className="min-h-12 resize-y bg-transparent px-1.5 py-1 text-body text-(--text) outline-none"
				/>
				<div className="flex items-center gap-2">
					{sessionId ? (
						<Btn size="xs" variant="ghost" disabled={!question.trim()} onClick={() => toTask(question.trim())} title="Puts it in the task's message box, as a change to make">
							Ask the task to change it
						</Btn>
					) : null}
					<span className="flex-1" />
					<Btn type="submit" size="sm" variant="primary" icon={Send} disabled={!question.trim() || ask.isPending}>
						Ask
					</Btn>
				</div>
			</form>
		</div>
	);
}
