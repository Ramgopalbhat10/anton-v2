import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Check, ChevronDown, CircleAlert, CircleCheck, CircleDot, GitMerge, GitPullRequestClosed, Loader, RefreshCw } from '@/lib/icons';
import { type ReactNode, useEffect, useState } from 'react';
import { Btn, Icon, IconBtn, Menu, MenuContent, MenuItem, MenuLabel, MenuTrigger } from '@/components/kit/signal';
import { api } from '@/lib/api';
import type { CheckRun, PullRequestDetail } from '@/lib/api/workspace';
import { age } from '@/lib/format';
import { prNumber, prTone } from '@/components/marks/pr-status';
import { taskQueries } from '@/lib/task-queries';

function checksPhrase(checks: CheckRun[]): string {
	const count = (status: CheckRun['status']) => checks.filter((check) => check.status === status).length;
	const parts = [
		count('failed') ? `${count('failed')} failing` : null,
		count('pending') ? `${count('pending')} running` : null,
		count('passed') ? `${count('passed')} passing` : null,
	].filter(Boolean);
	return parts.length ? parts.join(', ') : 'No checks';
}

type MergeMethod = 'squash' | 'merge' | 'rebase';
const mergeLabel: Record<MergeMethod, string> = { squash: 'Squash and merge', merge: 'Create a merge commit', rebase: 'Rebase and merge' };

function MergeMethodMenu({ method, onChange, disabled }: { method: MergeMethod; onChange: (method: MergeMethod) => void; disabled?: boolean }) {
	return <Menu><MenuTrigger asChild><IconBtn icon={ChevronDown} size="sm" variant="secondary" label="Merge method" disabled={disabled} className="rounded-l-none border-l-0" /></MenuTrigger>
		<MenuContent align="end" className="w-[240px]"><MenuLabel>Merge method</MenuLabel>
			{(['squash', 'merge', 'rebase'] as const).map((option) => <MenuItem key={option} checked={method === option} onSelect={() => onChange(option)}>{mergeLabel[option]}</MenuItem>)}
		</MenuContent></Menu>;
}

function blocker(pull: PullRequestDetail) {
	if (pull.draft) return 'A draft cannot be merged; mark it ready on GitHub first.';
	return pull.mergeable === false ? `It has conflicts with ${pull.baseBranch}; ask the agent to fix them.` : null;
}

