import { useId } from 'react';

export function FeaturedArt({ figma }: { figma: boolean }) {
	const id = useId();
	const paint = `url(#${id})`;
	return (
		<svg viewBox="0 0 240 144" aria-hidden>
			<defs>
				<radialGradient id={`${id}-halo`}>
					<stop stopColor={figma ? 'var(--orange-400)' : 'var(--a-400)'} stopOpacity=".4" />
					<stop offset="1" stopColor={figma ? 'var(--orange-400)' : 'var(--a-400)'} stopOpacity="0" />
				</radialGradient>
				<linearGradient id={id} x2="1" y2="1">
					<stop stopColor={figma ? 'var(--amber-400)' : 'var(--a-200)'} />
					<stop offset=".5" stopColor={figma ? 'var(--orange-400)' : 'var(--a-500)'} />
					<stop offset="1" stopColor={figma ? 'var(--red-400)' : 'var(--a-700)'} />
				</linearGradient>
			</defs>
			<ellipse cx="150" cy="80" rx="152" ry="123" fill={`url(#${id}-halo)`} />
			{figma ? (
				<g transform="translate(155 73) rotate(28)">
					{Array.from({ length: 16 }, (_, i) => (
						<g key={i} transform={`rotate(${22.5 * i})`}>
							<path d="M-6 -12L-27 -54Q-30 -62 -21 -68L-6 -77Q-1 -80 1 -75L7 -23Z" fill={paint} opacity={.64 + i * .02} stroke="var(--amber-400)" strokeWidth=".4" />
							<path d="M-6 -12L-6 -77L7 -23Z" fill="var(--red-400)" opacity=".42" />
						</g>
					))}
				</g>
			) : (
				<g transform="translate(150 70) rotate(-34)">
					{Array.from({ length: 20 }, (_, i) => (
						<rect key={i} x={-64 + i * 1.4} y="-59" width="90" height="118" rx="16" fill="var(--a-700)" fillOpacity=".18" stroke={paint} transform={`skewY(${26 - i * 2})`} />
					))}
					<path d="M-19 -30L13 2 27 -12 49 10" stroke="var(--a-200)" strokeWidth="1.2" fill="none" />
					{[[-19,-30],[13,2],[27,-12],[49,10]].map(([x,y]) => <circle key={x} cx={x} cy={y} r="3" fill="var(--a-200)" />)}
				</g>
			)}
		</svg>
	);
}

function Dot({ x, y, r = 3 }: { x: number; y: number; r?: number }) {
	return <circle cx={x} cy={y} r={r} stroke="none" fill="currentColor" />;
}

const artwork = {
	release: {
		tint: 'a-400', shade: 'a-600', offset: -5,
		shape: <path d="M-60 16 Q-66 13 -60 8 L49 -55 Q56 -59 53 -50 L14 60 Q11 67 7 61 L-14 23Z" />,
		transform: (t: number) => `translate(${-47 + 76*t} ${25 - 39*t}) rotate(${7 - 7*t})`,
		symbol: <><path d="M-20 10 20 -21 M-16 -8Q-13 4 -2 -4" /><Dot x={-20} y={10} /><Dot x={20} y={-21} /><Dot x={-16} y={-8} /></>,
	},
	week: {
		tint: 'sky-400', shade: 'a-500', offset: 0,
		shape: <rect x="-51" y="-53" width="102" height="106" rx="10" />,
		transform: (t: number) => `translate(${-14 + 34*t} ${5 - 3*t}) rotate(${-39 + 52*t} 0 29)`,
		symbol: <>
			<path d="M-31 -27H31" />
			{Array.from({ length: 15 }, (_, k) => k === 8 ? <circle key={k} cx="15" cy="5" r="5.2" /> : <Dot key={k} x={-30 + 15*(k%5)} y={-11 + 16*Math.floor(k/5)} r={2} />)}
		</>,
	},
	design: {
		tint: 'orange-400', shade: 'red-400', offset: 16,
		shape: <rect x="-48" y="-48" width="96" height="96" rx="17" />,
		transform: (t: number) => `rotate(${126*t - 14}) translate(0 ${-37*(1-t)})`,
		symbol: <>
			<path d="M-26 23C-23 -22 22 22 26 -23" />
			<path d="M-26 23 -23 -22 M22 22 26 -23" opacity=".65" />
			<Dot x={-23} y={-22} /><Dot x={22} y={22} />
			<path d="M-29 20h6v6h-6z M23 -26h6v6h-6z" fill="currentColor" stroke="none" />
		</>,
	},
	bugs: {
		tint: 'green-400', shade: 'sky-400', offset: 0,
		shape: <circle r="55" />,
		transform: (t: number) => `translate(${-44 + 78*t} ${-2 + 6*t}) skewY(${-20 + 29*t}) scale(${.72 + .28*t} 1)`,
		symbol: <><path d="M-35 3H-17L-8 -16 4 18 13 -4 19 3H35" /><Dot x={-35} y={3} /><Dot x={35} y={3} /></>,
	},
};

export function CollectionArt({ name, detail }: { name: keyof typeof artwork; detail?: boolean }) {
	const id = useId();
	const { tint, shade, offset, shape, symbol, transform } = artwork[name];
	const color = `var(--${tint})`;
	const lit = `color-mix(in srgb, ${color} 54%, var(--n-950))`;
	const accent = `color-mix(in srgb, var(--${shade}) 40%, ${color})`;
	const deep = `color-mix(in srgb, ${accent} 63%, var(--n-100))`;
	return (
		<svg viewBox={detail ? '0 0 360 150' : '0 0 360 210'} preserveAspectRatio="xMidYMid slice" aria-hidden>
			<defs>
				<radialGradient id={`${id}-halo`}>
					<stop stopColor={color} stopOpacity=".29" /><stop offset="1" stopColor={color} stopOpacity="0" />
				</radialGradient>
				<linearGradient id={`${id}-sheet`} x1=".12" x2=".83" y2="1">
					<stop stopColor={lit} /><stop offset=".5" stopColor={color} /><stop offset="1" stopColor={deep} />
				</linearGradient>
				<linearGradient id={`${id}-face`} x1=".08" y1=".16" x2=".8" y2="1">
					<stop stopColor={color} /><stop offset=".5" stopColor={accent} /><stop offset="1" stopColor={deep} />
				</linearGradient>
				<linearGradient id={`${id}-edge`} x1=".3" x2=".6" y2="1">
					<stop stopColor={lit} /><stop offset=".5" stopColor={color} stopOpacity=".82" /><stop offset="1" stopColor={color} stopOpacity=".5" />
				</linearGradient>
			</defs>
			<rect width="360" height="210" fill={`color-mix(in srgb, ${color} 6%, var(--bg-surface))`} />
			<g transform={`${detail ? 'translate(180 75) scale(.79)' : 'translate(238 83) scale(.94)'} translate(0 ${offset})`}>
				<ellipse rx="209" ry="168" fill={`url(#${id}-halo)`} />
				<g stroke={`url(#${id}-edge)`} strokeWidth=".95">
					{Array.from({ length: 18 }, (_, k) => <g key={k} transform={transform(k/18)} fill={`url(#${id}-sheet)`} fillOpacity=".1">{shape}</g>)}
					<g transform={transform(1)} fill={`url(#${id}-face)`} fillOpacity=".85">{shape}</g>
				</g>
				<g transform={transform(1)} stroke="currentColor" color={`color-mix(in srgb, var(--n-950) 79%, ${color})`} strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" fill="none">
					{symbol}
				</g>
			</g>
		</svg>
	);
}
