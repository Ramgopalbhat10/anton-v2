import { Popover } from 'radix-ui';
import { lazy, type ReactNode, type RefObject, useRef, useState } from 'react';
import { LazyPart } from '@/components/kit/error-boundary';
import { Btn, Icon, IconBtn } from '@/components/kit/signal';
import type { ChatSecrets } from '@/lib/chat-secrets';
import { KeyRound, X } from '@/lib/icons';
import { envName } from '@/lib/secret-text';
import { cn } from '@/lib/utils';

/* Only the form loads on first use, to keep it out of the first download. The popover around it can be closed meanwhile, and a pasted key is never out of sight. */
const loadForm = () => import('@/components/composer/chat-secrets-form');
const LazyForm = lazy(() => loadForm().then((module) => ({ default: module.SecretsForm })));
/** A failure is told in the popover once it is open. */
const preload = () => void loadForm().catch(() => undefined);

function ChatSecretsPanel({ secrets, side, anchor }: { secrets: ChatSecrets; side: 'top' | 'bottom'; anchor: RefObject<HTMLElement | null> }) {
	const nameRef = useRef<HTMLInputElement>(null);
	const leftFor = useRef(false);
	return (
		<Popover.Portal>
			<Popover.Content
				side={side}
				align="start"
				sideOffset={8}
				collisionPadding={12}
				aria-label="Secrets for this chat"
				className="in-pop z-(--z-popover) flex max-h-(--radix-popover-content-available-height) w-[min(400px,calc(100vw-24px))] flex-col overflow-x-hidden overflow-y-auto text-(--text) outline-none"
				onOpenAutoFocus={(event) => {
					leftFor.current = false;
					// Until the form has loaded, the popover's own Close button takes the focus.
					if (!nameRef.current) return;
					event.preventDefault();
					nameRef.current.focus();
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
				<LazyPart label="The secrets form" className="m-3">
					<LazyForm secrets={secrets} nameRef={nameRef} />
				</LazyPart>
			</Popover.Content>
		</Popover.Portal>
	);
}

/** Holds the + menu, whose Secrets row opens the form, and beside it the key button once the chat has any. */
export function ChatSecretsControl({ secrets, side = 'top', children }: { secrets: ChatSecrets; side?: 'top' | 'bottom'; children: (open: () => void) => ReactNode }) {
	const [open, setOpen] = useState(false);
	const anchor = useRef<HTMLSpanElement>(null);
	const count = secrets.names.length;
	return (
		<Popover.Root open={open} onOpenChange={setOpen}>
			<Popover.Anchor asChild>
				<span ref={anchor} className="flex shrink-0 items-center gap-1" onPointerEnter={preload} onFocus={preload}>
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
			<ChatSecretsPanel secrets={secrets} side={side} anchor={anchor} />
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
