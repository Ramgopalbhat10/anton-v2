import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowUpRight, Bug, Check, ChevronDown, ChevronRight, CircleCheck, CircleX, Copy, Flag, Github, type IconComponent, MessageSquareText, RotateCcw, TriangleAlert, Wrench, X } from '@/lib/icons';
import { type ReactNode, useContext, useState } from 'react';
import { Markdown } from '@/components/content/markdown';
import { Btn, Icon, IconBtn } from '@/components/kit/signal';
import { api } from '@/lib/api';
import type { Finding, FindingStatus, Severity } from '@/lib/api/findings';
import { addToComposer } from '@/lib/composer-inbox';
import { taskQueries } from '@/lib/task-queries';
import { sendToThread } from '@/lib/thread-send';
import { cn } from '@/lib/utils';
import { focusChange, ShowPanel } from '@/lib/workspace';

/** A finding's colour says how bad it is; Devin-style flags read at a glance down a list. */
export const SEVERITY: Record<Severity, { label: string; tone: string }> = {
	critical: { label: 'Critical', tone: 'var(--bad)' },
	high: { label: 'High', tone: 'var(--conflict)' },
	medium: { label: 'Medium', tone: 'var(--warn)' },
	low: { label: 'Low', tone: 'var(--text-3)' },
};

const GROUPS: Array<{ status: FindingStatus; label: string; icon: IconComponent; tone: string; empty: string }> = [
	{ status: 'open', label: 'Needs your attention', icon: TriangleAlert, tone: 'var(--warn)', empty: 'Nothing needs you.' },
	{ status: 'fixed', label: 'Fixed', icon: CircleCheck, tone: 'var(--text-3)', empty: 'Nothing fixed yet.' },
	{ status: 'invalid', label: 'Invalidated', icon: CircleX, tone: 'var(--text-3)', empty: 'Nothing invalidated.' },
];

const SEVERITY_ORDER: Severity[] = ['critical', 'high', 'medium', 'low'];
const bySeverity = (a: Finding, b: Finding) => SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity) || a.number - b.number;

export const where = (finding: Pick<Finding, 'path' | 'line'>) => (finding.path ? `${finding.path}${finding.line ? `:${finding.line}` : ''}` : null);

/** The id the agent answers it by: its pull request comment once it has one, so the answer lands on GitHub too. */
const answerId = (finding: Finding) => finding.commentId ?? finding.ref;

