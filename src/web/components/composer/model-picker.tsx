import { useQuery } from '@tanstack/react-query';
import { Check, ChevronDown, CircleDollarSign, Gauge, type IconComponent, Sparkles, Timer, Zap } from '@/lib/icons';
import { Popover as PopoverPrimitive } from 'radix-ui';
import { type ComponentType, type KeyboardEvent, lazy, memo, Suspense, useCallback, useContext, useMemo, useRef, useState } from 'react';
import { FloatingLayerContainer, Icon, Spinner } from '@/components/kit/signal';
import type { ModelPickerBodyProps, PickerMemory } from '@/components/composer/model-picker-body';
import { ModelMark, ProviderSvg, ReasoningMeter } from '@/components/marks/model-marks';
import { api } from '@/lib/api';
import type { AutoView, ModelChoice, ModelInfo, ModelRoute, RouteSort } from '@/lib/api/plans';
import { useHostLogo } from '@/lib/logo-registry';
import { effectiveReasoning, type Filter, optionsOf, REASONING_LABEL, reasoningStrength, shortName, tokens, vendorHue } from '@/lib/model-catalog';
import { useModels } from '@/lib/models';
import { cn } from '@/lib/utils';
import { parseRouted, routable, routedId, routeForModel } from '../../../core/model-route';
import { AUTO_MODEL } from '../../../core/auto-models';

const ALL = 'All';
const EMPTY_MODELS: ModelInfo[] = [];

const TRIGGER_ROUTE_SORT: Record<RouteSort, { label: string; icon: IconComponent }> = {
	price: { label: 'price', icon: CircleDollarSign },
	throughput: { label: 'throughput', icon: Gauge },
	latency: { label: 'latency', icon: Timer },
};

type BodyComponent = ComponentType<ModelPickerBodyProps>;
let resolvedBody: BodyComponent | null = null;
let loadedBody: Promise<{ default: BodyComponent }> | null = null;
function loadModelPickerBody() {
	loadedBody ??= import('@/components/composer/model-picker-body').then((module) => {
		resolvedBody = module.ModelPickerBody;
		return { default: module.ModelPickerBody };
	});
	return loadedBody;
}
const LazyModelPickerBody = lazy(loadModelPickerBody);

export function preloadModelPicker() {
	return loadModelPickerBody();
}

function TriggerHostMark({ slug, name, size }: { slug: string; name: string; size: number }) {
	const logo = useHostLogo(slug);
	const hue = vendorHue(name);
	return (
		<span
			aria-hidden
			className="inline-flex shrink-0 items-center justify-center rounded-control font-semibold uppercase"
			style={
				logo
					? { width: size, height: size, fontSize: Math.round(size * 0.72), background: 'var(--bg-active)', boxShadow: 'inset 0 0 0 1px var(--line)' }
					: { width: size, height: size, fontSize: size * 0.45, color: hue, background: `${hue}1f`, boxShadow: `inset 0 0 0 1px ${hue}33` }
			}
		>
			{logo ? <ProviderSvg svg={logo} className="flex text-(--text)" /> : name.replace(/[^a-z0-9]/gi, '').slice(0, 2)}
		</span>
	);
}

function TriggerRouteBadge({ model, route, size }: { model: ModelInfo; route: ModelRoute; size: number }) {
	const endpoints = useQuery({
		queryKey: ['model-endpoints', model.id],
		queryFn: () => api.modelEndpoints(model.id),
		staleTime: 10 * 60_000,
		enabled: Boolean(route.provider),
	});
	if (route.provider) {
		const name = endpoints.data?.endpoints.find((entry) => entry.slug === route.provider)?.name ?? route.provider;
		return (
			<span className="inline-flex shrink-0 items-center" title={`Prefers ${name}`}>
				<TriggerHostMark slug={route.provider} name={name} size={size} />
			</span>
		);
	}
	if (!route.sort) return null;
	const sort = TRIGGER_ROUTE_SORT[route.sort];
	return (
		<span className="inline-flex shrink-0 items-center text-(--text-3)" title={`Sorted by ${sort.label}`}>
			<Icon icon={sort.icon} size={Math.max(11, size - 2)} />
		</span>
	);
}

