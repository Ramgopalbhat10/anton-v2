import type {
	FileDiff as PierreFileDiffClass,
	FileDiffContentsLoader,
	PostRenderPhase,
	SelectedLineRange,
	VirtualizedFileDiff as PierreVirtualizedFileDiffClass,
} from '@pierre/diffs';
import { DEFAULT_VIRTUAL_FILE_METRICS } from '@pierre/diffs';
import { type DiffLineAnnotation, FileDiff as PierreFileDiff, useVirtualizer } from '@pierre/diffs/react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Check, ChevronRight, ChevronsDownUp, ChevronsUpDown, Copy, ExternalLink, MessageSquare, MoreHorizontal, Plus, SlidersHorizontal, Undo2, X } from '@/lib/icons';
import { Fragment, type ReactNode, type RefObject, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Disclosure } from '@/components/kit/disclosure';
import { Segmented, SegmentedItem } from '@/components/kit/instrument';
import { FileIcon, FileIcons } from '@/components/marks/file-icons';
import { DiffScrollContainer } from '@/components/content/diff-scroll-container';
import { InlineMarkdown, Markdown } from '@/components/content/markdown';
import { StatusChip } from '@/components/content/file-view';
import { ChangesArt } from '@/components/marks/illustrations';
import { Btn, DiffStat, EmptyState, Icon, IconBtn, Menu, MenuContent, MenuItem, MenuLabel, MenuSeparator, MenuTrigger } from '@/components/kit/signal';
import { api } from '@/lib/api';
import type { FileDiff } from '@/lib/diff';
import {
	ANTON_DIFF_LIST_UNSAFE_CSS,
	AURA_DIFF_THEMES,
	type DiffCommentTarget,
	DIFF_CONTEXT_STEP,
	DiffWorkerProvider,
	getCachedFileDiffMetadata,
	getDiffCommentTargets,
	getLineTextFromDiff,
	getRangeTextFromDiff,
	normalizeDiffLine,
	placeOutdatedComment,
	prepareDiffContextControls,
	resolveCommentTarget,
	setDiffViewPrefs,
	useDiffViewPrefs,
} from '@/lib/pierre-diffs';
import { type ReviewComment, useReviewComments } from '@/lib/review';
import { useTheme } from '@/lib/theme';
import { useElementSize } from '@/lib/use-element-size';
import type { Viewed } from '@/lib/viewed';
import { isGeneratedPath, isTestPath } from '../../../core/patch-hunks';
import { cn } from '@/lib/utils';
import { focusFile, ShowPanel } from '@/lib/workspace';

/** Below this diff pane width (px), split diffs fall back to stacked unified layout. */
const SPLIT_MIN_WIDTH = 720;
const TOOLBAR_COMPACT_WIDTH = 460;
const TOOLBAR_TIGHT_WIDTH = 380;
const STICKY_HEADER_HEIGHT = 32;
const EMPTY_FOREIGN: never[] = [];
// Match the gapless file and separator layout in ANTON_DIFF_LIST_UNSAFE_CSS.
const DIFF_LIST_METRICS = { ...DEFAULT_VIRTUAL_FILE_METRICS, spacing: 0 };

/** The element that scrolls an element vertically: a bounded diff's own scroller, or the page's main view. */
function scrollerOf(element: Element): Element {
	for (let node = element.parentElement; node; node = node.parentElement) {
		const overflow = getComputedStyle(node).overflowY;
		if (overflow === 'auto' || overflow === 'scroll') return node;
	}
	return document.scrollingElement ?? document.documentElement;
}

export function isDiffPaneNarrow(width: number): boolean {
	return width > 0 && width < SPLIT_MIN_WIDTH;
}

export function isDiffToolbarCompact(width: number): boolean {
	return width > 0 && width < TOOLBAR_COMPACT_WIDTH;
}

export function isDiffToolbarTight(width: number): boolean {
	return width > 0 && width < TOOLBAR_TIGHT_WIDTH;
}

/** Draft comments on one file of the diff; absent where the diff is read-only. */
export type Commenting = {
	comments: ReviewComment[];
	onAdd: (comment: ReviewComment) => void;
	onRemove: (comment: ReviewComment) => void;
};

type DraftAnnotationGroup = {
	comments: Array<{ comment: ReviewComment; outdated: boolean }>;
	foreign?: ForeignDiffComment[];
	composer?: { side: ReviewComment['side']; line: number; endLine?: number };
};

/** A read-only comment thread started on the git host (e.g. a GitHub review thread), shown inline but not editable or sendable. */
export type ForeignDiffComment = {
	/** The host's id for the comment that started the thread. */
	id?: string;
	path: string;
	side: 'old' | 'new';
	line: number;
	author: string;
	body: string;
	at?: string;
	outdated?: boolean;
	resolved?: boolean;
	/** The text of the line it was left on. */
	code?: string;
	replies?: Array<{ author: string; body: string; at: string }>;
};

function CommentCard({ comment, onRemove, outdated }: { comment: ReviewComment; onRemove: () => void; outdated?: boolean }) {
	return (
		<div className="in-pop my-1.5 mx-2 flex w-[min(480px,calc(100%-1rem))] items-start gap-2 border-l-2 border-l-(--accent) px-2.5 py-2 font-sans">
			<Icon icon={MessageSquare} size={12} className="mt-[3px] text-(--text-3)" />
			<div className="min-w-0 flex-1 text-small leading-[18px] whitespace-pre-wrap text-(--text)">
				{outdated ? <div className="text-(--text-3)">Line {comment.line} has changed since this comment</div> : null}
				{comment.text}
			</div>
			<IconBtn icon={X} size="xs" label="Delete comment" onClick={onRemove} />
		</div>
	);
}

function CommentForm({
	value,
	onChange,
	onSave,
	onCancel,
}: {
	value: string;
	onChange: (value: string) => void;
	onSave: (text: string) => void;
	onCancel: () => void;
}) {
	const textareaRef = useRef<HTMLTextAreaElement>(null);
	useEffect(() => {
		const el = textareaRef.current;
		if (!el) return;
		// Pierre adds the Shadow DOM annotation slot during layout effects, after React's autoFocus commit step.
		el.focus();
		if (document.activeElement === el) {
			el.closest('.in-pop')?.scrollIntoView?.({ block: 'nearest' });
			return;
		}
		let frame = 0;
		let attempts = 0;
		const retry = () => {
			const node = textareaRef.current;
			if (!node || attempts++ >= 20) return;
			if (document.activeElement !== node) node.focus();
			if (document.activeElement === node) {
				node.closest('.in-pop')?.scrollIntoView?.({ block: 'nearest' });
				return;
			}
			frame = requestAnimationFrame(retry);
		};
		frame = requestAnimationFrame(retry);
		return () => cancelAnimationFrame(frame);
	}, []);
	const save = () => (value.trim() ? onSave(value.trim()) : undefined);
	return (
		<div className="in-pop my-1.5 mx-2 flex w-[min(480px,calc(100%-1rem))] flex-col gap-2 border-l-2 border-l-(--accent) p-2 font-sans">
			<textarea
				ref={textareaRef}
				autoFocus
				rows={2}
				value={value}
				onChange={(event) => onChange(event.target.value)}
				onKeyDown={(event) => {
					if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
						event.preventDefault();
						save();
					}
					if (event.key === 'Escape') {
						event.stopPropagation();
						onCancel();
					}
				}}
				placeholder="What should the agent change here?"
				aria-label="Comment"
				className="sg-field w-full resize-none px-2 py-1.5 text-small leading-[18px]"
			/>
			<div className="flex justify-end gap-1.5">
				<Btn size="xs" variant="ghost" onClick={onCancel}>
					Cancel
				</Btn>
				<Btn size="xs" variant="primary" onClick={save} disabled={!value.trim()}>
					Add comment
				</Btn>
			</div>
		</div>
	);
}

