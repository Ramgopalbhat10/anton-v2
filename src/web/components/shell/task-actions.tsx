import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useParams } from '@tanstack/react-router';
import { CircleCheck, Copy, FolderKanban, FolderMinus, GitBranch, GitPullRequest, History, MoreHorizontal, Pencil, Pin, PinOff, RotateCcw, ScanSearch, Settings, Square, Trash2 } from '@/lib/icons';
import { useState } from 'react';
import { PrStatus } from '@/components/marks/pr-status';
import { ProjectIcon } from '@/components/marks/project-icon';
import { Icon, IconBtn, Menu, MenuContent, MenuItem, MenuSeparator, MenuSub, MenuSubContent, MenuSubTrigger, MenuTrigger } from '@/components/kit/signal';
import { isLive } from '@/components/marks/task-status';
import { api } from '@/lib/api';
import { branchLabel, isChat, type Session } from '@/lib/api/sessions';
import { dollars, tokens } from '@/lib/format';
import { useSpaces } from '@/lib/spaces';
import { cn } from '@/lib/utils';
import { useModelName } from '@/lib/models';
import { deleteInBackground } from '@/lib/deleting';

export function PullRequestChip({ session }: { session: Session }) {
	const pull = useQuery({ queryKey: ['pull-request', session.id, session.prUrl], queryFn: () => api.pullRequest(session.id), enabled: Boolean(session.prUrl), staleTime: 60_000 });
	const state = pull.data?.state;
	const snapshot = session.pullRequest;
	const pullRequest = state ? { ...(snapshot ?? { checks: null, runs: [] }), state } : snapshot;
	return <PrStatus thread={{ prUrl: session.prUrl, pullRequest }} link showConflicts={false} showFailing={false} />;
}

function mergeSession(queryClient: ReturnType<typeof useQueryClient>, id: string, patch: Partial<Session>) {
	queryClient.setQueryData<Session>(['session', id], (current) => (current ? { ...current, ...patch } : current));
	queryClient.setQueryData<{ sessions: Session[] }>(['sessions'], (current) =>
		current && { ...current, sessions: current.sessions.map((task) => (task.id === id ? { ...task, ...patch } : task)) },
	);
}

export function optimisticStopSandboxes(queryClient: ReturnType<typeof useQueryClient>, ids: string[] | 'all') {
	void queryClient.cancelQueries({ queryKey: ['sessions'] });
	void queryClient.cancelQueries({ queryKey: ['compute'] });
	if (Array.isArray(ids)) for (const id of ids) void queryClient.cancelQueries({ queryKey: ['session', id] });
	const prevList = queryClient.getQueryData<{ sessions: Session[] }>(['sessions']);
	const prevCompute = queryClient.getQueryData<{ running?: Array<{ id: string }> }>(['compute']);
	const targetIds = Array.isArray(ids) ? ids : (prevList?.sessions.filter(isLive).map((task) => task.id) ?? []);
	const idSet = new Set(targetIds);
	const prevSessions = new Map<string, Session | undefined>(targetIds.map((id) => [id, queryClient.getQueryData<Session>(['session', id])]));
	for (const id of targetIds) {
		queryClient.setQueryData<Session>(['session', id], (current) => (current ? { ...current, status: 'stopped', working: false } : current));
	}
	queryClient.setQueryData<{ sessions: Session[] }>(['sessions'], (current) =>
		current && {
			...current,
			sessions: current.sessions.map((task) => (ids === 'all' ? isLive(task) : idSet.has(task.id)) ? { ...task, status: 'stopped', working: false } : task),
		},
	);
	queryClient.setQueryData<{ running?: Array<{ id: string }> }>(['compute'], (current) =>
		current?.running ? { ...current, running: ids === 'all' ? [] : current.running.filter((task) => !idSet.has(task.id)) } : current,
	);
	return () => {
		if (prevList !== undefined) queryClient.setQueryData(['sessions'], prevList);
		if (prevCompute !== undefined) queryClient.setQueryData(['compute'], prevCompute);
		for (const [id, snapshot] of prevSessions) {
			if (snapshot !== undefined) queryClient.setQueryData(['session', id], snapshot);
		}
	};
}

function useRename(session: Session) {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: (title: string) => api.editSession(session.id, { title }),
		onMutate: async (title) => {
			await Promise.all([queryClient.cancelQueries({ queryKey: ['session', session.id] }), queryClient.cancelQueries({ queryKey: ['sessions'] })]);
			const prevSession = queryClient.getQueryData<Session>(['session', session.id]);
			const prevList = queryClient.getQueryData<{ sessions: Session[] }>(['sessions']);
			mergeSession(queryClient, session.id, { title });
			return { prevSession, prevList };
		},
		onError: (_, __, context) => {
			if (!context) return;
			if (context.prevSession !== undefined) queryClient.setQueryData(['session', session.id], context.prevSession);
			if (context.prevList !== undefined) queryClient.setQueryData(['sessions'], context.prevList);
		},
		onSuccess: (updated) => mergeSession(queryClient, updated.id, updated),
	});
}

