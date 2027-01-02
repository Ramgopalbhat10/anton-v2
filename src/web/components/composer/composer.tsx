import { useQuery, useQueryClient } from '@tanstack/react-query';
import { SquareDashedMousePointer, Square, X } from '@/lib/icons';
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ComposerPlus } from '@/components/composer/composer-plus';
import { AttachmentTray, FileChip, fileSize, ImageThumb, useAttachments } from '@/components/composer/attachments';
import { ComposerInput } from '@/components/composer/composer-input';
import type { DraftHandle } from '@/components/composer/draft-input';
import { SendButton } from '@/components/composer/send-button';
import { ContextMeter } from '@/components/composer/context-meter';
import { ChatSecretsControl, DraftedSecrets } from '@/components/composer/chat-secrets';
import { PlanToggle } from '@/components/composer/plan-toggle';
import { Mascot, useMascotMood } from '@/components/marks/mascot';
import { type PendingChange, placeholders } from '@/components/thread/pending-send';
import { ModelPicker } from '@/components/composer/model-picker';
import { useModels } from '@/lib/models';
import { Btn, Icon, IconBtn, Kbd } from '@/components/kit/signal';
import { ComposerDock } from '@/components/composer/composer-dock';
import { api, SAFETY_NET_MS } from '@/lib/api';
import { isChat, type RunOn, type Session } from '@/lib/api/sessions';
import type { ModelRoute } from '@/lib/api/plans';
import { useChatSecrets } from '@/lib/chat-secrets';
import { queueApi, queuedImageUrl } from '@/lib/api/queue';
import { type FileAttachment, type ImageAttachment, imageFromBase64, picturesBytes } from '@/lib/attachments';
import { expandCommand } from '@/lib/completion';
import { elementContext, elementLabel, type InboxItem, takeFromInbox, useInbox } from '@/lib/composer-inbox';
import { queueQuery, useMessageQueue, useQueueChange } from '@/lib/message-queue';
import { askToNotify } from '@/lib/notifications';
import { stateOf } from '@/lib/spaces';
import { useSessionWake } from '@/lib/wake';
import { attachmentsOnly, MAX_ATTACHMENTS, MAX_PICTURES_BYTES, PICTURES_NOTE, withAttachments } from '../../../core/attachments';
import type { QueuedMessage } from '../../../core/queued-messages';
import { uniqueUploadNames } from '../../../core/upload-name';
import { taskQueries } from '@/lib/task-queries';

/** Sent when a message is only images, since the agent always gets text. */
const IMAGE_ONLY = 'Look at the attached image.';
const ELEMENT_ONLY = 'Look at the selected element.';

type Element = Extract<InboxItem, { kind: 'element' }>;

/** A queued message open in the composer: what it still carries of its own, and the draft it took the place of. */
type Editing = Pick<QueuedMessage, 'files' | 'images' | 'element'> & {
	message: QueuedMessage;
	stash: { text: string; elements: Element[]; images: ImageAttachment[]; files: FileAttachment[] };
};

/** Well inside the two minutes the server holds a message being edited. */
const EDIT_HOLD_EVERY_MS = 45_000;

/** What the agent is told when nothing was typed. */
const unsaid = (carries: { elements: number; images: number; files: number }) =>
	carries.elements ? ELEMENT_ONLY : carries.files ? attachmentsOnly(carries.files) : carries.images ? IMAGE_ONLY : '';

function EditingTray({ sessionId, editing, onChange }: { sessionId: string; editing: Editing; onChange: (next: Editing) => void }) {
	if (!editing.files.length && !editing.images.length && !editing.element) return null;
	return (
		<div className="flex flex-wrap items-center gap-1.5">
			{editing.images.map((image) => (
				<ImageThumb key={image.id} src={queuedImageUrl(sessionId, image.id)} name={image.filename} onRemove={() => onChange({ ...editing, images: editing.images.filter((item) => item.id !== image.id) })} />
			))}
			{editing.element ? <FileChip name="Selected element" note="From the page" onRemove={() => onChange({ ...editing, element: false })} /> : null}
			{editing.files.map((file) => (
				<FileChip key={file.path} name={file.name} note={fileSize(file.size)} onRemove={() => onChange({ ...editing, files: editing.files.filter((item) => item.path !== file.path) })} />
			))}
		</div>
	);
}