const COMMENT_MARKDOWN = 'text-small leading-[18px] break-words text-(--text) [&_.sg-markdown]:text-small [&_.sg-markdown]:leading-[18px] [&_.sg-markdown]:text-inherit';

/**
 * Pierre scrolls each code column sideways inside its shadow root, so a long file's own scrollbar sits at its very end.
 * This bar stands in for it: it sticks to the bottom of the scroller while any of the file is in view, and drives the
 * columns (Pierre keeps split columns in step itself). The columns' own bars are hidden by ANTON_DIFF_LIST_UNSAFE_CSS.
 */
function StickyScrollbar({ path, container, rendered }: { path: string; container: RefObject<HTMLDivElement | null>; rendered: RefObject<(() => void) | null> }) {
	const bar = useRef<HTMLDivElement>(null);
	const track = useRef<HTMLDivElement>(null);
	useEffect(() => {
		const element = bar.current;
		const inner = track.current;
		if (!element || !inner) return;
		let shadow: ShadowRoot | null = null;
		let columns: HTMLElement[] = [];
		let frame = 0;
		// The widest column's offset the bar last set, and until when Pierre may still copy a narrower column over it.
		let aimed = { left: 0, until: 0 };
		const widest = () => columns.reduce<HTMLElement | null>((best, column) => (!best || column.scrollWidth - column.clientWidth > best.scrollWidth - best.clientWidth ? column : best), null);
		// The bar's range stands for the column's: its thumb is as long, relative to the bar, as the column's view is to its lines.
		const ranges = (column: HTMLElement) => ({ code: column.scrollWidth - column.clientWidth, bar: element.scrollWidth - element.clientWidth });
		// Always the widest column: a narrower one clamps the offset it is given, and read back as a share of its own range it would push the bar on.
		const onCodeScroll = () => {
			const column = widest();
			if (!column) return;
			// Pierre follows whichever column scrolled last for 300 ms and ignores the other. If that was a narrower one, the offset the
			// bar clamped it to is copied onto the widest: that copy leaves the two equal with the narrower at its end, so set it back.
			if (performance.now() < aimed.until && aimed.left - column.scrollLeft > 1) {
				const copied = columns.some((other) => other !== column && Math.abs(other.scrollLeft - column.scrollLeft) <= 1 && other.scrollWidth - other.clientWidth - other.scrollLeft <= 1);
				if (copied) {
					column.scrollLeft = aimed.left;
					return;
				}
			}
			const range = ranges(column);
			if (range.code <= 0 || range.bar <= 0) return;
			const left = (column.scrollLeft * range.bar) / range.code;
			if (Math.abs(element.scrollLeft - left) > 1) element.scrollLeft = left;
		};
		const onBarScroll = () => {
			const column = widest();
			if (!column) return;
			const range = ranges(column);
			if (range.code <= 0 || range.bar <= 0) return;
			const left = (element.scrollLeft * range.code) / range.bar;
			aimed = { left, until: performance.now() + 400 };
			// Every column, as Pierre may be ignoring the widest; the widest first, so its scroll event is the one Pierre follows when it is not.
			for (const each of [column, ...columns.filter((other) => other !== column)]) {
				const to = Math.min(left, each.scrollWidth - each.clientWidth);
				if (Math.abs(each.scrollLeft - to) > 1) each.scrollLeft = to;
			}
		};
		const sizes = typeof ResizeObserver === 'function' ? new ResizeObserver(() => schedule()) : null;
		const mutations = typeof MutationObserver === 'function' ? new MutationObserver(() => schedule()) : null;
		const bind = () => {
			const root = container.current?.querySelector('diffs-container')?.shadowRoot ?? null;
			if (root !== shadow) {
				mutations?.disconnect();
				shadow = root;
				// Virtualized lines mount as the file scrolls by, and a longer one widens the columns without resizing them.
				if (root) mutations?.observe(root, { childList: true, subtree: true });
			}
			const found = shadow ? [...shadow.querySelectorAll<HTMLElement>('[data-code]')] : [];
			if (found.length === columns.length && found.every((column, at) => column === columns[at])) return;
			for (const column of columns) {
				column.removeEventListener('scroll', onCodeScroll);
				sizes?.unobserve(column);
			}
			columns = found;
			for (const column of columns) {
				column.addEventListener('scroll', onCodeScroll, { passive: true });
				sizes?.observe(column);
			}
		};
		const measure = () => {
			frame = 0;
			bind();
			const column = widest();
			const overflowing = Boolean(column && column.clientWidth > 0 && column.scrollWidth - column.clientWidth > 1);
			element.dataset.overflowing = String(overflowing);
			if (!column || !overflowing) return;
			const width = `${Math.round((element.clientWidth * column.scrollWidth) / column.clientWidth)}px`;
			if (inner.style.width !== width) inner.style.width = width;
			const range = ranges(column);
			if (range.code > 0 && range.bar > 0) element.scrollLeft = (column.scrollLeft * range.bar) / range.code;
		};
		function schedule() {
			if (!frame) frame = requestAnimationFrame(measure);
		}
		rendered.current = schedule;
		element.addEventListener('scroll', onBarScroll, { passive: true });
		sizes?.observe(element);
		schedule();
		return () => {
			if (rendered.current === schedule) rendered.current = null;
			cancelAnimationFrame(frame);
			element.removeEventListener('scroll', onBarScroll);
			for (const column of columns) column.removeEventListener('scroll', onCodeScroll);
			sizes?.disconnect();
			mutations?.disconnect();
		};
	}, [container, rendered]);
	return (
		// Chromium puts an overflowing scroller in the tab order on its own, so the bar is a named region Left and Right scroll.
		<div
			ref={bar}
			role="region"
			aria-label={`Scroll ${path} sideways`}
			tabIndex={0}
			data-overflowing="false"
			className="sticky bottom-0 z-[2] min-h-2.5 overflow-x-auto [contain:inline-size] overflow-y-hidden bg-(--bg-surface) outline-none focus-visible:shadow-(--focus) data-[overflowing=false]:hidden"
		>
			<div ref={track} className="h-px" />
		</div>
	);
}

function diffText(file: FileDiff): string {
	if (file.patch) return file.patch;
	return file.lines
		.map((line) => (line.kind === 'hunk' ? `@@ ${line.text} @@` : `${line.kind === 'add' ? '+' : line.kind === 'remove' ? '-' : ' '}${line.text}`))
		.join('\n');
}

function findMountedLineElement(shadow: ShadowRoot, target: DiffCommentTarget, diffStyle: 'split' | 'unified'): HTMLElement | null {
	const el =
		diffStyle === 'split'
			? shadow.querySelector(`${target.side === 'deletions' ? '[data-deletions]' : '[data-additions]'} [data-line="${target.lineNumber}"]`)
			: (target.side === 'deletions'
					? shadow.querySelector(`[data-line="${target.lineNumber}"][data-line-type="change-deletion"]`)
					: shadow.querySelector(`[data-line="${target.lineNumber}"][data-line-type="change-addition"]`) ??
						shadow.querySelector(`[data-line="${target.lineNumber}"][data-line-type="context"]`)) ??
				shadow.querySelector(`[data-line="${target.lineNumber}"]`);
	return el instanceof HTMLElement ? el : null;
}