export function TitleInput({ session, onDone, className }: { session: Session; onDone: () => void; className?: string }) {
	const rename = useRename(session);
	const save = (value: string) => {
		onDone();
		if (value.trim() && value.trim() !== session.title) rename.mutate(value.trim());
	};
	return (
		<input
			autoFocus
			defaultValue={session.title}
			maxLength={200}
			aria-label="Task title"
			onFocus={(event) => event.currentTarget.select()}
			onBlur={(event) => save(event.currentTarget.value)}
			onKeyDown={(event) => {
				if (event.key === 'Enter') save(event.currentTarget.value);
				if (event.key === 'Escape') onDone();
			}}
			className={cn('h-7 rounded-control bg-(--bg-surface) px-2 text-body text-(--text) outline-none focus-visible:shadow-(--focus)', className)}
		/>
	);
}

export function TaskTitle({ session, editing, onEditingChange }: { session?: Session; editing: boolean; onEditingChange: (next: boolean) => void }) {
	if (editing && session) return <TitleInput session={session} onDone={() => onEditingChange(false)} className="min-w-[100px] flex-auto font-medium" />;
	return (
		<button
			type="button"
			onClick={() => session && onEditingChange(true)}
			title="Rename task"
			className="min-w-[60px] flex-initial truncate rounded-inner text-left text-body font-medium text-(--text) outline-none focus-visible:shadow-(--focus)"
		>
			{session?.title ?? 'Task'}
		</button>
	);
}

export function usePin(session: Session) {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: () => api.editSession(session.id, { pinned: !session.pinnedAt }),
		onMutate: async () => {
			await Promise.all([queryClient.cancelQueries({ queryKey: ['session', session.id] }), queryClient.cancelQueries({ queryKey: ['sessions'] })]);
			const prevSession = queryClient.getQueryData<Session>(['session', session.id]);
			const prevList = queryClient.getQueryData<{ sessions: Session[] }>(['sessions']);
			mergeSession(queryClient, session.id, { pinnedAt: session.pinnedAt ? null : new Date().toISOString() });
			return { prevSession, prevList };
		},
		onError: (_, __, context) => {
			if (!context) return;
			if (context.prevSession !== undefined) queryClient.setQueryData(['session', session.id], context.prevSession);
			if (context.prevList !== undefined) queryClient.setQueryData(['sessions'], context.prevList);
		},
		onSuccess: (updated) => mergeSession(queryClient, updated.id, updated),
	});
}

export function useFork(session: Session) {
	const queryClient = useQueryClient();
	const navigate = useNavigate();
	return useMutation({
		mutationFn: () => api.forkSession(session.id),
		onSuccess: (fork) => {
			void queryClient.invalidateQueries({ queryKey: ['sessions'] });
			void navigate({ to: '/agents/$sessionId', params: { sessionId: fork.id }, search: { app: 'code' } });
		},
	});
}

export function useRewind(session: Session) {
	const navigate = useNavigate();
	return () => void navigate({ to: '/agents/$sessionId', params: { sessionId: session.id }, search: { app: 'code', panel: 'History' } });
}

const taskLink = (session: Session) => new URL(session.spaceId ? `/projects/${session.spaceId}/threads/${session.id}` : `/agents/${session.id}`, window.location.origin).href;

