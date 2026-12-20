import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Toolbar } from 'radix-ui';
import { ArrowUpDown, Brain, Building2, Check, ChevronDown, Eye, GitBranch, Pin, Search, X, Zap } from '@/lib/icons';
import { type CSSProperties, type KeyboardEvent, memo, type MutableRefObject, type PointerEvent, useCallback, useDeferredValue, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Count, Segmented, SegmentedItem } from '@/components/kit/instrument';
import { EmptyLine, Icon, Menu, MenuContent, MenuItem, MenuLabel, MenuTrigger, Spinner } from '@/components/kit/signal';
import { api } from '@/lib/api';
import { type ModelChoice, type ModelInfo, type ModelRoute, type Reasoning, REASONING_LEVELS } from '@/lib/api/plans';
import { RouteDrawer } from '@/components/composer/route-drawer';
import { useDragScroll } from '@/lib/drag-scroll';
import { routable } from '../../../core/model-route';
import {
	dollars,
	type Filter,
	FILTERS,
	listedModels,
	type ModelOptions,
	NEXT_SORT,
	optionsOf,
	REASONING_LABEL,
	reasoningStrength,
	recentModels,
	rememberModel,
	shortName,
	type Sort,
	SORTS,
	sourceOf,
	sourcesOf,
	tokens,
	visibleModels,
} from '@/lib/model-catalog';
import { cn } from '@/lib/utils';
import { ModelMark, ReasoningMeter } from '@/components/marks/model-marks';
import { useModels } from '@/lib/models';
import { liveStaleTime } from '@/lib/live-updates';

const PAGE_SIZE = 60;

const ALL = 'All';
const LIST_FORMAT = new Intl.ListFormat('en', { type: 'conjunction' });
const EMPTY_IDS: string[] = [];

export function EffortRange({ levels, preferred, className }: { levels: Reasoning[]; preferred: Reasoning; className?: string }) {
	const levelSet = new Set(levels);
	const scale = REASONING_LEVELS.filter((level) => level !== 'minimal' || levelSet.has('minimal'));
	const on = levels.filter((level) => level !== 'off');
	if (!on.length) return <span className={cn('in-caption tracking-normal normal-case', className)}>no reasoning</span>;
	return (
		<span className={cn('inline-flex items-center gap-2', className)} title={`Effort ${on.map((level) => REASONING_LABEL[level]).join(', ')}; ${REASONING_LABEL[preferred]} by default`}>
			<span aria-hidden className="inline-flex h-3 items-end gap-[2px]">
				{scale.map((level, index) => (
					<span
						key={level}
						className="w-[3px] rounded-mark"
						style={{
							height: `${25 + (index / (scale.length - 1)) * 75}%`,
							background: level === preferred ? 'var(--accent)' : levelSet.has(level) ? 'var(--text-3)' : 'var(--bg-active)',
						}}
					/>
				))}
			</span>
			<span className="in-num text-micro whitespace-nowrap text-(--text-3)">
				{REASONING_LABEL[on[0]].toLowerCase()} – {REASONING_LABEL[on[on.length - 1]].toLowerCase()}
			</span>
		</span>
	);
}

const CHIP = 'inline-flex h-6 shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-control px-1.5 text-micro font-medium text-(--text-3) outline-none hover:bg-(--bg-hover) hover:text-(--text) focus-visible:shadow-(--focus-inset) aria-pressed:bg-(--bg-active) aria-pressed:text-(--text)';
const PILL = `${CHIP} border border-(--line) bg-(--bg-overlay) text-(--text-2) aria-expanded:bg-(--bg-active) aria-expanded:text-(--text)`;

function about(model: ModelInfo): string {
	const billing = model.subscription ? `on your ${model.subscription} plan` : model.unpriced ? 'Pricing unavailable' : `${dollars(model.price.input)} in · ${dollars(model.price.output)} out per 1M tokens`;
	return [`${model.vendor}: ${model.name}`, `${tokens(model.contextLength)} context · ${billing}`, model.description].filter(Boolean).join('\n');
}

const ROW_ACTION = cn(PILL, 'pointer-coarse:size-9 pointer-coarse:border-0 pointer-coarse:bg-transparent');

type RouteTarget = { id: string; trigger?: HTMLButtonElement };