function DiffLines({
	file,
	commenting,
	foreign = EMPTY_FOREIGN,
	narrow,
	loadDiffFiles,
	onJumpFile,
	scrollRequest,
}: {
	file: FileDiff;
	commenting?: Commenting;
	foreign?: ForeignDiffComment[];
	narrow: boolean;
	loadDiffFiles?: FileDiffContentsLoader;
	onJumpFile?: (direction: 1 | -1) => void;
	scrollRequest?: { side: 'old' | 'new'; line: number; at: number; thread?: string } | null;
}) {
	// The line being commented on and its unsaved text live here, so deleting another comment keeps the draft intact.
	const [draft, setDraft] = useState<{ side: ReviewComment['side']; line: number; endLine?: number } | null>(null);
	const [draftText, setDraftText] = useState('');
	const draftRef = useRef(draft);
	useLayoutEffect(() => {
		draftRef.current = draft;
	}, [draft]);
	const diffContainerRef = useRef<HTMLDivElement>(null);
	const diffInstanceRef = useRef<PierreFileDiffClass<DraftAnnotationGroup> | null>(null);
	const renderedRef = useRef<(() => void) | null>(null);
	const pointerDownRef = useRef(false);
	const restoringFocusRef = useRef(false);
	const [focusedTargetIndex, setFocusedTargetIndex] = useState<number | null>(null);
	const [selectionAnchorIndex, setSelectionAnchorIndex] = useState<number | null>(null);
	const [dragSelection, setDragSelection] = useState<{ side: 'deletions' | 'additions'; start: number; end: number } | null>(null);
	const [expandError, setExpandError] = useState<string | null>(null);
	const [hydrationRevision, setHydrationRevision] = useState(0);
	const partialHydrationRef = useRef<boolean | undefined>(undefined);
	const virtualizer = useVirtualizer();
	const theme = useTheme();
	const prefs = useDiffViewPrefs();
	const rawPatch = useMemo(() => diffText(file), [file]);
	useEffect(() => {
		setExpandError(null);
	}, [rawPatch]);
	const wrappedLoadDiffFiles = useMemo<FileDiffContentsLoader | undefined>(() => {
		if (!loadDiffFiles) return undefined;
		return async (meta) => {
			setExpandError(null);
			try {
				return await loadDiffFiles(meta);
			} catch (error) {
				setExpandError(error instanceof Error && error.message ? error.message : 'Could not expand context.');
				throw error;
			}
		};
	}, [loadDiffFiles]);
	const fileDiff = useMemo(() => getCachedFileDiffMetadata(file, rawPatch), [file, rawPatch]);
	const effectiveDiffStyle: 'split' | 'unified' = prefs.diffStyle === 'split' && !narrow ? 'split' : 'unified';
	const hasCommenting = Boolean(commenting);
	const commentTargets = useMemo(() => (fileDiff && hasCommenting ? getDiffCommentTargets(fileDiff) : []), [fileDiff, hasCommenting, hydrationRevision]);
	const activeTarget = focusedTargetIndex !== null && commentTargets.length > 0 ? commentTargets[Math.min(focusedTargetIndex, commentTargets.length - 1)] : null;
	const activeSelection = useMemo<SelectedLineRange | null>(() => {
		if (dragSelection) return { start: dragSelection.start, end: dragSelection.end, side: dragSelection.side };
		if (!activeTarget) return null;
		if (selectionAnchorIndex === null || commentTargets.length === 0) {
			return { start: activeTarget.lineNumber, end: activeTarget.lineNumber, side: activeTarget.side };
		}
		const anchor = commentTargets[Math.min(selectionAnchorIndex, commentTargets.length - 1)];
		if (!anchor || anchor.side !== activeTarget.side) {
			return { start: activeTarget.lineNumber, end: activeTarget.lineNumber, side: activeTarget.side };
		}
		return {
			start: Math.min(anchor.lineNumber, activeTarget.lineNumber),
			end: Math.max(anchor.lineNumber, activeTarget.lineNumber),
			side: activeTarget.side,
		};
	}, [activeTarget, selectionAnchorIndex, commentTargets, dragSelection]);

	// The lines the composer will cover: the painted selection, resolved into old/new file coordinates.
	const selectionRange = useMemo((): { side: ReviewComment['side']; line: number; endLine: number } | null => {
		if (!activeSelection || !fileDiff) return null;
		const side = activeSelection.side ?? 'additions';
		const first = resolveCommentTarget(fileDiff, side, activeSelection.start);
		const last = resolveCommentTarget(fileDiff, side, activeSelection.end);
		if (first.side !== last.side) return { side: last.side, line: last.line, endLine: last.line };
		return { side: first.side, line: Math.min(first.line, last.line), endLine: Math.max(first.line, last.line) };
	}, [activeSelection, fileDiff]);

	useEffect(() => () => {
		diffInstanceRef.current = null;
	}, []);

	const handlePostRender = useCallback(
		(node: HTMLElement, instance: PierreFileDiffClass<DraftAnnotationGroup>, phase: PostRenderPhase) => {
			diffInstanceRef.current = phase === 'unmount' ? null : instance;
			renderedRef.current?.();
			if (phase === 'unmount') {
				partialHydrationRef.current = undefined;
				return;
			}
			prepareDiffContextControls(node, (target) => {
				// Pierre restores its scroll anchor after onPostRender returns. Only correct it if focus is still clipped.
				requestAnimationFrame(() => {
					if (!target.isConnected || node.shadowRoot?.activeElement !== target || document.activeElement !== node) return;
					const scroller = scrollerOf(node);
					const viewTop = scroller === document.scrollingElement ? 0 : scroller.getBoundingClientRect().top + scroller.clientTop;
					const viewBottom = viewTop + scroller.clientHeight;
					const rect = target.getBoundingClientRect();
					if (rect.height === 0) return;
					const above = rect.top - (viewTop + STICKY_HEADER_HEIGHT);
					const below = rect.bottom - viewBottom;
					const offset = above < 0 ? Math.floor(above) : Math.max(0, Math.ceil(below));
					if (offset) scroller.scrollBy({ top: offset, behavior: 'instant' });
				});
			});
			const partial = instance.fileDiff?.isPartial;
			if (partialHydrationRef.current === true && partial === false) setHydrationRevision((revision) => revision + 1);
			partialHydrationRef.current = partial;
		},
		[],
	);

	const openDraft = useCallback((target: { side: ReviewComment['side']; line: number; endLine?: number }) => {
		if (draftRef.current?.side === target.side && draftRef.current.line === target.line && (draftRef.current.endLine ?? target.line) === (target.endLine ?? target.line)) return;
		setDraft(target);
		setDraftText('');
	}, []);

	const closeDraft = useCallback((restoreFocus = false) => {
		setDraft(null);
		setDraftText('');
		if (restoreFocus) {
			restoringFocusRef.current = true;
			diffContainerRef.current?.focus({ preventScroll: true });
			restoringFocusRef.current = false;
		}
	}, []);

	const scrollTargetIntoView = useCallback(
		(target: DiffCommentTarget, withThread = false): (() => void) | undefined => {
			// The comment cards Pierre slots under a line, to bring into view with it.
			const thread = () => (withThread ? diffContainerRef.current?.querySelector(`diffs-container > [slot="annotation-${target.side}-${target.lineNumber}"]`) : null);
			if (virtualizer) {
				const onDone = () => {};
				virtualizer.scrollSpanIntoView({
					align: 'nearest',
					onDone,
					resolveSpan: () => {
						const host = diffContainerRef.current?.querySelector('diffs-container');
						if (!(host instanceof HTMLElement)) return undefined;
						let rawTop: number | undefined;
						let rawHeight: number | undefined;
						const lineEl = host.shadowRoot ? findMountedLineElement(host.shadowRoot, target, effectiveDiffStyle) : null;
						const lineRect = lineEl?.getBoundingClientRect();
						if (lineEl && lineRect && lineRect.height > 0) {
							rawTop = virtualizer.getOffsetInScrollContainer(lineEl);
							rawHeight = lineRect.height;
						} else {
							const inst = diffInstanceRef.current;
							if (inst && 'getLinePosition' in inst && typeof inst.getLinePosition === 'function') {
								const pos = (inst as PierreVirtualizedFileDiffClass<DraftAnnotationGroup>).getLinePosition(target.lineNumber, target.side);
								if (pos) {
									rawTop = virtualizer.getOffsetInScrollContainer(host) + pos.top;
									rawHeight = pos.height;
								}
							}
						}
						if (rawTop === undefined || rawHeight === undefined) return undefined;
						const cards = thread();
						if (cards instanceof HTMLElement && cards.offsetHeight > 0) {
							// A thread taller than the view would be bottom-aligned, pushing its own line out: fit only what the view holds.
							const room = scrollerOf(host).clientHeight - 2 * STICKY_HEADER_HEIGHT;
							rawHeight = Math.max(rawHeight, Math.min(virtualizer.getOffsetInScrollContainer(cards) + cards.offsetHeight - rawTop, room));
						}
						const top = Math.max(0, rawTop - STICKY_HEADER_HEIGHT);
						return { top, height: rawHeight + (rawTop - top) };
					},
				});
				return () => virtualizer.cancelScroll(onDone);
			}
			const shadow = diffContainerRef.current?.querySelector('diffs-container')?.shadowRoot;
			if (!shadow) return undefined;
			const line = findMountedLineElement(shadow, target, effectiveDiffStyle);
			line?.scrollIntoView?.({ block: 'nearest' });
			const cards = thread();
			if (line && cards instanceof HTMLElement) {
				// Scroll on until the thread's end shows, but never past its line's top under the sticky file header.
				const scroller = scrollerOf(cards);
				const view = scroller === document.scrollingElement ? { top: 0, bottom: window.innerHeight } : scroller.getBoundingClientRect();
				const by = Math.min(cards.getBoundingClientRect().bottom - view.bottom, line.getBoundingClientRect().top - view.top - STICKY_HEADER_HEIGHT);
				if (by > 0) scroller.scrollTop += by;
			}
			return undefined;
		},
		[effectiveDiffStyle, virtualizer],
	);

	useEffect(() => {
		if (!activeTarget) return;
		return scrollTargetIntoView(activeTarget);
	}, [activeTarget, scrollTargetIntoView]);

	// A jump link from the host discussion scrolls to the comment's line once rendered; positions only exist after the diff mounts, so retry briefly.
	useEffect(() => {
		if (!scrollRequest) return;
		let cancel: (() => void) | undefined;
		let attempts = 0;
		const tryScroll = () => {
			cancel?.();
			// A thread's card may sit elsewhere than its line number says (an outdated one's is from the commit it was left on): go to the card.
			const placed = scrollRequest.thread ? foreignPlacesRef.current.find((place) => place.note.id === scrollRequest.thread && place.line > 0) : undefined;
			const target: DiffCommentTarget = placed
				? { side: placed.side, lineNumber: placed.line }
				: { side: scrollRequest.side === 'old' ? 'deletions' : 'additions', lineNumber: scrollRequest.line };
			cancel = scrollTargetIntoView(target, true);
			attempts += 1;
			if (attempts < 6) timer = window.setTimeout(tryScroll, 250);
		};
		let timer = window.setTimeout(tryScroll, 150);
		return () => {
			window.clearTimeout(timer);
			cancel?.();
		};
	}, [scrollRequest?.at, scrollTargetIntoView]);

	const options = useMemo(
		() => ({
			theme: AURA_DIFF_THEMES,
			themeType: theme,
			preferredHighlighter: 'highlights' as const,
			disableFileHeader: true,
			diffStyle: effectiveDiffStyle,
			diffIndicators: prefs.diffIndicators,
			lineDiffType: prefs.lineDiffType,
			disableBackground: prefs.disableBackground,
			disableLineNumbers: prefs.disableLineNumbers,
			overflow: prefs.overflow,
			hunkSeparators: 'line-info' as const,
			expansionLineCount: DIFF_CONTEXT_STEP,
			enableGutterUtility: hasCommenting,
			loadDiffFiles: wrappedLoadDiffFiles,
			tokenizeMaxLineLength: 4_000,
			unsafeCSS: ANTON_DIFF_LIST_UNSAFE_CSS,
			enableLineSelection: hasCommenting,
			onLineSelectionEnd: hasCommenting
				? (range: SelectedLineRange | null) => {
						setDragSelection(range ? { side: range.side ?? 'additions', start: range.start, end: range.end } : null);
					}
				: undefined,
			onPostRender: handlePostRender,
		}),
		[
			theme,
			effectiveDiffStyle,
			prefs.diffIndicators,
			prefs.lineDiffType,
			prefs.disableBackground,
			prefs.disableLineNumbers,
			prefs.overflow,
			hasCommenting,
			wrappedLoadDiffFiles,
			handlePostRender,
		],
	);

	// Where each host thread shows. One GitHub calls outdated carries the line number of the commit it was left on, so it is
	// found again by that line's text, and only lands at the top of the file when today's diff no longer shows anything like it.
	const foreignPlaces = useMemo((): Array<{ note: ForeignDiffComment; side: 'deletions' | 'additions'; line: number }> => {
		if (!fileDiff) return [];
		const fileAnnotationSide = fileDiff.type === 'deleted' ? 'deletions' : 'additions';
		return foreign.map((note) => {
			const side = note.side === 'old' ? ('deletions' as const) : ('additions' as const);
			if (!note.outdated) return { note, side, line: note.line };
			const line = placeOutdatedComment(fileDiff, side, note.line, note.code);
			return line === null ? { note, side: fileAnnotationSide, line: 0 } : { note, side, line };
		});
	}, [fileDiff, foreign, hydrationRevision]);
	const foreignPlacesRef = useRef(foreignPlaces);
	useEffect(() => {
		foreignPlacesRef.current = foreignPlaces;
	}, [foreignPlaces]);

	const lineAnnotations = useMemo<DiffLineAnnotation<DraftAnnotationGroup>[]>(() => {
		if (!fileDiff || (!commenting && foreign.length === 0)) return [];
		if (!fileDiff) return [];
		const fileAnnotationSide = fileDiff.type === 'deleted' ? 'deletions' : 'additions';
		const grouped = new Map<string, DiffLineAnnotation<DraftAnnotationGroup>>();
		const ensureGroup = (side: 'deletions' | 'additions', lineNumber: number) => {
			const key = `${side}:${lineNumber}`;
			let entry = grouped.get(key);
			if (!entry) {
				entry = { side, lineNumber, metadata: { comments: [] } };
				grouped.set(key, entry);
			}
			return entry;
		};
		for (const { note, side, line } of foreignPlaces) {
			const entry = ensureGroup(side, line);
			entry.metadata.foreign = [...(entry.metadata.foreign ?? []), note];
		}
		for (const comment of commenting?.comments ?? []) {
			const side = comment.side === 'old' ? 'deletions' : 'additions';
			const currentCode = getRangeTextFromDiff(fileDiff, side, comment.line, comment.endLine ?? comment.line);
			const outdated = currentCode === null || normalizeDiffLine(currentCode) !== normalizeDiffLine(comment.code);
			const targetSide = outdated ? fileAnnotationSide : side;
			const targetLine = outdated ? 0 : comment.line;
			ensureGroup(targetSide, targetLine).metadata.comments.push({ comment, outdated });
		}
		if (draft) {
			const targetSide = draft.side === 'old' ? 'deletions' : 'additions';
			ensureGroup(targetSide, draft.endLine ?? draft.line).metadata.composer = draft;
		}
		return [...grouped.values()];
	}, [fileDiff, commenting, foreign, foreignPlaces, draft, hydrationRevision]);

	const renderAnnotation = useCallback(
		(annotation: DiffLineAnnotation<DraftAnnotationGroup>) => {
			const { comments, composer, foreign: notes } = annotation.metadata;
			return (
				<Fragment>
					{(notes ?? []).map((note, index) => (
						<details key={`foreign-${index}`} open={!note.resolved} className="in-pop group/details my-1.5 mx-2 w-[min(480px,calc(100%-1rem))] px-2.5 py-2 font-sans">
							<summary className="flex cursor-pointer list-none flex-col gap-0.5 text-micro text-(--text-3) outline-none">
								<span className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
									<Icon icon={MessageSquare} size={11} className="shrink-0" />
									<span className="font-medium text-(--text-2)">{note.author}</span>
									{note.outdated ? <span className="rounded-control bg-(--warn-soft) px-1 py-px text-(--warn)">outdated</span> : null}
									{note.resolved ? <span className="rounded-control bg-(--ok-soft) px-1 py-px text-(--ok)">resolved</span> : null}
									<span>· on GitHub</span>
									{(note.replies?.length ?? 0) > 0 ? <span>· {note.replies!.length} {note.replies!.length === 1 ? 'reply' : 'replies'}</span> : null}
								</span>
								<InlineMarkdown text={note.body.trim().split('\n')[0] ?? ''} links={false} className="truncate group-open/details:hidden" />
							</summary>
							<div className="mt-1 flex flex-col gap-2">
								<div className={COMMENT_MARKDOWN}>
									<Markdown text={note.body} />
								</div>
								{(note.replies ?? []).map((reply, at) => (
									<div key={at} className="flex flex-col gap-0.5 border-l-2 border-l-(--line) pl-2">
										<span className="text-micro font-medium text-(--text-2)">{reply.author}</span>
										<div className={COMMENT_MARKDOWN}>
											<Markdown text={reply.body} />
										</div>
									</div>
								))}
							</div>
						</details>
					))}
					{comments.map((item, index) => (
						<CommentCard key={index} comment={item.comment} outdated={item.outdated} onRemove={() => commenting?.onRemove(item.comment)} />
					))}
					{composer ? (
						<CommentForm
							key={`${composer.side}:${composer.line}`}
							value={draftText}
							onChange={setDraftText}
							onCancel={() => closeDraft(true)}
							onSave={(body) => {
								if (!fileDiff) return;
								const side = composer.side === 'old' ? 'deletions' : 'additions';
								const end = composer.endLine ?? composer.line;
								const code = getRangeTextFromDiff(fileDiff, side, composer.line, end) ?? '';
								commenting?.onAdd({ path: file.path, side: composer.side, line: composer.line, endLine: end !== composer.line ? end : undefined, code, text: body });
								closeDraft(true);
							}}
						/>
					) : null}
				</Fragment>
			);
		},
		[commenting, file.path, fileDiff, draftText, closeDraft],
	);

	const renderGutterUtility = useCallback(
		(getHoveredLine: () => { lineNumber: number; side: 'deletions' | 'additions' } | undefined) => (
			<button
				type="button"
				aria-label="Comment on line"
				onClick={(event) => {
					event.stopPropagation();
					const hovered = getHoveredLine();
					if (!hovered || !fileDiff) return;
					openDraft(resolveCommentTarget(fileDiff, hovered.side, hovered.lineNumber));
				}}
				className="inline-flex size-4 translate-x-1 cursor-pointer items-center justify-center rounded-control bg-(--accent) text-(--accent-fg) shadow-(--sh-1) outline-none focus-visible:shadow-(--focus)"
			>
				<Icon icon={Plus} size={11} />
			</button>
		),
		[fileDiff, openDraft],
	);

	if (!fileDiff || fileDiff.hunks.length === 0) {
		return (
			<div className="border-t border-(--line) px-3 py-2 text-small text-(--text-3)">
				{commenting?.comments.map((comment, at) => (
					<CommentCard key={at} comment={comment} outdated onRemove={() => commenting.onRemove(comment)} />
				))}
				{file.status === 'D'
					? 'The file was deleted.'
					: file.prevPath
						? `Renamed from ${file.prevPath}.`
						: 'No lines to show: the file is empty or binary.'}
			</div>
		);
	}

	const keyboardProps =
		hasCommenting && commentTargets.length > 0
			? {
					tabIndex: 0,
					role: 'region' as const,
					'aria-label': `Diff for ${file.path}. Use Up or Down arrows to choose a line, Shift with them for a range, Enter to comment, square brackets to jump hunks and files.`,
					onPointerDown: (event: React.PointerEvent<HTMLDivElement>) => {
						pointerDownRef.current = true;
						if (!(event.target instanceof Element) || !event.target.closest('[slot]')) setFocusedTargetIndex(null);
					},
					onFocus: (event: React.FocusEvent<HTMLDivElement>) => {
						const fromPointer = pointerDownRef.current;
						const fromRestore = restoringFocusRef.current;
						pointerDownRef.current = false;
						if (event.target === event.currentTarget && !fromPointer && !fromRestore) {
							setFocusedTargetIndex((current) => (current === null ? 0 : Math.min(current, commentTargets.length - 1)));
						}
					},
					onBlur: (event: React.FocusEvent<HTMLDivElement>) => {
						pointerDownRef.current = false;
						if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
							setFocusedTargetIndex(null);
							setSelectionAnchorIndex(null);
							setDragSelection(null);
						}
					},
					onKeyDown: (event: React.KeyboardEvent<HTMLDivElement>) => {
						if (event.target !== event.currentTarget) return;
						// Extending stops at a side boundary: a range cannot span old and new lines, so the cursor stays put.
						const move = (current: number | null, delta: number, extend: boolean): number => {
							const base = current === null ? (delta > 0 ? -1 : commentTargets.length) : current;
							let next = Math.min(Math.max(base + delta, 0), commentTargets.length - 1);
							if (extend && current !== null) {
								const anchor = commentTargets[Math.min(selectionAnchorIndex ?? current, commentTargets.length - 1)];
								const target = commentTargets[next];
								if (anchor && target && anchor.side !== target.side) next = current;
							}
							return next;
						};
						if (event.key === 'ArrowDown' || event.key === 'j') {
							event.preventDefault();
							const extend = event.shiftKey && event.key.startsWith('Arrow');
							if (extend && selectionAnchorIndex === null && focusedTargetIndex !== null) setSelectionAnchorIndex(focusedTargetIndex);
							if (!extend) setSelectionAnchorIndex(null);
							setFocusedTargetIndex((current) => move(current, 1, extend));
						} else if (event.key === 'ArrowUp' || event.key === 'k') {
							event.preventDefault();
							const extend = event.shiftKey && event.key.startsWith('Arrow');
							if (extend && selectionAnchorIndex === null && focusedTargetIndex !== null) setSelectionAnchorIndex(focusedTargetIndex);
							if (!extend) setSelectionAnchorIndex(null);
							setFocusedTargetIndex((current) => move(current, -1, extend));
						} else if (event.key === ']' || event.key === '[') {
							if (!fileDiff) return;
							event.preventDefault();
							// Jump the cursor to the first line of the next or previous hunk; the selection effect scrolls it into view.
							const current = activeTarget?.lineNumber ?? 0;
							const starts = fileDiff.hunks.map((hunk) => hunk.additionStart).sort((a, b) => a - b);
							const hunkLine = event.key === ']' ? starts.find((line) => line > current) : [...starts].reverse().find((line) => line < current);
							if (hunkLine === undefined) return;
							const index = commentTargets.findIndex((target) => target.side === 'additions' && target.lineNumber >= hunkLine);
							if (index >= 0) {
								setSelectionAnchorIndex(null);
								setDragSelection(null);
								setFocusedTargetIndex(index);
							}
						} else if (event.key === '}' || event.key === '{') {
							if (!onJumpFile) return;
							event.preventDefault();
							onJumpFile(event.key === '}' ? 1 : -1);
						} else if (event.key === 'Home') {
							event.preventDefault();
							setSelectionAnchorIndex(null);
							setFocusedTargetIndex(0);
						} else if (event.key === 'End') {
							event.preventDefault();
							setSelectionAnchorIndex(null);
							setFocusedTargetIndex(commentTargets.length - 1);
						} else if ((event.key === 'Enter' || event.key === 'c') && !event.metaKey && !event.ctrlKey && !event.altKey) {
							event.preventDefault();
							if (selectionRange) openDraft({ side: selectionRange.side, line: selectionRange.line, endLine: selectionRange.endLine });
						} else if (event.key === 'Escape' && (focusedTargetIndex !== null || dragSelection !== null)) {
							event.preventDefault();
							setFocusedTargetIndex(null);
							setSelectionAnchorIndex(null);
							setDragSelection(null);
						}
					},
				}
			: {};

	return (
		<div
			ref={diffContainerRef}
			className={cn('anton-diff', hasCommenting && 'outline-none focus-visible:shadow-(--focus-inset)')}
			{...keyboardProps}
		>
			{expandError ? (
				<div role="alert" className="flex items-center justify-between gap-2 border-b border-(--line) bg-(--bad-soft) px-2.5 py-1 text-micro text-(--bad)">
					<span className="min-w-0 truncate" title={expandError}>
						{expandError}
					</span>
					<IconBtn icon={X} size="xs" label="Dismiss expansion error" onClick={() => setExpandError(null)} />
				</div>
			) : null}
			<PierreFileDiff
				fileDiff={fileDiff}
				metrics={DIFF_LIST_METRICS}
				options={options}
				selectedLines={hasCommenting ? activeSelection : undefined}
				lineAnnotations={hasCommenting || foreign.length > 0 ? lineAnnotations : undefined}
				renderAnnotation={hasCommenting || foreign.length > 0 ? renderAnnotation : undefined}
				renderGutterUtility={hasCommenting ? renderGutterUtility : undefined}
			/>
			<StickyScrollbar path={file.path} container={diffContainerRef} rendered={renderedRef} />
		</div>
	);
}

