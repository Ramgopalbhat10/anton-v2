import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, FileCode, Flag, FlaskConical, Github, Scale, Shield, ShieldCheck, Undo2, Wrench, MessageSquareText } from '@/lib/icons';
import { type KeyboardEvent, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Markdown } from '@/components/content/markdown';
import { Caption, Chip, Pips, Segmented, SegmentedItem, StatusDot, type Tone } from '@/components/kit/instrument';
import { Btn, Icon, IconBtn, Kbd } from '@/components/kit/signal';
import { Logo } from '@/components/marks/logo';
import { api } from '@/lib/api';
import type { Finding, FindingStatus, Severity } from '@/lib/api/findings';
import { addToComposer } from '@/lib/composer-inbox';
import { clearQueuedFixes, toggleQueuedFix, useQueuedFixes } from '@/lib/fix-queue';
import { taskQueries } from '@/lib/task-queries';
import { sendToThread } from '@/lib/thread-send';
import { cn } from '@/lib/utils';
import { focusChange, ShowPanel } from '@/lib/workspace';
import { useGeneralSettings } from '@/components/settings/general-settings';
import { REPRO_RULE } from '../../../core/findings';

/** How bad a finding is: its colour, and how many of SeverityBars' four bars it lights, so it never rests on colour alone. */
export const SEVERITY: Record<Severity, { label: string; tone: string; bars: number }> = {
	critical: { label: 'Critical', tone: 'var(--bad)', bars: 4 },
	high: { label: 'High', tone: 'var(--conflict)', bars: 3 },
	medium: { label: 'Medium', tone: 'var(--warn)', bars: 2 },
	low: { label: 'Low', tone: 'var(--info)', bars: 1 },
};

const SEVERITY_ORDER: Severity[] = ['critical', 'high', 'medium', 'low'];
const bySeverity = (a: Finding, b: Finding) => SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity) || a.number - b.number;

/** Four rising bars, lit up to the severity: Anton's own mark for how bad a finding is. */
export function SeverityBars({ severity, muted, size = 12, decorative }: { severity: Severity; muted?: boolean; size?: number; /** Beside the severity's name, where it would say it twice. */ decorative?: boolean }) {
	const { label, tone, bars } = SEVERITY[severity];
	const width = Math.max(2, Math.round(size / 5));
	return (
		<span {...(decorative ? { 'aria-hidden': true } : { role: 'img', 'aria-label': `${label} severity`, title: label })} className="inline-flex shrink-0 items-end gap-[1.5px]" style={{ height: size }}>
			{[1, 2, 3, 4].map((bar) => (
				<span
					key={bar}
					className="rounded-mark"
					style={{ width, height: `${25 * bar}%`, background: bar <= bars ? (muted ? 'var(--text-4)' : tone) : 'var(--bg-active)' }}
				/>
			))}
		</span>
	);
}

export const where = (finding: Pick<Finding, 'path' | 'line'>) => (finding.path ? `${finding.path}${finding.line ? `:${finding.line}` : ''}` : null);

/** Check this and FYI: for a person to weigh, never fixed on their own. */
export const isFlag = (finding: Pick<Finding, 'kind'>) => finding.kind === 'check' || finding.kind === 'fyi';
const FLAG_LABEL = { check: 'Check this', fyi: 'FYI' } as const;
const levelOf = (finding: Finding) => (isFlag(finding) ? FLAG_LABEL[finding.kind as 'check' | 'fyi'].toLowerCase() : finding.severity);