const ModelRow = memo(function ModelRow({
	model, index, listId, selected, active, pinned, onPick, onHover, onPin, onRoute,
}: {
	model: ModelInfo;
	index: number;
	listId: string;
	selected: boolean;
	active: boolean;
	pinned: boolean;
	onPick: (model: ModelInfo) => void;
	onHover: (index: number) => void;
	onPin: (model: ModelInfo) => void;
	onRoute: (target: RouteTarget) => void;
}) {
	// The actions share the metadata's space, but are siblings of the option so they retain button semantics.
	return (
		<div
			data-active={active || undefined}
			onMouseMove={() => onHover(index)}
			className={cn('model-row cv-row relative rounded-control', selected && 'in-chosen')}
		>
			<div
				id={`${listId}-${index}`}
				role="option"
				aria-selected={selected}
				title={about(model)}
				onClick={() => onPick(model)}
				className="min-w-0 flex-1 cursor-pointer items-center px-1.5 pointer-coarse:pr-1"
			>
				<span className="pointer-events-none inline-flex shrink-0"><ModelMark model={model} /></span>
				<span className={cn('min-w-0 flex-1 truncate text-body', selected && 'font-medium')}>{shortName(model)}</span>
				<span className="model-meta in-num flex shrink-0 items-center gap-1.5 text-micro whitespace-nowrap text-(--text-3)">
					<span>{tokens(model.contextLength)}</span>
					{model.subscription ? (
						<span>Plan</span>
					) : model.unpriced ? (
						<span>Unpriced</span>
					) : FILTERS.free.test(model) ? (
						<span className="model-free">Free</span>
					) : (
						<span>{dollars(model.price.input)} / {dollars(model.price.output)}</span>
					)}
					{selected ? <Icon icon={Check} size={12} className="text-(--accent-text)" /> : null}
				</span>
			</div>
			<div className="model-actions flex shrink-0 items-center gap-1 pointer-coarse:gap-0">
				<button
					type="button"
					tabIndex={active ? 0 : -1}
					aria-label={`${pinned ? 'Unpin' : 'Pin'} ${model.name}`}
					aria-pressed={pinned}
					onClick={() => onPin(model)}
					className={ROW_ACTION}
				>
					<Icon icon={Pin} size={12} className={cn('rotate-45', pinned && '[&_path]:fill-current')} />
					<span className="pointer-coarse:hidden">{pinned ? 'Unpin' : 'Pin'}</span>
				</button>
				{!model.subscription && routable(model.id) ? (
					<button
						type="button"
						tabIndex={active ? 0 : -1}
						className={ROW_ACTION}
						aria-label={`Route ${model.name}`}
						onClick={(event) => onRoute({ id: model.id, trigger: event.currentTarget })}
					>
						<Icon icon={GitBranch} size={12} /> <span className="pointer-coarse:hidden">Route</span>
					</button>
				) : null}
			</div>
		</div>
	);
});

function EffortTrack({ open, model, value, onChange }: { open: boolean; model: ModelInfo; value: Reasoning; onChange: (level: Reasoning) => void }) {
	const id = useId();
	const input = useRef<HTMLInputElement>(null);
	const hitArea = useRef<HTMLSpanElement>(null);
	const fill = useRef<HTMLSpanElement>(null);
	const thumb = useRef<HTMLSpanElement>(null);
	const drag = useRef<{ id: number; start: number; travel: number } | null>(null);
	const levels = model.reasoning;
	const chosen = Math.max(0, levels.indexOf(value));
	const [preview, setPreview] = useState<number>();
	const max = levels.length - 1;
	const fixed = max === 0;
	const index = Math.min(preview ?? chosen, max);
	const label = levels[index] === 'medium' ? 'Medium' : REASONING_LABEL[levels[index]];

	const paint = useCallback((position?: number) => {
		setPreview(position === undefined ? undefined : Math.round(position * max));
		for (const layer of [fill.current, thumb.current]) {
			if (position === undefined) layer?.style.removeProperty('--effort-drag-position');
			else layer?.style.setProperty('--effort-drag-position', String(position));
		}
	}, [max]);

	// Radix leaves the picker mounted during its exit animation.
	useLayoutEffect(() => {
		if (input.current) delete input.current.dataset.settling;
		const target = hitArea.current;
		const active = drag.current;
		drag.current = null;
		if (active && target?.hasPointerCapture(active.id)) target.releasePointerCapture(active.id);
		paint();
	}, [open, model.id, paint]);

	function startDrag(event: PointerEvent<HTMLSpanElement>) {
		const node = input.current;
		if (!open || fixed || event.button !== 0 || !event.isPrimary || drag.current || !thumb.current || !node) return;
		const target = event.currentTarget;
		const track = target.getBoundingClientRect();
		const handle = thumb.current.getBoundingClientRect();
		const travel = handle.width;
		if (travel <= 0) return;
		event.preventDefault();
		const thumbWidth = track.width - travel;
		const grab = event.clientX - handle.left;
		const offset = grab >= 0 && grab <= thumbWidth ? grab : thumbWidth / 2;
		drag.current = { id: event.pointerId, start: track.left + offset, travel };
		node.focus({ preventScroll: true });
		target.setPointerCapture(event.pointerId);
		delete node.dataset.settling;
		// Grabbing a settling thumb starts from the position that's actually on screen.
		paint((handle.left - track.left) / travel);
	}

	function positionAt(x: number, { start, travel }: NonNullable<typeof drag.current>) {
		return Math.max(0, Math.min(1, (x - start) / travel));
	}

	function moveDrag(event: PointerEvent<HTMLSpanElement>) {
		const active = drag.current;
		if (active?.id === event.pointerId) paint(positionAt(event.clientX, active));
	}

	function finishDrag(event: PointerEvent<HTMLSpanElement>, commit: boolean) {
		const active = drag.current;
		if (active?.id !== event.pointerId) return;
		drag.current = null;
		if (input.current) input.current.dataset.settling = '';
		paint();
		if (commit) {
			const snapped = Math.round(positionAt(event.clientX, active) * max);
			if (snapped !== chosen) onChange(levels[snapped]);
		}
	}

	return (
		<div className="flex flex-col gap-1 px-3 pt-1 pb-2">
			<div className="flex items-baseline justify-between gap-2 text-small leading-snug">
				<label htmlFor={id} className="text-(--text-3)" title={fixed ? undefined : 'Higher thinking can be slower and cost more'}>
					Thinking
				</label>
				<span className="flex items-baseline gap-1.5 font-medium">
					{fixed ? <span className="text-micro font-normal text-(--text-3)">Fixed</span> : null}
					{label}
				</span>
			</div>
			<div className="model-effort" data-fixed={fixed || undefined} dir="ltr" style={{ '--effort-position': fixed ? 0 : chosen / max } as CSSProperties}>
				<input
					ref={input}
					id={id}
					type="range"
					min={0}
					max={max}
					value={index}
					aria-valuetext={label}
					disabled={fixed || !open}
					onChange={(event) => {
						delete event.currentTarget.dataset.settling;
						const next = levels[event.currentTarget.valueAsNumber];
						if (!fixed && next) onChange(next);
					}}
				/>
				<span aria-hidden className="model-effort-rail">
					<span ref={fill} className="model-effort-fill" />
					{!fixed ? <span className="model-effort-ticks">
						{levels.map((level, step) => <span key={level} className="model-effort-tick" data-filled={step < index || undefined} style={{ left: `${step / max * 100}%` }} />)}
					</span> : null}
				</span>
				<span aria-hidden ref={thumb} className="model-effort-thumb-motion">
					<span className="model-effort-thumb" />
				</span>
				{/* The native range keeps keyboard and AT semantics without quantizing pointer motion. */}
				<span
					aria-hidden
					ref={hitArea}
					className="model-effort-hit"
					onPointerDown={startDrag}
					onPointerMove={moveDrag}
					onPointerUp={(event) => finishDrag(event, true)}
					onPointerCancel={(event) => finishDrag(event, false)}
					onLostPointerCapture={(event) => finishDrag(event, false)}
				/>
			</div>
		</div>
	);
}

