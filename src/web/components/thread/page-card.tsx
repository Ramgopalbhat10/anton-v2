import { type ReactNode, useEffect, useState } from 'react';
import { AppWindow, ExternalLink, Eye, EyeOff, PanelRight } from '@/lib/icons';
import { frameUrl, HtmlFrame } from '@/components/content/html-frame';
import { Btn, Icon, Spinner } from '@/components/kit/signal';
import { notePageRevision, usePageRevision } from '@/lib/page-revisions';
import { useTheme } from '@/lib/theme';
import { openViewer, sameItem, useViewer } from '@/lib/viewer';
import { cn } from '@/lib/utils';

const shell = 'in-card @container/page w-full max-w-[600px] self-start';
const row = 'flex flex-col gap-3 p-1.5 @min-[440px]/page:flex-row @min-[440px]/page:items-stretch';
const frame = 'relative aspect-[16/10] w-full shrink-0 overflow-hidden rounded-control bg-(--bg-app) @min-[440px]/page:w-[184px]';
const hairline = 'pointer-events-none absolute inset-0 rounded-control shadow-[inset_0_0_0_1px_var(--line)]';

function Eyebrow({ children }: { children: ReactNode }) {
	return (
		<span className="flex items-center gap-1.5 text-micro leading-[16px] text-(--text-3)">
			<Icon icon={AppWindow} size={12} className="text-(--accent-text)" />
			{children}
		</span>
	);
}

/** A sketch of a page in a window, never the page itself: the reply runs none of its scripts until it is opened. */
function PageSketch({ title }: { title: string }) {
	return (
		<span aria-hidden className="absolute inset-0 flex flex-col">
			<span className="flex h-4 shrink-0 items-center gap-1 border-b border-(--line) px-2">
				{[0, 1, 2].map((dot) => (
					<span key={dot} className="size-1 rounded-full bg-(--line-strong)" />
				))}
			</span>
			<span className="flex min-h-0 flex-1 flex-col gap-1.5 p-2.5 text-left">
				<span className="truncate text-micro leading-[14px] font-medium text-(--text-2)">{title}</span>
				<span className="h-1 w-3/4 rounded-full bg-(--line)" />
				<span className="h-1 w-1/2 rounded-full bg-(--line)" />
				<span className="mt-auto grid grid-cols-3 gap-1">
					{[0, 1, 2].map((block) => (
						<span key={block} className={cn('h-5 rounded-control border border-(--line)', block === 0 && 'border-(--accent) opacity-60')} />
					))}
				</span>
			</span>
		</span>
	);
}

/**
 * A page the agent saved, as a card rather than the page itself: a sketch and its name, opened beside the chat
 * (the output viewer), expanded inline on demand, or opened in a new tab. A later save of the same page reloads every frame showing it.
 */
export function PageCard({ sessionId, path, title, version }: { sessionId: string; path: string; title: string; version: number }) {
	useEffect(() => notePageRevision(sessionId, path, version), [sessionId, path, version]);
	const revision = usePageRevision(sessionId, path);
	const currentTheme = useTheme();
	const viewer = useViewer();
	const [inline, setInline] = useState(false);
	const item = { sessionId, path };
	const showing = Boolean(viewer && sameItem(viewer.items[viewer.index], item));
	const open = () => {
		setInline(false);
		openViewer(item, [item], sessionId);
	};
	return (
		<div className={cn(shell, 'overflow-hidden transition-shadow duration-(--t-fast)', inline && 'max-w-full', showing && 'shadow-[inset_0_0_0_1px_var(--accent)]')}>
			<div className={row}>
				<button
					type="button"
					onClick={open}
					aria-label={`Open ${title} beside the chat`}
					title="Open beside the chat"
					className={cn(frame, 'group/thumb cursor-pointer outline-none focus-visible:shadow-(--focus)')}
				>
					<PageSketch title={title} />
					<span className={hairline} />
					<span className="absolute inset-0 flex items-center justify-center bg-(--bg-scrim) opacity-0 transition-opacity duration-(--t-fast) group-hover/thumb:opacity-100 group-focus-visible/thumb:opacity-100">
						<span className="inline-flex items-center gap-1.5 rounded-control bg-(--bg-overlay) px-2 py-1 text-small text-(--text) shadow-[0_0_0_1px_var(--line)]">
							<Icon icon={PanelRight} size={13} />
							Open
						</span>
					</span>
				</button>
				<div className="flex min-w-0 flex-1 flex-col gap-1 px-2 pb-1.5 @min-[440px]/page:py-1.5 @min-[440px]/page:pl-0.5">
					<Eyebrow>
						Page
						{version > 1 ? <span className="in-num text-(--text-4)">· v{version}</span> : null}
						{showing ? <span className="text-(--accent-text)">· Open beside the chat</span> : null}
					</Eyebrow>
					<span className="truncate text-body leading-[19px] font-medium text-(--text)" title={title}>
						{title}
					</span>
					<span className="truncate text-micro leading-[16px] text-(--text-4)" title={path}>
						{path}
					</span>
					<span className="mt-auto flex flex-wrap items-center gap-1.5 pt-1.5">
						<Btn size="sm" variant="secondary" icon={PanelRight} onClick={open}>
							Open
						</Btn>
						<Btn size="sm" variant="ghost" icon={inline ? EyeOff : Eye} aria-expanded={inline} onClick={() => setInline((current) => !current)}>
							{inline ? 'Hide' : 'Preview'}
						</Btn>
						<a href={frameUrl(sessionId, path, revision, currentTheme)} target="_blank" rel="noreferrer" aria-label={`Open ${title} in a new tab`} className="sg-btn sg-btn--ghost sg-btn--sm no-underline">
							<Icon icon={ExternalLink} size={13} />
							New tab
						</a>
					</span>
				</div>
			</div>
			{inline ? (
				<div className="max-h-[640px] overflow-auto border-t border-(--line) bg-(--bg-app)">
					<HtmlFrame sessionId={sessionId} path={path} title={title} actions={false} />
				</div>
			) : null}
		</div>
	);
}

/** While the agent writes the page: the same card, its thumbnail still blank. */
export function PageCardPending({ title, editing }: { title: string; editing: boolean }) {
	return (
		<div className={shell} role="status">
			<div className={row}>
				<span aria-hidden className={cn(frame, 'in-sweep')}>
					<span className={hairline} />
				</span>
				<div className="flex min-w-0 flex-1 flex-col gap-1 px-2 pb-1.5 @min-[440px]/page:py-1.5 @min-[440px]/page:pl-0.5">
					<Eyebrow>Page</Eyebrow>
					<span className="truncate text-body leading-[19px] font-medium text-(--text-2)">{title || 'Untitled page'}</span>
					<span className="flex items-center gap-1.5 text-micro leading-[16px] text-(--text-3)">
						<Spinner size={11} />
						{editing ? 'Saving changes' : 'Writing the page'}
					</span>
				</div>
			</div>
		</div>
	);
}
