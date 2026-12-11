import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { ChevronLeft, ChevronRight, CircleX, GitMerge, type IconComponent, ListChecks, MessageCircleQuestion, OctagonAlert } from '@/lib/icons';
import { type KeyboardEvent, memo, useState } from 'react';
import { Heading, TaskLink, Where } from '@/components/home/parts';
import { useDeckSwipe } from '@/components/home/use-deck-swipe';
import { Badge, Btn, Icon, IconBtn } from '@/components/kit/signal';
import { api } from '@/lib/api';
import type { Session } from '@/lib/api/sessions';
import { plainPreview, when } from '@/lib/format';
import { setPendingPrompt } from '@/lib/pending-prompt';
import { PLAN_APPROVED } from '@/lib/plan-approval';
import { threadLine } from '@/lib/spaces';
import { activeAt, planReady } from '@/lib/task-view';
import { cn } from '@/lib/utils';

export type TurnKind = 'question' | 'plan' | 'failed' | 'checks' | 'conflicts' | 'other';

/** What a waiting task wants from you, in the order the task's own page would raise it. */
export function turnOf(session: Session): TurnKind {
	if (session.status === 'error') return 'failed';
	if (planReady(session)) return 'plan';
	if (session.asking) return 'question';
	if (session.pullRequest?.conflicts) return 'conflicts';
	if (session.pullRequest?.checks === 'failed') return 'checks';
	return 'other';
}

const LOOK: Record<TurnKind, { label: string; tone: 'warning' | 'danger' | 'conflict'; icon: IconComponent; open: string }> = {
	question: { label: 'Question', tone: 'warning', icon: MessageCircleQuestion, open: 'Open task' },
	plan: { label: 'Plan to approve', tone: 'warning', icon: ListChecks, open: 'Review plan' },
	failed: { label: 'Failed', tone: 'danger', icon: OctagonAlert, open: 'Open task' },
	checks: { label: 'Checks failed', tone: 'danger', icon: CircleX, open: 'See checks' },
	conflicts: { label: 'Conflicts', tone: 'conflict', icon: GitMerge, open: 'Resolve conflicts' },
	other: { label: 'Needs you', tone: 'warning', icon: MessageCircleQuestion, open: 'Open task' },
};

/** A plan's list items as plain lines; empty when the plan is prose. */
export function planSteps(plan: string): string[] {
	return plan
		.split('\n')
		.map((line) => /^\s{0,3}(?:\d+[.)]|[-*+])\s+(.+)/.exec(line)?.[1])
		.filter((step): step is string => Boolean(step))
		.map(plainPreview)
		.filter(Boolean);
}

const SHOWN_STEPS = 3;
const BTN_LINK = 'sg-btn sg-btn--md';

function Body({ session, kind }: { session: Session; kind: TurnKind }) {
	if (kind === 'question' && session.asking) {
		return <p className="m-0 line-clamp-4 text-body leading-5 text-pretty text-(--text)">“{plainPreview(session.asking)}”</p>;
	}
	if (kind === 'plan' && session.plan) {
		const steps = planSteps(session.plan);
		if (!steps.length) return <p className="m-0 line-clamp-3 text-body leading-5 text-(--text-2)">{plainPreview(session.plan)}</p>;
		return (
			<div className="flex flex-col gap-2">
				<ol className="m-0 flex list-none flex-col gap-1.5 p-0">
					{steps.slice(0, SHOWN_STEPS).map((step, index) => (
						<li key={index} className="flex min-w-0 gap-2.5 text-body leading-5 text-(--text-2)">
							<span aria-hidden className="in-num mt-px flex size-[18px] shrink-0 items-center justify-center rounded-full bg-(--bg-active) text-nano font-semibold text-(--text-2)">
								{index + 1}
							</span>
							<span className="min-w-0 truncate">{step}</span>
						</li>
					))}
				</ol>
				{steps.length > SHOWN_STEPS || session.cut?.includes('plan') ? <span className="text-small text-(--text-3)">The rest of the plan is in the task.</span> : null}
			</div>
		);
	}
	if (kind === 'failed' && session.errorMessage) {
		return <p className="m-0 line-clamp-3 rounded-control bg-(--bad-soft) px-3 py-2 font-mono text-small leading-[18px] break-words whitespace-pre-wrap text-(--text)">{session.errorMessage}</p>;
	}
	if (kind === 'checks') {
		const failing = session.pullRequest?.runs.filter((run) => run.status === 'failed') ?? [];
		return (
			<ul className="m-0 flex list-none flex-col gap-1 p-0">
				{failing.slice(0, SHOWN_STEPS).map((run) => (
					<li key={run.name} className="flex min-w-0 items-center gap-2 text-body text-(--text-2)">
						<Icon icon={CircleX} size={13} className="shrink-0 text-(--bad)" />
						<span className="min-w-0 truncate">{run.name}</span>
					</li>
				))}
				{failing.length > SHOWN_STEPS ? <li className="text-small text-(--text-3)">{failing.length - SHOWN_STEPS} more failed</li> : null}
				{failing.length === 0 ? <li className="text-body text-(--text-2)">A check on the pull request failed.</li> : null}
			</ul>
		);
	}
	return <p className="m-0 line-clamp-3 text-body leading-5 text-(--text-2)">{plainPreview(threadLine(session))}</p>;
}

