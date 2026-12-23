import { unrouted } from '../../../core/model-route';
import { ArrowUp, CircleAlert, Plus, Square } from '@/lib/icons';
import type { ReactNode } from 'react';
import { Mascot } from '@/components/marks/mascot';
import { MenuButton } from '@/components/kit/nav';
import { UploadingFiles } from '@/components/composer/attachments';
import { SentImages } from '@/components/thread/sent-images';
import { SentText } from '@/components/thread/sent-text';
import { ModelMark } from '@/components/marks/model-marks';
import { useModels } from '@/lib/models';
import { Btn, Icon, IconBtn, Spinner } from '@/components/kit/signal';
import { Shimmer } from '@/components/kit/shimmer';
import { WorkspacePane } from '@/components/workspace/workspace-pane';
import { shortName } from '@/lib/model-catalog';
import { useOnePane } from '@/lib/one-pane';
import type { Starting } from '@/lib/starting';
import { cn } from '@/lib/utils';

function Bar({ width, className }: { width: string; className?: string }) {
	return <div className={cn('in-pulse h-2.5 rounded-full bg-(--bg-active)', className)} style={{ width }} />;
}

export function ReplySkeleton() {
	return (
		<div aria-hidden className="flex flex-col gap-2.5 pt-1">
			<Bar width="86%" />
			<Bar width="72%" />
			<Bar width="54%" />
		</div>
	);
}

export function HistorySkeleton() {
	return (
		<div aria-hidden className="flex flex-col gap-5">
			<div className="flex justify-end">
				<div className="in-pulse h-9 w-[46%] rounded-control rounded-br-mark bg-(--bg-active)" />
			</div>
			<ReplySkeleton />
		</div>
	);
}

/** `narrow` when no panel is pinned: the task opens on the slim column of panels to pick from, so the skeleton takes that width, not the wide one. */
function WorkspaceSkeleton({ narrow }: { narrow: boolean }) {
	return (
		<WorkspacePane expanded={false} narrow={narrow}>
			<div aria-hidden className="flex h-11 shrink-0 items-center gap-1.5 px-3">
				<div className="in-pulse h-6 w-[72px] rounded-control bg-(--bg-active)" />
				<div className="in-pulse h-6 w-[64px] rounded-control bg-(--bg-active)" />
			</div>
			<div aria-hidden className="flex flex-col gap-3 border-t border-(--line) px-4 pt-4">
				<Bar width="38%" />
				<Bar width="62%" />
				<Bar width="48%" />
				<Bar width="70%" />
			</div>
		</WorkspacePane>
	);
}

/** Drawn the same as the composer it becomes, so nothing blinks out as the page fills in. */
function ComposerSkeleton({ model }: { model: string }) {
	const info = useModels().data?.models.find((item) => item.id === unrouted(model));
	return (
		<div className="shrink-0 pt-1 pr-6 pb-4 pl-4">
			<div aria-hidden className="composer relative mx-auto flex max-w-[720px] flex-col gap-2 px-3 pt-3 pb-2">
				<Mascot mood="working" className="absolute right-5 bottom-[calc(100%-1px)]" />
				<div className="min-h-[38px] text-body leading-[21px] text-(--text-4)">Queue a message for after this reply</div>
				<div className="flex items-center gap-1.5">
					<IconBtn icon={Plus} size="sm" label="Attach files" tabIndex={-1} disabled />
					<div className="flex h-[26px] max-w-[260px] min-w-0 items-center gap-1.5 rounded-card bg-(--bg-overlay) pr-1.5 pl-1 text-(--text-2)">
						{info ? <ModelMark model={info} size={16} /> : <Spinner size={12} tone="neutral" />}
						<span className="min-w-0 truncate text-small">{info ? shortName(info) : 'Model'}</span>
					</div>
					<div className="flex-1" />
					<IconBtn icon={Square} variant="secondary" label="Stop the agent" tabIndex={-1} disabled />
					<IconBtn icon={ArrowUp} variant="inverse" label="Send message" tabIndex={-1} disabled />
				</div>
			</div>
		</div>
	);
}

