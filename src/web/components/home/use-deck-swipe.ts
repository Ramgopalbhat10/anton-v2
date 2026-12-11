import { type PointerEvent, useCallback, useLayoutEffect, useRef } from 'react';
import { flushSync } from 'react-dom';

type Side = -1 | 1;
type Sample = { x: number; at: number };
type Drag = { id: number; origin: Sample; y: number; offset: number; tracking: boolean; samples: Sample[] };
type Swipe = {
	index: number;
	id: string;
	width: number;
	exit: number;
	card: HTMLElement;
	neighbors: Record<Side, HTMLElement>;
	layers: HTMLElement[];
	preview: HTMLElement | null;
	reduced: boolean;
	x: number;
	frame: number;
	target: Side | 0;
};

const step = (index: number, side: Side | 0, count: number) => (index - side + count) % count;
const depthTransform = (depth: number) => `translateY(${10 * depth}px) scale(${1 - 0.045 * depth})`;
const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const faceOf = (card: HTMLElement) => card.firstElementChild as HTMLElement;

function resetCard(card: HTMLElement) {
	delete card.dataset.swipe;
	card.style.removeProperty('transform');
	card.style.removeProperty('transform-origin');
	const face = faceOf(card);
	face.style.removeProperty('opacity');
	face.inert = false;
}

function paint(swipe: Swipe, x: number) {
	const { width, card, neighbors, layers, reduced } = swipe;
	swipe.x = x;
	card.dataset.swipe = 'out';
	const distance = Math.abs(x);
	const tilt = reduced ? 0 : Math.sign(x) * Math.min(9, (distance / width) * 12);
	card.style.transform = `translateX(${x}px) rotate(${tilt}deg)`;
	if (reduced) return;

	// Both directions expose a face from the same pocket under the top card. The
	// blank edges represent depth, so reversing mid-drag doesn't shuffle visible cards.
	const preview = neighbors[x <= 0 ? -1 : 1];
	if (swipe.preview && swipe.preview !== preview) resetCard(swipe.preview);
	swipe.preview = preview;
	const progress = Math.min(1, distance / (width * 0.62));
	preview.dataset.swipe = 'in';
	preview.style.transform = depthTransform(1 - progress);
	faceOf(preview).style.opacity = String(Math.min(1, progress * 2.4));
	const fill = String(Math.min(1, Math.max(0, (distance / width - 0.62) / 0.34)));
	if (layers.length === 2) {
		layers[0].style.transform = depthTransform(2 - progress);
		layers[1].style.opacity = fill;
	} else {
		layers[0].style.opacity = fill;
	}
}