/** Only fetch the full PR when the user asks to merge, not on every reply or agent step. */
export function ChatMerge({ sessionId, url, conflictBase }: { sessionId: string; url: string; conflictBase?: string }) {
	const queryClient = useQueryClient();
	const [method, setMethod] = useState<MergeMethod>('squash');
	const [touch, setTouch] = useState(false);
	const merge = useMergePull(sessionId, method);
	const load = useMutation({
		mutationFn: async (intent: 'merge' | 'refresh') => {
			const number = Number(prNumber(url));
			if (!number) throw new Error('This pull request cannot be merged here.');
			const key = taskQueries.session(sessionId).queryKey;
			const revision = queryClient.getQueryState(key)?.dataUpdateCount;
			const list = await queryClient.fetchQuery({ ...taskQueries.pulls(sessionId), staleTime: 0 });
			if (!list.pulls.some((item) => item.number === number && item.url === url)) throw new Error('This pull request is not recorded for this task. Open it on GitHub to merge.');
			const pull = await queryClient.fetchQuery({ queryKey: ['pull', sessionId, number], queryFn: () => api.pull(sessionId, number), staleTime: 0 });
			if (pull.url !== url) throw new Error('This pull request could not be verified.');
			// A refresh may clear the conflict it saw, never a session update that arrived during the read.
			if (intent === 'refresh' && pull.mergeable === true && revision === queryClient.getQueryState(key)?.dataUpdateCount) {
				queryClient.setQueryData(key, (task) => task?.prUrl === url && task.pullRequest?.conflicts
					? { ...task, pullRequest: { ...task.pullRequest, conflicts: false } } : undefined);
			}
			return pull;
		},
	});
	const { reset, variables } = load;
	useEffect(() => {
		if (conflictBase && variables === 'merge') reset();
	}, [conflictBase, variables, reset]);
	const pull = merge.data ?? load.data;
	if (pull?.state === 'merged' || pull?.state === 'closed') return <MergeResult pull={pull} />;
	const pending = merge.isPending ? 'Merging…' : load.isPending ? 'Checking pull request…' : null;
	const error = merge.error ?? load.error;
	const conflict = !error && (Boolean(conflictBase) || (!pull?.draft && pull?.mergeable === false));
	const problem = error?.message ?? (conflictBase ? `Conflicts with ${conflictBase}. Ask Anton to fix them.` : pull && blocker(pull));
	const confirming = !pending && !problem && pull !== undefined && variables === 'merge';
	const label = pending ?? (problem ? 'Refresh' : confirming ? 'Click again to merge' : mergeLabel[method]);
	const cancel = () => { if (variables === 'merge' && !problem && !merge.isPending) reset(); };
	return <>
		<div className="absolute top-2.5 right-3.5 flex items-center">
			<IconBtn size="sm" variant={confirming ? 'primary' : 'secondary'} label={label}
				icon={pending ? Loader : problem ? RefreshCw : confirming ? Check : GitMerge}
				aria-disabled={Boolean(pending)} className={problem ? undefined : 'rounded-r-none motion-safe:aria-disabled:[&_svg]:animate-spin'}
				onPointerDown={(event) => {
					if (!confirming && !pending) setTouch(event.pointerType === 'touch');
				}}
				onClick={(event) => {
					if (pending) return;
					if (confirming) return merge.mutate(pull);
					if (!problem) event.currentTarget.focus();
					merge.reset();
					load.mutate(problem ? 'refresh' : 'merge');
				}}
				onBlur={cancel}
				onKeyDown={(event) => {
					if (!confirming && (event.key === 'Enter' || event.key === ' ')) setTouch(false);
					if (confirming && event.key === 'Escape') {
						event.stopPropagation();
						cancel();
					}
				}} />
			{!problem && <MergeMethodMenu method={method} onChange={(next) => { cancel(); setMethod(next); }} disabled={Boolean(pending)} />}
		</div>
		{confirming && touch && <span className="text-(--text)">Confirm {method === 'merge' ? 'merge commit' : mergeLabel[method].toLowerCase()}</span>}
		{problem && <span role="alert" className="inline-flex min-w-0 items-start gap-1.5 wrap-anywhere" style={{ color: prTone(conflict ? 'conflicts' : 'failing') }}><Icon icon={CircleAlert} size={13} className="mt-0.5" />{problem}</span>}
	</>;
}

const uncertainMerge = (error: Error | null) => error?.message.includes('Merged, but the pull request could not be read back');

function useMergePull(sessionId: string, method: MergeMethod, disarm?: () => void) {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: (pull: PullRequestDetail) => api.mergePull(sessionId, pull.number, { method, sha: pull.headSha }),
		onSuccess: (merged, pull) => {
			disarm?.();
			queryClient.setQueryData(['pull', sessionId, pull.number], merged);
			void queryClient.invalidateQueries({ queryKey: ['pulls', sessionId] });
			void queryClient.invalidateQueries({ queryKey: ['session', sessionId] });
			void queryClient.invalidateQueries({ queryKey: ['changes', sessionId] });
			void queryClient.invalidateQueries({ queryKey: ['sessions'] });
		},
		onError: (error, pull) => {
			if (uncertainMerge(error)) {
				disarm?.();
				void queryClient.invalidateQueries({ queryKey: ['pull', sessionId, pull.number] });
				void queryClient.invalidateQueries({ queryKey: ['session', sessionId] });
				void queryClient.invalidateQueries({ queryKey: ['pulls', sessionId] });
			}
		},
	});
}

function MergeResult({ pull }: { pull: PullRequestDetail }) {
	return <span className="text-small text-(--text-2)">{pull.state === 'merged' ? `Merged${pull.mergedBy ? ` by ${pull.mergedBy}` : ''}` : 'Closed without merging'}</span>;
}

