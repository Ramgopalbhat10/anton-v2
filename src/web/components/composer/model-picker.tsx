import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Boxes, Check, ChevronDown, Pin, Search, SlidersHorizontal, X, Zap } from '@/lib/icons';
import { Popover as PopoverPrimitive } from 'radix-ui';
import { type KeyboardEvent, memo, type MutableRefObject, type PointerEvent, type ReactNode, startTransition, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Count, StatusDot } from '@/components/kit/instrument';
import { EmptyLine, FloatingLayerContainer, Icon, Menu, MenuContent, MenuItem, MenuLabel, MenuSeparator, MenuSub, MenuSubContent, MenuSubTrigger, MenuTrigger, Spinner } from '@/components/kit/signal';
import { api } from '@/lib/api';
import { type ModelChoice, type ModelInfo, type ModelRoute, type Reasoning, REASONING_LEVELS } from '@/lib/api/plans';
import { RouteBadge, RouteControls } from '@/components/composer/route-menu';
import { parseRouted, routable, routedId, routeForModel } from '../../../core/model-route';
import {
	dollars,
	effectiveReasoning,
	type Filter,
	FILTERS,
	listedModels,
	type ModelOptions,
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

/** Rendering every match would be slow; search narrows the rest. */
const LIMIT = 60;

const ALL = 'All';
const LIST_FORMAT = new Intl.ListFormat('en', { type: 'conjunction' });
const EMPTY_MODELS: ModelInfo[] = [];
const EMPTY_IDS: string[] = [];

export function EffortRange({ levels, preferred, className }: { levels: Reasoning[]; preferred: Reasoning; className?: string }) {
	const scale = REASONING_LEVELS.filter((level) => level !== 'minimal' || levels.includes('minimal'));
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
							background: level === preferred ? 'var(--accent)' : levels.includes(level) ? 'var(--text-3)' : 'var(--bg-active)',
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
			className={cn(COLUMNS, 'group/row h-8 w-full cursor-default rounded-control text-left outline-none data-active:bg-(--bg-hover)')}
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

export function EffortTrack({ model, value, onChange }: { model?: ModelInfo; value: Reasoning; onChange: (level: Reasoning) => void }) {
	const row = useRef<HTMLDivElement>(null);
	if (!model?.reasoning.length) return <span className="text-micro text-(--text-4)">No reasoning step</span>;
	const levels = model.reasoning;
	const chosen = Math.max(0, levels.indexOf(value));

	function onPointer(event: PointerEvent<HTMLDivElement>) {
		if (event.type === 'pointerdown') event.currentTarget.setPointerCapture?.(event.pointerId);
		else if (!event.currentTarget.hasPointerCapture?.(event.pointerId)) return;
		const box = row.current!.getBoundingClientRect();
		const index = Math.min(levels.length - 1, Math.max(0, Math.floor(((event.clientX - box.left) / Math.max(1, box.width)) * levels.length)));
		if (levels[index] !== value) onChange(levels[index]);
	}
	function onKeyDown(event: KeyboardEvent) {
		const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
		if (!step) return;
		event.preventDefault();
		event.stopPropagation();
		onChange(levels[Math.min(levels.length - 1, Math.max(0, chosen + step))]);
	}

	const PER = 7;
	const total = levels.length * PER;
	const litUpTo = (chosen + 1) * PER - 1;

	return (
		<div
			ref={row}
			role="radiogroup"
			aria-label="Reasoning effort"
			onKeyDown={onKeyDown}
			onPointerDown={onPointer}
			onPointerMove={onPointer}
			className="grid min-w-0 flex-1 touch-none"
			style={{ gridTemplateColumns: `repeat(${levels.length}, minmax(0, 1fr))` }}
		>
			{levels.map((level, index) => {
				const isDefault = level === model.defaultReasoning;
				return (
					<button
						type="button"
						role="radio"
						aria-checked={index === chosen}
						tabIndex={index === chosen ? 0 : -1}
						key={level}
						onClick={() => onChange(level)}
						title={isDefault ? "The model's default" : undefined}
						className="group/level flex min-w-0 flex-col items-stretch gap-1 rounded-control pt-1 pb-0.5 outline-none focus-visible:shadow-(--focus)"
					>
						<span aria-hidden className="flex h-5 items-end justify-around px-[3px]">
							{Array.from({ length: PER }, (_, tick) => {
								const at = index * PER + tick;
								const lit = at <= litUpTo;
								return (
									<span
										key={tick}
										className={cn('w-[2px] rounded-full transition-colors duration-(--t-fast)', !lit && 'bg-(--bg-active) group-hover/level:bg-(--line-strong)')}
										style={{
											height: `${22 + (at / (total - 1)) * 78}%`,
											...(lit ? { background: 'var(--accent)', opacity: 0.3 + 0.7 * (at / Math.max(1, litUpTo)) } : {}),
										}}
									/>
								);
							})}
						</span>
						<span
							className={cn(
								'flex items-center justify-center gap-1 truncate text-nano transition-colors duration-(--t-fast)',
								index === chosen ? 'text-(--text)' : 'text-(--text-4) group-hover/level:text-(--text-2)',
							)}
						>
							{REASONING_LABEL[level]}
							{isDefault ? <span aria-hidden className="size-1 shrink-0 rounded-full bg-current opacity-60" /> : null}
						</span>
					</button>
				);
			})}
		</div>
	);
}

/** Each segment's ticks run as far as its share of the largest, so the standard window reads as a fraction of the 1M one. */
export function ContextRuler({ options, onChange }: { options: ModelOptions; onChange: (context: string | null) => void }) {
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

export function FastToggle({ on, note, onChange }: { on: boolean; note?: string; onChange: (on: boolean) => void }) {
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

type PickerMemory = {
	query: string;
	filters: Set<Filter>;
	sort: Sort;
	source: string;
	vendors: Set<string>;
};

type ModelPickerBodyProps = {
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

function ModelPickerBody({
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
	const browsing = !query && filters.size === 0;
	const matching = useMemo(() => visibleModels(inSource, query, filters, sort), [inSource, query, filters, sort]);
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
		if (!handler || (event.target as HTMLElement).closest('[role=menu],[role=radiogroup],[role=switch],[aria-pressed],[aria-haspopup]')) return;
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

			<div className="flex shrink-0 flex-col border-t border-(--line)">
				{options && (options.contexts.length > 1 || options.fast) ? (
					<ModelOptionsRow options={options} note={selected !== options.base ? selected?.description : undefined} onChange={choose} />
				) : null}
				{effort ? <div className="flex items-center gap-3 py-1.5 pr-2 pl-3">
					<span className="in-caption w-12 shrink-0" title="Higher thinking can be slower and cost more">Thinking</span>
					<EffortTrack model={selected} value={reasoning} onChange={(level) => onChange({ reasoning: level })} />
				</div> : null}
			</div>
		</>
	);
}

/** Picking a model keeps the panel open so its effort can be set; Enter picks and closes. Saved choices carry the route in the model id; tasks pass `onRoute` to keep their separate route field. */
export const ModelPicker = memo(function ModelPicker({
	value: storedValue,
	onChange: onStoredChange,
	route: taskRoute,
	onRoute,
	effort = true,
	side = 'top',
	height = 26,
	only,
	label = 'Model and reasoning',
	emptyLabel,
}: {
	value: ModelChoice;
	onChange: (change: Partial<ModelChoice>) => void;
	route?: ModelRoute | null;
	/** Legacy task storage: model and route are separate, updated atomically. */
	onRoute?: (route: ModelRoute | null, model?: string) => void;
	/** False for model-only ports (titles), which do not persist reasoning. */
	effort?: boolean;
	side?: 'top' | 'bottom';
	height?: 26 | 28;
	only?: (model: ModelInfo) => boolean;
	label?: string;
	/** An intentionally unset choice, not a model waiting for the catalog. */
	emptyLabel?: string;
}) {
	const container = useContext(FloatingLayerContainer);
	const parsed = parseRouted(storedValue.model);
	const value = { ...storedValue, model: parsed.model };
	const route = onRoute ? (taskRoute ?? null) : parsed.route;
	function onChange(change: Partial<ModelChoice>) {
		if (!change.model || onRoute) return onStoredChange(change);
		onStoredChange({ ...change, model: routedId(change.model, routeForModel(route, value.model, change.model)) });
	}
	function setRoute(next: ModelRoute | null, picked?: string) {
		if (onRoute) return onRoute(next, picked);
		onStoredChange({ model: routedId(picked ?? value.model, next), reasoning: picked ? null : value.reasoning });
	}
	const models = useModels();
	const [open, setOpen] = useState(false);
	const [openCount, setOpenCount] = useState(0);
	const memoryRef = useRef<PickerMemory>({
		query: '',
		filters: new Set<Filter>(),
		sort: 'newest',
		source: ALL,
		vendors: new Set<string>(),
	});
	const onKeyDownRef = useRef<((event: KeyboardEvent) => void) | null>(null);
	const close = useCallback(() => setOpen(false), []);
	const handleOpenChange = useCallback((next: boolean) => {
		setOpen(next);
		if (next) setOpenCount((count) => count + 1);
	}, []);

	const catalog = useMemo(() => (only ? (models.data?.models ?? EMPTY_MODELS).filter(only) : (models.data?.models ?? EMPTY_MODELS)), [models.data, only]);
	const selected = useMemo(() => catalog.find((model) => model.id === value.model), [catalog, value.model]);
	const options = useMemo(() => (selected ? optionsOf(catalog, selected) : undefined), [catalog, selected]);
	const shown = options?.base;
	const reasoning = effectiveReasoning(selected, value.reasoning);

	const routed = selected && !selected.subscription && routable(selected.id) ? selected : undefined;
	// Loading, the trigger is about as wide as a name with its reasoning meter, so the controls beside it do not move when the catalog arrives.
	const loading = !selected && !emptyLabel && models.isPending;
	const triggerLabel = shown
		? `${label}: ${shown.name}${effort && selected?.reasoning.length ? `, reasoning ${REASONING_LABEL[reasoning]}` : ''}`
		: label;

	return (
		<PopoverPrimitive.Root open={open} onOpenChange={handleOpenChange}>
			<PopoverPrimitive.Trigger asChild>
				<button
					type="button"
					aria-label={triggerLabel}
					title={selected?.subscription ? `${selected.name}, on your ${selected.subscription} plan` : undefined}
					className={cn(
						'flex max-w-[260px] min-w-0 shrink items-center gap-1.5 rounded-control pr-1.5 pl-1.5 font-medium whitespace-nowrap text-(--text-2) transition-colors duration-(--t-fast) outline-none hover:bg-(--bg-hover) hover:text-(--text) focus-visible:shadow-(--focus) data-[state=open]:bg-(--bg-hover) data-[state=open]:text-(--text)',
						height === 28 ? 'h-7' : 'h-6',
					)}
				>
					{loading ? (
						<>
							<span aria-hidden className="in-pulse size-4 shrink-0 rounded-full bg-(--bg-active)" />
							<span aria-hidden className="in-pulse h-2.5 w-[92px] min-w-0 shrink rounded-full bg-(--bg-active)" />
						</>
					) : (
						<>
							{selected ? <ModelMark model={selected} size={16} /> : !emptyLabel || (models.isPending && value.model) ? <Spinner size={12} tone="neutral" /> : null}
							<span className="min-w-0 truncate text-small">{shown ? shortName(shown) : emptyLabel ? value.model || emptyLabel : 'Model'}</span>
						</>
					)}
					{options?.chosen.context ? (
						<span className="in-num hidden rounded-inner bg-(--bg-active) px-1 py-px text-nano font-normal text-(--text-2) sm:inline" title={`${tokens(selected!.contextLength)} context`}>
							{tokens(selected!.contextLength)}
						</span>
					) : null}
					{options?.chosen.fast ? <Icon icon={Zap} size={11} className="text-(--accent-text) [&_path]:fill-current" /> : null}
					{routed && route ? <RouteBadge model={routed} route={route} size={height - 12} /> : null}
					{effort && selected?.reasoning.length ? (
						<span className="flex items-center gap-1" title={`Reasoning effort: ${REASONING_LABEL[reasoning]}`}>
							<ReasoningMeter strength={reasoningStrength(selected, reasoning)} />
							{/* On a phone the meter says it alone, so the model keeps its name. */}
							<span className="hidden text-small font-normal text-(--text-4) sm:inline">{REASONING_LABEL[reasoning]}</span>
						</span>
					) : null}
					<Icon icon={ChevronDown} size={12} className="text-(--text-3)" />
				</button>
			</PopoverPrimitive.Trigger>
			<PopoverPrimitive.Portal container={container}>
				<PopoverPrimitive.Content
					side={side}
					align="start"
					sideOffset={6}
					collisionPadding={12}
					onKeyDown={(event) => onKeyDownRef.current?.(event)}
					className="@container/picker z-[var(--z-popover)] flex h-[min(440px,var(--radix-popover-content-available-height))] min-h-[240px] w-[min(380px,calc(100vw-24px))] in-pop flex-col overflow-hidden text-(--text) outline-none"
				>
					<ModelPickerBody
						key={openCount}
						open={open}
						models={models}
						catalog={catalog}
						selected={selected}
						options={options}
						shown={shown}
						routed={routed}
						route={route}
						reasoning={reasoning}
						effort={effort}
						memoryRef={memoryRef}
						onChange={onChange}
						setRoute={setRoute}
						onClose={close}
						onKeyDownRef={onKeyDownRef}
					/>
				</PopoverPrimitive.Content>
			</PopoverPrimitive.Portal>
		</PopoverPrimitive.Root>
	);
});