const fence = (text: string) => '`'.repeat(Math.max(3, ...[...text.matchAll(/`+/g)].map((match) => match[0].length + 1)));
const reproOf = (finding: Finding) => (finding.repro ? [`Reproduction (a fix must turn it green):`, fence(finding.repro), finding.repro.trim(), fence(finding.repro)] : []);

/** A REVIEW.md rule from a finding you marked invalid, and why: the review reads REVIEW.md, so it stops raising it. */
export function ruleOf(finding: Pick<Finding, 'title' | 'path' | 'note'>): string {
	const folder = finding.path?.includes('/') ? finding.path.slice(0, finding.path.lastIndexOf('/')) : null;
	const reason = (finding.note ?? '').trim().replace(/\.$/, '');
	return `- Do not report "${finding.title}"${folder ? ` in \`${folder}/\`` : ''}: ${reason || 'it does not hold here'}.`;
}

/** The id the agent answers it by: its pull request comment once it has one, so the answer lands on GitHub too. */
const answerId = (finding: Finding) => finding.commentId ?? finding.ref;

export function fixMessage(finding: Finding): string {
	const place = where(finding);
	return [
		`Fix ${finding.ref}: ${finding.title} (${levelOf(finding)}${place ? `, \`${place}\`` : ''}).`,
		'',
		finding.body.trim(),
		...(finding.exploit ? ['', `Exploit path: ${finding.exploit.trim()}`] : []),
		...(finding.repro ? ['', ...reproOf(finding)] : []),
		'',
		`Check it against the code first. If it holds, fix it with a test that covers it; then answer ${answerId(finding)} with answer_review_comment.${finding.repro ? ` ${REPRO_RULE}` : ''}`,
	].join('\n');
}

/** Several findings as one message, so a batch of Fix clicks is one reply's work, not one ask each. */
export function fixesMessage(findings: Finding[]): string {
	if (findings.length === 1) return fixMessage(findings[0]);
	const entries = findings.map((finding) => {
		const place = where(finding);
		return [
			`${finding.ref}: ${finding.title} (${levelOf(finding)}${place ? `, \`${place}\`` : ''}).`,
			finding.body.trim(),
			...(finding.exploit ? [`Exploit path: ${finding.exploit.trim()}`] : []),
			...reproOf(finding),
		].join('\n');
	});
	return [
		`Fix these ${findings.length} findings.`,
		...entries.flatMap((entry) => ['', entry]),
		'',
		`Check each against the code first. Fix each that holds with a test that covers it, and decline one that does not with why; then answer ${findings.map(answerId).join(', ')} with answer_review_comment.${findings.some((finding) => finding.repro) ? ` ${REPRO_RULE}` : ''}`,
	].join('\n');
}

export function quoteOf(finding: Finding): string {
	const place = where(finding);
	const head = `**${finding.ref} · ${SEVERITY[finding.severity].label}**${place ? ` · \`${place}\`` : ''}: ${finding.title}`;
	return `${[head, ...finding.body.trim().split('\n')].map((line) => `> ${line}`.trimEnd()).join('\n')}\n\n`;
}

const asMarkdown = (findings: Finding[]) => findings.map((finding) => `- ${quoteOf(finding).replace(/^> /gm, '').trim().replace(/\n/g, '\n  ')}`).join('\n');

/**
 * Who a finding is with, so it is never in two hands. Anton's reply in flight owns what it was handed (its Fix on its own
 * severities, a follow-up, or your Fix) until it answers it or ends; a Fix asked meanwhile waits in the queue for the next
 * reply; the rest are yours.
 */
type Stance = 'fixing' | 'queued' | 'asks' | 'yours' | 'fixed' | 'invalid';

function stanceOf(finding: Finding, working: boolean, queued: boolean): Stance {
	if (finding.status === 'fixed') return 'fixed';
	if (queued) return 'queued';
	if (finding.status === 'invalid') return 'invalid';
	if (finding.claimedAt && working) return 'fixing';
	return finding.note && finding.resolvedBy === null ? 'asks' : 'yours';
}

export function needsDecision(finding: Finding, working: boolean, queue: readonly number[]) {
	const stance = stanceOf(finding, working, queue.includes(finding.number));
	return stance === 'yours' || stance === 'asks';
}

export function findingSummary(findings: Finding[], working: boolean, queue: readonly number[]) {
	if (!findings.length) return;
	const count = findings.length === 1 ? '1 finding' : `${findings.length} findings`;
	const first = findings.find((finding) => finding.status === 'open') ?? findings[0];
	if (findings.length > 1 && first.status !== 'open') return `${count} · All settled`;
	const chip = chipOf(first, stanceOf(first, working, queue.includes(first.number)));
	return chip ? `${count} · ${chip.label}` : count;
}

/** The chip at the end of a row; none while it simply waits for you. */
function chipOf(finding: Finding, stance: Stance): { label: string; tone: Tone; live?: boolean } | null {
	const who = finding.resolvedBy === 'user' ? 'you' : 'Anton';
	switch (stance) {
		case 'fixing':
			return { label: 'Anton is fixing', tone: 'accent', live: true };
		case 'queued':
			return { label: 'Next reply', tone: 'accent' };
		case 'asks':
			return { label: 'Asks you', tone: 'attention' };
		case 'fixed':
			return { label: `Fixed by ${who}`, tone: 'success' };
		case 'invalid':
			return { label: `Invalid · ${who}`, tone: 'neutral' };
		default:
			return null;
	}
}

const VERDICTS: Array<{ status: FindingStatus; label: string }> = [
	{ status: 'open', label: 'Open' },
	{ status: 'fixed', label: 'Fixed' },
	{ status: 'invalid', label: 'Invalid' },
];

function useFindingActions(sessionId: string) {
	const queryClient = useQueryClient();
	const seqRef = useRef(new Map<number, number>());
	const done = (data: { findings: Finding[] }) => queryClient.setQueryData(['findings', sessionId], data);
	const status = useMutation({
		mutationFn: ({ number, to, note }: { number: number; to: FindingStatus; note?: string }) =>
			note === undefined ? api.setFindingStatus(sessionId, number, to) : api.setFindingStatus(sessionId, number, to, note),
		onMutate: async ({ number, to, note }) => {
			const seq = (seqRef.current.get(number) ?? 0) + 1;
			seqRef.current.set(number, seq);
			await queryClient.cancelQueries({ queryKey: ['findings', sessionId] });
			const prev = queryClient.getQueryData<{ findings: Finding[] }>(['findings', sessionId]);
			if (prev) {
				queryClient.setQueryData<{ findings: Finding[] }>(['findings', sessionId], {
					findings: prev.findings.map((finding) =>
						finding.number === number
							? {
									...finding,
									status: to,
									resolvedBy: to === 'open' ? null : 'user',
									claimedAt: null,
									...(note !== undefined ? { note: note.trim() || null } : {}),
								}
							: finding,
					),
				});
			}
			return { prev, seq, number };
		},
		onError: (_, __, context) => {
			if (context?.prev && seqRef.current.get(context.number) === context.seq) queryClient.setQueryData(['findings', sessionId], context.prev);
		},
		onSuccess: (data, { number }, context) => {
			if (!context || seqRef.current.get(number) === context.seq) done(data);
		},
	});
	const post = useMutation({ mutationFn: (number: number) => api.postFinding(sessionId, number), onSuccess: done });
	return { status, post };
}

/** Hands findings to Anton now: marks them his (claimed), then sends them as your message in the open thread. */
function useSendFixes(sessionId: string) {
	const queryClient = useQueryClient();
	return async (findings: Finding[]): Promise<void> => {
		const text = fixesMessage(findings);
		// The thread is not open here: the message waits in the composer for you to send, and nothing is claimed.
		if (!sendToThread(sessionId, text)) return addToComposer(sessionId, { kind: 'text', text });
		const numbers = new Set(findings.map((finding) => finding.number));
		void queryClient.cancelQueries({ queryKey: ['findings', sessionId] });
		const prev = queryClient.getQueryData<{ findings: Finding[] }>(['findings', sessionId]);
		if (prev) {
			const claimedAt = new Date().toISOString();
			queryClient.setQueryData<{ findings: Finding[] }>(['findings', sessionId], {
				findings: prev.findings.map((finding) => (numbers.has(finding.number) ? { ...finding, claimedAt } : finding)),
			});
		}
		try {
			const claimed = await api.claimFindings(
				sessionId,
				findings.map((finding) => finding.number),
			);
			queryClient.setQueryData(['findings', sessionId], claimed);
		} catch {
			if (prev) queryClient.setQueryData(['findings', sessionId], prev);
		}
	};
}

function copy(text: string) {
	void navigator.clipboard?.writeText(text);
}

/** The arrow keys walk the rows of the list they are in. */
function moveFocus(event: KeyboardEvent<HTMLButtonElement>, step: number) {
	const rows = [...(event.currentTarget.closest('[data-bugs]')?.querySelectorAll<HTMLButtonElement>('[data-bug-row]') ?? [])];
	rows[rows.indexOf(event.currentTarget) + step]?.focus();
}

type RowProps = {
	sessionId: string;
	finding: Finding;
	/** The task's own change: it can be sent to the agent to fix. */
	canFix: boolean;
	canPost: boolean;
	/** The task's agent is replying: a Fix then waits for the next reply. */
	working: boolean;
	onJump?: (finding: Finding) => void;
	open: boolean;
	onToggle: () => void;
	inPanel?: boolean;
};

const SECOND = { agree: 'agrees', disagree: 'disagrees', unsure: 'unsure' } as const;

/**
 * After you mark a finding invalid: why it does not hold, then that reason as a REVIEW.md rule, so the next review stops
 * raising it. The rule goes to the task as a message you send; on someone else's pull request you copy it.
 */
function InvalidReason({ finding, canFix, onReason, saving, sessionId }: { finding: Finding; canFix: boolean; onReason: (note: string) => void; saving: boolean; sessionId: string }) {
	const [reason, setReason] = useState('');
	// Keyed by its note where it is drawn, so a new reason drafts a new rule.
	const [rule, setRule] = useState(() => ruleOf(finding));
	if (!finding.note) {
		return (
			<form
				className="flex flex-col gap-1.5"
				onSubmit={(event) => {
					event.preventDefault();
					if (reason.trim()) onReason(reason.trim());
				}}
			>
				<label className="text-micro text-(--text-3)" htmlFor={`reason-${finding.id}`}>
					Why does it not hold? Anton can turn it into a REVIEW.md rule.
				</label>
				<div className="flex items-center gap-1.5">
					<input
						id={`reason-${finding.id}`}
						value={reason}
						onChange={(event) => setReason(event.target.value)}
						placeholder="The cache is rebuilt on every deploy"
						className="sg-field h-7 min-w-0 flex-1 px-2 text-small"
					/>
					<Btn type="submit" size="xs" disabled={!reason.trim() || saving}>
						Save reason
					</Btn>
				</div>
			</form>
		);
	}
	return (
		<div className="flex flex-col gap-1.5">
			<label className="text-micro text-(--text-3)" htmlFor={`rule-${finding.id}`}>
				Suggested REVIEW.md rule
			</label>
			<textarea id={`rule-${finding.id}`} value={rule} onChange={(event) => setRule(event.target.value)} rows={2} className="sg-field resize-y px-2 py-1.5 font-mono text-micro" />
			<div className="flex items-center gap-1.5">
				{canFix ? (
					<Btn
						size="xs"
						variant="secondary"
						disabled={!rule.trim()}
						onClick={() =>
							addToComposer(sessionId, {
								kind: 'text',
								text: `Add this rule to the repository's REVIEW.md (create it at the root if there is none), so reviews stop raising ${finding.ref}. Change nothing else:\n\n${rule.trim()}`,
							})
						}
					>
						Add to REVIEW.md
					</Btn>
				) : null}
				<Btn size="xs" variant="ghost" icon={Copy} disabled={!rule.trim()} onClick={() => copy(rule.trim())}>
					Copy rule
				</Btn>
			</div>
		</div>
	);
}