const nameIn = (catalog: ModelInfo[], id: string | null) => {
	if (!id) return null;
	const found = catalog.find((model) => model.id === parseRouted(id).model);
	return found ? shortName(found) : parseRouted(id).model.replace(/^openrouter\//, '');
};

/** The first row of a picker that offers Auto: Anton picks among the roles set in Settings › General. */
function AutoRow({ auto, catalog, chosen, onPick }: { auto: AutoView | undefined; catalog: ModelInfo[]; chosen: boolean; onPick: () => void }) {
	const ready = Boolean(auto?.ready);
	const everyday = nameIn(catalog, auto?.everyday ?? null);
	const strong = nameIn(catalog, auto?.strong ?? null);
	const advisor = nameIn(catalog, auto?.advisor ?? null);
	const about = ready
		? `${everyday} writes, ${strong} takes over risky or stuck work${advisor ? `, ${advisor} advises` : ''}`
		: 'Pick its models in Settings › General first';
	return (
		<div className="border-b border-(--line) p-1.5">
			<button
				type="button"
				disabled={!ready}
				aria-pressed={chosen}
				title={about}
				onClick={onPick}
				className={cn(
					'flex w-full min-w-0 items-center gap-2 rounded-control px-1.5 py-1 text-left outline-none hover:bg-(--bg-hover) focus-visible:shadow-(--focus) disabled:cursor-not-allowed disabled:opacity-60',
					chosen && 'in-chosen',
				)}
			>
				<Icon icon={Sparkles} size={14} className="shrink-0 text-(--accent-text)" />
				<span className="flex min-w-0 flex-1 flex-col">
					<span className={cn('text-body', chosen && 'font-medium')}>Auto</span>
					<span className="truncate text-micro text-(--text-3)">{about}</span>
				</span>
				{chosen ? <Icon icon={Check} size={12} className="shrink-0 text-(--accent-text)" /> : null}
			</button>
		</div>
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
	offerAuto = false,
	inAuto = false,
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
	/** Lists Auto first; picking it sends `anton/auto`. */
	offerAuto?: boolean;
	/** The task runs on Auto: the value is its writer of the moment. */
	inAuto?: boolean;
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
	const [keyboardOpen, setKeyboardOpen] = useState(false);
	const [openCount, setOpenCount] = useState(0);
	const [Body, setBody] = useState<BodyComponent>(() => LazyModelPickerBody);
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
		if (next) {
			// Keep the body type for this opening so settling the import cannot remount an active slider or menu.
			const body = resolvedBody ?? LazyModelPickerBody;
			setBody(() => body);
			setOpenCount((count) => count + 1);
			void loadModelPickerBody();
		}
	}, []);

	const catalog = useMemo(() => (only ? (models.data?.models ?? EMPTY_MODELS).filter(only) : (models.data?.models ?? EMPTY_MODELS)), [models.data, only]);
	const selected = useMemo(() => catalog.find((model) => model.id === value.model), [catalog, value.model]);
	const options = useMemo(() => (selected ? optionsOf(catalog, selected) : undefined), [catalog, selected]);
	const shown = options?.base;
	const reasoning = effectiveReasoning(selected, value.reasoning);
	const autoPicked = value.model === AUTO_MODEL;
	const onAuto = autoPicked || inAuto;
	const pickAuto = useCallback(() => {
		onStoredChange({ model: AUTO_MODEL, reasoning: null });
		setOpen(false);
	}, [onStoredChange]);

	const routed = selected && !selected.subscription && routable(selected.id) ? selected : undefined;
	// Loading, the trigger is about as wide as a name with its reasoning meter, so the controls beside it do not move when the catalog arrives.
	const loading = !selected && !autoPicked && !emptyLabel && models.isPending;
	const triggerLabel = autoPicked
		? `${label}: Auto`
		: shown
			? `${label}: ${inAuto ? 'Auto, now ' : ''}${shown.name}${effort && selected?.reasoning.length ? `, reasoning ${REASONING_LABEL[reasoning]}` : ''}`
			: label;

	return (
		<PopoverPrimitive.Root open={open} onOpenChange={handleOpenChange}>
			<PopoverPrimitive.Trigger asChild>
				<button
					type="button"
					aria-label={triggerLabel}
					title={selected?.subscription ? `${selected.name}, on your ${selected.subscription} plan` : undefined}
					onMouseEnter={() => void loadModelPickerBody()}
					onFocus={() => void loadModelPickerBody()}
					onPointerDown={() => void loadModelPickerBody()}
					onClick={(event) => setKeyboardOpen(event.detail === 0)}
					className={cn(
						'flex max-w-[260px] min-w-0 shrink items-center gap-1.5 rounded-control pr-1.5 pl-1.5 font-medium whitespace-nowrap text-(--text-2) transition-colors duration-(--t-fast) outline-none hover:bg-(--bg-hover) hover:text-(--text) focus-visible:shadow-(--focus) data-[state=open]:bg-(--bg-hover) data-[state=open]:text-(--text)',
						height === 28 ? 'h-7' : 'h-6',
					)}
				>
					{autoPicked ? (
						<>
							<Icon icon={Sparkles} size={14} className="shrink-0 text-(--accent-text)" />
							<span className="min-w-0 truncate text-small">Auto</span>
						</>
					) : loading ? (
						<>
							<span aria-hidden className="in-pulse size-4 shrink-0 rounded-full bg-(--bg-active)" />
							<span aria-hidden className="in-pulse h-2.5 w-[92px] min-w-0 shrink rounded-full bg-(--bg-active)" />
						</>
					) : (
						<>
							{selected ? <ModelMark model={selected} size={16} /> : !emptyLabel || (models.isPending && value.model) ? <Spinner size={12} tone="neutral" /> : null}
							<span className="min-w-0 truncate text-small">
								{inAuto ? <span className="text-(--text-3)">Auto · </span> : null}
								{shown ? shortName(shown) : emptyLabel ? value.model || emptyLabel : 'Model'}
							</span>
						</>
					)}
					{options?.chosen.context ? (
						<span className="in-num hidden rounded-inner bg-(--bg-active) px-1 py-px text-nano font-normal text-(--text-2) sm:inline" title={`${tokens(selected!.contextLength)} context`}>
							{tokens(selected!.contextLength)}
						</span>
					) : null}
					{options?.chosen.fast ? <Icon icon={Zap} size={11} className="text-(--accent-text) [&_path]:fill-current" /> : null}
					{routed && route ? <TriggerRouteBadge model={routed} route={route} size={height - 12} /> : null}
					{effort && selected?.reasoning.length ? (
						<span className="flex items-center gap-1" title={`Reasoning effort: ${REASONING_LABEL[reasoning]}`}>
							<ReasoningMeter strength={reasoningStrength(selected, reasoning)} />
							{/* On a phone the meter says it alone, so the model keeps its name. */}
							<span className="hidden text-small font-normal text-(--text-3) sm:inline">{REASONING_LABEL[reasoning]}</span>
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
					data-keyboard={keyboardOpen || undefined}
					className="model-picker z-[var(--z-popover)] flex h-[min(516px,var(--radix-popover-content-available-height))] min-h-[240px] w-[min(424px,calc(100vw-24px))] in-pop flex-col overflow-x-hidden overflow-y-auto text-(--text) outline-none"
				>
					{offerAuto ? <AutoRow auto={models.data?.auto} catalog={models.data?.models ?? EMPTY_MODELS} chosen={onAuto} onPick={pickAuto} /> : null}
					{open || openCount > 0 ? (
						<Suspense
							fallback={
								<div className="flex h-16 items-center justify-center gap-2 text-small text-(--text-3)">
									<Spinner size={12} />
									Loading models
								</div>
							}
						>
							<Body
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
						</Suspense>
					) : null}
				</PopoverPrimitive.Content>
			</PopoverPrimitive.Portal>
		</PopoverPrimitive.Root>
	);
});