export function useDeckSwipe(ids: string[], front: number, select: (index: number) => void, canDrag: boolean) {
	const deck = useRef<HTMLDivElement>(null);
	const drag = useRef<Drag | null>(null);
	const motion = useRef<Swipe | null>(null);
	const selectCard = useRef(select);
	const order = JSON.stringify(ids);
	const frontId = ids[front];

	const releasePointer = useCallback(() => {
		const current = drag.current;
		drag.current = null;
		const root = deck.current;
		if (current && root?.hasPointerCapture(current.id)) root.releasePointerCapture(current.id);
		root?.removeAttribute('data-grabbing');
	}, []);

	const clear = useCallback(() => {
		releasePointer();
		const swipe = motion.current;
		if (!swipe) return;
		motion.current = null;
		cancelAnimationFrame(swipe.frame);
		resetCard(swipe.card);
		if (swipe.preview) resetCard(swipe.preview);
		for (const layer of swipe.layers) {
			layer.style.removeProperty('transform');
			layer.style.removeProperty('opacity');
		}
	}, [releasePointer]);

	useLayoutEffect(() => { selectCard.current = select; }, [select]);
	useLayoutEffect(() => clear, [order, clear]);
	useLayoutEffect(() => {
		if (motion.current && motion.current.id !== frontId) clear();
	}, [frontId, clear]);

	const prepare = (index: number, origin?: { x: number; y: number }) => {
		const root = deck.current;
		if (!root) return null;
		const width = root.offsetWidth;
		if (!width) return null;
		const cards = root.querySelectorAll<HTMLElement>('.home-deck-card');
		const card = cards[index];
		const swipe: Swipe = {
			index, id: ids[index], width, card,
			// Clear the clip margin and the widest corner at nine degrees, even when grabbed near an edge.
			exit: width + 18 + card.offsetHeight * 0.16,
			neighbors: { [-1]: cards[step(index, -1, ids.length)], [1]: cards[step(index, 1, ids.length)] },
			layers: Array.from(root.querySelectorAll<HTMLElement>('.home-deck-layer')),
			preview: null, reduced: reducedMotion(), x: 0, frame: 0, target: 0,
		};
		if (origin) {
			const bounds = root.getBoundingClientRect();
			card.style.transformOrigin = `${origin.x - bounds.left}px ${origin.y - bounds.top}px`;
		}
		motion.current = swipe;
		return swipe;
	};

	const settle = (swipe: Swipe, side: Side | 0, velocity = 0) => {
		cancelAnimationFrame(swipe.frame);
		const finish = () => {
			if (side) selectCard.current(step(swipe.index, side, ids.length));
			else clear();
		};
		if (swipe.reduced || reducedMotion()) {
			clear();
			finish();
			return;
		}
		swipe.target = side;
		if (side) {
			// Hide the outgoing controls from focus without making the card itself ungrabbable.
			const face = faceOf(swipe.card);
			if (face.contains(document.activeElement)) deck.current?.focus({ preventScroll: true });
			// Focus dispatches synchronously; don't animate a swipe a focus handler has already settled.
			if (motion.current !== swipe) return;
			face.inert = true;
		}
		const end = side * Math.max(swipe.exit, Math.abs(swipe.x));
		const offset = swipe.x - end;
		const speed = Math.max(-2.6, Math.min(2.6, velocity));
		const rate = side ? 0.027 : 0.032;
		const start = performance.now();
		const frame = (now: number) => {
			const ms = Math.max(0, now - start);
			// Critical damping carries release velocity without a bounce across the stack.
			const remaining = (offset + (speed + rate * offset) * ms) * Math.exp(-rate * ms);
			if (ms >= 280 || offset * remaining <= 0 || (ms > 35 && Math.abs(remaining) < 1)) {
				swipe.frame = 0;
				paint(swipe, end);
				finish();
			} else {
				paint(swipe, end + remaining);
				swipe.frame = requestAnimationFrame(frame);
			}
		};
		swipe.frame = requestAnimationFrame(frame);
	};

	const turn = (side: Side, animate: boolean) => {
		if (ids.length < 2) return;
		const current = motion.current;
		const pending = current?.target ?? 0;
		const animated = animate && canDrag && !reducedMotion();
		if (animated && current && pending === -side) {
			releasePointer();
			settle(current, 0);
			return;
		}
		const from = step(current?.index ?? front, pending, ids.length);
		clear();
		if (animated) {
			if (from !== front) select(from);
			const swipe = prepare(from);
			if (swipe) {
				paint(swipe, 0);
				settle(swipe, side);
				return;
			}
		}
		select(step(from, side, ids.length));
	};

	const settleForFocus = () => {
		const swipe = motion.current;
		if (!swipe || drag.current?.tracking) return;
		const side = swipe.target;
		// Tab must see the new card's DOM before the browser chooses its next stop.
		flushSync(() => {
			clear();
			if (side) selectCard.current(step(swipe.index, side, ids.length));
		});
	};

	const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
		if (!canDrag || ids.length < 2 || drag.current || !event.isPrimary || event.button !== 0 || event.shiftKey || event.defaultPrevented) return;
		const target = event.target as HTMLElement;
		if (!target.closest('.home-deck-card[data-front]') || target.closest('button, a, textarea, input, select, [contenteditable]')) return;
		const swipe = motion.current;
		if (swipe) cancelAnimationFrame(swipe.frame);
		const origin = { x: event.clientX, at: event.timeStamp };
		drag.current = { id: event.pointerId, origin, y: event.clientY, offset: swipe?.x ?? 0, tracking: false, samples: [origin] };
	};
	const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
		const current = drag.current;
		if (!current || current.id !== event.pointerId) return;
		const dx = event.clientX - current.origin.x;
		if (!current.tracking) {
			const dy = event.clientY - current.y;
			if (Math.max(Math.abs(dx), Math.abs(dy)) < 6) return;
			if (Math.abs(dy) >= Math.abs(dx)) {
				releasePointer();
				if (motion.current) settle(motion.current, motion.current.target);
				return;
			}
			current.tracking = true;
			const root = event.currentTarget;
			root.setPointerCapture(event.pointerId);
			root.dataset.grabbing = '';
			const selection = window.getSelection();
			if (selection?.anchorNode && root.contains(selection.anchorNode)) selection.removeAllRanges();
		}
		const swipe = motion.current ?? prepare(front, { x: current.origin.x, y: current.y });
		if (!swipe) return;
		swipe.target = 0;
		const x = current.offset + dx;
		// Beyond the edge there's nowhere else for this card to travel.
		paint(swipe, Math.abs(x) <= swipe.width ? x : Math.sign(x) * (swipe.width + (Math.abs(x) - swipe.width) * 0.2));
		const at = event.timeStamp;
		current.samples.push({ x: event.clientX, at });
		while (current.samples.length > 2 && current.samples[1].at < at - 80) current.samples.shift();
	};
	const endPointer = (event: PointerEvent<HTMLDivElement>, cancelled: boolean) => {
		const current = drag.current;
		if (!current || current.id !== event.pointerId) return;
		releasePointer();
		const swipe = motion.current;
		if (!swipe) return;
		if (cancelled || !current.tracking) {
			settle(swipe, cancelled ? 0 : swipe.target);
			return;
		}
		const { samples } = current;
		const last = samples[samples.length - 1];
		const velocity = event.timeStamp - last.at < 80 ? (last.x - samples[0].x) / Math.max(1, event.timeStamp - samples[0].at) : 0;
		const side = swipe.x < 0 ? -1 : 1;
		const distance = Math.abs(swipe.x);
		const threshold = Math.min(160, Math.max(60, swipe.width * 0.26));
		settle(swipe, distance >= threshold || (distance >= 16 && side * velocity > 0.65) ? side : 0, velocity);
	};

	return {
		deck, turn, settleForFocus,
		onPointerDown, onPointerMove,
		onPointerUp: (event: PointerEvent<HTMLDivElement>) => endPointer(event, false),
		onPointerCancel: (event: PointerEvent<HTMLDivElement>) => endPointer(event, true),
		onLostPointerCapture: (event: PointerEvent<HTMLDivElement>) => { if (event.target === event.currentTarget) endPointer(event, true); },
		onPointerLeave: (event: PointerEvent<HTMLDivElement>) => { if (!drag.current?.tracking) endPointer(event, false); },
	};
}