function ElementChips({ elements, onRemove }: { elements: Element[]; onRemove: (id: string) => void }) {
	return (
		<div className="flex flex-wrap gap-1.5">
			{elements.map(({ id, element }) => (
				<div
					key={id}
					title={`${element.selector}\n${element.url}`}
					className="flex h-9 max-w-[260px] items-center gap-2 rounded-control border border-(--line) bg-(--bg-raised) pr-1 pl-1"
				>
					{element.image ? (
						<img src={`data:image/png;base64,${element.image}`} alt="" className="h-7 w-10 shrink-0 rounded-control bg-white object-contain" />
					) : (
						<span className="inline-flex h-7 w-10 shrink-0 items-center justify-center rounded-control bg-(--bg-active) text-(--text-3)">
							<Icon icon={SquareDashedMousePointer} size={13} />
						</span>
					)}
					<span className="flex min-w-0 flex-col">
						<span className="truncate font-mono text-micro text-(--text)">{elementLabel(element)}</span>
						<span className="truncate text-micro text-(--text-3)">{element.components[0]?.source ?? element.selector}</span>
					</span>
					<button
						type="button"
						aria-label={`Remove ${elementLabel(element)}`}
						onClick={() => onRemove(id)}
						className="inline-flex size-5 shrink-0 items-center justify-center rounded-control text-(--text-3) hover:bg-(--bg-hover) hover:text-(--text)"
					>
						<Icon icon={X} size={10} />
					</button>
				</div>
			))}
		</div>
	);
}

const STIR_THROTTLE_MS = 30_000;

const ComposerMascot = memo(function ComposerMascot({
	busy,
	waiting,
	wakeRef,
}: {
	busy: boolean;
	waiting: boolean;
	wakeRef: React.MutableRefObject<(() => void) | null>;
}) {
	const [stir, setStir] = useState(0);
	const lastStir = useRef(0);
	const mood = useMascotMood({ busy, waiting, stir });
	const sleeping = mood === 'sleeping';
	useEffect(() => {
		wakeRef.current = () => {
			const now = Date.now();
			if (!sleeping && now - lastStir.current < STIR_THROTTLE_MS) return;
			lastStir.current = now;
			setStir((count) => count + 1);
		};
		return () => {
			wakeRef.current = null;
		};
	}, [sleeping, wakeRef]);
	return <Mascot mood={mood} className="absolute right-5 bottom-[calc(100%-1px)] group-has-[[data-dock-drawer]]/composer:invisible" />;
});

