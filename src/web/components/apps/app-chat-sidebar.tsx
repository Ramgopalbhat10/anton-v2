import { useFlueAgent } from '@flue/react';
import { AppWindow, ArrowUp, EyeOff, RotateCw, Sparkles, Square, X } from '@/lib/icons';
import { type FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { AttachmentTray, useAttachments } from '@/components/composer/attachments';
import { ComposerInput } from '@/components/composer/composer-input';
import { ComposerPlus } from '@/components/composer/composer-plus';
import { ModelPicker } from '@/components/composer/model-picker';
import { Icon, IconBtn } from '@/components/kit/signal';
import { Mascot, useMascotMood } from '@/components/marks/mascot';
import { Thread } from '@/components/thread/thread';
import { api } from '@/lib/api';
import type { AppSummary } from '@/lib/api/apps';
import type { ModelChoice, ModelRoute } from '@/lib/api/plans';
import { deliveredImages, MAX_IMAGES } from '@/lib/attachments';
import { useModels } from '@/lib/models';
import { cn } from '@/lib/utils';
import { withAgentNote, withAttachments } from '../../../core/attachments';
import { newIncognitoId } from '../../../core/incognito';
import { parseRouted } from '../../../core/model-route';

const IMAGE_ONLY = 'Look at the attached image.';

const SUGGESTIONS = [
	'Summarize what this app shows',
	'Walk me through what I can do here',
	'Help me spot anything unusual in the data',
] as const;

export type AppContextNoteBuilder = (app: AppSummary) => Promise<string> | string;

async function defaultContextNote(app: AppSummary): Promise<string> {
	return [
		`The user is chatting beside a live Anton app: "${app.title}" (slug: ${app.slug}, path: ../outputs/${app.path}).`,
		'This is a temporary incognito companion chat. Answer questions about the app concisely and clearly.',
	].join('\n');
}

export function AppChatSidebar({
	app,
	open,
	width,
	onClose,
	prefill,
	onPrefillConsumed,
	toolCount = 0,
	buildContextNote = defaultContextNote,
	className,
}: {
	app: AppSummary;
	open: boolean;
	width: number;
	onClose: () => void;
	prefill?: string | null;
	onPrefillConsumed?: () => void;
	toolCount?: number;
	buildContextNote?: AppContextNoteBuilder;
	className?: string;
}) {
	// One throwaway incognito id per app view mount: toggling open/closed preserves the chat,
	// while refreshing or leaving destroys it and opens fresh next time.
	const [chatId, setChatId] = useState(newIncognitoId);
	const [sharing, setSharing] = useState(true);
	const [text, setText] = useState('');
	const [sending, setSending] = useState(false);
	const [choice, setChoice] = useState<Partial<ModelChoice>>({});
	const [route, setRoute] = useState<ModelRoute | null>(null);
	const used = useRef(false);
	const attachments = useAttachments();
	const models = useModels();
	const agent = useFlueAgent({ url: `/api/agents/incognito/${chatId}` });

	const specifier = choice.model ?? models.data?.default ?? '';
	const reasoning = choice.reasoning !== undefined ? choice.reasoning : null;
	const { model, route: encodedRoute } = parseRouted(specifier);
	const chosenModel = models.data?.models.find((item) => item.id === model);
	const busy = agent.status === 'submitted' || agent.status === 'streaming';
	const blind = attachments.images.length > 0 && chosenModel !== undefined && !chosenModel.vision;
	const ready = !sending && !blind && (text.trim().length > 0 || attachments.count > 0);
	const chatting = agent.messages.length > 0 || busy;
	const mood = useMascotMood({ busy, waiting: false, stir: text });

	useEffect(() => {
		if (!prefill) return;
		setText((current) => (current ? `${current}\n${prefill}` : prefill));
		onPrefillConsumed?.();
	}, [prefill, onPrefillConsumed]);

	const destroy = useCallback(
		(targetId: string) => {
			if (!used.current) return;
			used.current = false;
			void api.closeIncognito(targetId).catch(() => undefined);
		},
		[],
	);

	useEffect(() => {
		const onHide = () => destroy(chatId);
		window.addEventListener('pagehide', onHide);
		return () => {
			window.removeEventListener('pagehide', onHide);
			destroy(chatId);
		};
	}, [chatId, destroy]);

	const resetChat = useCallback(() => {
		destroy(chatId);
		setText('');
		setChatId(newIncognitoId());
	}, [chatId, destroy]);

	const send = useCallback(
		async (override?: string) => {
			const typed = (override ?? text).trim();
			if (sending || blind || (!typed && (override !== undefined || attachments.count === 0))) return;
			const taken = override !== undefined ? { files: [], images: [] } : attachments.take();
			if (override === undefined) setText('');
			setSending(true);
			used.current = true;
			try {
				await api.chooseIncognito(chatId, { model, reasoning, route: route ?? encodedRoute }).catch(() => undefined);
				const attached = await Promise.all(taken.files.map((file) => api.attachIncognito(file.file.name, file.file)));
				const base = typed || (taken.images.length && !attached.length ? IMAGE_ONLY : '');
				let message = withAttachments(base, attached, 'task');
				if (sharing) {
					const note = await buildContextNote(app);
					if (note.trim()) message = withAgentNote(message, note);
				}
				await agent.sendMessage(message, { images: deliveredImages(taken.images).slice(0, MAX_IMAGES) });
			} catch (error) {
				if (override === undefined) {
					setText((current) => [typed, current].filter(Boolean).join('\n\n'));
					attachments.restore(taken);
				}
				attachments.setNotice(`Not sent: ${error instanceof Error ? error.message : String(error)}`);
			} finally {
				setSending(false);
			}
		},
		[agent, app, attachments, blind, buildContextNote, chatId, encodedRoute, model, reasoning, route, sending, sharing, text],
	);

	function submit(event: FormEvent) {
		event.preventDefault();
		void send();
	}

	return (
		<aside
			aria-label="App chat assistant"
			data-open={open}
			style={{ width: `min(100vw, ${width}px)` }}
			className={cn(
				'shrink-0 flex-col border-l border-(--line) bg-(--bg-panel)',
				// Hidden rather than unmounted so toggling the sidebar preserves messages, scroll and drafts.
				open ? 'flex max-md:fixed max-md:inset-0 max-md:z-30 max-md:w-full max-md:border-l-0' : 'hidden',
				className,
			)}
		>
			<header className="flex h-11 shrink-0 items-center gap-2 border-b border-(--line) px-3">
				<Icon icon={Sparkles} size={14} className="shrink-0 text-(--accent-text)" />
				<span className="min-w-0 flex-1 truncate text-body font-medium text-(--text)">Ask Anton</span>
				<span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-(--bg-hover) px-2 py-0.5 text-micro text-(--text-3)" title="Chat is temporary and never saved">
					<Icon icon={EyeOff} size={10} />
					Temp
				</span>
				{chatting ? <IconBtn icon={RotateCw} size="xs" label="New temporary chat" onClick={resetChat} /> : null}
				<IconBtn icon={X} size="xs" label="Close chat sidebar" onClick={onClose} />
			</header>

			{chatting ? (
				<div className="flex min-h-0 min-w-0 flex-1 flex-col pt-2">
					<Thread
						sessionId={chatId}
						agent={agent}
						composer={null}
						fresh
						conversationUrl={`/api/agents/incognito/${encodeURIComponent(chatId)}`}
					/>
				</div>
			) : (
				<div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-5 px-5 text-center">
					<div className="flex flex-col items-center gap-2">
						<span className="inline-flex size-10 items-center justify-center rounded-card bg-(--accent-soft) text-(--accent-text)">
							<Icon icon={Sparkles} size={20} />
						</span>
						<h2 className="m-0 text-h3 font-semibold text-(--text)">Ask about this app</h2>
						<p className="m-0 max-w-[280px] text-small leading-[18px] text-(--text-3)">
							Temporary chat for <span className="text-(--text-2)">{app.title}</span>. Toggle this panel freely — it clears when you refresh or leave.
						</p>
					</div>
					<div className="flex w-full max-w-[300px] flex-col gap-1.5">
						{SUGGESTIONS.map((prompt) => (
							<button
								key={prompt}
								type="button"
								onClick={() => void send(prompt)}
								className="in-card rounded-card px-3 py-2 text-left text-small text-(--text-2) outline-none transition-colors duration-(--t-fast) hover:bg-(--bg-hover) hover:text-(--text) focus-visible:shadow-(--focus)"
							>
								{prompt}
							</button>
						))}
					</div>
				</div>
			)}

			<form className="relative flex shrink-0 flex-col gap-2 px-3 pt-1 pb-3" onSubmit={submit} {...attachments.dropZone}>
				<AttachmentTray attachments={attachments} />
				<div className="in-card relative flex flex-col gap-2 overflow-hidden focus-within:shadow-[inset_0_0_0_1px_var(--line-strong)]">
					{sharing ? (
						<div className="flex items-center gap-2 border-b border-(--line) bg-(--bg-raised) px-3 py-1.5 text-micro text-(--text-2)">
							<span aria-hidden className="size-1.5 shrink-0 rounded-full bg-(--ok)" />
							<Icon icon={AppWindow} size={12} className="shrink-0 text-(--text-3)" />
							<span className="min-w-0 flex-1 truncate">
								Sharing &ldquo;{app.title}&rdquo;
								{toolCount > 0 ? <span className="text-(--text-3)"> · {toolCount} {toolCount === 1 ? 'tool' : 'tools'}</span> : null}
							</span>
							<button
								type="button"
								aria-label="Stop sharing app context"
								onClick={() => setSharing(false)}
								className="inline-flex size-4 shrink-0 items-center justify-center rounded-inner text-(--text-3) outline-none hover:bg-(--bg-hover) hover:text-(--text) focus-visible:shadow-(--focus)"
							>
								<Icon icon={X} size={11} />
							</button>
						</div>
					) : (
						<button
							type="button"
							onClick={() => setSharing(true)}
							className="flex items-center gap-2 border-b border-(--line) bg-(--bg-app) px-3 py-1.5 text-left text-micro text-(--text-3) outline-none hover:text-(--text) focus-visible:shadow-(--focus)"
						>
							<Icon icon={AppWindow} size={12} />
							<span>Share &ldquo;{app.title}&rdquo; context</span>
						</button>
					)}
					<div className="relative flex flex-col gap-2 px-3 pt-1 pb-2">
						<Mascot mood={mood} className="absolute right-4 bottom-[calc(100%+18px)]" />
						<ComposerInput
							value={text}
							onChange={setText}
							onPaste={attachments.onPaste}
							placeholder={busy ? 'Add to what Anton is doing' : sharing ? `Ask about ${app.title}…` : 'Ask anything…'}
						/>
						{attachments.notice || blind ? (
							<div className="px-1 text-micro text-(--warn)">
								{blind ? `${chosenModel?.name ?? 'This model'} cannot see images. Pick a model marked Vision to send them.` : attachments.notice}
							</div>
						) : null}
						<div className="flex flex-nowrap items-center gap-1.5">
							<ComposerPlus attachments={attachments} side="top" />
							<ModelPicker
								value={{ model: specifier, reasoning }}
								onChange={(change) => setChoice((current) => ({ ...current, ...change }))}
								route={route}
								onRoute={setRoute}
								height={28}
								side="top"
							/>
							<div className="min-w-0 flex-[1_1_8px]" />
							{busy ? <IconBtn icon={Square} variant="secondary" label="Stop" onClick={() => void api.stopIncognito(chatId).catch(() => undefined)} /> : null}
							<IconBtn type="submit" icon={ArrowUp} variant="inverse" label="Send" disabled={!ready} />
						</div>
					</div>
				</div>
			</form>
		</aside>
	);
}