export function FindingRow({ sessionId, finding, canFix, canPost, working, onJump, open, onToggle, inPanel }: RowProps) {
	const { status, post } = useFindingActions(sessionId);
	const sendFixes = useSendFixes(sessionId);
	const queued = useQueuedFixes(sessionId).includes(finding.number);
	const place = where(finding);
	const settled = finding.status !== 'open';
	const stance = stanceOf(finding, working, queued);
	const chip = chipOf(finding, stance);
	const fixing = stance === 'fixing';
	const busy = status.isPending || post.isPending;
	const error = status.error ?? post.error;
	// The reply that owns it answers it; a verdict from you meanwhile would race that answer.
	const setStatus = (to: FindingStatus) => !fixing && to !== finding.status && status.mutate({ number: finding.number, to });
	// Fix is offered on what is yours: open and not Anton's in flight, or one Anton declined, to fix anyway.
	const fixable = canFix && (stance === 'yours' || stance === 'asks' || (stance === 'invalid' && finding.resolvedBy === 'agent'));
	const fix = () => {
		if (queued || working) return toggleQueuedFix(sessionId, finding.number);
		void sendFixes([finding]);
	};
	const quote = () => addToComposer(sessionId, { kind: 'text', text: quoteOf(finding) });
	const postable = !finding.url && canPost && finding.source === 'pre-push' && finding.path && finding.line;
	const keys = (event: KeyboardEvent<HTMLButtonElement>) => {
		if (event.metaKey || event.ctrlKey || event.altKey) return;
		const key = event.key.toLowerCase();
		const action: Record<string, () => void> = {
			arrowdown: () => moveFocus(event, 1),
			j: () => moveFocus(event, 1),
			arrowup: () => moveFocus(event, -1),
			k: () => moveFocus(event, -1),
			f: () => (fixable || queued) && fix(),
			q: quote,
			d: () => setStatus('fixed'),
			x: () => setStatus('invalid'),
			o: () => setStatus('open'),
		};
		if (!action[key]) return;
		event.preventDefault();
		action[key]();
	};
	return (
		<li className={cn('flex min-w-0 flex-col rounded-control', inPanel ? 'in-card' : open && 'bg-(--bg-hover)')}>
			<button
				type="button"
				data-bug-row
				aria-expanded={open}
				onClick={onToggle}
				onKeyDown={keys}
				className={cn(
					'flex min-w-0 items-start gap-3 rounded-control px-2.5 py-2 text-left outline-none focus-visible:shadow-(--focus)',
					!open && 'hover:bg-(--bg-hover)',
				)}
			>
				<span className="mt-[3px]">
					{isFlag(finding) ? (
						<Icon icon={Flag} size={12} className={settled ? 'text-(--text-4)' : 'text-(--text-3)'} />
					) : (
						<SeverityBars severity={finding.severity} muted={settled && !queued} />
					)}
				</span>
				<span className="flex min-w-0 flex-1 flex-col gap-1">
					<span className={cn('min-w-0 text-body leading-[18px] font-medium text-pretty', settled && !inPanel ? 'text-(--text-3)' : 'text-(--text)')}>{finding.title}</span>
					<span className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-micro text-(--text-4)">
						<span className="in-num shrink-0 text-(--text-3)">{finding.ref}</span>
						{finding.kind === 'security' ? (
							<Chip icon={Shield} tone={settled ? 'neutral' : 'danger'}>
								Security
							</Chip>
						) : isFlag(finding) ? (
							<Chip tone={finding.kind === 'check' && !settled ? 'attention' : 'neutral'}>{FLAG_LABEL[finding.kind as 'check' | 'fyi']}</Chip>
						) : null}
						{finding.evidence === 'reproduced' ? (
							<span className="flex shrink-0 items-center gap-0.5 text-(--text-3)" title="The reviewer ran something that shows it">
								<Icon icon={FlaskConical} size={11} />
								Reproduced
							</span>
						) : null}
						{finding.second ? (
							<span
								className={cn('flex shrink-0 items-center gap-0.5', finding.second.verdict === 'agree' ? 'text-(--ok)' : finding.second.verdict === 'disagree' ? 'text-(--warn)' : 'text-(--text-3)')}
								title={`Second opinion ${SECOND[finding.second.verdict]}: ${finding.second.note}`}
								aria-label={`Second opinion ${SECOND[finding.second.verdict]}`}
							>
								<Icon icon={Scale} size={11} />
								{SECOND[finding.second.verdict]}
							</span>
						) : null}
						{place ? (
							<span className="min-w-0 truncate font-mono" title={place}>
								{place}
							</span>
						) : null}
					</span>
				</span>
				{chip ? (
					<Chip tone={chip.tone} className="mt-px">
						{chip.live ? <StatusDot tone="accent" pulse /> : null}
						{chip.label}
					</Chip>
				) : null}
			</button>
			{open ? (
				<div className={cn('flex min-w-0 flex-col gap-2.5 pt-1 pr-2.5 pb-3', inPanel ? 'pl-2.5' : 'pl-[34px]')}>
					<div className="text-body leading-[20px] text-(--text-2) [&_.sg-markdown]:text-body [&_.sg-markdown]:leading-[20px] [&_.sg-markdown]:text-inherit">
						<Markdown text={finding.body} />
					</div>
					{finding.exploit ? (
						<div className="in-callout in-callout--bad flex gap-2 px-3 py-2 text-small text-(--text-2)">
							<Icon icon={Shield} size={13} className="mt-0.5 shrink-0 text-(--bad)" />
							<p className="m-0">
								<span className="font-medium text-(--text)">Exploit path</span> {finding.exploit}
							</p>
						</div>
					) : null}
					{finding.repro && inPanel ? (
						<details className="text-small text-(--text-2)">
							<summary className="cursor-pointer py-1 font-medium">How to reproduce</summary>
							<pre className="in-well m-0 max-h-48 overflow-auto px-2.5 py-2 font-mono text-micro whitespace-pre-wrap">{finding.repro}</pre>
						</details>
					) : finding.repro ? (
						<div className="flex flex-col gap-1">
							<span className="flex items-center gap-1.5 text-micro text-(--text-3)">
								<Icon icon={FlaskConical} size={12} />
								Reproduction · a fix must turn it green
							</span>
							<pre className="in-well m-0 max-h-48 overflow-auto px-2.5 py-2 font-mono text-micro whitespace-pre-wrap text-(--text-2)">{finding.repro}</pre>
						</div>
					) : finding.evidence === 'traced' ? (
						<p className="m-0 text-micro text-(--text-3)">The reviewer traced it through the code; it ran nothing that shows it.</p>
					) : null}
					{finding.second ? (
						<div className="flex gap-2 text-small text-(--text-2)">
							<Icon icon={Scale} size={13} className="mt-0.5 shrink-0 text-(--text-3)" />
							<p className="m-0">
								<span className="font-medium text-(--text)">Second opinion {SECOND[finding.second.verdict]}.</span> {finding.second.note}
								<span className="text-(--text-4)"> · {finding.second.model.slice(finding.second.model.lastIndexOf('/') + 1)}</span>
							</p>
						</div>
					) : null}
					{finding.note ? (
						<div className={cn('flex gap-2 text-small text-(--text-2)', inPanel && 'rounded-control bg-(--bg-hover) p-3')}>
							{finding.resolvedBy === 'user' ? null : <Logo size={14} className="mt-0.5" />}
							<p className="m-0">
								<span className="font-medium text-(--text)">{finding.resolvedBy === 'user' ? 'Your reason' : inPanel && stance === 'invalid' ? 'Why Anton declined' : 'Anton'}</span> {finding.note}
							</p>
						</div>
					) : null}
					{finding.status === 'invalid' && finding.resolvedBy === 'user' ? (
						<InvalidReason key={finding.note ?? ''} finding={finding} canFix={canFix} onReason={(note) => status.mutate({ number: finding.number, to: 'invalid', note })} saving={status.isPending} sessionId={sessionId} />
					) : null}
					{fixing ? (
						<p className="m-0 flex items-center gap-2 text-small text-(--text-3)">
							<StatusDot tone="accent" pulse />
							Anton is fixing this in the reply now. It is yours again if the reply ends without settling it.
						</p>
					) : queued ? (
						<p className="m-0 text-small text-(--text-3)">Queued: it goes to Anton when this reply ends, in one message with any other queued fixes.</p>
					) : null}
					<div className="flex flex-wrap items-center gap-1.5">
						{queued ? (
							<Btn size="xs" variant="secondary" icon={Undo2} onClick={fix}>
								Take out of the queue
							</Btn>
						) : stance === 'asks' ? (
							<Btn size="xs" variant="primary" icon={MessageSquareText} onClick={quote}>
								Reply
							</Btn>
						) : null}
						{fixable && !queued ? (
							<Btn size="xs" variant={stance === 'yours' && !isFlag(finding) ? 'primary' : 'secondary'} icon={Wrench} onClick={fix}>
								{working ? 'Fix after this reply' : stance === 'invalid' ? 'Fix anyway' : 'Fix with Anton'}
							</Btn>
						) : null}
						{stance === 'asks' ? null : (
							<Btn size="xs" variant="secondary" icon={MessageSquareText} onClick={quote}>
								Quote in chat
							</Btn>
						)}
						<span className="flex-1" />
						<Segmented label={`Verdict on ${finding.ref}`} role="radiogroup" className={cn(fixing && 'pointer-events-none opacity-50')}>
							{VERDICTS.map((option) => (
								<SegmentedItem
									key={option.status}
									role="radio"
									size="sm"
									title={fixing ? 'Anton is fixing it: its answer settles it' : undefined}
									on={finding.status === option.status}
									onClick={() => !busy && setStatus(option.status)}
								>
									{option.label}
								</SegmentedItem>
							))}
						</Segmented>
						<span className="flex items-center">
							{place && onJump ? <IconBtn icon={FileCode} size="xs" label="Show in the diff" onClick={() => onJump(finding)} /> : null}
							{finding.url ? (
								<a href={finding.url} target="_blank" rel="noreferrer" aria-label="View on GitHub" title="View on GitHub" className="sg-btn sg-icon-btn sg-btn--ghost sg-btn--xs">
									<Icon icon={Github} size={12} />
								</a>
							) : null}
							<IconBtn icon={Copy} size="xs" label="Copy" onClick={() => copy(quoteOf(finding).replace(/^> /gm, '').trim())} />
						</span>
					</div>
					{postable ? (
						<button
							type="button"
							disabled={busy}
							onClick={() => post.mutate(finding.number)}
							className="flex items-center gap-1.5 self-start rounded-control text-small text-(--text-3) outline-none hover:text-(--text) focus-visible:shadow-(--focus) disabled:opacity-50"
						>
							<Icon icon={Github} size={12} />
							{post.isPending ? 'Posting…' : 'Post to GitHub'}
							<span className="text-(--text-4)">· only Anton has it so far</span>
						</button>
					) : null}
					{error ? <p className="m-0 text-small text-(--bad)">{error.message}</p> : null}
				</div>
			) : null}
		</li>
	);
}

