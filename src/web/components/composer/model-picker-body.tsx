import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Toolbar } from 'radix-ui';
import { ArrowUpDown, Check, ChevronDown, Clock, GitBranch, type IconComponent, LayoutGrid, Pin, Search, SlidersHorizontal, Sparkles, X, Zap } from '@/lib/icons';
import { type CSSProperties, type KeyboardEvent, memo, type MutableRefObject, type PointerEvent, useCallback, useDeferredValue, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Count, Segmented, SegmentedItem } from '@/components/kit/instrument';
import { EmptyLine, Icon, Menu, MenuContent, MenuGroup, MenuItem, MenuLabel, MenuSeparator, MenuTrigger, Spinner } from '@/components/kit/signal';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { type AutoOffer, AutoPage, AutoSummary } from '@/components/composer/auto-panel';
import { api } from '@/lib/api';
import { type ModelChoice, type ModelInfo, type ModelRoute, type Reasoning, REASONING_LEVELS } from '@/lib/api/plans';
import { RouteDrawer } from '@/components/composer/route-drawer';
import { routable } from '../../../core/model-route';
import {
	dollars,
	type Filter,
	FILTERS,
	listedModels,
	type ModelOptions,
	NEXT_SORT,
	optionsOf,
	PICKER_VIEW,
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
import { ModelLogo, ModelMark, ReasoningMeter } from '@/components/marks/model-marks';
import { useModels } from '@/lib/models';
import { liveStaleTime } from '@/lib/live-updates';

const PAGE_SIZE = 60;

const { all: ALL, pinned: PINNED, recent: RECENT, auto: AUTO } = PICKER_VIEW;
const EMPTY_MODELS: ModelInfo[] = [];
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
	model, index, listId, selected, active, pinned, mixed, where, onPick, onHover, onPin, onRoute,
}: {
	model: ModelInfo;
	index: number;
	listId: string;
	selected: boolean;
	active: boolean;
	pinned: boolean;
	/** In a section that mixes sources, so a plan model says it is included. */
	mixed: boolean;
	/** Its source, when another listed model has the same name. */
	where?: string;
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
				<span className="pointer-events-none inline-flex shrink-0"><ModelMark model={model} bare /></span>
				<span className="flex min-w-0 flex-1 items-baseline gap-1.5 text-body">
					<span className={cn('min-w-0 truncate', selected && 'font-medium')}>{shortName(model)}</span>
					{where ? <span className="shrink-0 text-micro text-(--text-3)">{where}</span> : null}
				</span>
				<span className="model-meta in-num flex shrink-0 items-center gap-1.5 text-micro whitespace-nowrap text-(--text-3)">
					<span>{tokens(model.contextLength)}</span>
					{model.subscription ? (
						mixed ? <span>Included</span> : null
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

const CAPABILITY_LABEL: Record<Filter, string> = { reasoning: 'Reasoning', vision: 'Vision', free: 'Free', long: 'Long context (256K+)' };

type Provider = { vendor: string; count: number; model: ModelInfo };

/**
 * A menu item announced as a checkbox that keeps the menu open. Radix's CheckboxItem is this same item with the role and
 * state set; using it would add its code to the shared Radix chunk the home page loads.
 */
function toggle(checked: boolean, onToggle: () => void) {
	return {
		role: 'menuitemcheckbox',
		'aria-checked': checked,
		checked,
		onSelect: (event: Event) => {
			event.preventDefault();
			onToggle();
		},
	} as const;
}

/** What a model can do and who made it, in one menu; several can be chosen, so it stays open. */
function FilterMenu({
	capabilities,
	filters,
	onFilter,
	providers,
	vendors,
	onVendor,
	onClear,
}: {
	capabilities: Array<{ filter: Filter; count: number }>;
	filters: Set<Filter>;
	onFilter: (filter: Filter) => void;
	providers: Provider[];
	vendors: Set<string>;
	onVendor: (vendor: string) => void;
	onClear: () => void;
}) {
	const chosen = [
		...capabilities.filter(({ filter }) => filters.has(filter)).map(({ filter }) => CAPABILITY_LABEL[filter]),
		...providers.filter((entry) => vendors.has(entry.vendor)).map((entry) => entry.vendor),
	];
	return (
		<Menu>
			<MenuTrigger asChild>
				<button
					type="button"
					aria-label={chosen.length ? `Filters: ${chosen.join(', ')}` : 'Filters'}
					title={chosen.length ? chosen.join(', ') : 'Filter by what a model can do or who made it'}
					className={cn(CHIP, chosen.length && 'in-chosen', 'data-[state=open]:bg-(--bg-hover)')}
				>
					<Icon icon={SlidersHorizontal} size={14} />
					<span className="@max-[355px]/picker:hidden">Filters</span>
					{chosen.length ? (
						<span className="in-num inline-flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-(--accent) px-1 text-nano font-semibold text-(--accent-fg)">{chosen.length}</span>
					) : null}
				</button>
			</MenuTrigger>
			<MenuContent align="end" collisionPadding={8} className="max-h-[min(380px,var(--radix-dropdown-menu-content-available-height))] min-w-[232px] overflow-y-auto">
				<MenuGroup>
					<MenuLabel>Can do</MenuLabel>
					{capabilities.map(({ filter, count }) => (
						<MenuItem
							key={filter}
							{...toggle(filters.has(filter), () => onFilter(filter))}
							hint={count}
						>
							{CAPABILITY_LABEL[filter]}
						</MenuItem>
					))}
				</MenuGroup>
				{providers.length > 1 ? (
					<>
						<MenuSeparator />
						<MenuGroup>
							<MenuLabel>Maker</MenuLabel>
							{providers.map((entry) => (
								<MenuItem
									key={entry.vendor}
									{...toggle(vendors.has(entry.vendor), () => onVendor(entry.vendor))}
									hint={entry.count}
								>
									<span className="flex min-w-0 items-center gap-2">
										<ModelMark model={{ ...entry.model, subscription: undefined }} size={14} bare />
										<span className="truncate">{entry.vendor}</span>
									</span>
								</MenuItem>
							))}
						</MenuGroup>
					</>
				) : null}
				{chosen.length ? (
					<>
						<MenuSeparator />
						{/* Closes the menu, so focus returns to the trigger rather than to an item that no longer exists. */}
						<MenuItem icon={X} hint={chosen.length} onSelect={onClear}>
							Clear filters
						</MenuItem>
					</>
				) : null}
			</MenuContent>
		</Menu>
	);
}

type RailItem = { key: string; label: string; icon?: IconComponent; logo?: string; muted?: boolean; lit?: boolean };

/** The picker's sources down its side: everything, pins and recents, each plan and gateway, and Auto apart at the foot. */
function SourceRail({ lead, sources, auto, active, onSelect }: { lead: RailItem[]; sources: RailItem[]; auto?: RailItem; active: string; onSelect: (key: string) => void }) {
	const rail = useRef<HTMLDivElement>(null);
	const [orientation, setOrientation] = useState<'vertical' | 'horizontal'>('vertical');
	// A container query lays the rail out as a row in a narrow picker; arrow keys and the announced orientation follow what it drew.
	useLayoutEffect(() => {
		const node = rail.current;
		if (!node) return;
		const sync = () => setOrientation(getComputedStyle(node).flexDirection === 'row' ? 'horizontal' : 'vertical');
		sync();
		if (typeof ResizeObserver === 'undefined') return;
		const observer = new ResizeObserver(sync);
		observer.observe(node.closest('.model-picker') ?? node);
		return () => observer.disconnect();
	}, []);
	const button = (item: RailItem) => (
		<Tooltip key={item.key}>
			<TooltipTrigger asChild>
				<Toolbar.Button
					type="button"
					aria-label={item.label}
					aria-pressed={item.key === active}
					data-muted={item.muted || undefined}
					onClick={() => onSelect(item.key)}
					className="model-rail-item"
				>
					{item.logo ? (
						<ModelLogo model={item.logo} size={18} bare />
					) : item.icon ? (
						<Icon icon={item.icon} size={18} className={cn(item.key === AUTO && 'text-(--accent-text)')} />
					) : null}
					{item.lit ? <span aria-hidden className="model-rail-lit" /> : null}
				</Toolbar.Button>
			</TooltipTrigger>
			<TooltipContent side={orientation === 'vertical' ? 'right' : 'bottom'} collisionPadding={8}>
				{item.label}
			</TooltipContent>
		</Tooltip>
	);
	return (
		<TooltipProvider delayDuration={300}>
			<Toolbar.Root ref={rail} orientation={orientation} aria-label="Model sources" data-noscrollbar className="model-rail">
				{lead.map(button)}
				{sources.length ? <span aria-hidden className="model-rail-sep" /> : null}
				{sources.map(button)}
				{auto ? (
					<>
						<span aria-hidden className="model-rail-gap" />
						{button(auto)}
					</>
				) : null}
			</Toolbar.Root>
		</TooltipProvider>
	);
}

type Section = { key: string; title: string; label: string; plan: boolean; mixed: boolean; models: ModelInfo[] };

function indexById(models: ModelInfo[]): Map<string, ModelInfo> {
	const map = new Map<string, ModelInfo>();
	for (const model of models) if (!map.has(model.id)) map.set(model.id, model);
	return map;
}

function inOrder(ids: string[], models: ModelInfo[]): ModelInfo[] {
	const byId = indexById(models);
	return ids.flatMap((id) => byId.get(id) ?? []);
}

function sectionsFor(visible: ModelInfo[], browsing: boolean, view: string, recentIds: string[], pinnedIds: string[]): Section[] {
	const mixed = (key: string, title: string, models: ModelInfo[]): Section => ({ key, title, label: title, plan: false, mixed: true, models });
	if (!browsing) return [mixed('matches', 'Matches', visible)];
	if (view === PINNED) return [mixed('pinned', 'Pinned', inOrder(pinnedIds, visible))].filter((section) => section.models.length > 0);
	if (view === RECENT) return [mixed('recent', 'Recent', inOrder(recentIds, visible))].filter((section) => section.models.length > 0);
	const recent = inOrder(recentIds, visible);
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
	const groups = [...bySource];
	return [
		mixed('recent', 'Recent', recent),
		...[...groups.filter(([, entry]) => entry.plan), ...groups.filter(([, entry]) => !entry.plan)].map(([group, { plan, models: members }]) => ({
			key: group,
			title: group,
			label: plan ? `${group} plan` : group,
			plan,
			mixed: false,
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
	/** A source's name, or one of the rail's other views (`PICKER_VIEW`). */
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
	/** Offered only where Auto can be picked; it is then the rail's last view. */
	auto?: AutoOffer;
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
	auto,
	memoryRef,
	onChange,
	setRoute,
	onClose,
	onKeyDownRef,
}: ModelPickerBodyProps) {
	// A plan you could connect has a source even before it has models.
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
	const pinnedIds = models.data?.pinned ?? EMPTY_IDS;
	const pinnedSet = useMemo(() => new Set(pinnedIds), [pinnedIds]);
	// Read once per opening, so picking or pinning does not reshuffle the row under the pointer.
	const [recentIds] = useState(recentModels);
	const hasRecent = useMemo(() => inOrder(recentIds, all).length > 0, [recentIds, all]);
	const activeSource =
		source === ALL || source === PINNED || (source === RECENT && hasRecent) || (source === AUTO && auto) || sources.some((entry) => entry.name === source) ? source : ALL;
	const onAutoPage = activeSource === AUTO && Boolean(auto);
	const unconnected = sources.filter((entry) => entry.plan && !entry.connected && (activeSource === ALL || activeSource === entry.name));
	const fromSource = useMemo(() => {
		if (activeSource === PINNED) return inOrder(pinnedIds, all);
		if (activeSource === RECENT) return inOrder(recentIds, all);
		if (activeSource === ALL || activeSource === AUTO) return all;
		return all.filter((model) => sourceOf(model) === activeSource);
	}, [all, activeSource, pinnedIds, recentIds]);
	const providers = useMemo(() => {
		const byVendor = new Map<string, Provider>();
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
		filter, count: inSource.filter(FILTERS[filter].test).length,
	})), [inSource]);
	const deferredQuery = useDeferredValue(query);
	const browsing = !deferredQuery && filters.size === 0 && sort === 'newest';
	const matching = useMemo(() => visibleModels(inSource, deferredQuery, filters, sort), [inSource, deferredQuery, filters, sort]);
	const sections = useMemo(() => (onAutoPage ? [] : sectionsFor(matching, browsing, activeSource, recentIds, pinnedIds)), [onAutoPage, matching, browsing, activeSource, recentIds, pinnedIds]);
	// A name two sources share says which one a row is, wherever rows from both can meet.
	const sharedNames = useMemo(() => {
		const counts = new Map<string, number>();
		for (const model of all) counts.set(shortName(model), (counts.get(shortName(model)) ?? 0) + 1);
		return new Set([...counts].filter(([, count]) => count > 1).map(([name]) => name));
	}, [all]);
	const flat = useMemo(() => sections.flatMap((section) => section.models), [sections]);
	const selectedIndex = useMemo(() => flat.findIndex((item) => item.id === shown?.id), [flat, shown]);
	const activeIndex = Math.min(cursor ?? Math.max(0, selectedIndex), flat.length - 1);
	const active = flat[activeIndex];
	const drawn = Math.max(limit, activeIndex + 1);
	const more = drawn < flat.length;
	useLayoutEffect(() => {
		setLimit(PAGE_SIZE);
		if (list.current) list.current.scrollTop = 0;
	}, [activeSource, activeVendors, deferredQuery, filters, sort]);
	useLayoutEffect(() => {
		if (!pointer) list.current?.querySelector('[data-active]')?.scrollIntoView({ block: 'nearest' });
	}, [activeIndex, pointer, flat]);

	const queryClient = useQueryClient();
	const pinSeq = useRef(0);
	// Update the pins optimistically; only the most recent write may roll them back.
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
		// Unpinning in Pinned removes the row whose Unpin button has focus; keep focus in the picker.
		if (activeSource === PINNED && pinnedSet.has(model.id)) search.current?.focus();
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

	function clearFilters() {
		setFilters(new Set());
		setVendors(new Set());
		resetCursor();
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

	const railLead: RailItem[] = [
		{ key: ALL, label: 'All models', icon: LayoutGrid },
		{ key: PINNED, label: 'Pinned', icon: Pin },
		...(hasRecent ? [{ key: RECENT, label: 'Recent', icon: Clock }] : []),
	];
	const railSources: RailItem[] = [...sources.filter((entry) => entry.count), ...sources.filter((entry) => !entry.count)].map((entry) => {
		const sample = all.find((model) => sourceOf(model) === entry.name);
		const gateway = sample?.id.split('/')[0] ?? plans.data?.subscriptions.find((plan) => plan.name === entry.name)?.gateway ?? entry.name.toLowerCase();
		return {
			key: entry.name,
			label: entry.plan ? `${entry.name} plan${entry.connected ? '' : ', not connected'}` : entry.name,
			// A custom endpoint's models list under their vendor, whose logo the vendor's slug finds.
			logo: gateway === 'custom' ? `${entry.name.toLowerCase()}/` : `${gateway}/`,
			muted: !entry.count,
		};
	});
	const railAuto: RailItem | undefined = auto ? { key: AUTO, label: auto.chosen ? 'Auto, chosen' : 'Auto', icon: Sparkles, lit: auto.chosen } : undefined;
	function selectView(key: string) {
		setSource(key);
		resetCursor(key === ALL);
	}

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
			<div className="model-body flex min-h-0 flex-1">
				<SourceRail lead={railLead} sources={railSources} auto={railAuto} active={activeSource} onSelect={selectView} />
				<div className="flex min-h-0 min-w-0 flex-1 flex-col">
					<div className="model-search flex h-10 shrink-0 items-center gap-1.5 border-b border-(--line) pr-1.5 pl-3">
						<Icon icon={Search} size={13} className="text-(--text-3)" />
						<input
							ref={search}
							autoFocus
							role="combobox"
							aria-expanded={open}
							aria-controls={onAutoPage ? undefined : listId}
							aria-activedescendant={active && activeIndex < drawn ? `${listId}-${activeIndex}` : undefined}
							value={query}
							onChange={(event) => {
								setQuery(event.target.value);
								// Searching from Auto's page searches every model.
								if (onAutoPage && event.target.value.trim()) setSource(ALL);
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
						{models.isPending || onAutoPage ? null : <Count className="text-(--text-3) @max-[355px]/picker:hidden">{matching.length === fromSource.length ? fromSource.length : `${matching.length}/${fromSource.length}`}</Count>}
						<FilterMenu
							capabilities={capabilities}
							filters={filters}
							onFilter={toggle}
							providers={providers}
							vendors={activeVendors}
							onVendor={toggleVendor}
							onClear={clearFilters}
						/>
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

					{pin.isError ? <div role="alert" className="px-3 py-1 text-small text-(--bad)">Couldn’t save pinned models. Try again.</div> : null}

					{onAutoPage && auto ? (
						<AutoPage offer={auto} catalog={models.data?.models ?? EMPTY_MODELS} />
					) : (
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
								) : activeSource === PINNED && !fromSource.length ? (
									<EmptyLine className="px-4 py-6 text-center">Nothing pinned yet. Pin a model from any list to keep it here.</EmptyLine>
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
									const paid = section.models.some((item) => !item.subscription && !FILTERS.free.test(item));
									return (
										<div key={section.key} role="group" aria-label={section.label} className="flex flex-col">
											<div className="sticky-veil sticky top-0 z-[1] flex items-center gap-1.5 px-1.5 pt-2 pb-1 text-micro text-(--text-3)">
												<span className="truncate font-medium">{section.title}</span>
												<span className="in-num">{section.models.length}</span>
												{paid ? (
													<span className="ml-auto shrink-0" title="US dollars per million input / output tokens">Input / Output per 1M</span>
												) : section.plan ? (
													<span className="ml-auto shrink-0">Included in plan</span>
												) : null}
											</div>
											{section.models.slice(0, Math.max(0, drawn - start)).map((model, index) => (
												<ModelRow
													key={`${section.key}-${model.id}`}
													model={model}
													index={start + index}
													listId={listId}
													selected={model.id === shown?.id && !auto?.picked}
													active={start + index === activeIndex}
													pinned={pinnedSet.has(model.id)}
													mixed={section.mixed}
													where={section.mixed && sharedNames.has(shortName(model)) ? sourceOf(model) : undefined}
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
					)}
				</div>
			</div>

			{auto?.picked && !target ? (
				<div className="model-footer shrink-0 border-t border-(--line) bg-(--bg-raised)">
					<AutoSummary view={auto.view} catalog={models.data?.models ?? EMPTY_MODELS} />
				</div>
			) : drawerModel ? (
				<div className="model-footer shrink-0 border-t border-(--line) bg-(--bg-raised)" data-routing={routing || undefined}>
					<div className="flex flex-wrap items-center gap-x-1.5 px-3 py-2">
						<ModelMark model={drawerModel} bare />
						<span className="min-w-0 truncate text-small font-medium" title={about(target ?? selected ?? drawerModel)}>
							{target ? 'Route ' : null}{shortName(drawerModel)}
						</span>
						<span className="shrink-0 text-micro text-(--text-3)">{sourceOf(drawerModel)}</span>
						<span className="flex-1" />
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
