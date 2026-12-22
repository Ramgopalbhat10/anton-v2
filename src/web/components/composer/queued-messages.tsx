import { type KeyboardEvent, type PointerEvent, useRef, useState } from 'react';
import { ArrowUp, Paperclip, Pencil, Trash2 } from '@/lib/icons';
import { Icon, IconBtn, Spinner } from '@/components/kit/signal';
import { queueApi } from '@/lib/api/queue';
import { useQueueChange } from '@/lib/message-queue';
import { cn } from '@/lib/utils';
import type { MessageQueue, QueuedMessage } from '../../../core/queued-messages';

/** What the queue is waiting for, in the drawer's title. */
export function queueLine({ messages, held }: MessageQueue, busy: boolean, working: boolean): string {
	if (held === 'asked') return 'Anton asked you something first';
	if (held === 'stopped') return 'Waiting, as the reply was stopped';
	if (held === 'failed') return 'Waiting, as the last reply failed';
	if (held === 'unsent') return 'The next message needs you';
	if (busy) return messages.length > 1 ? 'Sent one at a time as each reply ends' : 'Sent when this reply ends';
	return working ? 'Sent once Anton is free' : 'Sending next';
}

/** Drawn here rather than in `lib/icons`, which the home page loads whole. */
const Grip = () => (
	<svg aria-hidden="true" className="icon" width="12" height="12" viewBox="0 0 24 24" fill="currentColor">
		{[5, 12, 19].flatMap((y) => [9, 15].map((x) => <circle key={`${x} ${y}`} cx={x} cy={y} r="1.75" />))}
	</svg>
);

const moved = (ids: string[], id: string, to: number) => {
	const rest = ids.filter((item) => item !== id);
	return [...rest.slice(0, to), id, ...rest.slice(to)];
};

export function QueuedMessages({ sessionId, messages, onEdit }: { sessionId: string; messages: QueuedMessage[]; onEdit: (message: QueuedMessage) => void }) {
	const change = useQueueChange(sessionId);
	const list = useRef<HTMLUListElement>(null);
	const [problem, setProblem] = useState<string | null>(null);
	/** The order while one is dragged, before it is let go. */
	const [drag, setDrag] = useState<{ id: string; ids: string[] } | null>(null);
	const run = (work: () => Promise<MessageQueue>) => {
		setProblem(null);
		return change(work).catch((error: unknown) => setProblem(error instanceof Error ? error.message : String(error)));
	};
	const ids = messages.map((message) => message.id);
	const byId = new Map(messages.map((message) => [message.id, message]));
	const shown = drag ? [...drag.ids.flatMap((id) => byId.get(id) ?? []), ...messages.filter((message) => !drag.ids.includes(message.id))] : messages;
	const reorder = (next: string[]) => {
		if (next.join() !== ids.join()) void run(() => queueApi.orderQueue(sessionId, next)).finally(() => setDrag(null));
		else setDrag(null);
	};
	const onMove = (event: PointerEvent) => {
		if (!drag) return;
		const rows = [...(list.current?.children ?? [])];
		const to = rows.findIndex((row) => event.clientY < row.getBoundingClientRect().bottom);
		const next = moved(drag.ids, drag.id, to === -1 ? rows.length - 1 : to);
		if (next.join() !== drag.ids.join()) setDrag({ ...drag, ids: next });
	};
	const onKey = (event: KeyboardEvent, id: string) => {
		const step = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0;
		if (!step) return;
		event.preventDefault();
		const to = ids.indexOf(id) + step;
		if (to >= 0 && to < ids.length) reorder(moved(ids, id, to));
	};
	return (
		<>
			{problem ? (
				<p role="alert" className="m-0 px-2 py-1 text-small text-(--bad)">
					{problem}
				</p>
			) : null}
			<ul ref={list} aria-label="Queued messages" className="m-0 flex list-none flex-col gap-px p-0">
				{shown.map((message) => {
					const label = message.text || message.files[0]?.name || message.message;
					const attached = message.files.length + message.images.length + (message.element ? 1 : 0);
					return (
						<li key={message.id} className={cn('rounded-control hover:bg-(--bg-hover)', drag?.id === message.id && 'bg-(--bg-hover)')}>
							<div className="flex min-h-8 items-center gap-1 pr-1">
								{messages.length > 1 ? (
									<button
										type="button"
										aria-label={`Move “${label}”: up and down arrows`}
										title="Drag to reorder"
										disabled={message.sending}
										onKeyDown={(event) => onKey(event, message.id)}
										onPointerDown={(event) => {
											if (event.button !== 0) return;
											event.currentTarget.setPointerCapture?.(event.pointerId);
											setDrag({ id: message.id, ids });
										}}
										onPointerMove={onMove}
										onPointerUp={() => drag && reorder(drag.ids)}
										onPointerCancel={() => setDrag(null)}
										className="inline-flex h-7 w-5 shrink-0 cursor-grab touch-none items-center justify-center rounded-control text-(--text-4) outline-none hover:text-(--text-2) focus-visible:shadow-(--focus) active:cursor-grabbing disabled:invisible"
									>
										<Grip />
									</button>
								) : null}
								<button
									type="button"
									title={message.text || message.message}
									aria-label={`Edit “${label}”`}
									disabled={message.sending}
									onClick={() => onEdit(message)}
									className="min-w-0 flex-1 cursor-text truncate rounded-control px-1 py-1.5 text-left text-body text-(--text) outline-none focus-visible:shadow-(--focus) disabled:cursor-default disabled:text-(--text-3)"
								>
									{label}
								</button>
								{attached ? (
									<span title={attached === 1 ? '1 attachment' : `${attached} attachments`} className="inline-flex shrink-0 items-center gap-1 px-1 text-micro text-(--text-3)">
										<Icon icon={Paperclip} size={12} />
										<span className="in-num">{attached}</span>
									</span>
								) : null}
								{message.sending ? (
									<span className="inline-flex h-6 items-center gap-1.5 px-1.5 text-small text-(--text-3)">
										<Spinner size={12} tone="neutral" />
										Sending
									</span>
								) : (
									<span className="flex shrink-0 items-center gap-0.5 text-(--text-3)">
										<IconBtn icon={ArrowUp} size="sm" label={message.unsure ? 'Send again' : 'Send now'} onClick={() => void run(() => queueApi.sendQueued(sessionId, message.id))} />
										<IconBtn icon={Pencil} size="sm" label="Edit" onClick={() => onEdit(message)} />
										<IconBtn icon={Trash2} size="sm" label="Remove" onClick={() => void run(() => queueApi.removeQueued(sessionId, message.id))} />
									</span>
								)}
							</div>
							{message.error && !message.sending ? <p className="m-0 px-1.5 pb-1.5 text-small text-pretty text-(--bad)">{message.error}</p> : null}
						</li>
					);
				})}
			</ul>
		</>
	);
}
