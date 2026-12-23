import { useMutation } from '@tanstack/react-query';
import { Popover } from 'radix-ui';
import { type ClipboardEvent, type ReactNode, useRef, useState } from 'react';
import { Btn, Icon, IconBtn } from '@/components/kit/signal';
import type { ChatSecrets } from '@/lib/chat-secrets';
import { KeyRound, Trash2, X } from '@/lib/icons';
import { envName, parseEnv } from '@/lib/secret-text';
import { cn } from '@/lib/utils';

const FIELD = 'sg-field h-7 w-full min-w-0 px-2 font-mono text-small';

function SecretsForm({ secrets, nameRef }: { secrets: ChatSecrets; nameRef: React.RefObject<HTMLInputElement | null> }) {
	const [name, setName] = useState('');
	const [value, setValue] = useState('');
	const add = useMutation({
		mutationFn: secrets.add,
		onSuccess: () => {
			setName('');
			setValue('');
			nameRef.current?.focus();
		},
	});
	const remove = useMutation({ mutationFn: secrets.remove, onSuccess: () => nameRef.current?.focus() });
	const problem = (add.error ?? remove.error)?.message ?? secrets.problem;
	// .env lines are added as they are pasted: a one-line value may hold an = of its own, so there only several lines count.
	const onPaste = (event: ClipboardEvent<HTMLInputElement>) => {
		const text = event.clipboardData.getData('text/plain').trim();
		if (event.currentTarget !== nameRef.current && !text.includes('\n')) return;
		const env = parseEnv(text);
		if (!Object.keys(env).length) return;
		event.preventDefault();
		remove.reset();
		add.mutate(env);
	};
	return (
		<>
			{secrets.names.length ? (
				<ul aria-label="Secrets in this chat" className="m-0 max-h-[210px] shrink-0 list-none overflow-y-auto border-b border-(--line) p-1.5">
					{secrets.names.map((item) => (
						<li key={item} className="flex min-h-8 items-center gap-2.5 rounded-control py-0.5 pr-1 pl-2 hover:bg-(--bg-hover)">
							<Icon icon={KeyRound} size={13} className="text-(--text-3)" />
							<span className="min-w-0 flex-1 truncate font-mono text-small" title={item}>
								{item}
							</span>
							<IconBtn
								icon={Trash2}
								size="sm"
								label={`Remove ${item}`}
								disabled={remove.isPending}
								onClick={() => {
									add.reset();
									remove.mutate(item);
								}}
							/>
						</li>
					))}
				</ul>
			) : null}
			<form
				className="flex flex-col gap-2.5 p-3"
				onSubmit={(event) => {
					event.preventDefault();
					// React carries events out of a portal to the composer around it, which would send the message.
					event.stopPropagation();
					if (!name || !value || add.isPending) return;
					remove.reset();
					add.mutate({ [name]: value });
				}}
			>
				<div className="grid grid-cols-[1fr_1fr_auto] items-end gap-2 max-sm:grid-cols-1">
					<label className="flex min-w-0 flex-col gap-1 text-small text-(--text-2)">
						Name
						<input ref={nameRef} value={name} onChange={(event) => setName(envName(event.target.value))} onPaste={onPaste} placeholder="STRIPE_KEY" autoComplete="off" autoCapitalize="characters" spellCheck={false} className={FIELD} />
					</label>
					<label className="flex min-w-0 flex-col gap-1 text-small text-(--text-2)">
						Value
						<input type="password" value={value} onChange={(event) => setValue(event.target.value)} onPaste={onPaste} placeholder="Hidden once added" autoComplete="off" className={FIELD} />
					</label>
					<Btn type="submit" variant="primary" className="max-sm:justify-self-end" disabled={!name || !value || add.isPending}>
						{add.isPending ? 'Adding…' : secrets.names.includes(name) ? 'Replace' : 'Add'}
					</Btn>
				</div>
				{problem ? (
					<p role="alert" className="m-0 text-small text-(--bad)">
						{problem}
					</p>
				) : null}
				<p className="m-0 text-small leading-[17px] text-pretty text-(--text-3)">Paste .env lines to add several at once. Commands in this chat can read them. They are deleted with the chat.</p>
			</form>
		</>
	);
}