function ProjectItems({ session }: { session: Session }) {
	const queryClient = useQueryClient();
	const navigate = useNavigate();
	const params = useParams({ strict: false }) as { sessionId?: string; threadId?: string };
	const spaces = useSpaces();
	const move = useMutation({
		mutationFn: (spaceId: string | null) => api.editSession(session.id, { spaceId }),
		onMutate: async (spaceId) => {
			await Promise.all([queryClient.cancelQueries({ queryKey: ['session', session.id] }), queryClient.cancelQueries({ queryKey: ['sessions'] })]);
			const prevSession = queryClient.getQueryData<Session>(['session', session.id]);
			const prevList = queryClient.getQueryData<{ sessions: Session[] }>(['sessions']);
			mergeSession(queryClient, session.id, { spaceId });
			return { prevSession, prevList };
		},
		onError: (_, __, context) => {
			if (!context) return;
			if (context.prevSession !== undefined) queryClient.setQueryData(['session', session.id], context.prevSession);
			if (context.prevList !== undefined) queryClient.setQueryData(['sessions'], context.prevList);
		},
		onSuccess: (updated, spaceId) => {
			mergeSession(queryClient, updated.id, updated);
			void queryClient.invalidateQueries({ queryKey: ['spaces'] });
			const here = params.sessionId === session.id || params.threadId === session.id;
			if (!here) return;
			if (spaceId) void navigate({ to: '/projects/$spaceId/threads/$threadId', params: { spaceId, threadId: session.id } });
			else void navigate({ to: '/agents/$sessionId', params: { sessionId: session.id }, search: { app: 'code' } });
		},
	});
	const resolve = useMutation({
		mutationFn: (resolved: boolean) => api.editSession(session.id, { resolved }),
		onMutate: async (resolved) => {
			await Promise.all([queryClient.cancelQueries({ queryKey: ['session', session.id] }), queryClient.cancelQueries({ queryKey: ['sessions'] })]);
			const prevSession = queryClient.getQueryData<Session>(['session', session.id]);
			const prevList = queryClient.getQueryData<{ sessions: Session[] }>(['sessions']);
			mergeSession(queryClient, session.id, {
				resolvedAt: resolved ? new Date().toISOString() : null,
				...(session.threadState ? { threadState: resolved ? 'resolved' : session.working ? 'working' : 'waiting' } : {}),
			});
			return { prevSession, prevList };
		},
		onError: (_, __, context) => {
			if (!context) return;
			if (context.prevSession !== undefined) queryClient.setQueryData(['session', session.id], context.prevSession);
			if (context.prevList !== undefined) queryClient.setQueryData(['sessions'], context.prevList);
		},
		onSuccess: (updated) => {
			mergeSession(queryClient, updated.id, updated);
			void queryClient.invalidateQueries({ queryKey: ['spaces'] });
		},
	});
	const others = (spaces.data?.spaces ?? []).filter((space) => space.id !== session.spaceId && space.state !== 'archived');
	return (
		<>
			<MenuItem icon={session.resolvedAt ? RotateCcw : CircleCheck} disabled={resolve.isPending} onSelect={() => resolve.mutate(!session.resolvedAt)}>
				{session.resolvedAt ? (session.spaceId ? 'Reopen thread' : 'Reopen') : 'Mark done'}
			</MenuItem>
			{/* A task's repository joins the project's; a chat stays a chat, as threads of a project without repositories are. */}
			{others.length ? (
				<MenuSub>
					<MenuSubTrigger icon={FolderKanban}>{session.spaceId ? 'Move to another project' : 'Move to project'}</MenuSubTrigger>
					<MenuSubContent>
						{others.map((space) => (
							<MenuItem key={space.id} onSelect={() => move.mutate(space.id)}>
								<span className="flex min-w-0 items-center gap-2">
									<ProjectIcon value={space.icon} name={space.name} size={14} />
									<span className="truncate">{space.name}</span>
								</span>
							</MenuItem>
						))}
					</MenuSubContent>
				</MenuSub>
			) : null}
			{session.spaceId ? (
				<MenuItem icon={FolderMinus} disabled={move.isPending} onSelect={() => move.mutate(null)}>
					Remove from project
				</MenuItem>
			) : null}
		</>
	);
}

function TaskFacts({ session }: { session: Session }) {
	const { inputTokens, outputTokens, cost } = session.usage;
	const modelName = useModelName();
	const facts: Array<[string, string]> = [
		['Spend', inputTokens + outputTokens > 0 ? `${dollars(cost)} · ${tokens(inputTokens + outputTokens)}` : dollars(cost)],
		['Model', modelName(session.model)],
		[isChat(session) ? 'Sandbox' : 'Branch', branchLabel(session)],
	];
	return (
		<div className="flex max-w-[260px] flex-col gap-1 px-2 pt-1 pb-1.5 text-micro">
			{facts.map(([label, value]) => (
				<div key={label} className="flex items-center gap-3">
					<span className="shrink-0 text-(--text-3)">{label}</span>
					<span className="min-w-0 flex-1 truncate text-right text-(--text-2)" title={value}>
						{value}
					</span>
				</div>
			))}
		</div>
	);
}