export function DiffViewControls({ narrow = false, compact = false }: { narrow?: boolean; compact?: boolean }) {
	const prefs = useDiffViewPrefs();
	return (
		<div className="flex shrink-0 items-center gap-1">
			{compact ? null : (
				<Segmented label="Diff layout" role="radiogroup">
					<SegmentedItem
						role="radio"
						size="sm"
						on={prefs.diffStyle === 'split'}
						title={narrow ? 'Split view (auto-stacked while narrow)' : 'Side-by-side split view'}
						onClick={() => setDiffViewPrefs({ diffStyle: 'split' })}
					>
						Split
					</SegmentedItem>
					<SegmentedItem
						role="radio"
						size="sm"
						on={prefs.diffStyle === 'unified'}
						title="Unified stacked view"
						onClick={() => setDiffViewPrefs({ diffStyle: 'unified' })}
					>
						Stacked
					</SegmentedItem>
				</Segmented>
			)}
			<Menu>
				<MenuTrigger asChild>
					<IconBtn icon={SlidersHorizontal} size="xs" label="Diff display options" className="shrink-0" />
				</MenuTrigger>
				<MenuContent align="end" className="w-[210px]">
					{compact ? (
						<>
							<MenuLabel>Layout</MenuLabel>
							<MenuItem checked={prefs.diffStyle === 'split'} onSelect={() => setDiffViewPrefs({ diffStyle: 'split' })}>
								{narrow ? 'Split (auto-stacked)' : 'Split'}
							</MenuItem>
							<MenuItem checked={prefs.diffStyle === 'unified'} onSelect={() => setDiffViewPrefs({ diffStyle: 'unified' })}>
								Stacked
							</MenuItem>
							<MenuSeparator />
						</>
					) : null}
					<MenuLabel>Indicators</MenuLabel>
					<MenuItem checked={prefs.diffIndicators === 'bars'} onSelect={() => setDiffViewPrefs({ diffIndicators: 'bars' })}>
						Bars
					</MenuItem>
					<MenuItem checked={prefs.diffIndicators === 'classic'} onSelect={() => setDiffViewPrefs({ diffIndicators: 'classic' })}>
						Classic (+/-)
					</MenuItem>
					<MenuItem checked={prefs.diffIndicators === 'none'} onSelect={() => setDiffViewPrefs({ diffIndicators: 'none' })}>
						None
					</MenuItem>
					<MenuSeparator />
					<MenuLabel>Inline diff</MenuLabel>
					<MenuItem checked={prefs.lineDiffType === 'word-alt'} onSelect={() => setDiffViewPrefs({ lineDiffType: 'word-alt' })}>
						Word (smart)
					</MenuItem>
					<MenuItem checked={prefs.lineDiffType === 'word'} onSelect={() => setDiffViewPrefs({ lineDiffType: 'word' })}>
						Word
					</MenuItem>
					<MenuItem checked={prefs.lineDiffType === 'char'} onSelect={() => setDiffViewPrefs({ lineDiffType: 'char' })}>
						Character
					</MenuItem>
					<MenuItem checked={prefs.lineDiffType === 'none'} onSelect={() => setDiffViewPrefs({ lineDiffType: 'none' })}>
						Off
					</MenuItem>
					<MenuSeparator />
					<MenuLabel>Display</MenuLabel>
					<MenuItem
						checked={!prefs.disableBackground}
						onSelect={(event) => {
							event.preventDefault();
							setDiffViewPrefs({ disableBackground: !prefs.disableBackground });
						}}
					>
						Line backgrounds
					</MenuItem>
					<MenuItem
						checked={prefs.overflow === 'wrap'}
						onSelect={(event) => {
							event.preventDefault();
							setDiffViewPrefs({ overflow: prefs.overflow === 'wrap' ? 'scroll' : 'wrap' });
						}}
					>
						Wrap lines
					</MenuItem>
					<MenuItem
						checked={!prefs.disableLineNumbers}
						onSelect={(event) => {
							event.preventDefault();
							setDiffViewPrefs({ disableLineNumbers: !prefs.disableLineNumbers });
						}}
					>
						Line numbers
					</MenuItem>
				</MenuContent>
			</Menu>
		</div>
	);
}