/** Holds the + menu, whose Secrets row opens the form, and beside it the key button once the chat has any. */
export function ChatSecretsControl({ secrets, side = 'top', children }: { secrets: ChatSecrets; side?: 'top' | 'bottom'; children: (open: () => void) => ReactNode }) {
	const [open, setOpen] = useState(false);
	const anchor = useRef<HTMLSpanElement>(null);
	const nameRef = useRef<HTMLInputElement>(null);
	const leftFor = useRef(false);
	const count = secrets.names.length;
	return (
		<Popover.Root open={open} onOpenChange={setOpen}>
			<Popover.Anchor asChild>
				<span ref={anchor} className="flex shrink-0 items-center gap-1">
					{children(() => setOpen(true))}
					{count ? (
						<Popover.Trigger asChild>
							<Btn variant="ghost" size="sm" icon={KeyRound} aria-label={count === 1 ? '1 secret in this chat' : `${count} secrets in this chat`} title={secrets.names.join(', ')} className="in-num data-[state=open]:bg-(--bg-hover)">
								{count}
							</Btn>
						</Popover.Trigger>
					) : null}
				</span>
			</Popover.Anchor>
			<Popover.Portal>
				<Popover.Content
					side={side}
					align="start"
					sideOffset={8}
					collisionPadding={12}
					aria-label="Secrets for this chat"
					className="in-pop z-(--z-popover) flex max-h-(--radix-popover-content-available-height) w-[min(400px,calc(100vw-24px))] flex-col overflow-x-hidden overflow-y-auto text-(--text) outline-none"
					onOpenAutoFocus={(event) => {
						event.preventDefault();
						leftFor.current = false;
						nameRef.current?.focus();
					}}
					onInteractOutside={() => {
						leftFor.current = true;
					}}
					// Back to the message, unless the form closed because something else was picked.
					onCloseAutoFocus={(event) => {
						event.preventDefault();
						if (!leftFor.current) anchor.current?.closest('form')?.querySelector<HTMLElement>('.sg-draft')?.focus();
					}}
				>
					<div className="flex h-10 shrink-0 items-center gap-2 border-b border-(--line) pr-2 pl-3">
						<span className="flex-1 text-small font-medium">Secrets for this chat</span>
						<Popover.Close asChild>
							<IconBtn icon={X} size="xs" label="Close" />
						</Popover.Close>
					</div>
					<SecretsForm secrets={secrets} nameRef={nameRef} />
				</Popover.Content>
			</Popover.Portal>
		</Popover.Root>
	);
}

function DraftChip({ name, onRename, onRemove }: { name: string; onRename: (to: string) => boolean; onRemove: () => void }) {
	const [typed, setTyped] = useState(name);
	const commit = () => {
		if (typed !== name && !onRename(typed)) setTyped(name);
	};
	return (
		<span className="inline-flex h-7 max-w-full items-center gap-1.5 rounded-control border border-(--line) bg-(--bg-raised) pr-1 pl-2">
			<Icon icon={KeyRound} size={13} className="text-(--accent-text)" />
			<input
				value={typed}
				style={{ width: `${Math.max(4, typed.length) + 0.5}ch` }}
				aria-label={`Name of the secret ${name}`}
				title="Rename"
				autoComplete="off"
				spellCheck={false}
				onChange={(event) => setTyped(envName(event.target.value))}
				onBlur={commit}
				onKeyDown={(event) => {
					if (event.key === 'Escape' && typed !== name) {
						// So it does not also cancel the edit of a queued message.
						event.preventDefault();
						setTyped(name);
					}
					if (event.key !== 'Enter') return;
					// Enter here names the secret; it does not send the message.
					event.preventDefault();
					event.currentTarget.blur();
				}}
				className="min-w-0 border-0 border-b border-transparent bg-transparent p-0 font-mono text-small text-(--text) outline-none hover:border-(--line-strong) focus:border-(--accent)"
			/>
			<span className="shrink-0 text-micro text-(--text-3)">This chat only</span>
			<IconBtn icon={X} size="xs" label={`Remove ${name}`} onClick={onRemove} />
		</span>
	);
}

/** Keys taken out of the draft, which can be renamed, dropped or put back as text until it is sent. */
export function DraftedSecrets({ secrets, text, setText, className }: { secrets: ChatSecrets; text: string; setText: (text: string) => void; className?: string }) {
	const { drafted } = secrets;
	if (!drafted.length) return null;
	const one = drafted.length === 1;
	return (
		<div className={cn('flex flex-col gap-1.5', className)}>
			<div className="flex flex-wrap gap-1.5">
				{drafted.map(({ name }) => (
					<DraftChip
						key={name}
						name={name}
						onRename={(to) => {
							const next = secrets.rename(text, name, to);
							if (next === null) return false;
							setText(next);
							return true;
						}}
						onRemove={() => secrets.drop(name)}
					/>
				))}
			</div>
			<div role="status" className="flex flex-wrap items-center gap-x-1.5 text-small text-(--text-3)">
				<span>{one ? 'The key is out of your message. It is saved for this chat when you send.' : `${drafted.length} keys are out of your message. They are saved for this chat when you send.`}</span>
				<Btn variant="ghost" size="xs" className="-ml-1 px-1" onClick={() => setText(secrets.keepAsText(text))}>
					{one ? 'Keep it as text' : 'Keep them as text'}
				</Btn>
			</div>
		</div>
	);
}