/**
 * The severity ladder: one column a severity, its open count large and a block for each finding, lit while it is open.
 * A column filters the list to that severity.
 */
function Ladder({ findings, only, onOnly }: { findings: Finding[]; only: Severity | null; onOnly: (severity: Severity | null) => void }) {
	return (
		<div role="group" aria-label="Findings by severity" className="in-card grid grid-cols-4 overflow-hidden">
			{SEVERITY_ORDER.map((severity, index) => {
				const of = findings.filter((finding) => finding.severity === severity).sort((a, b) => Number(a.status !== 'open') - Number(b.status !== 'open'));
				const left = of.filter((finding) => finding.status === 'open').length;
				const { label, tone } = SEVERITY[severity];
				const on = only === severity;
				return (
					<button
						key={severity}
						type="button"
						aria-pressed={on}
						disabled={of.length === 0}
						onClick={() => onOnly(on ? null : severity)}
						className={cn(
							'flex min-w-0 flex-col gap-1.5 px-3 py-2.5 text-left outline-none transition-colors duration-(--t-fast) focus-visible:shadow-(--focus-inset) enabled:hover:bg-(--bg-hover) disabled:opacity-45',
							index > 0 && 'border-l border-(--line)',
							on && 'bg-(--bg-active)',
						)}
					>
						<span className="flex items-center gap-1.5">
							<SeverityBars severity={severity} muted={left === 0} size={10} decorative />
							<Caption className={cn('truncate', on && 'text-(--text)')}>{label}</Caption>
						</span>
						<span className="flex items-baseline gap-1">
							<span className="in-figure text-h2 leading-6" style={{ color: left ? tone : 'var(--text-4)' }}>
								{left}
							</span>
							{of.length > left ? <span className="in-num text-micro text-(--text-4)">/ {of.length}</span> : null}
						</span>
						<span aria-hidden className="flex h-1.5 gap-[2px]">
							{of.length ? (
								of.map((finding) => (
									<span
										key={finding.id}
										className="min-w-0 max-w-3 flex-1 rounded-mark"
										style={{ background: finding.status === 'open' ? tone : finding.status === 'fixed' ? 'var(--ok-line)' : 'var(--bg-active)' }}
									/>
								))
							) : (
								<span className="flex-1 rounded-mark bg-(--bg-hover)" />
							)}
						</span>
					</button>
				);
			})}
		</div>
	);
}