export function fixMessage(finding: Finding): string {
	const place = where(finding);
	return [
		`Fix ${finding.ref}: ${finding.title} (${finding.severity}${place ? `, \`${place}\`` : ''}).`,
		'',
		finding.body.trim(),
		...(finding.exploit ? ['', `Exploit path: ${finding.exploit.trim()}`] : []),
		'',
		`Check it against the code first. If it holds, fix it with a test that covers it; then answer ${answerId(finding)} with answer_review_comment.`,
	].join('\n');
}

export function quoteOf(finding: Finding): string {
	const place = where(finding);
	const head = `**${finding.ref} · ${SEVERITY[finding.severity].label}**${place ? ` · \`${place}\`` : ''}: ${finding.title}`;
	return `${[head, ...finding.body.trim().split('\n')].map((line) => `> ${line}`.trimEnd()).join('\n')}\n\n`;
}

const asMarkdown = (findings: Finding[]) => findings.map((finding) => `- ${quoteOf(finding).replace(/^> /gm, '').trim().replace(/\n/g, '\n  ')}`).join('\n');

function settledBy(finding: Finding): string | null {
	if (finding.status === 'open') return finding.note && finding.resolvedBy === null ? 'Asks you' : null;
	const who = finding.resolvedBy === 'user' ? 'you' : 'Anton';
	return finding.status === 'fixed' ? (finding.resolvedBy === 'user' ? 'Marked fixed by you' : `Fixed by ${who}`) : `Invalidated by ${who}`;
}

function useFindingActions(sessionId: string) {
	const queryClient = useQueryClient();
	const done = (data: { findings: Finding[] }) => queryClient.setQueryData(['findings', sessionId], data);
	const status = useMutation({ mutationFn: ({ number, to }: { number: number; to: FindingStatus }) => api.setFindingStatus(sessionId, number, to), onSuccess: done });
	const post = useMutation({ mutationFn: (number: number) => api.postFinding(sessionId, number), onSuccess: done });
	return { status, post };
}

function copy(text: string) {
	void navigator.clipboard?.writeText(text);
}

type RowProps = {
	sessionId: string;
	finding: Finding;
	/** The task's own change: it can be sent to the agent to fix. */
	canFix: boolean;
	canPost: boolean;
	onJump?: (finding: Finding) => void;
	open: boolean;
	onToggle: () => void;
};

export function FindingRow({ sessionId, finding, canFix, canPost, onJump, open, onToggle }: RowProps) {
	const { status, post } = useFindingActions(sessionId);
	const severity = SEVERITY[finding.severity];
	const place = where(finding);
	const settled = finding.status !== 'open';
	const by = settledBy(finding);
	const busy = status.isPending || post.isPending;
	const error = status.error ?? post.error;
	const setStatus = (to: FindingStatus) => status.mutate({ number: finding.number, to });
	const fix = () => {
		if (!sendToThread(sessionId, fixMessage(finding))) addToComposer(sessionId, { kind: 'text', text: fixMessage(finding) });
	};
	return (
		<li className={cn('group/bug flex min-w-0 flex-col rounded-control', open && 'bg-(--bg-hover)')}>
			<div className="flex min-w-0 items-start gap-2.5 rounded-control px-2.5 py-2 hover:bg-(--bg-hover)">
				<Icon icon={settled ? Bug : Flag} size={14} className="mt-[3px] shrink-0" style={{ color: settled ? 'var(--text-4)' : severity.tone }} />
				<button type="button" aria-expanded={open} onClick={onToggle} className="flex min-w-0 flex-1 flex-col gap-0.5 text-left outline-none focus-visible:shadow-(--focus)">
					<span className={cn('min-w-0 text-body leading-[18px] font-medium text-pretty', settled ? 'text-(--text-2)' : 'text-(--text)')}>{finding.title}</span>
					<span className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-small text-(--text-3)">
						<span className="shrink-0 font-medium" style={{ color: settled ? undefined : severity.tone }}>
							{finding.kind === 'security' ? `Security · ${severity.label}` : severity.label}
						</span>
						{place ? (
							<>
								<span aria-hidden>·</span>
								<span className="min-w-0 truncate font-mono text-micro" title={place}>
									{place}
								</span>
							</>
						) : null}
						{by ? (
							<>
								<span aria-hidden>·</span>
								<span className="shrink-0">{by}</span>
							</>
						) : null}
					</span>
				</button>
				<span className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-focus-within/bug:opacity-100 group-hover/bug:opacity-100 max-sm:hidden">
					{!settled ? <IconBtn icon={Check} size="xs" label="Mark fixed" disabled={busy} onClick={() => setStatus('fixed')} /> : null}
					{finding.url ? (
						<a href={finding.url} target="_blank" rel="noreferrer" aria-label="View on GitHub" title="View on GitHub" className="sg-btn sg-icon-btn sg-btn--ghost sg-btn--xs">
							<Icon icon={Github} size={12} />
						</a>
					) : null}
					<IconBtn icon={MessageSquareText} size="xs" label="Quote in chat" onClick={() => addToComposer(sessionId, { kind: 'text', text: quoteOf(finding) })} />
					<IconBtn icon={Copy} size="xs" label="Copy" onClick={() => copy(quoteOf(finding).replace(/^> /gm, '').trim())} />
				</span>
				<IconBtn icon={open ? ChevronDown : ChevronRight} size="xs" label={open ? 'Hide details' : 'Show details'} onClick={onToggle} className="shrink-0" />
			</div>
			{open ? (
				<div className="flex min-w-0 flex-col gap-2.5 px-2.5 pb-2.5 pl-[34px]">
					<div className="text-body leading-[20px] text-(--text-2) [&_.sg-markdown]:text-body [&_.sg-markdown]:leading-[20px] [&_.sg-markdown]:text-inherit">
						<Markdown text={finding.body} />
						{finding.exploit ? (
							<p className="m-0 mt-1.5">
								<span className="font-medium text-(--text)">Exploit path:</span> {finding.exploit}
							</p>
						) : null}
					</div>
					{finding.note ? (
						<p className="m-0 border-l-2 border-(--line-strong) pl-2.5 text-small text-(--text-2)">
							<span className="font-medium text-(--text)">Anton:</span> {finding.note}
						</p>
					) : null}
					<div className="flex flex-wrap items-center gap-1">
						{canFix && !settled ? (
							<Btn size="xs" variant="ghost" icon={Wrench} onClick={fix}>
								Fix with Anton
							</Btn>
						) : null}
						<Btn size="xs" variant="ghost" icon={MessageSquareText} onClick={() => addToComposer(sessionId, { kind: 'text', text: quoteOf(finding) })}>
							Quote in chat
						</Btn>
						{settled ? (
							<Btn size="xs" variant="ghost" icon={RotateCcw} disabled={busy} onClick={() => setStatus('open')}>
								Reopen
							</Btn>
						) : (
							<>
								<Btn size="xs" variant="ghost" icon={Check} disabled={busy} onClick={() => setStatus('fixed')}>
									Mark fixed
								</Btn>
								<Btn size="xs" variant="ghost" icon={X} disabled={busy} onClick={() => setStatus('invalid')}>
									Mark invalid
								</Btn>
							</>
						)}
						{place && onJump ? (
							<Btn size="xs" variant="ghost" icon={ArrowUpRight} onClick={() => onJump(finding)}>
								Show in the diff
							</Btn>
						) : null}
						{finding.url ? (
							<a href={finding.url} target="_blank" rel="noreferrer" className="sg-btn sg-btn--ghost sg-btn--xs">
								<Icon icon={Github} size={12} />
								<span>View on GitHub</span>
							</a>
						) : canPost && finding.source === 'pre-push' && finding.path && finding.line ? (
							<Btn size="xs" variant="ghost" icon={Github} disabled={busy} onClick={() => post.mutate(finding.number)}>
								{post.isPending ? 'Posting…' : 'Post to GitHub'}
							</Btn>
						) : null}
					</div>
					{error ? <p className="m-0 text-small text-(--bad)">{error.message}</p> : null}
				</div>
			) : null}
		</li>
	);
}

function Group({ label, icon, tone, empty, findings, row }: { label: string; icon: IconComponent; tone: string; empty: string; findings: Finding[]; row: (finding: Finding) => ReactNode }) {
	const [shut, setShut] = useState(false);
	return (
		<section aria-label={label} className="in-card overflow-hidden">
			<div className="flex h-9 items-center gap-2 px-3">
				<button type="button" aria-expanded={!shut} onClick={() => setShut(!shut)} className="flex min-w-0 items-center gap-2 rounded-control text-left outline-none focus-visible:shadow-(--focus)">
					<Icon icon={icon} size={14} style={{ color: tone }} />
					<span className="text-small font-medium" style={{ color: findings.length && tone !== 'var(--text-3)' ? tone : 'var(--text-2)' }}>
						{label}
					</span>
					<span className="in-num text-small text-(--text-3)">· {findings.length}</span>
					<Icon icon={ChevronDown} size={12} className="text-(--text-3) transition-transform" style={{ transform: shut ? 'rotate(-90deg)' : undefined }} />
				</button>
				<span className="flex-1" />
				{findings.length ? <IconBtn icon={Copy} size="xs" label={`Copy ${label.toLowerCase()}`} onClick={() => copy(asMarkdown(findings))} /> : null}
			</div>
			{shut ? null : findings.length ? (
				<ul className="m-0 flex list-none flex-col gap-0.5 px-1 pt-0 pb-1">{findings.map(row)}</ul>
			) : (
				<p className="m-0 px-3 pb-2.5 text-small text-(--text-3)">{empty}</p>
			)}
		</section>
	);
}

export function useFindings(sessionId: string) {
	return useQuery(taskQueries.findings(sessionId));
}

/** The Bugs list: what the reviews found, grouped as Devin's are, by whether it still needs you. */
export function BugsList({ sessionId, findings, canFix, canPost, onJump }: { sessionId: string; findings: Finding[]; canFix: boolean; canPost: boolean; onJump?: (finding: Finding) => void }) {
	const [open, setOpen] = useState<string | null>(() => findings.filter((finding) => finding.status === 'open').sort(bySeverity)[0]?.id ?? null);
	const row = (finding: Finding) => (
		<FindingRow
			key={finding.id}
			sessionId={sessionId}
			finding={finding}
			canFix={canFix}
			canPost={canPost}
			onJump={onJump}
			open={open === finding.id}
			onToggle={() => setOpen(open === finding.id ? null : finding.id)}
		/>
	);
	return (
		<div className="flex flex-col gap-2">
			{GROUPS.map((group) => (
				<Group key={group.status} {...group} findings={findings.filter((finding) => finding.status === group.status).sort(bySeverity)} row={row} />
			))}
		</div>
	);
}

/** Under the reviewer's row in the thread: what that run found, each with its actions. */
export function RunFindings({ sessionId, runId, className }: { sessionId: string; runId: string; className?: string }) {
	const showPanel = useContext(ShowPanel);
	const findings = (useFindings(sessionId).data?.findings ?? []).filter((finding) => finding.runId === runId).sort(bySeverity);
	const session = useQuery(taskQueries.session(sessionId)).data;
	const [open, setOpen] = useState<string | null>(null);
	if (findings.length === 0) return null;
	const left = findings.filter((finding) => finding.status === 'open').length;
	return (
		<div className={cn('flex min-w-0 flex-col gap-0.5 px-1 pt-1.5 pb-1', className)}>
			<span className="in-caption px-2.5 pb-0.5">
				{findings.length === 1 ? '1 bug' : `${findings.length} bugs`}
				{left < findings.length ? ` · ${left ? `${left} need${left === 1 ? 's' : ''} you` : 'all settled'}` : ''}
			</span>
			<ul className="m-0 flex list-none flex-col gap-0.5 p-0">
				{findings.map((finding) => (
					<FindingRow
						key={finding.id}
						sessionId={sessionId}
						finding={finding}
						canFix={!session?.review}
						canPost={Boolean(session?.prUrl)}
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
