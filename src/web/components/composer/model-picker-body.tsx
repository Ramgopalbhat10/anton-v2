import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Boxes, Check, Pin, Search, SlidersHorizontal, X, Zap } from '@/lib/icons';
import { type CSSProperties, type KeyboardEvent, memo, type MutableRefObject, type PointerEvent, type ReactNode, startTransition, useCallback, useDeferredValue, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Count, StatusDot } from '@/components/kit/instrument';
import { EmptyLine, Icon, Menu, MenuContent, MenuItem, MenuLabel, MenuSeparator, MenuSub, MenuSubContent, MenuSubTrigger, MenuTrigger, Spinner } from '@/components/kit/signal';
import { api } from '@/lib/api';
import { type ModelChoice, type ModelInfo, type ModelRoute, type Reasoning, REASONING_LEVELS } from '@/lib/api/plans';
import { RouteControls } from '@/components/composer/route-menu';
import { routable } from '../../../core/model-route';
import {
	dollars,
	type Filter,
	FILTERS,
	listedModels,
	type ModelOptions,
	optionsOf,
	REASONING_LABEL,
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
import { ModelMark } from '@/components/marks/model-marks';
import { useModels } from '@/lib/models';
import { liveStaleTime } from '@/lib/live-updates';

/** Rendering every match would be slow; search narrows the rest. */
const LIMIT = 60;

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

/** Rows drawn when the list opens: a few screens, before the rest follow. */
const FIRST_ROWS = 40;

const COLUMNS = 'grid grid-cols-[16px_minmax(0,1fr)_32px_40px_40px_12px] items-center gap-x-1 px-2 @min-[350px]/picker:gap-x-2';

/** A plan's prices are left blank, since the dot on its mark already says it is on a plan. */
function PriceCells({ model }: { model: ModelInfo }) {
	if (model.subscription) return <span className="col-span-2" />;
	if (model.price.input === 0 && model.price.output === 0) {
		return <span className="col-span-2 text-right text-micro text-(--ok)">Free</span>;
	}
	return (
		<>
			<span className="in-num text-right text-micro text-(--text-3)">{dollars(model.price.input)}</span>
			<span className="in-num text-right text-micro text-(--text-2)">{dollars(model.price.output)}</span>
		</>
	);
}

function about(model: ModelInfo): string {
	const billing = model.subscription ? `on your ${model.subscription} plan` : `${dollars(model.price.input)} in · ${dollars(model.price.output)} out per 1M tokens`;
	return [`${model.vendor}: ${model.name}`, `${tokens(model.contextLength)} context · ${billing}`, model.description].filter(Boolean).join('\n');
}

/** In a section with no prices (a plan's), the context sits at the right edge, where the prices would. */
const ModelRow = memo(function ModelRow({
	model,
	index,
	selected,
	active,
	pinned,
	priced,
	onPick,
	onHover,
	onPin,
	routing,
}: {
	model: ModelInfo;
	index: number;
	selected: boolean;
	active: boolean;
	pinned: boolean;
	priced: boolean;
	/** The same functions for every row and every render, so moving the pointer redraws only the two rows it moves between. */
	onPick: (model: ModelInfo) => void;
	onHover: (index: number) => void;
	onPin: (model: ModelInfo) => void;
	routing?: ReactNode;
}) {
	return (
		// The list's keys pick the active row (see ModelPicker), so the row itself takes no focus; its pin does.
		<div
			role="option"
			aria-selected={selected}
			data-active={active || undefined}
			onClick={() => onPick(model)}
			onMouseMove={active ? undefined : () => onHover(index)}
			title={about(model)}
			className={cn(COLUMNS, 'cv-row group/row h-8 w-full cursor-default rounded-control text-left outline-none data-active:bg-(--bg-hover)')}
		>
			<ModelMark model={model} />
			<span className="flex min-w-0 items-center gap-1">
				<span className={cn('min-w-0 truncate text-body', selected ? 'text-(--accent-text)' : 'text-(--text)')}>{shortName(model)}</span>
				<button
					type="button"
					aria-label={`${pinned ? 'Unpin' : 'Pin'} ${model.name}`}
					aria-pressed={pinned}
					title={pinned ? 'Unpin' : 'Pin to the top'}
					onClick={(event) => {
						event.stopPropagation();
						onPin(model);
					}}
					className={cn(
						'inline-flex size-5 shrink-0 items-center justify-center rounded-control outline-none transition-opacity duration-(--t-fast) hover:bg-(--bg-active) focus-visible:opacity-100 focus-visible:shadow-(--focus)',
						pinned ? 'text-(--accent-text) opacity-100' : 'text-(--text-3) opacity-0 group-hover/row:opacity-100 group-data-active/row:opacity-100',
					)}
				>
					<Icon icon={Pin} size={11} className={cn('rotate-45', pinned && '[&_path]:fill-current')} />
				</button>
				{routing}
			</span>
			{priced ? null : <span className="col-span-2" />}
			<span className="in-num text-right text-micro text-(--text-4)">{tokens(model.contextLength)}</span>
			{priced ? <PriceCells model={model} /> : null}
			<span className="flex justify-end text-(--accent-text)">{selected ? <Icon icon={Check} size={12} /> : null}</span>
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
	const max = levels.length - 1;
	const fixed = max === 0;
	const label = REASONING_LABEL[levels[chosen]];

	function paint(position?: number) {
		for (const layer of [fill.current, thumb.current]) {
			if (position === undefined) layer?.style.removeProperty('--effort-drag-position');
			else layer?.style.setProperty('--effort-drag-position', String(position));
		}
	}

	// Radix leaves the picker mounted during its exit animation.
	useLayoutEffect(() => {
		if (input.current) delete input.current.dataset.settling;
		const target = hitArea.current;
		const active = drag.current;
		drag.current = null;
		if (active && target?.hasPointerCapture(active.id)) target.releasePointerCapture(active.id);
		paint();
	}, [open, model.id, max]);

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
					value={chosen}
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
						{levels.map((level, index) => <span key={level} className="model-effort-tick" style={{ left: `${index / max * 100}%` }} />)}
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

/** Each segment's ticks run as far as its share of the largest, so the standard window reads as a fraction of the 1M one. */
function ContextRuler({ options, onChange }: { options: ModelOptions; onChange: (context: string | null) => void }) {
	const sizes = options.contexts;
	const largest = Math.max(...sizes.map((size) => size.tokens));
	const chosen = Math.max(
		0,
		sizes.findIndex((size) => size.tag === options.chosen.context),
	);
	const TICKS = 12;
	function onKeyDown(event: KeyboardEvent) {
		const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
		if (!step) return;
		event.preventDefault();
		event.stopPropagation();
		onChange(sizes[Math.min(sizes.length - 1, Math.max(0, chosen + step))].tag);
	}
	return (
		<div role="radiogroup" aria-label="Context window" onKeyDown={onKeyDown} className="inline-flex shrink-0 gap-0.5 rounded-control bg-(--bg-active) p-0.5">
			{sizes.map((size, index) => {
				const on = index === chosen;
				const lit = Math.max(1, Math.round((size.tokens / largest) * TICKS));
				return (
					<button
						type="button"
						role="radio"
						aria-checked={on}
						tabIndex={on ? 0 : -1}
						key={size.tag ?? 'standard'}
						onClick={() => onChange(size.tag)}
						title={size.tag ? `Up to ${tokens(size.tokens)} tokens of context` : `The standard ${tokens(size.tokens)} window`}
						className={cn(
							'group/size flex flex-col items-start gap-[3px] rounded-control px-2 pt-[3px] pb-1 outline-none transition-colors duration-(--t-fast) focus-visible:shadow-(--focus)',
							on ? 'bg-(--bg-active) shadow-[inset_0_0_0_1px_var(--line)]' : 'hover:bg-(--bg-active)',
						)}
					>
						<span className={cn('in-num text-micro leading-none', on ? 'text-(--text)' : 'text-(--text-3) group-hover/size:text-(--text-2)')}>
							{tokens(size.tokens)}
						</span>
						<span aria-hidden className="flex h-[5px] items-end gap-[2px]">
							{Array.from({ length: TICKS }, (_, tick) => (
								<span
									key={tick}
									className="w-px rounded-full"
									style={{
										height: tick === lit - 1 ? '100%' : '60%',
										background: tick >= lit ? 'var(--bg-active)' : on ? 'var(--accent)' : 'var(--text-4)',
									}}
								/>
							))}
						</span>
					</button>
				);
			})}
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
				'inline-flex h-[30px] shrink-0 items-center gap-1.5 rounded-control pr-1.5 pl-2 text-small outline-none transition-colors duration-(--t-fast) focus-visible:shadow-(--focus)',
				on ? 'bg-(--accent-soft) text-(--accent-text)' : 'text-(--text-3) hover:bg-(--bg-active) hover:text-(--text-2)',
			)}
		>
			<Icon icon={Zap} size={12} className={cn(on && 'drop-shadow-[0_0_4px_var(--accent)] [&_path]:fill-current')} />
			Fast
			<span className={cn('relative ml-0.5 inline-flex h-3 w-[22px] rounded-full transition-colors duration-(--t-fast)', on ? 'bg-(--accent)' : 'bg-(--track)')}>
				<span className={cn('absolute top-0.5 size-2 rounded-full bg-white transition-transform duration-(--t-fast)', on ? 'translate-x-3' : 'translate-x-0.5')} />
			</span>
		</button>
	);
}

function ProviderFilter({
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
		<span className={cn('flex shrink-0 items-center rounded-control', picked.length && 'bg-(--accent-soft)')}>
			<Menu>
				<MenuTrigger asChild>
					<button
						type="button"
						aria-label={picked.length ? `Providers: ${picked.map((entry) => entry.vendor).join(', ')}` : 'Filter by provider'}
						title={picked.length ? picked.map((entry) => entry.vendor).join(', ') : 'Filter by provider'}
						className={cn(
							'inline-flex h-7 shrink-0 items-center justify-center rounded-control text-(--text-3) outline-none hover:bg-(--bg-hover) hover:text-(--text-2) focus-visible:shadow-(--focus) data-[state=open]:bg-(--bg-hover)',
							picked.length ? 'gap-1 pr-1 pl-1.5' : 'w-7',
						)}
					>
						{picked.length ? (
							<>
								<span className="flex items-center">
									{picked.slice(0, 3).map((entry, index) => (
										<span key={entry.vendor} className={cn('flex rounded-control shadow-[0_0_0_1.5px_var(--bg-overlay)]', index > 0 && '-ml-1')}>
											<ModelMark model={{ ...entry.model, subscription: undefined }} size={15} />
										</span>
									))}
								</span>
								{picked.length > 3 ? <span className="in-num text-nano text-(--accent-text)">+{picked.length - 3}</span> : null}
							</>
						) : (
							<Icon icon={Boxes} size={13} />
						)}
					</button>
				</MenuTrigger>
				<MenuContent align="end" collisionPadding={8} className="max-h-[min(360px,var(--radix-dropdown-menu-content-available-height))] min-w-[220px] overflow-y-auto">
					<div className="flex items-center justify-between pr-1">
						<MenuLabel>Providers</MenuLabel>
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
					aria-label="Clear the provider filter"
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

type Section = { title: string; plan: boolean; models: ModelInfo[]; total: number };

function indexById(models: ModelInfo[]): Map<string, ModelInfo> {
	const map = new Map<string, ModelInfo>();
	for (const model of models) if (!map.has(model.id)) map.set(model.id, model);
	return map;
}

function sectionsFor(models: ModelInfo[], visible: ModelInfo[], browsing: boolean, source: string, pinnedIds: string[]): Section[] {
	const inView = (model: ModelInfo | undefined): model is ModelInfo => model !== undefined && (source === ALL || sourceOf(model) === source);
	// Pins in the order you made them, each shown once at the top.
	const visibleById = indexById(visible);
	const pinned = pinnedIds.map((id) => visibleById.get(id)).filter(inView);
	const pinnedSet = new Set(pinned);
	let recent: ModelInfo[] = [];
	if (browsing) {
		const modelsById = indexById(models);
		recent = recentModels()
			.map((id) => modelsById.get(id))
			.filter(inView)
			.filter((model) => !pinnedSet.has(model));
	}
	const recentSet = new Set(recent);
	const rest = visible.filter((model) => !recentSet.has(model) && !pinnedSet.has(model));
	const pins = { title: 'Pinned', plan: false, models: pinned, total: pinned.length };
	if (!browsing) {
		return [pins, { title: 'Matches', plan: false, models: rest.slice(0, LIMIT), total: rest.length }].filter((section) => section.total > 0);
	}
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
		pins,
		{ title: 'Recent', plan: false, models: recent, total: recent.length },
		...[...planGroups, ...otherGroups].map(([group, { plan, models: members }]) => ({
			title: plan ? `${group} plan` : group,
			plan,
			models: members.slice(0, LIMIT),
			total: members.length,
		})),
	].filter((section) => section.total > 0);
}

function ModelOptionsRow({ options, note, onChange }: { options: ModelOptions; note?: string; onChange: (change: Partial<ModelOptions['chosen']>) => void }) {
	return (
		<div className="flex items-center gap-3 pt-1.5 pr-2 pl-3">
			<span className="in-caption w-12 shrink-0">Context</span>
			{options.contexts.length > 1 ? (
				<ContextRuler options={options} onChange={(context) => onChange({ context })} />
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
	// A plan you could connect is listed in the menu, and named above the list, before it has models.
	const plans = useQuery({ queryKey: ['subscriptions'], queryFn: () => api.subscriptions(), enabled: open, staleTime: (query) => liveStaleTime(query, 60_000) });
	const [query, setQuery] = useState(() => memoryRef.current.query);
	const [filters, setFilters] = useState(() => memoryRef.current.filters);
	const [sort, setSort] = useState(() => memoryRef.current.sort);
	const [source, setSource] = useState(() => memoryRef.current.source);
	const [vendors, setVendors] = useState(() => memoryRef.current.vendors);
	const [cursor, setCursor] = useState(0);
	const list = useRef<HTMLDivElement>(null);

	const enabledIds = useMemo(() => (models.data?.enabled ? new Set(models.data.enabled) : null), [models.data?.enabled]);
	// When the server supplies `enabled`, pickers list only enabled base models (and their variants) while still resolving the currently selected model from the full catalog.
	const everything = useMemo(
		() => (enabledIds ? catalog.filter((model) => enabledIds.has(model.variant ? model.variant.of : model.id)) : catalog),
		[catalog, enabledIds],
	);
	// A plan model's larger context and fast mode are its controls along the bottom, not rows.
	const all = useMemo(() => listedModels(everything), [everything]);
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
	const deferredQuery = useDeferredValue(query);
	const browsing = !deferredQuery && filters.size === 0;
	const matching = useMemo(() => visibleModels(inSource, deferredQuery, filters, sort), [inSource, deferredQuery, filters, sort]);
	const pinnedIds = models.data?.pinned ?? EMPTY_IDS;
	const pinnedSet = useMemo(() => new Set(pinnedIds), [pinnedIds]);
	const sections = useMemo(() => sectionsFor(all.filter(ofVendor), matching, browsing, activeSource, pinnedIds), [all, ofVendor, matching, browsing, activeSource, pinnedIds]);
	const flat = useMemo(() => sections.flatMap((section) => section.models), [sections]);
	const active = flat[Math.min(cursor, flat.length - 1)];
	const narrowed = activeSource !== ALL || filters.size > 0 || sort !== 'newest';

	const queryClient = useQueryClient();
	const pinSeq = useRef(0);
	// The list moves the moment you pin; the server's answer, or a failure, settles it.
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
		pin.mutate(pinnedSet.has(model.id) ? pinnedIds.filter((id) => id !== model.id) : [...pinnedIds, model.id]);
	}

	function pick(model: ModelInfo, close: boolean) {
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

	function toggleVendor(vendor: string) {
		setCursor(0);
		const next = new Set(activeVendors);
		if (!next.delete(vendor)) next.add(vendor);
		setVendors(next);
	}

	function toggle(filter: Filter) {
		setCursor(0);
		setFilters((current) => {
			const next = new Set(current);
			if (!next.delete(filter)) next.add(filter);
			return next;
		});
	}

	const keys: Record<string, () => void> = {
		ArrowDown: () => setCursor((index) => Math.min(index + 1, flat.length - 1)),
		ArrowUp: () => setCursor((index) => Math.max(index - 1, 0)),
		Enter: () => active && pick(active, true),
	};

	function onKeyDown(event: KeyboardEvent) {
		const handler = keys[event.key];
		// The menu, the effort and context rows, the Fast switch and a focused pin answer their own keys.
		if (!handler || (event.target as HTMLElement).closest('[role=menu],[role=radiogroup],[role=switch],[type=range],[aria-pressed],[aria-haspopup]')) return;
		event.preventDefault();
		handler();
		requestAnimationFrame(() => list.current?.querySelector('[data-active]')?.scrollIntoView({ block: 'nearest' }));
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
	// The list opens on its first screens of rows, and draws the rest just after without holding up the opening.
	const [drawAll, setDrawAll] = useState(false);
	useEffect(() => {
		const frame = requestAnimationFrame(() => startTransition(() => setDrawAll(true)));
		return () => cancelAnimationFrame(frame);
	}, []);
	const drawn = drawAll ? Number.POSITIVE_INFINITY : FIRST_ROWS;
	const effortModel = effort && selected?.reasoning.length ? selected : undefined;
	const hasModelOptions = options && (options.contexts.length > 1 || options.fast);

	let offset = 0;

	function routingFor(model: ModelInfo) {
		if (model.id === shown?.id && routed) return <RouteControls model={routed} route={route} onChange={(next) => setRoute(next)} />;
		return (
			<RouteControls
				model={model}
				route={null}
				onChange={(next) => {
					rememberModel(model.id);
					setRoute(next, model.id);
				}}
				className="hidden group-hover/row:flex group-data-active/row:flex has-data-[state=open]:flex"
			/>
		);
	}

	return (
		<>
			<div className="flex h-10 shrink-0 items-center gap-2 border-b border-(--line) pr-1.5 pl-3">
				<Icon icon={Search} size={13} className="text-(--text-3)" />
				<input
					autoFocus
					value={query}
					onChange={(event) => {
						setQuery(event.target.value);
						setCursor(0);
					}}
					placeholder="Search models"
					aria-label="Search models"
					className="min-w-0 flex-1 border-0 bg-transparent p-0 text-body text-(--text) outline-none placeholder:text-(--text-4)"
				/>
				{models.isPending ? null : <Count>{browsing && activeVendors.size === 0 ? fromSource.length : `${matching.length}/${fromSource.length}`}</Count>}
				{providers.length > 1 ? (
					<ProviderFilter
						providers={providers}
						chosen={activeVendors}
						onToggle={toggleVendor}
						onClear={() => {
							setVendors(new Set());
							setCursor(0);
						}}
					/>
				) : null}
				<Menu>
					<MenuTrigger asChild>
						<button
							type="button"
							aria-label="Source, filters and sort"
							className={cn(
								'relative inline-flex size-7 shrink-0 items-center justify-center rounded-control text-(--text-3) outline-none hover:bg-(--bg-hover) hover:text-(--text-2) focus-visible:shadow-(--focus) data-[state=open]:bg-(--bg-hover)',
								narrowed && 'text-(--accent-text)',
							)}
						>
							<Icon icon={SlidersHorizontal} size={13} />
							{narrowed ? <span className="absolute top-1 right-1 size-1.5 rounded-full bg-(--accent)" /> : null}
						</button>
					</MenuTrigger>
					<MenuContent align="end" collisionPadding={8} className="max-h-(--radix-dropdown-menu-content-available-height) min-w-[200px] overflow-y-auto">
						{sources.length > 1 ? (
							<>
								<MenuLabel>Source</MenuLabel>
								{[{ name: ALL, plan: false, connected: true, count: all.length }, ...sources].map((entry) => (
									<MenuItem
										key={entry.name}
										checked={activeSource === entry.name}
										hint={entry.count}
										onSelect={() => {
											setSource(entry.name);
											setCursor(0);
										}}
									>
										{entry.plan ? `${entry.name} plan` : entry.name}
									</MenuItem>
								))}
								<MenuSeparator />
							</>
						) : null}
						<MenuLabel>Only</MenuLabel>
						{(Object.keys(FILTERS) as Filter[]).map((filter) => (
							<MenuItem
								key={filter}
								checked={filters.has(filter)}
								hint={inSource.filter(FILTERS[filter].test).length}
								onSelect={(event) => {
									// Filters stack, so the menu stays open for the next one.
									event.preventDefault();
									toggle(filter);
								}}
							>
								{FILTERS[filter].label}
							</MenuItem>
						))}
						<MenuSeparator />
						<MenuSub>
							<MenuSubTrigger hint={SORTS[sort].label}>Sort</MenuSubTrigger>
							<MenuSubContent>
								{(Object.keys(SORTS) as Sort[]).map((entry) => (
									<MenuItem key={entry} checked={sort === entry} onSelect={() => setSort(entry)}>
										{SORTS[entry].label}
									</MenuItem>
								))}
							</MenuSubContent>
						</MenuSub>
					</MenuContent>
				</Menu>
			</div>

			<div ref={list} role="listbox" aria-label="Models" className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-1.5">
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
					) : unconnected.length ? null : (
						<EmptyLine className="px-2 py-6 text-center">No models match.</EmptyLine>
					)
				) : (
					sections.map((section) => {
						const start = offset;
						offset += section.models.length;
						const priced = section.models.some((model) => !model.subscription);
						return (
							<div key={section.title} role="group" aria-label={section.title} className="flex flex-col">
								<div className={cn(COLUMNS, 'sticky-veil sticky top-0 z-[1] pt-2.5 pb-1 shadow-[0_1px_0_var(--line)]')}>
									<span className="col-span-2 flex min-w-0 items-center gap-1.5">
										{section.plan ? <StatusDot tone="accent" /> : null}
										<span className={cn('in-caption truncate', section.plan && 'text-(--accent-text)')}>{section.title}</span>
										<span className="in-num text-nano text-(--text-4)">{section.total}</span>
									</span>
									{priced ? null : <span className="col-span-2" />}
									<span className="in-caption text-right" title="Context window, in tokens">
										Ctx
									</span>
									{priced ? (
										<>
											<span className="in-caption text-right" title="US dollars per million input tokens">
												In
											</span>
											<span className="in-caption text-right" title="US dollars per million output tokens">
												Out
											</span>
										</>
									) : null}
									<span />
								</div>
								{section.models.slice(0, Math.max(0, drawn - start)).map((model, index) => (
									<ModelRow
										key={`${section.title}-${model.id}`}
										model={model}
										index={start + index}
										selected={model.id === shown?.id}
										active={start + index === cursor}
										pinned={pinnedSet.has(model.id)}
										priced={priced}
										onPick={onPickRow}
										onHover={setCursor}
										onPin={onPinRow}
										routing={!model.subscription && routable(model.id) && (start + index === cursor || model.id === shown?.id) ? routingFor(model) : undefined}
									/>
								))}
							</div>
						);
					})
				)}
			</div>

			{hasModelOptions || effortModel ? (
				<div className="flex shrink-0 flex-col border-t border-(--line)">
					{hasModelOptions ? <ModelOptionsRow options={options} note={selected !== options.base ? selected?.description : undefined} onChange={choose} /> : null}
					{effortModel ? <EffortTrack open={open} model={effortModel} value={reasoning} onChange={(level) => onChange({ reasoning: level })} /> : null}
				</div>
			) : null}
		</>
	);
}
