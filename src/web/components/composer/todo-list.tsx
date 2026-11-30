import { Check, ChevronDown, ChevronUp } from '@/lib/icons';
import { useEffect, useId, useRef, useState } from 'react';
import { Disclosure } from '@/components/kit/disclosure';
import { Icon, Spinner } from '@/components/kit/signal';
import type { Todo } from '@/lib/api/sessions';
import { cn } from '@/lib/utils';

function Done() {
	return (
		<span className="inline-flex size-3.5 shrink-0 items-center justify-center rounded-full bg-(--ok) text-(--bg-panel)">
			<Check aria-hidden size={9} strokeWidth={3} />
		</span>
	);
}

/** A ring filled to what is done; a check once all is. */
export function TodoProgress({ done, total }: { done: number; total: number }) {
	if (total > 0 && done === total) return <Done />;
	const size = 14;
	const r = (size - 3) / 2;
	const length = 2 * Math.PI * r;
	return (
		<svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden className="-rotate-90">
			<circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--bg-active)" strokeWidth={2} />
			<circle
				cx={size / 2}
				cy={size / 2}
				r={r}
				fill="none"
				stroke="var(--accent)"
				strokeWidth={2}
				strokeLinecap="round"
				strokeDasharray={`${total ? Math.max(0.001, done / total) * length : 0} ${length}`}
			/>
		</svg>
	);
}

function Mark({ status, working }: { status: Todo['status']; working: boolean }) {
	if (status === 'completed') return <Done />;
	if (status === 'in_progress' && working) return <Spinner size={14} />;
	return (
		<span
			className={cn(
				'size-3.5 rounded-full border-[1.5px]',
				status === 'in_progress' ? 'border-(--accent)' : 'border-dashed border-(--text-4)',
			)}
		/>
	);
}

function Item({ todo, working, last }: { todo: Todo; working: boolean; last: boolean }) {
	const [open, setOpen] = useState(false);
	const detailsId = useId();
	const current = todo.status === 'in_progress';
	const title = (
		<span className={cn('text-body leading-[18px] text-pretty break-words', current ? 'font-medium text-(--text)' : 'text-(--text-2)')}>{todo.content}</span>
	);
	return (
		<li
			aria-current={current ? 'step' : undefined}
			data-current={current || undefined}
			className={cn('group/todo relative flex shrink-0 items-start gap-2.5 rounded-control px-1.5 py-1.5', current && 'bg-(--bg-hover)')}
		>
			{!last && (
				<span
					aria-hidden
					className={cn('absolute top-[26px] -bottom-1 left-[12.5px] w-px', todo.status === 'completed' ? 'bg-(--ok)/45' : 'bg-(--line-strong)')}
				/>
			)}
			<span className="flex h-[18px] shrink-0 items-center">
				<Mark status={todo.status} working={working} />
			</span>
			<div className="flex min-w-0 flex-1 flex-col gap-0.5">
				{todo.evidence ? (
					<button
						type="button"
						aria-expanded={open}
						aria-controls={detailsId}
						onClick={() => setOpen(!open)}
						className="flex w-full items-start gap-2 rounded-inner text-left outline-none focus-visible:shadow-(--focus)"
					>
						{title}
						<span className="ml-auto mt-0.5 shrink-0 text-(--text-4)">
							<Icon icon={open ? ChevronUp : ChevronDown} size={13} />
						</span>
					</button>
				) : (
					title
				)}
				{todo.evidence ? (
					<Disclosure open={open} id={detailsId}>
						<p className="m-0 text-small leading-[17px] text-pretty break-words text-(--text-3)">{todo.evidence}</p>
					</Disclosure>
				) : null}
			</div>
		</li>
	);
}

function todoKey(todo: Todo, index: number, list: Todo[]) {
	let occurrence = 0;
	let total = 0;
	for (let at = 0; at < list.length; at++) {
		if (list[at].content !== todo.content) continue;
		total++;
		if (at < index) occurrence++;
	}
	return total === 1 ? todo.content : `${todo.content}#${occurrence}`;
}

/** The agent's to-do list, step by step, opened on the step in hand. */
export function TodoItems({ list, working }: { list: Todo[]; working: boolean }) {
	const scroller = useRef<HTMLOListElement>(null);
	const currentAt = list.findIndex((todo) => todo.status === 'in_progress');
	// Opens on the step in hand, with the one before it in sight, however long the list.
	useEffect(() => {
		const node = scroller.current;
		const item = node?.querySelector<HTMLElement>('[data-current]');
		if (!node || !item) return;
		if (item.offsetTop < node.scrollTop || item.offsetTop + item.offsetHeight > node.scrollTop + node.clientHeight) {
			node.scrollTop = Math.max(0, item.offsetTop - 48);
		}
	}, [currentAt]);
	return (
		<ol ref={scroller} aria-label="To-dos" className="relative m-0 flex list-none flex-col overflow-y-auto overscroll-contain">
			{list.map((todo, index) => (
				<Item key={todoKey(todo, index, list)} todo={todo} working={working} last={index === list.length - 1} />
			))}
		</ol>
	);
}