function FastToggle({ on, note, onChange }: { on: boolean; note?: string; onChange: (on: boolean) => void }) {
	return (
		<button
			type="button"
			role="switch"
			aria-checked={on}
			aria-label="Fast mode"
			title={note}
			onClick={() => onChange(!on)}
			className={cn(
				'inline-flex h-6 shrink-0 items-center gap-1.5 rounded-control pr-1.5 pl-2 text-small outline-none focus-visible:shadow-(--focus)',
				on ? 'in-chosen' : 'text-(--text-3) hover:bg-(--bg-active) hover:text-(--text-2)',
			)}
		>
			<Icon icon={Zap} size={12} className={cn(on && '[&_path]:fill-current')} />
			Fast
			<span className={cn('relative ml-0.5 inline-flex h-3 w-[22px] rounded-full transition-colors duration-(--t-fast)', on ? 'bg-(--accent)' : 'bg-(--track)')}>
				<span className={cn('absolute top-0.5 size-2 rounded-full bg-white transition-transform duration-(--t-fast)', on ? 'translate-x-3' : 'translate-x-0.5')} />
			</span>
		</button>
	);
}

function MakerFilter({
	providers,
	chosen,
	onToggle,
	onClear,
}: {
	providers: Array<{ vendor: string; count: number; model: ModelInfo }>;
	chosen: Set<string>;
	onToggle: (vendor: string) => void;
	onClear: () => void;
}) {
	const picked = providers.filter((entry) => chosen.has(entry.vendor));
	return (
		<span className={cn('flex shrink-0 items-center rounded-control', picked.length && 'in-chosen')}>
			<Menu>
				<MenuTrigger asChild>
					<button
						type="button"
						aria-label={picked.length ? `Makers: ${picked.map((entry) => entry.vendor).join(', ')}` : 'Filter by maker'}
						title={picked.length ? picked.map((entry) => entry.vendor).join(', ') : 'Filter by maker'}
						className={cn(CHIP, 'data-[state=open]:bg-(--bg-hover)')}
					>
						{picked.length ? (
							<>
								<span className="pointer-events-none flex items-center @max-[355px]/picker:[&>*:not(:first-child)]:hidden">
									{picked.slice(0, 3).map((entry, index) => (
										<span key={entry.vendor} className={cn('flex rounded-control shadow-[0_0_0_1.5px_var(--bg-overlay)]', index > 0 && '-ml-1')}>
											<ModelMark model={{ ...entry.model, subscription: undefined }} size={15} />
										</span>
									))}
								</span>
								{picked.length > 3 ? <span className="in-num text-nano">+{picked.length - 3}</span> : null}
							</>
						) : (
							<><span className="inline-flex items-center gap-1 @max-[355px]/picker:hidden">Maker <Icon icon={ChevronDown} size={11} /></span><Icon icon={Building2} size={14} className="@min-[355px]/picker:hidden" /></>
						)}
					</button>
				</MenuTrigger>
				<MenuContent align="end" collisionPadding={8} className="max-h-[min(360px,var(--radix-dropdown-menu-content-available-height))] min-w-[220px] overflow-y-auto">
					<div className="flex items-center justify-between pr-1">
						<MenuLabel>Model makers</MenuLabel>
						{picked.length ? (
							<button
								type="button"
								onClick={onClear}
								className="rounded-control px-1.5 py-0.5 text-micro text-(--text-3) outline-none hover:bg-(--bg-hover) hover:text-(--text) focus-visible:shadow-(--focus)"
							>
								Clear {picked.length}
							</button>
						) : null}
					</div>
					{providers.map((entry) => (
						<MenuItem
							key={entry.vendor}
							checked={chosen.has(entry.vendor)}
							hint={entry.count}
							onSelect={(event) => {
								// Several can be chosen, so the menu stays open.
								event.preventDefault();
								onToggle(entry.vendor);
							}}
						>
							<span className="flex min-w-0 items-center gap-2">
								<ModelMark model={{ ...entry.model, subscription: undefined }} size={14} />
								<span className="truncate">{entry.vendor}</span>
							</span>
						</MenuItem>
					))}
				</MenuContent>
			</Menu>
			{picked.length ? (
				<button
					type="button"
					aria-label="Clear the maker filter"
					title="Clear"
					onClick={onClear}
					className="inline-flex size-6 items-center justify-center rounded-control text-(--accent-text) outline-none hover:bg-(--bg-hover) focus-visible:shadow-(--focus)"
				>
					<Icon icon={X} size={11} />
				</button>
			) : null}
		</span>
	);
}

