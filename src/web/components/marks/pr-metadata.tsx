import { useQuery } from '@tanstack/react-query';
import { CircleCheck, CircleDashed, CircleX, GitBranch } from '@/lib/icons';
import { Icon } from '@/components/kit/signal';
import { checksTone, prNumber, prTone } from '@/components/marks/pr-status';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { api } from '@/lib/api';
import type { Session } from '@/lib/api/sessions';
import { cn } from '@/lib/utils';

/** Focusable text, not a button: inspecting a branch does not perform an action. */
function BranchName({ name, kind }: { name: string; kind: 'Source' | 'Target' }) {
	return <Tooltip>
		<TooltipTrigger asChild><span tabIndex={0} aria-label={`${kind} branch: ${name}`} className="min-w-0 truncate rounded-mark focus-visible:shadow-(--focus)">{name}</span></TooltipTrigger>
		<TooltipContent sideOffset={5} className="z-[60] max-w-[min(24rem,calc(100vw-24px))] break-all">{name}</TooltipContent>
	</Tooltip>;
}

/** Branches and diff come from the host for this exact PR, including older PRs.
 * Compact is for constrained metadata rows outside links; its branches are focusable.
 */
export function PrMetadata({ sessionId, url, enabled = true, compact = false }: { sessionId: string; url: string; enabled?: boolean; compact?: boolean }) {
	const number = Number(prNumber(url));
	const detail = useQuery({ queryKey: ['pr-metadata', sessionId, number], queryFn: () => api.pullMetadata(sessionId, number), enabled: enabled && number > 0, staleTime: 60_000, retry: false }).data;
	if (!detail || detail.url !== url) return null;
	return (
		<span className={cn('inline-flex min-w-0 items-center gap-x-2 gap-y-1 text-small leading-[16px] text-(--text-3)', compact ? 'flex-1' : 'flex-wrap')}>
			{compact ? (
				// Intrinsic tracks let a short branch keep its natural width while the
				// longer branch uses the remaining space; both can still truncate.
				<span className="grid min-w-0 flex-1 grid-cols-[minmax(0,max-content)_max-content_minmax(0,max-content)] items-center gap-1">
					<BranchName name={detail.headBranch || 'Unknown source'} kind="Source" />
					<span aria-hidden="true">→</span>
					<BranchName name={detail.baseBranch || 'Unknown target'} kind="Target" />
				</span>
			) : <span className="inline-flex min-w-0 items-center gap-1" title={`${detail.headBranch} → ${detail.baseBranch}`}><Icon icon={GitBranch} size={11} /><span className="truncate">{detail.headBranch} → {detail.baseBranch}</span></span>}
			<span className="in-num shrink-0 whitespace-nowrap" aria-label={`${detail.additions} additions, ${detail.deletions} deletions`}><span className="text-(--ok)">+{detail.additions}</span> <span className="text-(--bad)">−{detail.deletions}</span></span>
		</span>
	);
}

/** Checks are a separate status, never part of the PR identity or shown after merge. */
export function PrChecks({ pull }: { pull: Session['pullRequest'] }) {
	if ((pull?.state !== 'open' && pull?.state !== 'draft') || !pull.checks) return null;
	const checks = {
		passed: { icon: CircleCheck, label: 'Checks passed' },
		failed: { icon: CircleX, label: 'Checks failing' },
		pending: { icon: CircleDashed, label: 'Checks running' },
	} as const;
	const check = checks[pull.checks];
	const failing = pull.runs.filter((run) => run.status === 'failed').length;
	return <span className="inline-flex shrink-0 items-center gap-1 text-small" style={{ color: prTone(checksTone(pull.checks)) }}><Icon icon={check.icon} size={11} />{failing ? `${failing} failing` : check.label}</span>;
}