type View = 'open' | 'settled' | 'all';

export function useFindings(sessionId: string) {
	return useQuery(taskQueries.findings(sessionId));
}

/** The Bugs list: a severity ladder over the findings, which you triage by verdict from the list or the keyboard. */
export function BugsList({ sessionId, findings, canFix, canPost, onJump }: { sessionId: string; findings: Finding[]; canFix: boolean; canPost: boolean; onJump?: (finding: Finding) => void }) {
	const left = findings.filter((finding) => finding.status === 'open');
	const working = useQuery(taskQueries.session(sessionId)).data?.working ?? false;
	const queue = useQueuedFixes(sessionId);
	const fixingNow = working ? left.filter((finding) => finding.claimedAt).length : 0;
	const [view, setView] = useState<View>(() => (left.length ? 'open' : 'all'));
	const [only, setOnly] = useState<Severity | null>(null);
	const [open, setOpen] = useState<string | null>(() => [...left].sort(bySeverity)[0]?.id ?? null);
	const queryClient = useQueryClient();
	// Off until turned on in Settings › General, and then also offered here.
	const secondOn = Boolean(useGeneralSettings().data?.backgroundModels?.secondOpinion);
	const second = useMutation({ mutationFn: () => api.secondOpinion(sessionId), onSuccess: (data) => queryClient.setQueryData(['findings', sessionId], data) });
	const views: Array<{ id: View; label: string; count: number }> = [
		{ id: 'open', label: 'Open', count: left.length },
		{ id: 'settled', label: 'Settled', count: findings.length - left.length },
		{ id: 'all', label: 'All', count: findings.length },
	];
	const shown = findings
		.filter((finding) => (view === 'all' ? true : view === 'open' ? finding.status === 'open' : finding.status !== 'open'))
		.filter((finding) => !only || (finding.severity === only && !isFlag(finding)))
		.sort((a, b) => (view === 'all' ? Number(a.status !== 'open') - Number(b.status !== 'open') : 0) || bySeverity(a, b));
	return (
		<div className="flex flex-col gap-2.5">
			<Ladder findings={findings.filter((finding) => !isFlag(finding))} only={only} onOnly={setOnly} />
			<div className="flex items-center gap-2">
				<Segmented label="Show findings" role="radiogroup">
					{views.map((item) => (
						<SegmentedItem key={item.id} role="radio" size="sm" on={view === item.id} onClick={() => setView(item.id)}>
							{item.label}
							<span className="in-num text-(--text-4)">{item.count}</span>
						</SegmentedItem>
					))}
				</Segmented>
				{only ? (
					<button type="button" onClick={() => setOnly(null)} className="rounded-control text-micro text-(--text-3) outline-none hover:text-(--text) focus-visible:shadow-(--focus)">
						{SEVERITY[only].label} only · clear
					</button>
				) : null}
				<span className="flex-1" />
				{canPost && secondOn && left.some((finding) => !isFlag(finding)) ? (
					<Btn size="xs" variant="ghost" icon={Scale} disabled={second.isPending} onClick={() => second.mutate()} title="Another model reads the open findings against the diff and says whether it agrees">
						{second.isPending ? 'Reading…' : 'Second opinion'}
					</Btn>
				) : null}
				{shown.length ? <IconBtn icon={Copy} size="xs" label="Copy these findings" onClick={() => copy(asMarkdown(shown))} /> : null}
			</div>
			{second.isError ? <p className="m-0 text-small text-(--bad)">{second.error.message}</p> : null}
			{fixingNow || queue.length ? (
				<p className="m-0 flex flex-wrap items-center gap-x-3 gap-y-1 text-small text-(--text-3)">
					{fixingNow ? (
						<span className="flex items-center gap-1.5">
							<StatusDot tone="accent" pulse />
							Anton is fixing {fixingNow} now
						</span>
					) : null}
					{queue.length ? <span>{queue.length === 1 ? '1 fix' : `${queue.length} fixes`} queued for the next reply</span> : null}
				</p>
			) : null}
			{shown.length ? (
				<ul data-bugs aria-label="Findings" className="in-card in-list m-0 list-none">
					{shown.map((finding) => (
						<FindingRow
							key={finding.id}
							sessionId={sessionId}
							finding={finding}
							canFix={canFix}
							canPost={canPost}
							working={working}
							onJump={onJump}
							open={open === finding.id}
							onToggle={() => setOpen(open === finding.id ? null : finding.id)}
						/>
					))}
				</ul>
			) : (
				<div className="in-card flex items-center gap-2.5 px-3.5 py-3">
					<Icon icon={ShieldCheck} size={16} className="shrink-0 text-(--ok)" />
					<span className="text-small text-(--text-2)">
						{view === 'open' ? `Nothing needs you${findings.length ? `: all ${findings.length} settled.` : '.'}` : view === 'settled' ? 'Nothing settled yet.' : 'No findings.'}
					</span>
				</div>
			)}
			<p className="m-0 flex flex-wrap items-center gap-x-3 gap-y-1 text-micro text-(--text-4) max-sm:hidden">
				<span className="flex items-center gap-1">
					<Kbd keys="↑" size="sm" />
					<Kbd keys="↓" size="sm" /> move
				</span>
				{canFix ? (
					<span className="flex items-center gap-1">
						<Kbd keys="f" size="sm" /> fix
					</span>
				) : null}
				<span className="flex items-center gap-1">
					<Kbd keys="q" size="sm" /> quote
				</span>
				<span className="flex items-center gap-1">
					<Kbd keys="d" size="sm" /> fixed
				</span>
				<span className="flex items-center gap-1">
					<Kbd keys="x" size="sm" /> invalid
				</span>
				<span className="flex items-center gap-1">
					<Kbd keys="o" size="sm" /> reopen
				</span>
			</p>
		</div>
	);
}

