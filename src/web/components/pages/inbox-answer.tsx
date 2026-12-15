import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, ListChecks } from '@/lib/icons';
import { useId, useState } from 'react';
import { Markdown } from '@/components/content/markdown';
import { StatusDot } from '@/components/kit/instrument';
import { Badge, Btn, Icon, Spinner } from '@/components/kit/signal';
import { MailSendCard } from '@/components/thread/mail-card';
import { askOf } from '@/components/thread/reply-cards';
import { ToolApprovalCard } from '@/components/thread/tool-approval-card';
import { api } from '@/lib/api';
import type { AppNotification, NotificationsView } from '@/lib/api/notify';
import { taskQueries } from '@/lib/task-queries';
import { planReady } from '@/lib/task-view';
import { cn } from '@/lib/utils';

type HistoryPart = { type?: string; toolName?: string; input?: unknown; state?: string };
type HistoryMessage = { role?: string; parts?: HistoryPart[] };

/** The options of the question the task's last reply asked with the ask tool; null when it asked in prose. */
async function latestAsk(sessionId: string) {
	const response = await fetch(`/api/agents/coder/${encodeURIComponent(sessionId)}?view=history&turns=1`);
	if (!response.ok) return null;
	const { messages = [] } = (await response.json()) as { messages?: HistoryMessage[] };
	const reply = messages.findLast((message) => message.role === 'assistant');
	const part = reply?.parts?.findLast((each) => (each.type === 'dynamic-tool' && each.toolName === 'ask') || each.type === 'tool-ask');
	if (!part || part.state === 'output-error') return null;
	const ask = askOf(part.input);
	return ask.options.length ? ask : null;
}

export const answerable = (notification: AppNotification) =>
	Boolean(notification.sessionId) && (notification.kind === 'question' || notification.kind === 'plan' || notification.kind === 'approval');

/**
 * Answers what the picked row waits on without leaving the Inbox. The server sends it only while the task still waits on
 * this row (`answerNotification`), so an answer given in the thread meanwhile is never followed by a second one.
 */
export function InboxAnswer({ notification, onOpen }: { notification: AppNotification; onOpen: () => void }) {
	const sessionId = notification.sessionId!;
	const session = useQuery(taskQueries.session(sessionId));
	const task = session.data;
	const [sent, setSent] = useState<string | null>(null);
	const queryClient = useQueryClient();
	const answer = useMutation({
		mutationFn: (given: { text: string } | { approve: true; plan: string }) => api.answerNotification(notification.id, given),
		onSuccess: (view: NotificationsView, given) => {
			queryClient.setQueryData(['notifications'], view);
			setSent('approve' in given ? 'Approved. Anton is building it.' : 'Sent. Anton is working on it.');
		},
		// Refused or not, what the task waits on now is read again, so the pane shows where it is.
		onSettled: () => {
			void queryClient.invalidateQueries({ queryKey: ['session', sessionId] });
			void queryClient.invalidateQueries({ queryKey: ['notifications'] });
		},
	});

	if (sent) return <Note tone="success" text={sent} onOpen={onOpen} />;
	if (notification.kind === 'approval') return <Approvals sessionId={sessionId} onOpen={onOpen} />;
	if (!task) return session.isError ? null : <Spinner size={13} />;
	const waiting = notification.kind === 'question' ? Boolean(task.asking) && !task.working : planReady(task);
	if (!waiting) {
		return <Note text={task.working ? 'Anton is working on this task now.' : notification.kind === 'plan' ? 'This plan was already approved or changed.' : 'This question was already answered.'} onOpen={onOpen} />;
	}
	const error = answer.error ? <p role="alert" className="m-0 text-small text-(--bad)">{answer.error.message}</p> : null;
	if (notification.kind === 'plan') {
		return (
			<div className="flex flex-col gap-4">
				<div className="in-card overflow-hidden shadow-[inset_0_0_0_1px_var(--accent-line)]">
					<div className="flex h-10 items-center gap-2 border-b border-(--line) px-3">
						<Icon icon={ListChecks} size={14} className="text-(--text-3)" />
						<span className="text-body font-medium">Proposed plan</span>
						<span className="ml-auto">
							<Badge tone="accent">Proposed</Badge>
						</span>
					</div>
					<div className="px-3.5 pt-3 pb-3.5">
						<Markdown text={task.plan ?? ''} />
					</div>
				</div>
				<div className="flex flex-wrap items-center gap-2">
					<Btn variant="primary" icon={Check} disabled={answer.isPending} onClick={() => answer.mutate({ approve: true, plan: task.plan ?? '' })}>
						{answer.isPending && answer.variables && 'approve' in answer.variables ? 'Approving…' : 'Approve and build'}
					</Btn>
				</div>
				<AnswerField label="Ask for changes" placeholder="What should change in the plan?" submit="Send changes" busy={answer.isPending} onSend={(text) => answer.mutate({ text })} />
				{error}
			</div>
		);
	}
	return <Question sessionId={sessionId} notificationId={notification.id} busy={answer.isPending} onSend={(text) => answer.mutate({ text })} error={error} />;
}

