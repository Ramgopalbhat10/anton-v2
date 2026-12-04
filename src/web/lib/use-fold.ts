import { type CSSProperties, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

const EASE_MS = 220;

/** Text kept to a few lines until opened to its whole height (`cap`, a share of the window, stops it), then folded back. The height eases only on a toggle, so typing never waits on it. */
export function useFold(box: () => HTMLElement | null, content: unknown, { lines, cap, inner }: { lines: number; cap?: number; inner?: () => HTMLElement | null }) {
	const [open, setOpen] = useState(false);
	const [heights, setHeights] = useState<{ folded: number; whole: number; long: boolean } | null>(null);
	const [easing, setEasing] = useState(false);
	const foldedRef = useRef<number | null>(null);
	const measure = useCallback(
		(recomputeFolded = false) => {
			const element = box();
			if (!element) return;
			if (recomputeFolded || foldedRef.current === null) {
				const style = getComputedStyle(element);
				const px = (value: string) => Number.parseFloat(value) || 0;
				foldedRef.current = Math.round((px(style.lineHeight) || 22) * lines + px(style.paddingTop) + px(style.paddingBottom));
			}
			const folded = foldedRef.current;
			const scrollHeight = element.scrollHeight;
			const whole = cap ? Math.min(scrollHeight, Math.round(window.innerHeight * cap)) : scrollHeight;
			const long = scrollHeight > folded + 1;
			setHeights((current) => (current?.folded === folded && current.whole === whole && current.long === long ? current : { folded, whole, long }));
		},
		[box, lines, cap],
	);
	useLayoutEffect(() => {
		measure(false);
	}, [measure, content, open]);
	useEffect(() => {
		const element = box();
		if (!element) return;
		const innerElement = inner?.();
		const onResize = () => measure(true);
		const observer = new ResizeObserver(onResize);
		observer.observe(element);
		if (innerElement && innerElement !== element) observer.observe(innerElement);
		window.addEventListener('resize', onResize);
		return () => {
			observer.disconnect();
			window.removeEventListener('resize', onResize);
		};
	}, [box, inner, measure]);
	useEffect(() => {
		if (!easing) return;
		const timer = setTimeout(() => setEasing(false), EASE_MS);
		return () => clearTimeout(timer);
	}, [easing]);
	const long = heights?.long ?? false;
	// Text that fits again (sent, or cut back) folds, so the next long one starts folded.
	useEffect(() => {
		if (!long) setOpen(false);
	}, [long]);
	const reduced = easing && typeof window !== 'undefined' && Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
	const style: CSSProperties | undefined = heights
		? { maxHeight: open ? heights.whole : heights.folded, transition: easing && !reduced ? `max-height ${EASE_MS}ms var(--ease)` : undefined }
		: undefined;
	return {
		long,
		open,
		style,
		toggle: () => {
			setEasing(true);
			setOpen((current) => !current);
		},
	};
}