/** Under the reviewer's row in the thread: what that run found, as a strip of pips, then each finding with its actions. */
export function RunFindings({ sessionId, runId, inPanel = false }: { sessionId: string; runId: string; inPanel?: boolean }) {
	const showPanel = useContext(ShowPanel);
	const findings = (useFindings(sessionId).data?.findings ?? []).filter((finding) => finding.runId === runId).sort(bySeverity);
	const session = useQuery(taskQueries.session(sessionId)).data;
	const queue = useQueuedFixes(sessionId);
	const waiting = findings.filter((finding) => needsDecision(finding, Boolean(session?.working), queue));
	const [open, setOpen] = useState<string | null>(() => (inPanel ? ((waiting[0] ?? findings[0])?.id ?? null) : null));
	if (findings.length === 0) return null;
	const left = findings.filter((finding) => finding.status === 'open' && !(finding.claimedAt && session?.working)).length;
	return (
		<div className={cn('flex min-w-0 flex-col gap-1', !inPanel && 'px-1 pt-1.5 pb-1')}>
			{!inPanel && (
				<span className="flex items-center gap-2 px-2.5">
					<Pips
						label={`${findings.length} findings, ${left} open`}
						items={findings.map((finding) => ({ color: finding.status === 'open' ? SEVERITY[finding.severity].tone : 'var(--text-4)', title: `${finding.ref} · ${SEVERITY[finding.severity].label}` }))}
					/>
					<Caption>
						{findings.length === 1 ? '1 bug' : `${findings.length} bugs`}
						{left < findings.length ? ` · ${left ? `${left} need${left === 1 ? 's' : ''} you` : 'all settled'}` : ''}
					</Caption>
				</span>
			)}
			<ul data-bugs className={cn('m-0 flex list-none flex-col p-0', inPanel ? 'gap-2' : 'gap-0.5')}>
				{findings.map((finding) => (
					<FindingRow
						key={finding.id}
						inPanel={inPanel}
						sessionId={sessionId}
						finding={finding}
						canFix={!session?.review}
						canPost={Boolean(session?.prUrl)}
						working={session?.working ?? false}
						onJump={(target) => {
							focusChange(sessionId, target.path!, target.line ?? undefined, 'new');
							showPanel('Changes');
						}}
						open={open === finding.id}
						onToggle={() => setOpen(open === finding.id ? null : finding.id)}
					/>
				))}
			</ul>
		</div>
	);
}