const ComposerCard = memo(function ComposerCard({
	sessionId,
	busy,
	isChatTask,
	isStopped,
	working,
	choice,
	inAuto,
	model,
	route,
	planning,
	run,
	takesSecrets,
	edit,
	setRoute,
	togglePlan,
	blocked,
	editProblem,
	stopping,
	onStopClick,
	onSend,
	onPending,
	onStir,
	editRef,
}: {
	sessionId: string;
	busy: boolean;
	isChatTask: boolean;
	isStopped: boolean;
	working: boolean;
	choice: { model: string; reasoning: Session['reasoning'] };
	inAuto?: boolean;
	model: ReturnType<typeof useModels>['data'] extends infer D ? (D extends { models: Array<infer M> } ? M | undefined : never) : never;
	route: ModelRoute | null;
	planning: boolean;
	run: { value: RunOn; onChange: (next: RunOn) => void; locked: string | null; note: string | null };
	takesSecrets: boolean;
	edit: (change: Partial<Session>) => void;
	setRoute: (next: ModelRoute | null, model?: string) => void;
	togglePlan: (planMode: boolean) => void;
	blocked: string | null;
	editProblem: string | null;
	stopping: boolean;
	onStopClick: () => void;
	onSend: (text: string, images: ImageAttachment[]) => Promise<void>;
	onPending?: (change: PendingChange) => void;
	onStir: () => void;
	/** Opens a queued message in the composer. */
	editRef: React.MutableRefObject<((message: QueuedMessage) => void) | null>;
}) {
	const queryClient = useQueryClient();
	const [text, setText] = useState('');
	const attachments = useAttachments();
	const { images, addImages, restore, setNotice } = attachments;
	const secrets = useChatSecrets(sessionId, takesSecrets);
	const [elements, setElements] = useState<Element[]>([]);
	const [sending, setSending] = useState<string | null>(null);
	const box = useRef<DraftHandle>(null);
	const form = useRef<HTMLFormElement>(null);
	const queue = useMessageQueue(sessionId);
	const changeQueue = useQueueChange(sessionId);
	const [queueing, setQueueing] = useState(false);
	const [editing, setEditing] = useState<Editing | null>(null);
	const inbox = useInbox(sessionId);
	useEffect(() => {
		if (!inbox.length) return;
		const items = takeFromInbox(sessionId);
		const picked = items.filter((item): item is Element => item.kind === 'element');
		const drawn = items.flatMap((item) => (item.kind === 'image' ? [item.image] : []));
		if (picked.length) setElements((current) => [...current, ...picked]);
		const returned = items.filter((item) => item.kind === 'returned');
		const handed = items.flatMap((item) => (item.kind === 'text' || item.kind === 'returned' ? [item.text] : []));
		if (handed.length) setText((current) => [current.trimEnd(), ...handed].filter(Boolean).join('\n\n'));
		if (drawn.length) addImages(drawn);
		if (returned.length) {
			restore({ images: returned.flatMap((item) => item.images), files: [] });
			setNotice(returned[returned.length - 1].notice);
		}
	}, [inbox, sessionId, addImages, restore, setNotice]);
	// Typing to a task whose sandbox is stopped starts it, so it is up when the message is sent; the server decides if it needs one.
	useSessionWake(sessionId, text.trim().length > 0, isStopped && !working);
	const blind = images.length > 0 && model !== undefined && !model.vision;
	const kept = editing ? editing.files.length + editing.images.length + (editing.element ? 1 : 0) : 0;
	const over = editing ? editing.files.length + editing.images.length + attachments.count - MAX_ATTACHMENTS : 0;
	/** Each element goes as text the agent can search the code with, and as its picture when the model can see. */
	const pickedParts = (picked: Element[]) => ({
		context: picked.map(({ element }) => elementContext(element)).join('\n\n'),
		pictures: model?.vision === false ? [] : picked.flatMap(({ id, element }) => (element.image ? [imageFromBase64(element.image, `${element.tag}.png`, 'image/png', id)] : [])),
	});
	const added = editing ? [...images, ...pickedParts(elements).pictures] : [];
	// Checked here as well as on the server, which sees an edit only once its files are uploaded.
	const tooLarge = added.length > 0 && editing!.images.reduce((sum, image) => sum + image.size, picturesBytes(added)) > MAX_PICTURES_BYTES;
	const limitError = tooLarge ? `Remove images to save (${PICTURES_NOTE}).` : over > 0 ? `Remove ${over} file${over === 1 ? '' : 's'} to save (up to ${MAX_ATTACHMENTS} per message).` : attachments.limitError;
	const ready = (text.trim() || attachments.count > 0 || elements.length > 0 || kept > 0) && !blind && !blocked && !sending && !limitError;
	const handleTextChange = useCallback(
		(next: string) => {
			setText(next);
			onStir();
		},
		[onStir],
	);
	const removeElement = useCallback((id: string) => {
		setElements((current) => current.filter((item) => item.id !== id));
	}, []);
	const placeholder = editing ? 'Edit the queued message' : busy ? 'Queue a message for after this reply' : planning ? 'Describe what to plan' : isChatTask ? 'Ask anything' : 'Reply to Anton';

	/** What an edit would lose if dropped. A pasted key counts by itself, as its name can leave the words as they were. */
	const addedTo = useCallback(
		(message: QueuedMessage) => text.trim() !== message.text.trim() || attachments.count > 0 || elements.length > 0 || secrets.drafted.length > 0,
		[text, attachments.count, elements.length, secrets.drafted.length],
	);
	const openEdit = (message: QueuedMessage) => {
		if (sending || editing?.message.id === message.id) return box.current?.focus();
		if (!editing) {
			secrets.park();
			return show(message, { text, elements, ...attachments.take() });
		}
		// Moving on to another one saves this one, and keeps the draft set aside for it.
		if (ready && edited(editing)) return void saveEdit(editing, message);
		if (limitError && edited(editing)) return box.current?.focus();
		attachments.take();
		secrets.take();
		show(message, editing.stash);
	};
	const show = (message: QueuedMessage, stash: Editing['stash']) => {
		setEditing({ message, files: message.files, images: message.images, element: message.element, stash });
		setElements([]);
		setText(message.text);
	};
	const edited = ({ message, ...now }: Editing) =>
		addedTo(message) || now.files.length !== message.files.length || now.images.length !== message.images.length || now.element !== message.element;
	const closeEdit = () => {
		if (!editing) return;
		attachments.take();
		attachments.restore(editing.stash);
		secrets.unpark();
		setElements(editing.stash.elements);
		setText(editing.stash.text);
		setEditing(null);
		box.current?.focus();
	};
	useLayoutEffect(() => {
		editRef.current = openEdit;
	});
	const editingId = editing?.message.id;
	useEffect(() => {
		if (!editingId) return;
		box.current?.focus();
		box.current?.setSelectionRange(Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER);
		let open = true;
		let warned = false;
		const hold = async () => {
			try {
				await queueApi.holdQueued(sessionId, editingId, true);
				if (open && warned) setNotice(null);
				warned = false;
			} catch (error) {
				if (!open) return;
				warned = true;
				setNotice(`This message may be sent while you edit it: ${error instanceof Error ? error.message : String(error)}`);
				// If it has left the queue, this read says so, and the edit becomes a draft.
				void queryClient.invalidateQueries({ queryKey: queueQuery(sessionId).queryKey });
			}
		};
		void hold();
		const timer = setInterval(() => void hold(), EDIT_HOLD_EVERY_MS);
		return () => {
			open = false;
			clearInterval(timer);
			void queueApi.holdQueued(sessionId, editingId, false).catch(() => undefined);
		};
	}, [editingId, sessionId, queryClient, setNotice]);

	/** Named apart from the files of waiting messages, which an upload of the same name would replace. */
	const upload = (files: FileAttachment[]) => {
		const waiting = queue.messages.flatMap((message) => message.files.map((file) => file.name));
		const names = uniqueUploadNames([...waiting, ...files.map((file) => file.name)]).slice(waiting.length);
		return Promise.all(files.map(({ file }, index) => api.attachToTask(sessionId, file.name === names[index] ? file : new File([file], names[index]!, { type: file.type, lastModified: file.lastModified }))));
	};
	// Only a /command waits to read the saved commands, so any other message goes at once.
	const expand = async (typed: string) => {
		const saved = typed.startsWith('/') ? await queryClient.fetchQuery({ queryKey: ['commands'], queryFn: api.commands, staleTime: 60_000 }) : { commands: [] };
		return expandCommand(typed, saved.commands, true);
	};
	const queued = (list: ImageAttachment[]) => list.map(({ data, mimeType, filename }) => ({ data, mimeType, filename }));

	const saveEdit = async (edit: Editing, next?: QueuedMessage) => {
		const typed = text.trim();
		setSending('edit');
		try {
			const files = await upload(attachments.files);
			const { context } = pickedParts(elements);
			const message = (await expand(typed)) || unsaid({ elements: elements.length + (edit.element ? 1 : 0), images: added.length + edit.images.length, files: files.length + edit.files.length });
			if (secrets.drafted.length) await secrets.save(secrets.drafted);
			await changeQueue(() =>
				queueApi.editQueued(sessionId, edit.message.id, {
					text: typed,
					message,
					context,
					files,
					images: queued(added),
					keepFiles: edit.files.map((file) => file.path),
					keepImages: edit.images.map((image) => image.id),
					keepElement: edit.element,
				}),
			);
			if (next) {
				attachments.take();
				secrets.take();
				show(next, edit.stash);
			} else closeEdit();
		} catch (error) {
			setNotice(`Not saved: ${error instanceof Error ? error.message : String(error)}`);
		} finally {
			setSending(null);
		}
	};

	const submit = async (now: boolean) => {
		if (!ready) return;
		if (editing) return saveEdit(editing);
		const taken = attachments.take();
		const picked = elements;
		const keys = secrets.take();
		const typed = text;
		askToNotify();
		setText('');
		setElements([]);
		const attaching = taken.files.length === 0 ? null : taken.files.length === 1 ? taken.files[0]!.name : `${taken.files.length} files`;
		setSending(attaching);
		setQueueing(!now);
		if (attaching && now) onPending?.({ text: typed.trim(), attaching, ...placeholders(taken) });
		try {
			const attached = await upload(taken.files);
			const typedMessage = await expand(typed.trim());
			const { context, pictures } = pickedParts(picked);
			const sent = [...taken.images, ...pictures].slice(0, MAX_ATTACHMENTS + picked.length);
			// Saved first, so the agent has them as it reads the message.
			if (keys.length) await secrets.save(keys);
			if (now) {
				const message = typedMessage || (picked.length ? ELEMENT_ONLY : taken.images.length && !attached.length ? IMAGE_ONLY : '');
				if (attaching) onPending?.('sent');
				await onSend(withAttachments(context ? `${message}\n\n${context}` : message, attached, 'task'), sent);
			} else {
				const message = typedMessage || unsaid({ elements: picked.length, images: taken.images.length, files: attached.length });
				await changeQueue(() => queueApi.queueMessage(sessionId, { text: typed.trim(), message, context, files: attached, images: queued(sent) }));
			}
		} catch (error) {
			// Put the draft back so nothing typed is lost, and say why it did not go.
			setText((current) => [typed, current].filter(Boolean).join('\n\n'));
			attachments.restore(taken);
			secrets.restore(keys);
			setElements((current) => [...picked, ...current]);
			attachments.setNotice(`${now ? 'Not sent' : 'Not queued'}: ${error instanceof Error ? error.message : String(error)}`);
		} finally {
			onPending?.(null);
			setSending(null);
		}
	};
	// The message being edited went from another page, or was removed there: what was typed stays, as a draft.
	const gone = editing !== null && !sending && !queue.messages.some((message) => message.id === editing.message.id);
	useEffect(() => {
		if (!gone || !editing) return;
		const changed = addedTo(editing.message);
		attachments.restore(editing.stash);
		secrets.unpark(changed);
		setElements((current) => [...editing.stash.elements, ...current]);
		if (changed) setText([text.trimEnd(), editing.stash.text].filter(Boolean).join('\n\n'));
		else setText(editing.stash.text);
		setEditing(null);
		setNotice(changed ? 'That message has left the queue, so your edit is a new draft.' : 'That message has left the queue.');
	}, [gone, editing, text, addedTo, attachments, secrets, setNotice]);

	return (
		<form
			className="contents"
			ref={form}
			onSubmit={(event) => {
				event.preventDefault();
				void submit(!busy);
			}}
			onKeyDown={(event) => {
				// A menu's Escape reaches here through React's tree, though the menu is elsewhere on the page.
				if (event.key !== 'Escape' || !editing || event.defaultPrevented || !event.currentTarget.contains(event.target as Node)) return;
				event.preventDefault();
				closeEdit();
			}}
		>
			<div className="composer relative flex flex-col gap-2 px-3 pt-3 pb-2" {...attachments.dropZone}>
				{editing ? (
					<div className="-mt-1 flex items-center gap-2">
						<span role="status" className="min-w-0 flex-1 truncate text-small font-medium text-(--accent-text)">
							Editing a queued message
						</span>
						<Btn size="sm" variant="ghost" onClick={() => closeEdit()} aria-label="Cancel the edit">
							Cancel <span className="max-sm:hidden"><Kbd keys="esc" size="sm" /></span>
						</Btn>
					</div>
				) : null}
				{editing ? <EditingTray sessionId={sessionId} editing={editing} onChange={setEditing} /> : null}
				{elements.length > 0 ? <ElementChips elements={elements} onRemove={removeElement} /> : null}
				<AttachmentTray attachments={attachments} />
				<DraftedSecrets secrets={secrets} text={text} setText={setText} />
				<ComposerInput inputRef={box} onModEnter={() => void submit(true)} value={text} onChange={handleTextChange} sessionId={sessionId} onPaste={attachments.onPaste} onPasteText={takesSecrets ? secrets.onPasteText : undefined} placeholder={placeholder} />
				{sending && queueing && !editing ? <div className="text-small text-(--text-3)">Attaching {sending}…</div> : null}
				{blocked || editProblem || blind || limitError || attachments.notice ? (
					<div className={blocked || editProblem ? 'text-small text-(--bad)' : 'text-small text-(--warn)'}>
						{blocked ?? editProblem ?? (blind ? `${model?.name ?? 'This model'} cannot see images. Pick a model marked Vision to send them.` : limitError ?? attachments.notice)}
					</div>
				) : null}
				<div className="flex flex-nowrap items-center gap-1.5 max-sm:gap-1">
					{takesSecrets ? (
						<ChatSecretsControl secrets={secrets}>
							{(open) => <ComposerPlus attachments={attachments} run={run} secrets={{ count: secrets.names.length, onOpen: open }} />}
						</ChatSecretsControl>
					) : (
						<ComposerPlus attachments={attachments} run={run} />
					)}
					<ModelPicker value={choice} onChange={edit} route={route} onRoute={setRoute} offerAuto inAuto={inAuto} />
					{isChatTask ? null : <PlanToggle on={planning} onChange={togglePlan} tight={secrets.names.length > 0} />}
					{choice.model ? <ContextMeter sessionId={sessionId} model={choice.model} tight={secrets.names.length > 0} /> : null}
					<div className="flex min-w-0 flex-[1_1_8px] items-center justify-end gap-1.5 overflow-hidden text-micro whitespace-nowrap text-(--text-4) max-sm:invisible">
						{busy && !editing ? (
							<>
								<span className="truncate">Queue</span>
								<Kbd keys="enter" size="sm" />
							</>
						) : null}
					</div>
					{busy ? <IconBtn icon={Square} variant="secondary" label="Stop the agent" onClick={onStopClick} disabled={stopping} /> : null}
					{editing ? (
						<Btn type="submit" variant="primary" disabled={!ready}>
							Save
						</Btn>
					) : (
						<SendButton busy={busy} ready={Boolean(ready)} onSendNow={() => void submit(true)} onQueue={() => void submit(false)} onClosed={() => box.current?.focus()} />
					)}
				</div>
			</div>
		</form>
	);
});

