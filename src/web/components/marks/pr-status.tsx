import { GitMerge, GitPullRequest, GitPullRequestClosed, GitPullRequestDraft, type IconComponent } from '@/lib/icons';
import type { CSSProperties, ReactNode } from 'react';
import { Icon } from '@/components/kit/signal';
import type { Session } from '@/lib/api/sessions';
import { cn } from '@/lib/utils';

type State = NonNullable<Session['pullRequest']>['state'];
export const prNumber = (url: string | null) => url ? (/\/pull\/(\d+)/.exec(url)?.[1] ?? null) : null;

/** One colour per pull request state, the same everywhere it shows; each is a state hue of `styles/aura-tokens.css` with its soft fill. */
export type PrTone = 'open' | 'draft' | 'merged' | 'closed' | 'conflicts' | 'passed' | 'running' | 'failing' | 'unknown';
const PR_HUE: Record<PrTone, [color: string, soft: string]> = {
	open: ['var(--ok)', 'var(--ok-soft)'],
	draft: ['var(--text-2)', 'var(--bg-active)'],
	merged: ['var(--merged)', 'var(--merged-soft)'],
	closed: ['var(--bad)', 'var(--bad-soft)'],
	conflicts: ['var(--conflict)', 'var(--conflict-soft)'],
	passed: ['var(--ok)', 'var(--ok-soft)'],
	running: ['var(--warn)', 'var(--warn-soft)'],
	failing: ['var(--bad)', 'var(--bad-soft)'],
	unknown: ['var(--text-3)', 'var(--bg-active)'],
};
export const prTone = (tone: PrTone) => PR_HUE[tone][0];
export const prColor = (state?: State | null) => prTone(state ?? 'unknown');
export const checksTone = (checks: 'passed' | 'pending' | 'failed'): PrTone => ({ passed: 'passed', pending: 'running', failed: 'failing' } as const)[checks];
export const PR_ICON: Record<State, IconComponent> = { open: GitPullRequest, draft: GitPullRequestDraft, merged: GitMerge, closed: GitPullRequestClosed };

export const prChipStyle = (tone: PrTone): CSSProperties => ({ color: PR_HUE[tone][0], background: PR_HUE[tone][1] });

const PR_BADGE = 'inline-flex h-[18px] shrink-0 items-center gap-1 rounded-inner px-1.5 text-micro leading-none font-medium whitespace-nowrap';

export function PrFlag({ tone, children, className }: { tone: PrTone; children: ReactNode; className?: string }) {
	return <span className={cn(PR_BADGE, className)} style={prChipStyle(tone)}>{children}</span>;
}

/** State remains visible even when checks or conflicts need attention. */
export function prSummary(thread: Pick<Session, 'prUrl' | 'pullRequest'>): string | null {
	if (!thread.prUrl) return null;
	const pr = thread.pullRequest;
	const name = `#${prNumber(thread.prUrl) ?? '?'}`;
	if (!pr) return `${name} · status unknown`;
	const details = pr.state === 'merged' || pr.state === 'closed' ? [] : [pr.conflicts ? 'merge conflicts' : null, pr.checks === 'failed' ? 'checks failing' : pr.checks === 'pending' ? 'checks running' : pr.checks === 'passed' ? 'checks pass' : null, pr.approved ? 'approved' : null].filter(Boolean);
	return `${name} ${pr.state}${details.length ? ` · ${details.join(' · ')}` : ''}`;
}

/** Compact, consistent PR identity; link only where it is not inside another interactive control. */
export function PrStatus({ thread, link = false, full = false, showConflicts = true, showFailing = true, className }: { thread: Pick<Session, 'prUrl' | 'pullRequest'>; link?: boolean; full?: boolean; showConflicts?: boolean; showFailing?: boolean; className?: string }) {
	if (!thread.prUrl) return null;
	const summary = prSummary(thread)!;
	const pr = thread.pullRequest;
	const active = pr && (pr.state === 'open' || pr.state === 'draft');
	const visible = full && pr?.state !== 'merged' ? summary : `#${prNumber(thread.prUrl) ?? '?'}`;
	const content = <><Icon icon={PR_ICON[pr?.state ?? 'open']} size={11} /><span>{visible}</span>{!full && active && showConflicts && pr.conflicts ? <span style={{ color: prTone('conflicts') }}>Conflicts</span> : null}{!full && active && showFailing && pr.checks === 'failed' ? <span style={{ color: prTone('failing') }}>Checks failing</span> : null}</>;
	const props = { title: summary, 'aria-label': `Pull request ${summary}`, className: cn('in-num outline-none focus-visible:shadow-(--focus)', PR_BADGE, link && 'hover:brightness-125', className), style: prChipStyle(pr?.state ?? 'unknown') };
	return link ? <a {...props} href={thread.prUrl} target="_blank" rel="noreferrer">{content}</a> : <span {...props}>{content}</span>;
}