/**
 * Sends the queued fixes as one message once the reply ends, unless Anton ended by asking you something: then they wait
 * for Send now, so they never answer its question for you. Mounted with the composer, so it runs whatever is open.
 */
export function useFixQueueSender(sessionId: string, idle: boolean, asking: boolean) {
	const queue = useQueuedFixes(sessionId);
	const findings = useQuery({ ...taskQueries.findings(sessionId), enabled: queue.length > 0 }).data?.findings;
	const sendFixes = useSendFixes(sessionId);
	const sending = useRef(false);
	// One Anton fixed in the reply it was queued behind needs no second fix.
	const items = queue.flatMap((number) => findings?.find((finding) => finding.number === number && finding.status !== 'fixed') ?? []);
	const send = () => {
		if (sending.current || items.length === 0) return;
		sending.current = true;
		clearQueuedFixes(sessionId);
		void sendFixes(items).finally(() => {
			sending.current = false;
		});
	};
	const sendRef = useRef(send);
	useLayoutEffect(() => {
		sendRef.current = send;
	});
	const ready = Boolean(findings) && queue.length > 0;
	const empty = ready && items.length === 0;
	useEffect(() => {
		if (empty) clearQueuedFixes(sessionId);
		else if (ready && idle && !asking) sendRef.current();
	}, [empty, ready, idle, asking, sessionId]);
	return { queue, items, ready, send, waiting: idle && asking };
}
