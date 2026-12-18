import { useQuery } from '@tanstack/react-query';
import { Check, GitBranch, X } from '@/lib/icons';
import { Icon, Spinner } from '@/components/kit/signal';
import { ProviderSvg } from '@/components/marks/model-marks';
import { api } from '@/lib/api';
import type { ModelEndpoint, ModelInfo, ModelRoute, RouteSort } from '@/lib/api/plans';
import { dollars, sourceOf, tokens, vendorHue } from '@/lib/model-catalog';
import { hostLogo } from '@/lib/provider-logos';
import { ROUTE_SORTS } from '../../../core/model-route';

const SORTS: Record<RouteSort, { label: string; hint: string }> = {
	price: { label: 'Price', hint: 'Cheapest first' },
	throughput: { label: 'Throughput', hint: 'Fastest output first' },
	latency: { label: 'Latency', hint: 'Shortest time to first token' },
};

function HostMark({ slug, name, size = 14 }: { slug: string; name: string; size?: number }) {
	const logo = hostLogo(slug);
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

function ProviderLine({ endpoint, selected, onClick }: { endpoint: ModelEndpoint; selected: boolean; onClick: () => void }) {
	const speed = endpoint.throughput ? `${Math.round(endpoint.throughput)} tok/s` : endpoint.latency ? `${endpoint.latency.toFixed(1)}s` : null;
	const title = [
		endpoint.name,
		`${tokens(endpoint.contextLength)} context`,
		'US dollars per million input / output tokens',
		endpoint.uptime !== null ? `${endpoint.uptime.toFixed(1)}% up recently` : null,
		endpoint.latency !== null ? `${endpoint.latency.toFixed(2)}s to first token` : null,
	];
	return (
		<button
			type="button"
			aria-pressed={selected}
			className="flex h-8 w-full items-center gap-1.5 rounded-control px-1.5 text-left text-(--text-2) outline-none hover:bg-(--bg-hover) focus-visible:shadow-(--focus-inset) aria-pressed:bg-(--bg-active) aria-pressed:text-(--text)"
			title={title.filter(Boolean).join(' · ')}
			onClick={onClick}
		>
			{selected ? <Icon icon={Check} size={14} className="text-(--accent-text)" /> : <HostMark slug={endpoint.slug} name={endpoint.name} />}
			<span className="min-w-0 flex-1 truncate">{endpoint.name}</span>
			<span className="in-num shrink-0 text-micro whitespace-nowrap text-(--text-3)">{dollars(endpoint.price.input)} / {dollars(endpoint.price.output)}</span>
			<span className="in-num w-16 shrink-0 text-right text-micro whitespace-nowrap text-(--text-3)">{speed}</span>
		</button>
	);
}

type RouteDrawerProps = {
	model: ModelInfo;
	route: ModelRoute | null;
	open: boolean;
	preview: boolean;
	onToggle: () => void;
	onChange: (next: ModelRoute | null) => void;
};

const BUTTON = 'inline-flex h-6 items-center justify-center gap-1 rounded-control border border-(--line) bg-(--bg-overlay) px-1.5 text-micro font-medium text-(--text-2) outline-none hover:bg-(--bg-hover) focus-visible:shadow-(--focus-inset) aria-pressed:bg-(--bg-active) aria-pressed:text-(--text)';

export function RouteDrawer({ model, route, open, preview, onToggle, onChange }: RouteDrawerProps) {
	// Share the trigger's cache. Merely passing over a row must not fetch its providers.
	const endpoints = useQuery({
		queryKey: ['model-endpoints', model.id],
		queryFn: () => api.modelEndpoints(model.id),
		staleTime: 10 * 60_000,
		enabled: open || Boolean(route?.provider),
	});
	const listed = endpoints.data?.endpoints ?? [];
	const chosen = listed.find((endpoint) => endpoint.slug === route?.provider);
	const label = route?.sort ? SORTS[route.sort].label : chosen?.name ?? route?.provider ?? 'Auto';
	return (
		<>
			<button
				type="button"
				aria-label={preview ? 'Cancel routing' : `Routing: ${label}`}
				aria-expanded={open}
				onClick={onToggle}
				className={`${BUTTON} max-w-[40%] aria-expanded:bg-(--bg-active) aria-expanded:text-(--text)`}
			>
				<Icon icon={preview ? X : GitBranch} size={12} />
				<span className="truncate">{preview ? 'Cancel' : open ? 'Routing' : label}</span>
			</button>
			{open ? (
				<div role="group" aria-label={`Routing for ${model.name}`} className="model-drawer mt-2 w-full min-w-0">
					<div className="grid grid-cols-[1fr_1fr_auto_1fr] gap-1">
						<button type="button" className={BUTTON} aria-pressed={!route && !preview} onClick={() => onChange(null)}>Auto</button>
						{ROUTE_SORTS.map((sort) => (
							<button
								key={sort}
								type="button"
								className={BUTTON}
								aria-pressed={route?.sort === sort}
								title={SORTS[sort].hint}
								onClick={() => onChange({ sort })}
							>
								{SORTS[sort].label}
							</button>
						))}
					</div>
					<div className="model-providers mt-1 overflow-y-auto text-small text-(--text-3)">
						{endpoints.isPending ? (
							<div className="flex h-8 items-center gap-2"><Spinner size={11} /> Loading providers</div>
						) : endpoints.isError ? (
							<div className="py-1.5 text-(--bad)">Could not load providers: {endpoints.error.message}</div>
						) : listed.length === 0 ? (
							<div className="py-1.5">{sourceOf(model)} lists no providers for this model.</div>
						) : (
							<>
								<div className="flex items-center justify-between py-1 text-micro">
									<span className="font-medium">Prefer a provider</span>
									<span>Input / Output per 1M</span>
								</div>
								{route?.provider && !chosen ? (
									<div className="py-1 text-micro text-(--warn)">{route.provider} no longer serves this model; calls use the default routing.</div>
								) : null}
								{listed.map((endpoint) => (
									<ProviderLine
										key={endpoint.slug}
										endpoint={endpoint}
										selected={chosen === endpoint}
										onClick={() => onChange(chosen === endpoint ? null : { provider: endpoint.slug })}
									/>
								))}
								<p className="m-0 py-1 text-micro">If the provider you pick fails, {sourceOf(model)} falls back to its default routing.</p>
							</>
						)}
					</div>
				</div>
			) : null}
		</>
	);
}