function useCopied(): [string | null, (what: string, text: string) => void] {
	const [copied, setCopied] = useState<string | null>(null);
	return [
		copied,
		(what, text) =>
			void navigator.clipboard?.writeText(text).then(() => {
				setCopied(what);
				setTimeout(() => setCopied(null), 1200);
			}),
	];
}

/** Revert asks twice, since it cannot be undone. */
function FileMenu({ file, sessionId, revertTo }: { file: FileDiff; sessionId?: string; revertTo: 'base' | 'pushed' }) {
	const queryClient = useQueryClient();
	const showPanel = useContext(ShowPanel);
	const [copied, copy] = useCopied();
	const [confirming, setConfirming] = useState(false);
	const revert = useMutation({
		mutationFn: () => api.revertFile(sessionId!, file.path, revertTo),
		onSuccess: () => {
			setConfirming(false);
			void queryClient.invalidateQueries({ queryKey: ['changes', sessionId] });
			void queryClient.invalidateQueries({ queryKey: ['files', sessionId] });
		},
	});
	return (
		<>
			{revert.isError ? <span className="max-w-[40%] truncate text-micro text-(--bad)">{revert.error.message}</span> : null}
			<Menu onOpenChange={(open) => (open ? undefined : setConfirming(false))}>
				<MenuTrigger asChild>
					<IconBtn icon={MoreHorizontal} size="xs" label={`Actions for ${file.path}`} className="shrink-0" />
				</MenuTrigger>
				<MenuContent align="end" className="w-[220px]">
					{sessionId && file.status !== 'D' ? (
						<MenuItem
							icon={ExternalLink}
							onSelect={() => {
								focusFile(sessionId, file.path);
								showPanel('Files');
							}}
						>
							Open in Files
						</MenuItem>
					) : null}
					<MenuItem
						icon={Copy}
						onSelect={(event) => {
							event.preventDefault();
							copy('path', file.path);
						}}
					>
						{copied === 'path' ? 'Path copied' : 'Copy path'}
					</MenuItem>
					<MenuItem
						icon={Copy}
						onSelect={(event) => {
							event.preventDefault();
							copy('diff', diffText(file));
						}}
					>
						{copied === 'diff' ? 'Diff copied' : 'Copy diff'}
					</MenuItem>
					{sessionId ? (
						<>
							<MenuSeparator />
							<MenuItem
								icon={Undo2}
								disabled={revert.isPending}
								title={revertTo === 'pushed' ? 'Drop the edits to this file since the last push' : 'Put this file back as it is on the base branch'}
								className="text-(--bad)"
								onSelect={(event) => {
									if (confirming) return revert.mutate();
									event.preventDefault();
									setConfirming(true);
								}}
							>
								{revert.isPending ? 'Reverting…' : confirming ? 'Click again to revert' : revertTo === 'pushed' ? 'Revert to the last push' : 'Revert file'}
							</MenuItem>
						</>
					) : null}
				</MenuContent>
			</Menu>
		</>
	);
}