type Section = { title: string; models: ModelInfo[] };

function indexById(models: ModelInfo[]): Map<string, ModelInfo> {
	const map = new Map<string, ModelInfo>();
	for (const model of models) if (!map.has(model.id)) map.set(model.id, model);
	return map;
}

function sectionsFor(visible: ModelInfo[], browsing: boolean, recentIds: string[]): Section[] {
	if (!browsing) return [{ title: 'Matches', models: visible }];
	const byId = indexById(visible);
	const recent = recentIds.flatMap((id) => byId.get(id) ?? []);
	const recentSet = new Set(recent);
	const rest = visible.filter((model) => !recentSet.has(model));
	// Each source is a section, plans first: their calls cost nothing more.
	const bySource = new Map<string, { plan: boolean; models: ModelInfo[] }>();
	for (const model of rest) {
		const group = sourceOf(model);
		const entry = bySource.get(group);
		if (entry) {
			entry.models.push(model);
			if (model.subscription) entry.plan = true;
		} else {
			bySource.set(group, { plan: Boolean(model.subscription), models: [model] });
		}
	}
	const planGroups: [string, { plan: boolean; models: ModelInfo[] }][] = [];
	const otherGroups: [string, { plan: boolean; models: ModelInfo[] }][] = [];
	for (const entry of bySource) {
		(entry[1].plan ? planGroups : otherGroups).push(entry);
	}
	return [
		{ title: 'Recent', models: recent },
		...[...planGroups, ...otherGroups].map(([group, { plan, models: members }]) => ({
			title: plan ? `${group} plan` : group,
			models: members,
		})),
	].filter((section) => section.models.length > 0);
}

function ModelOptionsRow({ options, note, onChange }: { options: ModelOptions; note?: string; onChange: (change: Partial<ModelOptions['chosen']>) => void }) {
	return (
		<div className="flex items-center gap-2 px-3 pb-2">
			<span className="in-caption shrink-0">Context</span>
			{options.contexts.length > 1 ? (
				<Segmented label="Context window" role="radiogroup">
					{options.contexts.map(({ tag, tokens: length }) => (
						<SegmentedItem key={tag ?? 'standard'} role="radio" size="sm" on={options.chosen.context === tag} onClick={() => onChange({ context: tag })}>
							{tokens(length)}
						</SegmentedItem>
					))}
				</Segmented>
			) : (
				<span className="in-num text-micro text-(--text-3)">{tokens(options.contexts[0].tokens)}</span>
			)}
			<span className="flex-1" />
			{options.fast ? <FastToggle on={options.chosen.fast} note={note} onChange={(fast) => onChange({ fast })} /> : null}
		</div>
	);
}

export type PickerMemory = {
	query: string;
	filters: Set<Filter>;
	sort: Sort;
	source: string;
	vendors: Set<string>;
};

export type ModelPickerBodyProps = {
	open: boolean;
	models: ReturnType<typeof useModels>;
	catalog: ModelInfo[];
	selected: ModelInfo | undefined;
	options: ModelOptions | undefined;
	shown: ModelInfo | undefined;
	routed: ModelInfo | undefined;
	route: ModelRoute | null;
	reasoning: Reasoning;
	effort: boolean;
	memoryRef: MutableRefObject<PickerMemory>;
	onChange: (change: Partial<ModelChoice>) => void;
	setRoute: (next: ModelRoute | null, picked?: string) => void;
	onClose: () => void;
	onKeyDownRef: MutableRefObject<((event: KeyboardEvent) => void) | null>;
};