function Question({ sessionId, notificationId, busy, onSend, error }: { sessionId: string; notificationId: string; busy: boolean; onSend: (text: string) => void; error: React.ReactNode }) {
	const ask = useQuery({ queryKey: ['inbox-ask', sessionId, notificationId], queryFn: () => latestAsk(sessionId), staleTime: Infinity });
	const options = ask.data?.options ?? [];
	return (
		<div className="flex flex-col gap-4">
			{options.length ? (
				<div role="group" aria-label="Answers Anton offered" className="flex flex-col gap-1">
					{options.map((option, index) => (
						<button
							key={option.label}
							type="button"
							disabled={busy}
							onClick={() => onSend(option.label)}
							className={cn(
								'flex min-h-9 items-center gap-2.5 rounded-control border border-(--line-strong) bg-(--bg-panel) px-2.5 py-1.5 text-left outline-none focus-visible:shadow-(--focus)',
								busy ? 'cursor-default opacity-55' : 'hover:bg-(--bg-hover)',
							)}
						>
							<span className="in-num inline-flex size-5 shrink-0 items-center justify-center rounded-control border border-(--line-strong) text-micro text-(--text-3)">{index + 1}</span>
							<span className="flex min-w-0 flex-1 flex-col">
								<span className="text-body leading-[18px] text-(--text)">{option.label}</span>
								{option.detail ? <span className="text-small leading-4 text-(--text-3)">{option.detail}</span> : null}
							</span>
							{index === ask.data?.recommended ? <Badge tone="accent">Recommended</Badge> : null}
						</button>
					))}
				</div>
			) : null}
			<AnswerField label={options.length ? 'Or write your own answer' : 'Your answer'} placeholder="Type your answer. Anton picks up from here." submit="Send answer" busy={busy} onSend={onSend} />
			{error}
		</div>
	);
}

function AnswerField({ label, placeholder, submit, busy, onSend }: { label: string; placeholder: string; submit: string; busy: boolean; onSend: (text: string) => void }) {
	const id = useId();
	const [draft, setDraft] = useState('');
	const send = () => {
		if (draft.trim() && !busy) onSend(draft.trim());
	};
	return (
		<form
			className="flex flex-col gap-2"
			onSubmit={(event) => {
				event.preventDefault();
				send();
			}}
		>
			<label htmlFor={id} className="text-small font-medium text-(--text-2)">
				{label}
			</label>
			<textarea
				id={id}
				rows={3}
				value={draft}
				onChange={(event) => setDraft(event.target.value)}
				onKeyDown={(event) => {
					if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
						event.preventDefault();
						send();
					}
				}}
				placeholder={placeholder}
				className="sg-field min-h-[72px] resize-y px-3 py-2 text-body leading-5"
			/>
			<div className="flex items-center gap-2">
				<Btn type="submit" variant="secondary" disabled={!draft.trim() || busy}>
					{submit}
				</Btn>
				<span className="hidden text-micro text-(--text-4) sm:inline">⌘↵ to send</span>
			</div>
		</form>
	);
}

/** Run, Send and Turn down go through the same cards as in the thread; the server tells the agent the answer. */
function Approvals({ sessionId, onOpen }: { sessionId: string; onOpen: () => void }) {
	const tools = useQuery(taskQueries.toolApprovals(sessionId));
	const mail = useQuery(taskQueries.mail(sessionId));
	if (tools.isPending || mail.isPending) return <Spinner size={13} />;
	const pendingTools = (tools.data?.approvals ?? []).filter((approval) => approval.state === 'pending');
	const pendingMail = (mail.data?.approvals ?? []).filter((approval) => approval.state === 'pending');
	if (!pendingTools.length && !pendingMail.length) return <Note text="Nothing here waits on you any more." onOpen={onOpen} />;
	return (
		<div className="flex flex-col gap-3">
			{pendingTools.map((approval) => (
				<ToolApprovalCard key={approval.id} sessionId={sessionId} approvalId={approval.id} />
			))}
			{pendingMail.map((approval) => (
				<MailSendCard key={approval.id} sessionId={sessionId} approvalId={approval.id} />
			))}
		</div>
	);
}

function Note({ text, tone, onOpen }: { text: string; tone?: 'success'; onOpen: () => void }) {
	return (
		<div role="status" className={cn('in-callout flex items-center gap-2.5 py-1.5 pr-1.5 pl-3', tone === 'success' && 'in-callout--accent')}>
			<StatusDot tone={tone === 'success' ? 'accent' : 'neutral'} />
			<span className="min-w-0 flex-1 text-body text-(--text)">{text}</span>
			<Btn size="sm" variant="ghost" onClick={onOpen}>
				Open thread
			</Btn>
		</div>
	);
}
