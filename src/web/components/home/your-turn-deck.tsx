import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { ChevronLeft, ChevronRight, CircleX, GitMerge, type IconComponent, ListChecks, MessageCircleQuestion, OctagonAlert } from '@/lib/icons';
import { type KeyboardEvent, memo, type PointerEvent, useLayoutEffect, useRef, useState } from 'react';
import { Heading, TaskLink, Where } from '@/components/home/parts';
import { Badge, Btn, Icon, IconBtn } from '@/components/kit/signal';
import { api } from '@/lib/api';
import type { Session } from '@/lib/api/sessions';
import { plainPreview, when } from '@/lib/format';
import { setPendingPrompt } from '@/lib/pending-prompt';
import { PLAN_APPROVED } from '../../../core/plan-approval';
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
/** Cards past the third sit hidden at the back of the stack. */
const DEPTH = 3;
const SETTLE_MS = 420;
const SWIPE_PX = 90;
const BTN_LINK = 'sg-btn sg-btn--md';

function Body({ session, kind }: { session: Session; kind: TurnKind }) {
	if (kind === 'question' && session.asking) {
		return <p className="m-0 line-clamp-4 text-h3 leading-6 text-pretty text-(--text)">“{plainPreview(session.asking)}”</p>;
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

function Card({ session, pos, sinking, lifting, front, answering, onAnswer }: { session: Session; pos: number; sinking: boolean; lifting: boolean; front: boolean; answering: boolean; onAnswer: (open: boolean) => void }) {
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
			data-pos={Math.min(pos, DEPTH)}
			aria-roledescription="card"
			aria-label={`${look.label}: ${session.title}`}
			aria-hidden={!front || undefined}
			inert={!front}
			className={cn('home-deck-card flex flex-col gap-3.5 px-4.5 py-4', sinking && 'is-sinking', lifting && 'is-lifting')}
		>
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
		</article>
	);
}

/**
 * What waits on you, as a stack of cards. Next lets the front card sink into the stack and fade while the one behind
 * steps forward; it then re-forms at the back. Previous lands the back card on top. Nothing travels sideways.
 */
export const YourTurnDeck = memo(function YourTurnDeck({ sessions }: { sessions: Session[] }) {
	const [frontId, setFrontId] = useState<string | null>(null);
	const [sinking, setSinking] = useState<string | null>(null);
	const [lifting, setLifting] = useState<string | null>(null);
	const [answering, setAnswering] = useState<string | null>(null);
	const [announced, setAnnounced] = useState('');
	const deck = useRef<HTMLDivElement>(null);
	const settling = useRef(false);
	const drag = useRef<{ pointerId: number; x: number; at: number; dx: number; el: HTMLElement } | null>(null);
	const count = sessions.length;
	const start = Math.max(0, sessions.findIndex((session) => session.id === frontId));
	const order = [...sessions.slice(start), ...sessions.slice(0, start)];
	const front = order[0];

	// The lifting card is drawn once above the stack with no transition, then let go so it settles into place.
	useLayoutEffect(() => {
		if (!lifting) return;
		[...(deck.current?.children ?? [])].find((card) => card instanceof HTMLElement && card.dataset.id === lifting)?.getBoundingClientRect();
		const frame = requestAnimationFrame(() => setLifting(null));
		return () => cancelAnimationFrame(frame);
	}, [lifting]);

	const settle = (then: () => void) => {
		settling.current = true;
		window.setTimeout(() => {
			settling.current = false;
			then();
		}, SETTLE_MS);
	};
	// The card focus was on goes inert as it turns away, which would drop focus to the page; the deck holds it instead.
	const holdFocus = () => {
		const active = document.activeElement;
		if (deck.current && active !== deck.current && deck.current.contains(active)) deck.current.focus({ preventScroll: true });
	};
	const announce = (session: Session) => setAnnounced(`${LOOK[turnOf(session)].label}: ${session.title}. ${sessions.indexOf(session) + 1} of ${count}.`);
	const next = () => {
		if (count < 2 || settling.current) return;
		holdFocus();
		setAnswering(null);
		setSinking(front.id);
		setFrontId(order[1].id);
		announce(order[1]);
		settle(() => setSinking(null));
	};
	const prev = () => {
		if (count < 2 || settling.current) return;
		const back = order[count - 1];
		holdFocus();
		setAnswering(null);
		setLifting(back.id);
		setFrontId(back.id);
		announce(back);
		settle(() => undefined);
	};

	const onKeyDown = (event: KeyboardEvent) => {
		const target = event.target as HTMLElement;
		if (target.closest('textarea, input')) return;
		if (event.key === 'ArrowRight' || event.key === 'j') {
			event.preventDefault();
			next();
		}
		if (event.key === 'ArrowLeft' || event.key === 'k') {
			event.preventDefault();
			prev();
		}
	};
	// A nudge only: the card resists and follows a quarter of the way, then the deck turns as if Next or Previous were pressed.
	const onPointerDown = (event: PointerEvent) => {
		if (!event.isPrimary || drag.current) return;
		const target = event.target as HTMLElement;
		const card = target.closest<HTMLElement>('.home-deck-card');
		if (count < 2 || settling.current || !card || card.dataset.pos !== '0' || target.closest('button, a, textarea, input')) return;
		drag.current = { pointerId: event.pointerId, x: event.clientX, at: performance.now(), dx: 0, el: card };
		card.setPointerCapture(event.pointerId);
		card.classList.add('is-dragging');
	};
	const onPointerMove = (event: PointerEvent) => {
		const current = drag.current;
		if (!current || current.pointerId !== event.pointerId) return;
		current.dx = event.clientX - current.x;
		const pull = Math.sign(current.dx) * Math.min(Math.abs(current.dx), 160) * 0.25;
		current.el.style.transform = `translate3d(${pull}px, 0, 0)`;
	};
	const clearDrag = (event: PointerEvent) => {
		const current = drag.current;
		if (!current || current.pointerId !== event.pointerId) return;
		drag.current = null;
		current.el.classList.remove('is-dragging');
		current.el.style.transform = '';
		return current;
	};
	const onPointerUp = (event: PointerEvent) => {
		const current = clearDrag(event);
		if (!current) return;
		const speed = Math.abs(current.dx) / Math.max(1, performance.now() - current.at);
		if (Math.abs(current.dx) > SWIPE_PX || (speed > 0.6 && Math.abs(current.dx) > 12)) {
			if (current.dx < 0) next();
			else prev();
		}
	};

	if (!front) return null;
	const index = sessions.indexOf(front);
	return (
		<section aria-label="Your turn">
			<Heading title="Your turn" aside={<span className="in-num text-small text-(--text-3)">{count} waiting on you</span>}>
				{count > 1 ? (
					<>
						{count <= 8 ? (
							<span aria-hidden className="mr-1 flex items-center gap-1">
								{sessions.map((session, at) => (
									<span key={session.id} className={cn('h-1.5 rounded-full transition-[width,background-color] duration-(--t-slow) ease-(--ease)', at === index ? 'w-4 bg-(--text-2)' : 'w-1.5 bg-(--bg-active)')} />
								))}
							</span>
						) : (
							<span className="in-num mr-1 text-small text-(--text-3)">
								{index + 1} of {count}
							</span>
						)}
						<IconBtn icon={ChevronLeft} size="sm" label="Previous card" onClick={prev} />
						<IconBtn icon={ChevronRight} size="sm" label="Next card" onClick={next} />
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
				onKeyDown={onKeyDown}
				onPointerDown={onPointerDown}
				onPointerMove={onPointerMove}
				onPointerUp={onPointerUp}
				onPointerCancel={clearDrag}
				onLostPointerCapture={clearDrag}
				className="home-deck"
				style={{ paddingBottom: count > 2 ? 20 : count === 2 ? 10 : 0 }}
			>
				{/* Drawn in a fixed order, with depth from `data-pos`: moving a node in the DOM would cut its transition short. */}
				{sessions.map((session) => (
					<Card
						key={session.id}
						session={session}
						pos={order.indexOf(session)}
						front={session === front}
						sinking={sinking === session.id}
						lifting={lifting === session.id}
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