export function useOpenFiles(files: FileDiff[], { virtualized = false, closed }: { virtualized?: boolean; closed?: (file: FileDiff) => boolean } = {}) {
	const [chosen, setChosen] = useState<Map<string, boolean>>(() => new Map());
	// A handful of files open by themselves; a longer list opens only its first, so it reads as a list.
	// Virtualized panes keep long diffs open without stalling layout. `closed` keeps some shut (read, generated, tests).
	const openable = closed ? files.filter((file) => !closed(file)) : files;
	const opensItself = (file: FileDiff) => !closed?.(file) && (virtualized || file.lines.length <= 800) && (openable.length <= 4 || openable[0] === file);
	const isOpen = (path: string) => chosen.get(path) ?? opensItself(files.find((file) => file.path === path)!);
	const allOpen = files.length > 0 && files.every((file) => isOpen(file.path));
	return {
		isOpen,
		allOpen,
		set: (path: string, open: boolean) => setChosen((now) => new Map(now).set(path, open)),
		setAll: (open: boolean) => setChosen(new Map(files.map((file) => [file.path, open]))),
	};
}

type OpenFiles = ReturnType<typeof useOpenFiles>;

export function ExpandAll({ open }: { open: OpenFiles }) {
	return (
		<IconBtn
			icon={open.allOpen ? ChevronsDownUp : ChevronsUpDown}
			size="xs"
			label={open.allOpen ? 'Collapse all files' : 'Expand all files'}
			onClick={() => open.setAll(!open.allOpen)}
			className="shrink-0"
		/>
	);
}

