import { Popover } from 'radix-ui';
import { lazy, type ReactNode, type RefObject, Suspense, useRef, useState } from 'react';
import { ErrorBoundary } from '@/components/kit/error-boundary';
import { Btn } from '@/components/kit/signal';
import type { ChatSecrets } from '@/lib/chat-secrets';
import { KeyRound } from '@/lib/icons';

export type PanelProps = { secrets: ChatSecrets; side: 'top' | 'bottom'; anchor: RefObject<HTMLElement | null> };
export type DraftedProps = { secrets: ChatSecrets; text: string; setText: (text: string) => void; className?: string };

/* The form and the chips load on first use, to keep them out of the first download. What finds a pasted key does not wait. */
type Parts = typeof import('@/components/composer/chat-secrets-form');
let loaded: Parts | null = null;
const load = () => import('@/components/composer/chat-secrets-form').then((parts) => (loaded = parts));
const LazyPanel = lazy(() => load().then((parts) => ({ default: parts.ChatSecretsPanel })));
const LazyDrafted = lazy(() => load().then((parts) => ({ default: parts.DraftedSecretsList })));

/** A failure is left to the part that is then drawn. */
export const preloadChatSecrets = (): Promise<unknown> => load().catch(() => undefined);

/** Holds the + menu, whose Secrets row opens the form, and beside it the key button once the chat has any. */
export function ChatSecretsControl({ secrets, side = 'top', children }: { secrets: ChatSecrets; side?: 'top' | 'bottom'; children: (open: () => void) => ReactNode }) {
	const [open, setOpen] = useState(false);
	// Once opened it stays drawn, so it can animate out.
	const [wanted, setWanted] = useState(false);
	const [Panel] = useState(() => loaded?.ChatSecretsPanel ?? LazyPanel);
	const show = (next: boolean) => {
		if (next) setWanted(true);
		setOpen(next);
	};
	const anchor = useRef<HTMLSpanElement>(null);
	const count = secrets.names.length;
	return (
		<Popover.Root open={open} onOpenChange={show}>
			<Popover.Anchor asChild>
				<span ref={anchor} className="flex shrink-0 items-center gap-1" onPointerEnter={() => void preloadChatSecrets()} onFocus={() => void preloadChatSecrets()}>
					{children(() => show(true))}
					{count ? (
						<Popover.Trigger asChild>
							<Btn variant="ghost" size="sm" icon={KeyRound} aria-label={count === 1 ? '1 secret in this chat' : `${count} secrets in this chat`} title={secrets.names.join(', ')} className="in-num data-[state=open]:bg-(--bg-hover)">
								{count}
							</Btn>
						</Popover.Trigger>
					) : null}
				</span>
			</Popover.Anchor>
			{wanted ? (
				<ErrorBoundary label="The secrets form">
					<Suspense fallback={null}>
						<Panel secrets={secrets} side={side} anchor={anchor} />
					</Suspense>
				</ErrorBoundary>
			) : null}
		</Popover.Root>
	);
}

/** Keys taken out of the draft, which can be renamed, dropped or put back as text until it is sent. */
export function DraftedSecrets(props: DraftedProps) {
	const [List] = useState(() => loaded?.DraftedSecretsList ?? LazyDrafted);
	if (!props.secrets.drafted.length) return null;
	return (
		<ErrorBoundary label="The keys taken out of your message">
			<Suspense fallback={null}>
				<List {...props} />
			</Suspense>
		</ErrorBoundary>
	);
}