/** Merge squashes by default, after a second click, since a merge cannot be undone. */
export function MergeBox({ sessionId, pull, ownWork, compact = false }: { sessionId: string; pull: PullRequestDetail; ownWork: boolean; compact?: boolean }) {
	const [method, setMethod] = useState<MergeMethod>('squash');
	const [confirming, setConfirming] = useState(false);
	const merge = useMergePull(sessionId, method, () => setConfirming(false));
	const uncertain = uncertainMerge(merge.error);
	if (compact && (pull.state === 'merged' || pull.state === 'closed')) return <MergeResult pull={pull} />;
	if (pull.state === 'merged') {
		return (
			<Box tone="merged" icon={GitMerge} title={`Merged${pull.mergedBy ? ` by ${pull.mergedBy}` : ''}${pull.mergedAt ? ` ${age(pull.mergedAt)} ago` : ''}`}>
				{pull.headBranch} went into {pull.baseBranch}.
			</Box>
		);
	}
	if (pull.state === 'closed') {
		return (
			<Box tone="closed" icon={GitPullRequestClosed} title="Closed without merging">
				{pull.closedAt ? `Closed ${age(pull.closedAt)} ago.` : 'It was closed on GitHub.'}
			</Box>
		);
	}
	const failing = pull.checks.some((check) => check.status === 'failed');
	const running = pull.checks.some((check) => check.status === 'pending');
	const blocked = uncertain ? 'Merge may have succeeded; refresh the pull request before trying again.' : blocker(pull) ?? (!ownWork ? "This thread reviews someone else's pull request; merge it on GitHub." : null);
	const label = mergeLabel[method];
	const problem = merge.isError ? merge.error.message : blocked;
	const onClick = () => confirming ? merge.mutate(pull) : setConfirming(true);
	const onBlur = () => setConfirming(false);
	const onChange = (next: MergeMethod) => { setMethod(next); setConfirming(false); };
	const action = (
		<div className="flex shrink-0 items-center">
			<Btn size="sm" variant={confirming ? 'primary' : 'secondary'} icon={GitMerge}
				disabled={Boolean(blocked) || merge.isPending}
				onClick={onClick} onBlur={onBlur} className="rounded-r-none">
				{merge.isPending ? 'Merging…' : confirming ? 'Click again to merge' : label}
			</Btn>
			<MergeMethodMenu method={method} onChange={onChange} disabled={Boolean(blocked) || merge.isPending} />
		</div>
	);
	if (compact) return <div className="flex min-w-0 flex-col items-start gap-1">{action}{problem ? <span role="alert" className="max-w-[280px] text-small text-(--bad)">{problem}</span> : null}</div>;
	return (
		<Box tone={pull.draft ? 'draft' : pull.mergeable === false ? 'conflicts' : blocked ? 'neutral' : failing ? 'failing' : running ? 'running' : 'ready'} icon={blocked || failing ? CircleAlert : running ? CircleDot : CircleCheck}
			title={blocked ? 'Not ready to merge' : failing ? 'Checks are failing' : running ? 'Checks are running' : 'Ready to merge'} action={action}>
			{merge.isError ? <span className="text-(--bad)">{merge.error.message}</span> : <>{blocked ?? checksPhrase(pull.checks)}{pull.approved ? ' · Approved' : ''}</>}
		</Box>
	);
}

const BOX_TONE = {
	ready: prTone('passed'),
	running: prTone('running'),
	conflicts: prTone('conflicts'),
	draft: prTone('draft'),
	neutral: prTone('unknown'),
	failing: prTone('failing'),
	merged: prTone('merged'),
	closed: prTone('closed'),
} as const;

function Box({ tone, icon, title, action, children }: { tone: keyof typeof BOX_TONE; icon: typeof GitMerge; title: string; action?: ReactNode; children: ReactNode }) {
	const color = BOX_TONE[tone];
	return (
		<div className="in-card flex-row flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2.5">
			<span className="inline-flex size-7 shrink-0 items-center justify-center" style={{ color }}>
				<Icon icon={icon} size={16} />
			</span>
			<div className="flex min-w-0 flex-1 flex-col">
				<span className="text-body leading-[18px] font-medium text-(--text)">{title}</span>
				<span className="text-small leading-[17px] text-(--text-3)">{children}</span>
			</div>
			{action}
		</div>
	);
}