/** Laid out as the task's page will be, so it opens the moment you send and fills in once the server has made it. */
export function StartingTask({
	starting,
	workspace,
	narrow = false,
	leading,
	onDiscard,
}: {
	starting: Starting;
	workspace: boolean;
	/** No panel will be shown when the task opens. */
	narrow?: boolean;
	leading?: ReactNode;
	onDiscard: () => void;
}) {
	const { session, prompt, attachments, error } = starting;
	const pictures = attachments?.pictures ?? [];
	const files = attachments?.files ?? [];
	const hasAttachments = pictures.length > 0 || files.length > 0;
	const messageText = prompt.trim() ? prompt : hasAttachments ? '' : session.title;
	const onePane = useOnePane();
	const open = workspace && !onePane;
	const chat = !session.projectId;
	const kind = session.spaceId ? 'thread' : chat ? 'chat' : 'task';
	return (
		<div className="@container/workspace flex min-h-0 min-w-0 flex-1">
			<div className={cn('in-enter min-h-0 min-w-0 flex-1 flex-col', open ? 'hidden @min-[700px]/workspace:flex' : 'flex')}>
				<header className="flex h-11 shrink-0 items-center gap-2 border-b border-(--line) pr-3 pl-2 md:pl-4">
					<MenuButton />
					{leading}
					<span className={cn('flex shrink-0 items-center gap-1.5 text-small whitespace-nowrap', error ? 'text-(--bad)' : 'text-(--accent-text)')}>
						<span className={cn('size-1.5 shrink-0 rounded-full', error ? 'bg-(--bad)' : 'in-pulse bg-(--accent)')} />
						<span className="hidden sm:inline">{error ? 'Not started' : 'Starting'}</span>
					</span>
					<span className="min-w-[60px] flex-auto truncate text-body font-medium">{session.title}</span>
				</header>
				<div className="min-h-0 flex-1 overflow-y-auto pt-2 pr-6 pb-5 pl-4">
					<div className="mx-auto flex max-w-[720px] flex-col gap-5">
						{/* Laid out as the message it becomes, its caption line included, so nothing moves when the page fills in. */}
						<div className="in-sent flex flex-col items-end gap-1.5">
							<SentImages pictures={pictures} uploading={!error} />
							<UploadingFiles files={files} uploading={!error} />
							{messageText ? <SentText text={messageText} className="max-w-[min(560px,85%)]" /> : null}
							<div aria-hidden className="in-caption opacity-0">
								&nbsp;
							</div>
						</div>
						{error ? (
							<div role="alert" className="flex flex-col gap-2.5 rounded-control border border-(--bad-line) bg-(--bad-soft) px-3 py-2.5 text-small leading-[18px] text-(--bad)">
								<div className="flex items-start gap-2">
									<Icon icon={CircleAlert} size={12} className="mt-[3px]" />
									<div className="min-w-0 flex-1 break-words">
										Could not start the {kind}: {error}
									</div>
								</div>
								<div className="flex items-center gap-1.5">
									<Btn size="sm" variant="primary" onClick={starting.retry}>
										Try again
									</Btn>
									<Btn
										size="sm"
										variant="ghost"
										onClick={() => {
											starting.discard();
											onDiscard();
										}}
									>
										Discard
									</Btn>
								</div>
							</div>
						) : (
							<div role="status" className="flex flex-col gap-3">
								<div className="flex min-w-0 items-center gap-2 text-small text-(--text-2)">
									<Spinner size={12} />
									<Shimmer className="min-w-0">{`Starting the ${kind}`}</Shimmer>
								</div>
								<ReplySkeleton />
							</div>
						)}
					</div>
				</div>
				<ComposerSkeleton model={session.model} />
			</div>
			{open ? <WorkspaceSkeleton narrow={narrow} /> : null}
		</div>
	);
}