/** While the agent works, Send queues the message for when its reply ends, and Send now has it join the reply. Memoized: the thread around it re-renders with every streamed chunk, and the draft need not. */
export const Composer = memo(function Composer({
	sessionId,
	busy,
	onSend,
	onStop,
	onPending,
	idle = false,
	asking = false,
}: {
	sessionId: string;
	busy?: boolean;
	/** No reply is running or about to: queued fixes may go. */
	idle?: boolean;
	/** The last reply ended on a question or a plan, which queued fixes never answer for you. */
	asking?: boolean;
	onSend: (text: string, images: ImageAttachment[]) => Promise<void>;
	onStop: () => Promise<void>;
	/** A message waiting on its files, for the thread to show as sent while they upload. */
	onPending?: (change: PendingChange) => void;
}) {
	const [stopping, setStopping] = useState(false);
	const handleStop = useCallback(() => {
		setStopping(true);
		void onStop().finally(() => setStopping(false));
	}, [onStop]);
	const queryClient = useQueryClient();
	const models = useModels();
	const session = useQuery(taskQueries.session(sessionId));
	const chosen = session.data?.model ?? models.data?.default ?? '';
	const reasoning = session.data?.reasoning ?? null;
	// One object while the choice holds, so the model picker skips the renders typing causes.
	const choice = useMemo(() => ({ model: chosen, reasoning }), [chosen, reasoning]);
	const planning = session.data?.planMode ?? false;
	const editSeqRef = useRef(0);
	const [editProblem, setEditProblem] = useState<string | null>(null);
	const edit = useCallback(
		(change: Partial<Session>) => {
			const seq = ++editSeqRef.current;
			setEditProblem(null);
			void queryClient.cancelQueries({ queryKey: ['session', sessionId] });
			void queryClient.cancelQueries({ queryKey: ['sessions'] });
			const prevSession = queryClient.getQueryData<Session>(['session', sessionId]);
			const prevList = queryClient.getQueryData<{ sessions: Session[] }>(['sessions']);
			// Show the choice at once; the server's copy replaces it when it lands.
			queryClient.setQueryData<Session>(['session', sessionId], (current) => current && { ...current, ...change });
			queryClient.setQueryData<{ sessions: Session[] }>(['sessions'], (current) =>
				current && { ...current, sessions: current.sessions.map((task) => (task.id === sessionId ? { ...task, ...change } : task)) },
			);
			void api
				.editSession(sessionId, change)
				.then((updated) => {
					if (editSeqRef.current !== seq) return;
					queryClient.setQueryData<Session>(['session', sessionId], (current) => (current ? { ...current, ...updated } : updated));
					queryClient.setQueryData<{ sessions: Session[] }>(['sessions'], (current) =>
						current && { ...current, sessions: current.sessions.map((task) => (task.id === sessionId ? { ...task, ...updated } : task)) },
					);
				})
				.catch((error: unknown) => {
					if (editSeqRef.current !== seq) return;
					if (prevSession !== undefined) queryClient.setQueryData(['session', sessionId], prevSession);
					if (prevList !== undefined) queryClient.setQueryData(['sessions'], prevList);
					setEditProblem(error instanceof Error ? error.message : String(error));
				});
		},
		[queryClient, sessionId],
	);
	const togglePlan = useCallback((planMode: boolean) => edit({ planMode }), [edit]);
	// Moving a task stops its machine first, which saves its files, so it is not shown as moved until the server says so.
	const [moving, setMoving] = useState(false);
	const [moveProblem, setMoveProblem] = useState<string | null>(null);
	const moveTo = useCallback(
		(runOn: RunOn) => {
			setMoving(true);
			setMoveProblem(null);
			api.editSession(sessionId, { runOn })
				.then((updated) => {
					queryClient.setQueryData(['session', sessionId], updated);
					queryClient.setQueryData<{ sessions: Session[] }>(['sessions'], (current) =>
						current && { ...current, sessions: current.sessions.map((task) => (task.id === sessionId ? { ...task, ...updated } : task)) },
					);
				})
				.catch((error: unknown) => setMoveProblem(error instanceof Error ? error.message : String(error)))
				.finally(() => setMoving(false));
		},
		[queryClient, sessionId],
	);
	const working = session.data?.working ?? false;
	const run = useMemo(
		() => ({
			value: session.data?.runOn ?? ('sandbox' as RunOn),
			onChange: moveTo,
			locked: moving ? 'Moving the task: its machine stops first, saving its files.' : working ? 'The agent is working. Move the task once it stops.' : null,
			note: moveProblem,
		}),
		[session.data?.runOn, moveTo, moving, moveProblem, working],
	);
	const route = session.data?.route ?? null;
	// A route picked on another model's row picks that model too, in one change.
	const setRoute = useCallback((next: ModelRoute | null, model?: string) => edit(model ? { model, reasoning: null, route: next } : { route: next }), [edit]);
	const model = models.data?.models.find((item) => item.id === choice.model);
	const budget = useQuery({ ...taskQueries.budget(sessionId), refetchInterval: SAFETY_NET_MS });
	const blocked = budget.data?.blocked ?? null;
	const waiting = session.data ? stateOf(session.data) === 'waiting' : false;
	const isChatTask = Boolean(session.data && isChat(session.data));
	// An outside contributor's code runs in such a review, and the server refuses it secrets.
	const takesSecrets = !session.data?.review || session.data.review.trusted;
	const isStopped = session.data?.status === 'stopped';
	const wakeRef = useRef<(() => void) | null>(null);
	const stir = useCallback(() => wakeRef.current?.(), []);
	const editRef = useRef<((message: QueuedMessage) => void) | null>(null);
	const editQueued = useCallback((message: QueuedMessage) => editRef.current?.(message), []);

	return (
		<div className="shrink-0 pt-1 pr-6 pb-4 pl-4">
			<div className="group/composer relative mx-auto max-w-[720px]">
				{/* The cube steps aside while a dock drawer floats where it sits. */}
				<ComposerMascot busy={Boolean(busy)} waiting={waiting} wakeRef={wakeRef} />
				<ComposerDock sessionId={sessionId} busy={Boolean(busy)} idle={idle} asking={asking} onEditQueued={editQueued}>
					<ComposerCard
						sessionId={sessionId}
						busy={Boolean(busy)}
						isChatTask={isChatTask}
						isStopped={isStopped}
						working={working}
						choice={choice}
						inAuto={Boolean(session.data?.auto)}
						model={model}
						route={route}
						planning={planning}
						run={run}
						takesSecrets={takesSecrets}
						edit={edit}
						setRoute={setRoute}
						togglePlan={togglePlan}
						blocked={blocked}
						editProblem={editProblem}
						stopping={stopping}
						onStopClick={handleStop}
						onSend={onSend}
						onPending={onPending}
						onStir={stir}
						editRef={editRef}
					/>
				</ComposerDock>
			</div>
		</div>
	);
});
