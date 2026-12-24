import { type CSSProperties, useId, useMemo } from 'react';
import type { ModelInfo } from '@/lib/api/plans';
import { vendorHue } from '@/lib/model-catalog';
import { scopeSvgIds, useModelLogo, vendorSlug } from '@/lib/logo-registry';
import { cn } from '@/lib/utils';

/** Renders an inlined provider SVG with render-unique internal IDs so masks/filters/gradients never collide across rows. */
export function ProviderSvg({ svg, className, style }: { svg: string; className?: string; style?: CSSProperties }) {
	const id = useId();
	const scoped = useMemo(() => scopeSvgIds(svg, id), [svg, id]);
	return <span aria-hidden className={className} style={style} dangerouslySetInnerHTML={{ __html: scoped }} />;
}

function logoStyle(size: number, bare: boolean, scale: number): CSSProperties {
	return bare
		? { width: size, height: size, fontSize: Math.round(size * 0.875) }
		: { width: size, height: size, fontSize: Math.round(size * scale), background: 'var(--bg-active)', boxShadow: 'inset 0 0 0 1px var(--line)' };
}

/** Its logo when the set has one, else two letters in the vendor's hue; a model on your plan gets a lit corner. `bare` drops the logo's tile. */
export function ModelMark({ model, size = 16, bare = false }: { model: Pick<ModelInfo, 'id' | 'vendor' | 'subscription'>; size?: number; bare?: boolean }) {
	const logo = useModelLogo(model);
	const hue = vendorHue(model.vendor);
	return (
		<span
			aria-hidden
			title={model.vendor}
			className="relative inline-flex shrink-0 items-center justify-center rounded-control font-semibold uppercase"
			style={
				logo
					? logoStyle(size, bare, 0.72)
					: { width: size, height: size, fontSize: size * 0.45, color: hue, background: `${hue}1f`, boxShadow: `inset 0 0 0 1px ${hue}33` }
			}
		>
			{logo ? (
				// The set's own files, sized by font size and drawn in the text colour where they have one colour.
				<ProviderSvg svg={logo} className="flex text-(--text)" />
			) : (
				model.vendor.replace(/[^a-z0-9]/gi, '').slice(0, 2)
			)}
			{model.subscription ? <span className="absolute -top-[2px] -right-[2px] size-[6px] rounded-full bg-(--accent) shadow-[0_0_0_1.5px_var(--bg-overlay)]" /> : null}
		</span>
	);
}

export function ModelLogo({ model, size = 16, title, bare = false }: { model: string; size?: number; title?: string; bare?: boolean }) {
	const logo = useModelLogo({ id: model });
	const vendor = vendorSlug({ id: model });
	const hue = vendorHue(vendor);
	return (
		<span
			aria-hidden={title ? undefined : true}
			title={title}
			className="inline-flex shrink-0 items-center justify-center rounded-control font-semibold uppercase"
			style={
				logo
					? logoStyle(size, bare, 0.68)
					: { width: size, height: size, fontSize: size * 0.45, color: hue, background: `${hue}1f`, boxShadow: `inset 0 0 0 1px ${hue}33` }
			}
		>
			{logo ? <ProviderSvg svg={logo} className="flex text-(--text)" /> : vendor.replace(/[^a-z0-9]/gi, '').slice(0, 2)}
		</span>
	);
}

export function ReasoningMeter({ strength, className }: { strength: number; className?: string }) {
	return (
		<span aria-hidden className={cn('inline-flex h-2.5 items-end gap-px', className)}>
			{[0.25, 0.5, 0.75, 1].map((step) => (
				<span
					key={step}
					className={cn('w-[2px] rounded-full', strength >= step ? 'bg-(--accent)' : 'bg-(--line-strong)')}
					style={{ height: `${30 + step * 70}%` }}
				/>
			))}
		</span>
	);
}