export function ModelPickerBody({
	open,
	models,
	catalog,
	selected,
	options,
	shown,
	routed,
	route,
	reasoning,
	effort,
	memoryRef,
	onChange,
	setRoute,
	onClose,
	onKeyDownRef,
}: ModelPickerBodyProps) {
	// A plan you could connect has a source chip even before it has models.
	const plans = useQuery({ queryKey: ['subscriptions'], queryFn: () => api.subscriptions(), enabled: open, staleTime: (query) => liveStaleTime(query, 60_000) });
	const [query, setQuery] = useState(() => memoryRef.current.query);
	const [filters, setFilters] = useState(() => memoryRef.current.filters);
	const [sort, setSort] = useState(() => memoryRef.current.sort);
	const [source, setSource] = useState(() => memoryRef.current.source);
	const [vendors, setVendors] = useState(() => memoryRef.current.vendors);
	const [cursor, setCursor] = useState<number | null>(null);
	const [pointer, setPointer] = useState(false);
	const [limit, setLimit] = useState(PAGE_SIZE);
	const [expanded, setExpanded] = useState(true);
	const [routeTarget, setRouteTarget] = useState<RouteTarget>();
	const pinScroll = useDragScroll();
	const sourceScroll = useDragScroll();
	const listId = useId();
	const search = useRef<HTMLInputElement>(null);
	const list = useRef<HTMLDivElement>(null);

	const enabledIds = useMemo(() => (models.data?.enabled ? new Set(models.data.enabled) : null), [models.data?.enabled]);
	// When the server supplies `enabled`, pickers list only enabled base models (and their variants) while still resolving the currently selected model from the full catalog.
	const everything = useMemo(
		() => (enabledIds ? catalog.filter((model) => enabledIds.has(model.variant ? model.variant.of : model.id)) : catalog),
		[catalog, enabledIds],
	);
	// A plan model's larger context and fast mode are its controls along the bottom, not rows.
	const all = useMemo(() => listedModels(everything).map((model) =>
		model.id === shown?.id && selected?.variant ? { ...model, contextLength: selected.contextLength } : model,
	), [everything, shown, selected]);
	const sources = useMemo(
		// OpenRouter has a tab in Subscriptions for its key, but bills per token: a gateway, not a plan.
		() =>
			sourcesOf(
				all,
				(plans.data?.subscriptions ?? []).filter((plan) => plan.kind !== 'gateway').map((plan) => ({ name: plan.name, connected: plan.state === 'connected' })),
			),
		[all, plans.data],
	);
	const activeSource = source === ALL || sources.some((entry) => entry.name === source) ? source : ALL;
	const sourceNames = useMemo(() => [ALL, ...sources.filter((entry) => entry.count).map((entry) => entry.name), ...sources.filter((entry) => !entry.count).map((entry) => entry.name)], [sources]);
	const unconnected = sources.filter((entry) => entry.plan && !entry.connected && (activeSource === ALL || activeSource === entry.name));
	const fromSource = useMemo(() => (activeSource === ALL ? all : all.filter((model) => sourceOf(model) === activeSource)), [all, activeSource]);
	const providers = useMemo(() => {
		const byVendor = new Map<string, { vendor: string; count: number; model: ModelInfo }>();
		for (const model of fromSource) {
			const entry = byVendor.get(model.vendor);
			if (entry) {
				entry.count++;
				if (entry.model.subscription && !model.subscription) entry.model = model;
			} else {
				byVendor.set(model.vendor, { vendor: model.vendor, count: 1, model });
			}
		}
		return [...byVendor.values()].sort((a, b) => b.count - a.count || a.vendor.localeCompare(b.vendor));
	}, [fromSource]);
	const availableVendors = useMemo(() => new Set(providers.map((entry) => entry.vendor)), [providers]);
	const activeVendors = useMemo(() => {
		if (vendors.size === 0) return vendors;
		const next = new Set([...vendors].filter((vendor) => availableVendors.has(vendor)));
		return next.size === vendors.size ? vendors : next;
	}, [vendors, availableVendors]);
	useEffect(() => {
		if (open && !models.isPending && activeVendors.size !== vendors.size) setVendors(activeVendors);
	}, [open, models.isPending, activeVendors, vendors]);
	useEffect(() => {
		if (open && !models.isPending && !plans.isPending && activeSource !== source) setSource(ALL);
	}, [open, models.isPending, plans.isPending, activeSource, source]);
	const ofVendor = useCallback((model: ModelInfo) => activeVendors.size === 0 || activeVendors.has(model.vendor), [activeVendors]);
	const inSource = useMemo(() => fromSource.filter(ofVendor), [fromSource, ofVendor]);
	const capabilities = useMemo(() => (Object.keys(FILTERS) as Filter[]).map((filter) => ({
		filter, label: FILTERS[filter].label, count: inSource.filter(FILTERS[filter].test).length,
	})), [inSource]);
	const deferredQuery = useDeferredValue(query);
	const browsing = !deferredQuery && filters.size === 0 && sort === 'newest';
	const matching = useMemo(() => visibleModels(inSource, deferredQuery, filters, sort), [inSource, deferredQuery, filters, sort]);
	const pinnedIds = models.data?.pinned ?? EMPTY_IDS;
	const pinnedSet = useMemo(() => new Set(pinnedIds), [pinnedIds]);
	const pinned = useMemo(() => {
		const byId = indexById(matching);
		return pinnedIds.flatMap((id) => byId.get(id) ?? []);
	}, [matching, pinnedIds]);
	// Do not reshuffle the row under the pointer when pinning or picking.
	const [recentIds] = useState(() => recentModels().filter((id) => !pinnedSet.has(id)));
	const sections = useMemo(() => sectionsFor(matching, browsing, recentIds), [matching, browsing, recentIds]);
	const flat = useMemo(() => sections.flatMap((section) => section.models), [sections]);
	const selectedIndex = useMemo(() => flat.findIndex((item) => item.id === shown?.id), [flat, shown]);
	const activeIndex = Math.min(cursor ?? Math.max(0, selectedIndex), flat.length - 1);
	const active = flat[activeIndex];
	const drawn = Math.max(limit, activeIndex + 1);
	const more = drawn < flat.length;
	const newPin = useRef<string | null>(null);
	useLayoutEffect(() => {
		setLimit(PAGE_SIZE);
		if (list.current) list.current.scrollTop = 0;
	}, [activeSource, activeVendors, deferredQuery, filters, sort]);
	useLayoutEffect(() => {
		if (!pointer) list.current?.querySelector('[data-active]')?.scrollIntoView({ block: 'nearest' });
	}, [activeIndex, pointer, flat]);
	useLayoutEffect(() => {
		if (newPin.current && pinned.at(-1)?.id === newPin.current) {
			const strip = document.getElementById(`${listId}-pins`);
			if (strip) strip.scrollLeft = strip.scrollWidth;
			newPin.current = null;
		}
	}, [pinned, listId]);

	const queryClient = useQueryClient();
	const pinSeq = useRef(0);
	// Update the strip optimistically; only the most recent write may roll it back.
	const pin = useMutation({
		mutationFn: (pinned: string[]) => api.setPinnedModels(pinned),
		onMutate: async (pinned) => {
			const seq = ++pinSeq.current;
			await queryClient.cancelQueries({ queryKey: ['models'] });
			const before = queryClient.getQueryData<{ pinned?: string[] }>(['models']);
			queryClient.setQueryData<typeof models.data>(['models'], (current) => (current ? { ...current, pinned } : current));
			return { pinned: before?.pinned, seq };
		},
		onError: (_error, _pinned, context) => {
			if (context && context.seq === pinSeq.current) {
				queryClient.setQueryData<typeof models.data>(['models'], (current) => (current ? { ...current, pinned: context.pinned } : current));
			}
		},
		onSuccess: (updated, _pinned, context) => {
			if (!context || context.seq === pinSeq.current) {
				queryClient.setQueryData<typeof models.data>(['models'], (current) => (current ? { ...current, pinned: updated.pinned } : current));
			}
		},
	});

	function togglePin(model: ModelInfo) {
		newPin.current = pinnedSet.has(model.id) ? null : model.id;
		pin.mutate(pinnedSet.has(model.id) ? pinnedIds.filter((id) => id !== model.id) : [...pinnedIds, model.id]);
	}

	function pick(model: ModelInfo, close: boolean) {
		setRouteTarget(undefined);
		setCursor(null);
		rememberModel(model.id);
		if (model.id !== shown?.id) {
			// The context and Fast you chose carry over to a model that offers them.
			const next = optionsOf(everything, model);
			const context = options?.chosen.context && next.contexts.some((size) => size.tag === options.chosen.context) ? options.chosen.context : null;
			onChange({ model: next.pick({ context, fast: Boolean(options?.chosen.fast && next.fast) }).id, reasoning: null });
		}
		if (close) onClose();
	}

	function choose(change: Partial<ModelOptions['chosen']>) {
		if (options) onChange({ model: options.pick({ ...options.chosen, ...change }).id });
	}

	function resetCursor(restoreSelection = false) {
		setPointer(false);
		setCursor(restoreSelection ? null : 0);
	}

	function toggleVendor(vendor: string) {
		resetCursor();
		const next = new Set(activeVendors);
		if (!next.delete(vendor)) next.add(vendor);
		setVendors(next);
	}

	function toggle(filter: Filter) {
		resetCursor();
		setFilters((current) => {
			const next = new Set(current);
			if (!next.delete(filter)) next.add(filter);
			return next;
		});
	}

	const keys: Record<string, () => void> = {
		ArrowDown: () => active && setCursor(Math.min(activeIndex + 1, flat.length - 1)),
		ArrowUp: () => setCursor(Math.max(activeIndex - 1, 0)),
		Enter: () => active && pick(active, true),
	};

	function onKeyDown(event: KeyboardEvent) {
		const handler = keys[event.key];
		if (!handler || event.target !== search.current || event.nativeEvent.isComposing) return;
		event.preventDefault();
		setPointer(false);
		handler();
	}

	// The rows call the latest pick and pin through these, which never change, so a row redraws only when what it shows does.
	const latest = useRef({ pick, togglePin });
	useLayoutEffect(() => {
		latest.current = { pick, togglePin };
		memoryRef.current = { query, filters, sort, source, vendors };
		onKeyDownRef.current = onKeyDown;
		return () => {
			onKeyDownRef.current = null;
		};
	});
	const onPickRow = useCallback((model: ModelInfo) => latest.current.pick(model, false), []);
	const onPinRow = useCallback((model: ModelInfo) => latest.current.togglePin(model), []);
	const onHover = useCallback((index: number) => {
		setPointer(true);
		setCursor(index);
	}, []);
	const effortModel = effort && selected?.reasoning.length ? selected : undefined;
	const hasModelOptions = options && (options.contexts.length > 1 || options.fast);

	let offset = 0;

	// Opening another row's drawer is only a preview. Submit its model and route together on selection.
	const target = routeTarget && routeTarget.id !== shown?.id ? all.find((model) => model.id === routeTarget.id) : undefined;
	const drawerModel = target ?? shown;
	const gateway = target ?? routed;
	const routing = Boolean(gateway && routeTarget?.id === drawerModel?.id);
	const settingsOpen = !routing && expanded;
	function toggleOptions() {
		setRouteTarget(undefined);
		setExpanded(!settingsOpen);
	}

	return (
		<>
			<div className="model-search flex h-10 shrink-0 items-center gap-1.5 border-b border-(--line) pr-1.5 pl-3">
				<Icon icon={Search} size={13} className="text-(--text-3)" />
				<input
					ref={search}
					autoFocus
					role="combobox"
					aria-expanded={open}
					aria-controls={listId}
					aria-activedescendant={active && activeIndex < drawn ? `${listId}-${activeIndex}` : undefined}
					value={query}
					onChange={(event) => {
						setQuery(event.target.value);
						resetCursor(!event.target.value.trim());
					}}
					placeholder="Jump to model…"
					aria-label="Search models"
					className="min-w-0 flex-1 border-0 bg-transparent p-0 text-body text-ellipsis text-(--text) outline-none placeholder:text-(--text-3)!"
				/>
				{query ? (
					<button type="button" aria-label="Clear search" className={CHIP} onClick={() => {
						setQuery('');
						resetCursor(true);
						search.current?.focus();
					}}><Icon icon={X} size={12} /></button>
				) : null}
				{models.isPending ? null : <Count className="text-(--text-3) @max-[355px]/picker:hidden">{matching.length === fromSource.length ? fromSource.length : `${matching.length}/${fromSource.length}`}</Count>}
				{providers.length > 1 ? (
					<MakerFilter
						providers={providers}
						chosen={activeVendors}
						onToggle={toggleVendor}
						onClear={() => {
							setVendors(new Set());
							resetCursor();
						}}
					/>
				) : null}
				<button
					type="button"
					className={cn(CHIP, sort !== 'newest' && 'in-chosen')}
					aria-label={`Sort: ${SORTS[sort].label}`}
					title={`Sort by ${SORTS[NEXT_SORT[sort]].label.toLowerCase()}`}
					onClick={() => { setSort(NEXT_SORT[sort]); resetCursor(); }}
				>
					<Icon icon={ArrowUpDown} size={14} /> <span className="@max-[355px]/picker:hidden">{SORTS[sort].label}</span>
				</button>
			</div>

			{pinned.length ? (
				<Toolbar.Root {...pinScroll} id={`${listId}-pins`} data-noscrollbar aria-label="Pinned models" className="model-pins sg-fade-x shrink-0 gap-1.5 overflow-x-auto border-b border-(--line) bg-(--bg-raised) px-3 py-1.5">
					{pinned.map((model) => (
						<Toolbar.Button
							key={model.id}
							type="button"
							aria-pressed={model.id === shown?.id}
							title={`${model.name} · ${sourceOf(model)}`}
							onClick={() => pick(model, false)}
							className={cn(PILL, 'max-w-44 gap-1.5 [&>*]:pointer-events-none')}
						>
							<ModelMark model={model} size={14} />
							<span className="truncate">{shortName(model)}</span>
						</Toolbar.Button>
					))}
				</Toolbar.Root>
			) : matching.length ? (
				<div className="model-pins h-[37px] shrink-0 items-center gap-1.5 border-b border-(--line) bg-(--bg-raised) px-3 text-micro text-(--text-3)">
					<Icon icon={Pin} size={12} className="rotate-45" /> Pin models for quick access
				</div>
			) : null}

			{pin.isError ? <div role="alert" className="px-3 py-1 text-small text-(--bad)">Couldn’t save pinned models. Try again.</div> : null}
			<Toolbar.Root aria-label="Model filters" className="model-filters shrink-0 items-center gap-1 border-b border-(--line) px-1.5 py-1.5">
				<div {...sourceScroll} data-noscrollbar role="group" aria-label="Source" className="sg-fade-x flex min-w-0 flex-1 gap-0.5 overflow-x-auto">
					{sourceNames.map((name) => (
						<Toolbar.Button
							key={name}
							type="button"
							aria-pressed={name === activeSource}
							className={CHIP}
							onClick={() => { setSource(name); resetCursor(); }}
						>
							{name}
						</Toolbar.Button>
					))}
				</div>
				{capabilities.map(({ filter, label, count }) => (
					<Toolbar.Button
						key={filter}
						type="button"
						aria-label={label}
						aria-pressed={filters.has(filter)}
						title={`${label} · ${count} models`}
						className={CHIP}
						onClick={() => toggle(filter)}
					>
						{filter === 'reasoning' || filter === 'vision' ? <Icon icon={filter === 'vision' ? Eye : Brain} size={15} /> : label}
					</Toolbar.Button>
				))}
			</Toolbar.Root>

			<div
				id={listId}
				ref={list}
				role="listbox"
				aria-label="Models"
				data-pointer={pointer || undefined}
				onScroll={({ currentTarget }) => {
					if (more && currentTarget.scrollHeight - currentTarget.scrollTop - currentTarget.clientHeight < 160) setLimit(drawn + PAGE_SIZE);
				}}
				className="min-h-0 flex-1 scroll-pt-7 overflow-y-auto px-1.5 pb-1.5"
			>
				{/* One line for every plan not signed in to, so they do not push the models off a phone's screen. */}
				{unconnected.length ? (
					<p className="m-0 mx-1 mt-1.5 flex items-start gap-2 px-1 py-1 text-micro leading-[15px] text-(--text-3)">
						<span className="mt-[4.5px] size-1.5 shrink-0 rounded-full border border-(--track)" />
						<span>
							{LIST_FORMAT.format(unconnected.map((entry) => entry.name))} {unconnected.length === 1 ? 'is' : 'are'} not
							connected. Sign in under Settings › Subscriptions.
						</span>
					</p>
				) : null}
				{models.isPending ? (
					<div className="flex h-16 items-center justify-center gap-2 text-small text-(--text-3)">
						<Spinner size={12} />
						Loading models
					</div>
				) : models.isError ? (
					<div className="px-2 py-4 text-small text-(--bad)">Could not load models: {models.error.message}</div>
				) : flat.length === 0 ? (
					all.length === 0 && enabledIds ? (
						!unconnected.length || (plans.data?.subscriptions ?? []).some((plan) => plan.state === 'connected') ? (
							<EmptyLine className="px-2 py-6 text-center">No models enabled. Turn models on under Settings › Subscriptions.</EmptyLine>
						) : null
					) : fromSource.length === 0 && activeSource !== ALL && enabledIds && !unconnected.length ? (
						<EmptyLine className="px-2 py-6 text-center">No models enabled for {activeSource}. Turn models on under Settings › Subscriptions.</EmptyLine>
					) : unconnected.length && !fromSource.length ? null : (
						<div className="flex h-full flex-col items-center justify-center gap-2">
							<EmptyLine>No models match.</EmptyLine>
							{query || filters.size || vendors.size || source !== ALL ? (
								<button type="button" className={PILL} onClick={() => {
									setQuery('');
									setFilters(new Set());
									setVendors(new Set());
									setSource(ALL);
									resetCursor(true);
									search.current?.focus();
								}}>Clear filters</button>
							) : null}
						</div>
					)
				) : (
					sections.map((section) => {
						const start = offset;
						if (start >= drawn) return null;
						offset += section.models.length;
						return (
							<div key={section.title} role="group" aria-label={section.title} className="flex flex-col">
								<div className="sticky-veil sticky top-0 z-[1] flex items-center gap-1.5 px-1.5 pt-2 pb-1 text-micro text-(--text-3)">
									<span className="truncate font-medium">{section.title}</span>
									<span className="in-num">{section.models.length}</span>
									{section.models.some((item) => !item.subscription && !FILTERS.free.test(item)) ? (
										<span className="ml-auto shrink-0" title="US dollars per million input / output tokens">Input / Output per 1M</span>
									) : null}
								</div>
								{section.models.slice(0, Math.max(0, drawn - start)).map((model, index) => (
									<ModelRow
										key={`${section.title}-${model.id}`}
										model={model}
										index={start + index}
										listId={listId}
										selected={model.id === shown?.id}
										active={start + index === activeIndex}
										pinned={pinnedSet.has(model.id)}
										onPick={onPickRow}
										onHover={onHover}
										onPin={onPinRow}
										onRoute={setRouteTarget}
									/>
								))}
							</div>
						);
					})
				)}
				{more ? (
					<button type="button" className={cn(CHIP, 'w-full')} onClick={() => setLimit(drawn + PAGE_SIZE)}>
						Show more · {drawn} of {flat.length}
					</button>
				) : null}
			</div>

			{drawerModel ? (
				<div className="model-footer shrink-0 border-t border-(--line) bg-(--bg-raised)" data-routing={routing || undefined}>
					<div className="flex flex-wrap items-center gap-x-1.5 px-3 py-2">
						<ModelMark model={drawerModel} />
						<span className="min-w-0 flex-1 truncate text-small font-medium" title={about(target ?? selected ?? drawerModel)}>
							{target ? 'Route ' : null}{shortName(drawerModel)}
						</span>
						{!target && (effortModel || hasModelOptions) ? (
							<button type="button" className={PILL} aria-expanded={settingsOpen} onClick={toggleOptions}>
								{settingsOpen ? 'Options' : (
									<>
										<span className="sr-only">Options</span>
										{effortModel ? <><ReasoningMeter strength={reasoningStrength(effortModel, reasoning)} /> {REASONING_LABEL[reasoning]}</> : null}
										{options?.chosen.fast ? <><span className="sr-only">Fast</span><Icon icon={Zap} size={11} className="[&_path]:fill-current" /></> : null}
										{hasModelOptions && selected ? tokens(selected.contextLength) : null}
									</>
								)}
								<Icon icon={ChevronDown} size={12} className={settingsOpen ? 'rotate-180' : undefined} />
							</button>
						) : null}
						{gateway ? (
							<RouteDrawer
								model={gateway}
								route={target ? null : route}
								open={routing}
								preview={Boolean(target)}
								onToggle={() => {
									// Cancel can remove the focused footer button when the selected model is on a plan.
									if (routing && routeTarget?.trigger) {
										const trigger = routeTarget.trigger;
										(trigger.isConnected ? trigger : search.current)?.focus();
									}
									setRouteTarget(routing ? undefined : { id: drawerModel.id });
								}}
								onChange={(next) => {
									if (target) rememberModel(target.id);
									setRoute(next, target?.id);
									setRouteTarget(undefined);
									search.current?.focus();
								}}
							/>
						) : null}
					</div>
					{settingsOpen ? (
						<div className="model-drawer">
							{effortModel ? <EffortTrack open={open} model={effortModel} value={reasoning} onChange={(level) => onChange({ reasoning: level })} /> : null}
							{hasModelOptions ? <ModelOptionsRow options={options} note={selected !== options.base ? selected?.description : undefined} onChange={choose} /> : null}
						</div>
					) : null}
				</div>
			) : null}
		</>
	);
}