function Card({ session, front, answering, onAnswer }: { session: Session; front: boolean; answering: boolean; onAnswer: (open: boolean) => void }) {
	const kind = turnOf(session);
	const look = LOOK[kind];
	const navigate = useNavigate();
	const queryClient = useQueryClient();
	const [draft, setDraft] = useState('');
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	/** The task sends what is waiting for it as soon as its conversation loads (`takePendingPrompt` in the thread). */
	const sendAndOpen = (text: string) => {
		setPendingPrompt(session.id, text);
		if (session.spaceId) void navigate({ to: '/projects/$spaceId/threads/$threadId', params: { spaceId: session.spaceId, threadId: session.id } });
		else void navigate({ to: '/agents/$sessionId', params: { sessionId: session.id }, search: { app: 'code' } });
	};
	const approve = async () => {
		setBusy(true);
		setError(null);
		try {
			// As the plan card does: plan mode goes off first, so the approval reaches an agent with its full tools.
			const updated = await api.editSession(session.id, { planMode: false });
			queryClient.setQueryData<Session>(['session', session.id], updated);
			sendAndOpen(PLAN_APPROVED);
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : 'Could not approve the plan.');
			setBusy(false);
		}
	};
	const send = () => {
		if (draft.trim()) sendAndOpen(draft.trim());
	};
	return (
		<article
			data-id={session.id}
			data-front={front ? '' : undefined}
			aria-roledescription="card"
			aria-label={`${look.label}: ${session.title}`}
			aria-hidden={!front || undefined}
			inert={!front}
			className="home-deck-card"
		>
			<div className="flex h-full flex-col gap-3.5 px-4.5 py-4">
				<div className="flex items-center gap-2">
					<Badge tone={look.tone}>
						<Icon icon={look.icon} size={12} />
						{look.label}
					</Badge>
					<span className="flex-1" />
					<span className="in-num text-small text-(--text-3)">{when(activeAt(session))}</span>
				</div>
				<div className="flex min-w-0 flex-col gap-0.5">
					<span className="truncate text-body-lg font-semibold text-(--text)">{session.title}</span>
					<span className="flex min-w-0 items-center gap-1.5 text-small text-(--text-3)">
						<Where session={session} />
					</span>
				</div>
				<Body session={session} kind={kind} />
				{answering ? (
					<form
						className="mt-auto flex flex-col gap-2"
						onSubmit={(event) => {
							event.preventDefault();
							send();
						}}
					>
						<label htmlFor={`answer-${session.id}`} className="sr-only">
							Your answer
						</label>
						<textarea
							id={`answer-${session.id}`}
							autoFocus
							rows={3}
							value={draft}
							onChange={(event) => setDraft(event.target.value)}
							onKeyDown={(event) => {
								if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
									event.preventDefault();
									send();
								}
								if (event.key === 'Escape') {
									event.preventDefault();
									onAnswer(false);
								}
							}}
							placeholder="Type your answer. Anton picks up from here."
							className="sg-field min-h-[72px] resize-none px-3 py-2 text-body leading-5"
						/>
						<div className="flex items-center gap-1.5">
							<Btn type="submit" variant="primary" disabled={!draft.trim()}>
								Send and open
							</Btn>
							<Btn variant="ghost" onClick={() => onAnswer(false)}>
								Cancel
							</Btn>
							<span className="flex-1" />
							<span className="hidden text-micro text-(--text-4) sm:inline">⌘↵ to send</span>
						</div>
					</form>
				) : (
					<div className="mt-auto flex flex-wrap items-center gap-1.5">
						{kind === 'question' ? (
							<Btn variant="primary" onClick={() => onAnswer(true)}>
								Answer
							</Btn>
						) : null}
						{kind === 'plan' ? (
							<Btn variant="primary" disabled={busy} onClick={() => void approve()}>
								{busy ? 'Approving…' : 'Approve and build'}
							</Btn>
						) : null}
						<TaskLink session={session} className={cn(BTN_LINK, kind === 'question' || kind === 'plan' ? 'sg-btn--secondary' : 'sg-btn--primary')}>
							{look.open}
						</TaskLink>
						{error ? <span className="min-w-0 text-small text-(--bad)">{error}</span> : null}
					</div>
				)}
			</div>
		</article>
	);
}