/** A file's row stays at the top while you read down its diff. */
export function ChangeList({
	files,
	open,
	selected,
	sessionId,
	revertTo = 'base',
	review,
	foreign,
	narrow: narrowProp,
	loadDiffFiles,
	viewed,
	fold = false,
}: {
	files: FileDiff[];
	open: OpenFiles;
	selected?: { path: string; line?: number; side?: 'old' | 'new' | null; thread?: string; at: number } | null;
	sessionId?: string;
	revertTo?: 'base' | 'pushed';
	review?: ReturnType<typeof useReviewComments>;
	foreign?: ForeignDiffComment[];
	narrow?: boolean;
	loadDiffFiles?: FileDiffContentsLoader;
	/** Given, each file takes a Viewed mark (the button, or v in its diff); marking one folds it. */
	viewed?: Viewed;
	/** Tags generated files and tests, which the caller keeps folded. */
	fold?: boolean;
}) {
	const rows = useRef(new Map<string, HTMLElement>());
	const markViewed = (file: FileDiff, on: boolean) => {
		viewed?.set(file.path, file.patch, on);
		open.set(file.path, !on);
	};
	const [listRef, listSize] = useElementSize<HTMLDivElement>();
	const narrow = narrowProp ?? isDiffPaneNarrow(listSize.width);
	useEffect(() => {
		if (!selected) return;
		open.set(selected.path, true);
		rows.current.get(selected.path)?.scrollIntoView?.({ block: 'start' });
	}, [selected?.at]);
	return (
		<DiffWorkerProvider>
			<div ref={narrowProp === undefined ? listRef : undefined} role="list" aria-label="Changed files">
				{files.map((file) => {
					const isOpen = open.isOpen(file.path);
					const slash = file.path.lastIndexOf('/');
					const comments = review?.comments.filter((comment) => comment.path === file.path) ?? [];
					const seen = viewed?.state(file.path, file.patch) ?? 'unseen';
					const kind = fold ? (isGeneratedPath(file.path) ? 'Generated' : isTestPath(file.path) ? 'Test' : null) : null;
					return (
						<section
							role="listitem"
							key={file.path}
							ref={(element) => void (element ? rows.current.set(file.path, element) : rows.current.delete(file.path))}
							aria-label={file.path}
							className="border-b border-(--line) last:border-b-0"
							onKeyDown={
								viewed
									? (event) => {
											const target = event.target as HTMLElement;
											if (event.key !== 'v' || event.metaKey || event.ctrlKey || event.altKey || target.closest('input, textarea, [contenteditable="true"]')) return;
											event.preventDefault();
											markViewed(file, seen !== 'viewed');
										}
									: undefined
							}
						>
							<div className="sticky top-0 z-[1] flex h-8 items-center gap-1.5 bg-[linear-gradient(180deg,var(--bg-surface),var(--bg-surface))] pr-1 pl-1.5">
								<button
									type="button"
									aria-expanded={isOpen}
									onClick={() => open.set(file.path, !isOpen)}
									title={file.prevPath ? `${file.prevPath} → ${file.path}` : file.path}
									className="flex h-6 min-w-0 flex-1 items-center gap-1.5 rounded-control pr-1 text-left outline-none focus-visible:shadow-(--focus)"
								>
									<Icon icon={ChevronRight} size={12} className={cn('text-(--text-3) transition-transform duration-(--t-fast)', isOpen && 'rotate-90')} />
									<FileIcon path={file.path} />
									<span className={cn('shrink-0 truncate text-small', selected?.path === file.path ? 'text-(--accent-text)' : 'text-(--text)')}>{file.path.slice(slash + 1)}</span>
									{slash > 0 ? <span className="min-w-0 truncate text-micro text-(--text-4)">{file.path.slice(0, slash)}</span> : null}
									{file.prevPath ? <span className="min-w-0 truncate text-micro text-(--text-4)">← {file.prevPath}</span> : null}
								</button>
								{comments.length ? (
									<span className="inline-flex shrink-0 items-center gap-1 text-micro text-(--accent-text)" title={`${comments.length} draft ${comments.length === 1 ? 'comment' : 'comments'}`}>
										<Icon icon={MessageSquare} size={12} />
										{comments.length}
									</span>
								) : null}
								{kind ? <span className="shrink-0 rounded-control px-1.5 text-micro text-(--text-3) shadow-[inset_0_0_0_1px_var(--line)]">{kind}</span> : null}
								{file.status === 'M' ? null : <StatusChip status={file.status} />}
								<span className="in-num shrink-0">
									<DiffStat added={file.added} removed={file.removed} />
								</span>
								{viewed ? (
									<button
										type="button"
										role="checkbox"
										aria-checked={seen === 'viewed'}
										aria-label={`Viewed ${file.path}`}
										title={seen === 'changed' ? 'Changed since you marked it viewed (v)' : 'Mark as viewed (v)'}
										onClick={() => markViewed(file, seen !== 'viewed')}
										className={cn(
											'flex h-6 shrink-0 items-center gap-1 rounded-control px-1.5 text-micro outline-none focus-visible:shadow-(--focus)',
											seen === 'viewed' ? 'text-(--text-2)' : seen === 'changed' ? 'text-(--warn)' : 'text-(--text-3) hover:text-(--text-2)',
										)}
									>
										<span
											className={cn(
												'flex size-3.5 items-center justify-center rounded-mark shadow-[inset_0_0_0_1px_var(--line-strong)]',
												seen === 'viewed' && 'text-(--ok)',
											)}
										>
											{seen === 'viewed' ? <Icon icon={Check} size={10} /> : null}
										</span>
										{seen === 'changed' ? 'Changed' : 'Viewed'}
									</button>
								) : null}
								<FileMenu file={file} sessionId={sessionId} revertTo={revertTo} />
							</div>
							<Disclosure open={isOpen}>
								<DiffLines
									file={file}
									narrow={narrow}
									loadDiffFiles={loadDiffFiles}
									foreign={foreign?.filter((note) => note.path === file.path)}
									scrollRequest={selected?.path === file.path && selected.line ? { side: selected.side ?? 'new', line: selected.line, at: selected.at, thread: selected.thread } : null}
									onJumpFile={(direction) => {
										const at = files.findIndex((entry) => entry.path === file.path);
										const next = files[at + direction];
										if (!next) return;
										open.set(next.path, true);
										const section = rows.current.get(next.path);
										section?.scrollIntoView?.({ block: 'start' });
										requestAnimationFrame(() => {
											rows.current.get(next.path)?.querySelector<HTMLElement>('[role="region"]')?.focus({ preventScroll: true });
										});
									}}
									commenting={
										review && {
											comments,
											onAdd: review.add,
											onRemove: review.remove,
										}
									}
								/>
							</Disclosure>
						</section>
					);
				})}
			</div>
		</DiffWorkerProvider>
	);
}

