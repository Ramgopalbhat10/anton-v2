import { useQuery } from '@tanstack/react-query';
import { StatusDot } from '@/components/kit/instrument';
import { Btn, Icon } from '@/components/kit/signal';
import { Logo } from '@/components/marks/logo';
import { ProviderSvg } from '@/components/marks/model-marks';
import type { Subscription } from '@/lib/api/plans';
import { Globe } from '@/lib/icons';
import { hostLogo, logoFor, logoPaint } from '@/lib/provider-logos';
import { STATUS } from './subscriptions-parts';
import './provider-switchboard.css';

export function ProviderMark({ plan, preset }: { plan?: Subscription; preset?: string }) {
	const brand = preset ?? plan?.custom?.preset;
	const logo = brand ? hostLogo(brand) : plan && logoFor({ id: `${plan.gateway}/` });
	if (typeof logo === 'string') return <ProviderSvg svg={logo} className="flex shrink-0 text-h3" />;
	if (brand) return <DirectoryLogo key={brand} id={brand} />;
	return <Icon icon={Globe} size={16} />;
}

/** models.dev serves a logo for every provider it lists (a generic mark for ones it lacks). Its SVG is third-party markup, so it is only read as text, never inlined: currentColor logos (most of them) are masked over the text colour, since an <img> would paint them black; multicolor ones are images, since a mask keeps only their outline. The globe stays until the file arrives. */
function DirectoryLogo({ id }: { id: string }) {
	const src = `https://models.dev/logos/${encodeURIComponent(id)}.svg`;
	const paint = useQuery({
		queryKey: ['models-dev-logo', id], staleTime: Number.POSITIVE_INFINITY, gcTime: Number.POSITIVE_INFINITY, retry: false,
		queryFn: async () => {
			const response = await fetch(src);
			if (!response.ok) throw new Error(`models.dev logo ${response.status}`);
			return logoPaint(await response.text());
		},
	});
	if (paint.data === 'image') return <img src={src} alt="" className="size-4 shrink-0 object-contain" />;
	if (paint.data !== 'mask') return <Icon icon={Globe} size={16} />;
	const url = `url("${src}")`;
	return <span data-testid="directory-logo" aria-hidden className="size-4 shrink-0 bg-current" style={{ maskImage: url, WebkitMaskImage: url, maskSize: 'contain', WebkitMaskSize: 'contain', maskRepeat: 'no-repeat', WebkitMaskRepeat: 'no-repeat', maskPosition: 'center', WebkitMaskPosition: 'center' }} />;
}

const shortNames: Record<string, string> = { 'opencode-go': 'OpenCode', vercel: 'Vercel', fireworks: 'Fireworks' };
const capacity = 10;

function Port({ plan, height, y, active, select }: {
	plan: Subscription;
	height: number;
	y: number;
	active: boolean;
	select: (id: string) => void;
}) {
	const path = `M0 ${y} C110 ${y} 90 ${height / 2} 200 ${height / 2}`;
	const state = plan.login ? 'Signing in' : STATUS[plan.state].label;
	const label = shortNames[plan.gateway] ?? plan.name;
	return (
		<div className="provider-port" data-connected={plan.state === 'connected'} role="presentation">
			<button type="button" role="tab" aria-selected={active} aria-controls="provider-details"
				id={`plan-tab-${plan.id}`} aria-label={label} aria-description={state} tabIndex={active ? 0 : -1}
				title={`${plan.name} · ${state}`} onClick={() => select(plan.id)}>
				<ProviderMark plan={plan} />
				<span className="min-w-0 flex-1 truncate">{label}</span>
				<StatusDot tone={plan.login ? 'accent' : plan.state === 'signed-out' ? 'off' : STATUS[plan.state].tone} pulse={!!plan.login} />
			</button>
			<svg aria-hidden="true" viewBox={`0 0 200 ${height}`} preserveAspectRatio="none" fill="none">
				<path d={path} className="provider-track" />
				<path d={path} className="provider-wire" pathLength="1" />
			</svg>
		</div>
	);
}

export function ProviderSwitchboard({ plans, current, select, browse }: {
	plans: Subscription[];
	current: Subscription;
	select: (id: string) => void;
	browse: () => void;
}) {
	const visible = plans.slice(0, capacity);
	if (!visible.includes(current)) visible[capacity - 1] = current;
	const rows = Math.ceil(visible.length / 2);
	const height = Math.max(3, rows) * 44;
	return (
		<div className="provider-board">
			<div className="flex flex-wrap items-center gap-2 px-4 pt-4 text-small text-(--text-3)">
				<h2 className="mr-auto text-body font-semibold text-(--text)">Provider connections</h2>
				{plans.length > capacity && <Btn variant="ghost" size="sm" onClick={browse}>+{plans.length - capacity} more</Btn>}
				<StatusDot tone="success" />
				<span aria-live="polite">{plans.filter((item) => item.state === 'connected').length} connected</span>
			</div>
			<div className="provider-map" style={{ height }} role="tablist" aria-label="Plans" onKeyDown={(event) => {
				const i = visible.indexOf(current);
				const next: Record<string, number> = {
					Home: 0, End: visible.length - 1, ArrowUp: i - 1, ArrowDown: i + 1,
					ArrowLeft: i >= rows ? i - rows : i - 1, ArrowRight: i + rows < visible.length ? i + rows : i + 1,
				};
				if (!Object.hasOwn(next, event.key)) return;
				event.preventDefault();
				const index = (next[event.key] + visible.length) % visible.length;
				select(visible[index].id);
				event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')[index].focus();
			}}>
				<div className="provider-hub" aria-hidden="true"><Logo /></div>
				{[visible.slice(0, rows), visible.slice(rows)].map((bank, side) => (
					<div key={side} className="provider-bank" role="presentation">
						{bank.map((plan, i) => (
							<Port key={plan.id} plan={plan} active={plan === current} select={select}
								height={height} y={height / 2 + (i - (bank.length - 1) / 2) * 44} />
						))}
					</div>
				))}
			</div>
		</div>
	);
}