export const YourTurnDeck = memo(function YourTurnDeck({ sessions }: { sessions: Session[] }) {
	const [frontId, setFrontId] = useState<string | null>(null);
	const [answering, setAnswering] = useState<string | null>(null);
	const [announced, setAnnounced] = useState('');
	const count = sessions.length;
	const index = Math.max(0, sessions.findIndex((session) => session.id === frontId));
	const front = sessions[index];

	const { deck, turn, settleForFocus, ...pointerHandlers } = useDeckSwipe(sessions.map((session) => session.id), index, (at) => {
		const session = sessions[at];
		// Keep focus in the carousel when the card holding it goes inert.
		const active = document.activeElement;
		if (deck.current && active !== deck.current && deck.current.contains(active)) deck.current.focus({ preventScroll: true });
		setAnswering(null);
		setFrontId(session.id);
		setAnnounced(`${LOOK[turnOf(session)].label}: ${session.title}. ${at + 1} of ${count}.`);
	}, answering !== front?.id);

	const onKeyDown = (event: KeyboardEvent) => {
		if (event.key === 'Tab' && !event.defaultPrevented) settleForFocus();
		const target = event.target as HTMLElement;
		if (count < 2 || target.closest('textarea, input, [contenteditable]')) return;
		if (event.key === 'ArrowRight' || event.key === 'j') {
			event.preventDefault();
			turn(-1, false);
		}
		if (event.key === 'ArrowLeft' || event.key === 'k') {
			event.preventDefault();
			turn(1, false);
		}
	};

	if (!front) return null;
	return (
		<section aria-label="Your turn">
			<Heading title="Your turn" aside={<span className="in-num text-small text-(--text-3)">{count} waiting on you</span>}>
				{count > 1 ? (
					<>
						{count <= 8 ? (
							<span aria-hidden className="mr-1 flex items-center gap-1">
								{sessions.map((session, at) => (
									<span key={session.id} className={cn('h-1.5 rounded-full', at === index ? 'w-4 bg-(--text-2)' : 'w-1.5 bg-(--bg-active)')} />
								))}
							</span>
						) : (
							<span className="in-num mr-1 text-small text-(--text-3)">
								{index + 1} of {count}
							</span>
						)}
						<IconBtn icon={ChevronLeft} size="sm" label="Previous card" onClick={(event) => turn(1, event.detail > 0)} />
						<IconBtn icon={ChevronRight} size="sm" label="Next card" onClick={(event) => turn(-1, event.detail > 0)} />
					</>
				) : null}
			</Heading>
			<div
				ref={deck}
				tabIndex={0}
				role="region"
				aria-roledescription="carousel"
				aria-label="Tasks waiting on you"
				aria-keyshortcuts={count > 1 ? 'ArrowLeft ArrowRight' : undefined}
				onFocus={(event) => {
					const { target, currentTarget, relatedTarget } = event;
					if (target === currentTarget && !currentTarget.contains(relatedTarget) && currentTarget.matches(':focus-visible')) settleForFocus();
				}}
				onKeyDown={onKeyDown}
				{...pointerHandlers}
				data-draggable={count > 1 && answering !== front.id ? '' : undefined}
				className="home-deck"
				style={{ paddingBottom: Math.min(2, count - 1) * 10 }}
			>
				{count > 1 ? <div aria-hidden className="home-deck-layer" /> : null}
				{count > 2 ? <div aria-hidden className="home-deck-layer" /> : null}
				{sessions.map((session) => (
					<Card
						key={session.id}
						session={session}
						front={session === front}
						answering={answering === session.id}
						onAnswer={(open) => {
							setAnswering(open ? session.id : null);
							if (!open) deck.current?.focus({ preventScroll: true });
						}}
					/>
				))}
			</div>
			<div aria-live="polite" className="sr-only">
				{announced}
			</div>
		</section>
	);
});