export function FilesSummary({ files, className }: { files: FileDiff[]; className?: string }) {
	const added = files.reduce((sum, file) => sum + file.added, 0);
	const removed = files.reduce((sum, file) => sum + file.removed, 0);
	return (
		<span className={cn('flex shrink-0 items-center gap-2 text-micro text-(--text-3)', className)}>
			<span className="in-num">
				{files.length} {files.length === 1 ? 'file' : 'files'}
			</span>
			<span className="in-num">
				<DiffStat added={added} removed={removed} />
			</span>
		</span>
	);
}

export function DiffList({
	files,
	empty,
	sessionId,
	branch,
	base,
	foreign,
	selected,
	loadDiffFiles,
	bounded = false,
	review,
	viewed,
	fold = false,
}: {
	files: FileDiff[];
	empty?: string;
	sessionId?: string;
	branch?: string;
	base?: string;
	foreign?: ForeignDiffComment[];
	selected?: { path: string; line?: number; side?: 'old' | 'new' | null; thread?: string; at: number } | null;
	loadDiffFiles?: FileDiffContentsLoader;
	bounded?: boolean;
	/** Draft line comments: given, the lines take comments (a click in the gutter, or c on a focused line). */
	review?: ReturnType<typeof useReviewComments>;
	/** Viewed marks on each file (see `ChangeList`). */
	viewed?: Viewed;
	/** Generated files, tests and those marked viewed start folded. */
	fold?: boolean;
}) {
	const open = useOpenFiles(files, {
		virtualized: bounded,
		closed: fold ? (file) => isGeneratedPath(file.path) || isTestPath(file.path) || viewed?.state(file.path, file.patch) === 'viewed' : undefined,
	});
	const read = viewed ? files.filter((file) => viewed.state(file.path, file.patch) === 'viewed').length : 0;
	const [wellRef, wellSize] = useElementSize<HTMLDivElement>();
	const narrow = isDiffPaneNarrow(wellSize.width);
	const compact = isDiffToolbarCompact(wellSize.width);
	const tight = isDiffToolbarTight(wellSize.width);
	if (files.length === 0) {
		return <EmptyState art={<ChangesArt className="w-full max-w-[400px]" branch={branch} base={base} />} title="No changes yet" body={empty ?? 'Files the agent edits show up here as a diff.'} />;
	}
	const changes = (
		<ChangeList files={files} open={open} sessionId={sessionId} narrow={narrow} foreign={foreign} selected={selected} loadDiffFiles={loadDiffFiles} review={review} viewed={viewed} fold={fold} />
	);
	return (
		<FileIcons>
			<div ref={wellRef} className={cn('in-well', bounded && 'flex min-h-0 flex-1 flex-col')}>
				<div className="flex h-8 shrink-0 items-center gap-2 border-b border-(--line) pr-1 pl-2.5">
					{tight ? null : <FilesSummary files={files} className="min-w-0 shrink truncate" />}
					{viewed ? (
						<span className="in-num shrink-0 text-micro text-(--text-3)" aria-label={`${read} of ${files.length} files viewed`}>
							{read}/{files.length} viewed
						</span>
					) : null}
					<span className="flex-1" />
					<DiffViewControls narrow={narrow} compact={compact} />
					<ExpandAll open={open} />
				</div>
				{bounded ? <DiffScrollContainer className="min-h-0 flex-1 overflow-auto">{changes}</DiffScrollContainer> : changes}
			</div>
		</FileIcons>
	);
}