/** Delete asks twice inside the menu, so a stray click never loses a task. */
export function TaskMenu({
	session,
	onRename,
	onAskForPullRequest,
	onOpenChange,
	size = 'sm',
	side = 'bottom',
}: {
	session: Session;
	onRename: () => void;
	/** Only where the task's agent is open, as it asks the agent in the thread. */
	onAskForPullRequest?: () => void;
	onOpenChange?: (open: boolean) => void;
	size?: 'xs' | 'sm';
	side?: 'bottom' | 'right';
}) {
	const queryClient = useQueryClient();
	const navigate = useNavigate();
	const params = useParams({ strict: false }) as { sessionId?: string; threadId?: string };
	const [confirming, setConfirming] = useState(false);
	const [copied, setCopied] = useState(false);
	const repoId = session.projectId;
	const refresh = () => void queryClient.invalidateQueries({ queryKey: ['sessions'] });
	const stop = useMutation({
		mutationFn: () => api.stopSession(session.id),
		onMutate: () => optimisticStopSandboxes(queryClient, [session.id]),
		onError: (_, __, rollback) => rollback?.(),
		onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['compute'] }),
	});
	const review = useMutation({ mutationFn: () => api.reviewPullRequest(session.id), onSuccess: refresh });
	const pin = usePin(session);
	const fork = useFork(session);
	const rewind = useRewind(session);
	// It leaves the lists at once and a notice follows the delete, which takes a while: it stops the sandbox and keeps the files first.
	const remove = () => {
		if (params.threadId === session.id && session.spaceId) void navigate({ to: '/projects/$spaceId', params: { spaceId: session.spaceId } });
		else if (params.sessionId === session.id) void navigate({ to: '/' });
		deleteInBackground(queryClient, session, async () => {
			if (session.working) await api.stopAgent(session.id).catch(() => undefined);
			await api.deleteSession(session.id);
		});
	};
	const thread = Boolean(session.spaceId);
	// As in Claude's projects, a resolved thread is the project's record: it is reopened before it can go.
	const locked = thread && Boolean(session.resolvedAt);

	return (
		<Menu
			onOpenChange={(open) => {
				onOpenChange?.(open);
				if (open) return;
				setConfirming(false);
				setCopied(false);
				review.reset();
			}}
		>
			<MenuTrigger asChild>
				<IconBtn icon={MoreHorizontal} size={size} label="Task actions" />
			</MenuTrigger>
			<MenuContent side={side} align={side === 'right' ? 'start' : 'end'} sideOffset={side === 'right' ? 6 : 4}>
				<MenuItem icon={Pencil} onSelect={onRename}>
					Rename
				</MenuItem>
				{/* Stays open, so it can say the link was copied. */}
				<MenuItem
					icon={Copy}
					onSelect={(event) => {
						event.preventDefault();
						void navigator.clipboard?.writeText(taskLink(session)).then(() => setCopied(true));
					}}
				>
					{copied ? 'Link copied' : 'Copy task link'}
				</MenuItem>
				<MenuItem icon={session.pinnedAt ? PinOff : Pin} onSelect={() => pin.mutate()} disabled={pin.isPending}>
					{session.pinnedAt ? 'Unpin' : 'Pin to top'}
				</MenuItem>
				<MenuSeparator />
				{session.checkpointAt ? (
					<MenuItem icon={History} onSelect={rewind}>
						Rewind to a checkpoint
					</MenuItem>
				) : null}
				<MenuItem icon={GitBranch} onSelect={() => fork.mutate()} disabled={fork.isPending}>
					Fork into a new task
				</MenuItem>
				<ProjectItems session={session} />
				<MenuSeparator />
				{onAskForPullRequest && !isChat(session) ? (
					<MenuItem icon={GitPullRequest} onSelect={onAskForPullRequest}>
						{session.prUrl ? 'Update the pull request' : 'Open a pull request'}
					</MenuItem>
				) : null}
				{session.prUrl ? (
					// Stays open, so it can say the review started or why it could not.
					<MenuItem
						icon={ScanSearch}
						disabled={review.isPending || review.isSuccess || session.working}
						onSelect={(event) => {
							event.preventDefault();
							review.mutate();
						}}
					>
						{review.isPending ? 'Starting the review…' : review.isSuccess ? 'Reviewing; it comments on GitHub' : review.isError ? review.error.message : 'Review the pull request'}
					</MenuItem>
				) : null}
				{repoId ? (
					<MenuItem icon={Settings} onSelect={() => void navigate({ to: '/settings/repos/$projectId', params: { projectId: repoId } })}>
						Repository settings
					</MenuItem>
				) : null}
				{isLive(session) ? (
					<MenuItem icon={Square} onSelect={() => stop.mutate()} disabled={stop.isPending}>
						Stop sandbox
					</MenuItem>
				) : null}
				{/* Without any of the items above, one rule is enough. */}
				{(onAskForPullRequest && !isChat(session)) || session.prUrl || repoId || isLive(session) ? <MenuSeparator /> : null}
				<MenuItem
					icon={Trash2}
					className="sg-menu-item--destructive"
					disabled={locked}
					hint={locked ? 'Reopen first' : undefined}
					onSelect={(event) => {
						if (!confirming) {
							event.preventDefault();
							setConfirming(true);
							return;
						}
						remove();
					}}
				>
					{confirming ? 'Click again to delete' : thread ? 'Delete thread' : 'Delete task'}
				</MenuItem>
				{confirming && thread ? <div className="max-w-[240px] px-2 pb-1 text-micro leading-[15px] text-(--text-3)">Its files stay in the project Library, in a folder named for it.</div> : null}
				<MenuSeparator />
				<TaskFacts session={session} />
			</MenuContent>
		</Menu>
	);
}
