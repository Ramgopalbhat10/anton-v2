import { useId } from 'react';
import type { Goal } from './progress';

const drawings = {
	build: {
		ink: 'var(--a-400)', shade: 'var(--a-700)', highlight: 'var(--a-200)',
		shape: <path d="M0-75 65-37.5V37.5L0 75-65 37.5V-37.5Z" />,
		position: (t: number) => `rotate(-9) translate(${-34 + 68*t} ${14 - 28*t}) skewY(-12)`,
		mark: <path d="M-15-15-32 0-15 15M15-15 32 0 15 15M6-23-6 23" />,
	},
	design: {
		ink: 'var(--orange-400)', shade: 'var(--red-400)', highlight: 'var(--amber-400)',
		shape: <path d="M-3-13-23-52Q-27-59-21-65L-5-79Q0-83 4-77L14-36 6-13Z" />,
		position: (t: number) => `rotate(${t*344 - 14})`,
		mark: null,
	},
	plan: {
		ink: 'var(--sky-400)', shade: 'var(--a-600)', highlight: 'var(--sky-400)',
		shape: <rect x="-63" y="-63" width="126" height="126" rx="11" />,
		position: (t: number) => `translate(0 ${47 - 94*t}) scale(1 .53) rotate(44)`,
		mark: <g transform="rotate(-44)"><path d="M-19 0H0V-24H16M0 0V24H16" /><circle cx="-27" r="8" /><circle cx="24" cy="-24" r="8" /><circle cx="24" cy="24" r="8" /></g>,
	},
};

export function GoalArt({ goal }: { goal: Goal }) {
	const id = useId();
	const { ink, shade, highlight, shape, position, mark } = drawings[goal];
	const petals = goal === 'design';
	const count = petals ? 22 : 26;
	return (
		<svg viewBox="0 0 300 218" aria-hidden className="w-full motion-safe:transition-transform motion-safe:duration-(--t-panel) motion-safe:ease-(--ease) motion-safe:group-hover:scale-105">
			<defs>
				<radialGradient id={`${id}-halo`}>
					<stop stopColor={ink} stopOpacity=".44" /><stop offset=".5" stopColor={shade} stopOpacity=".2" /><stop offset="1" stopColor={shade} stopOpacity="0" />
				</radialGradient>
				<linearGradient id={id} x2=".75" y2="1">
					<stop stopColor={highlight} /><stop offset=".33" stopColor={ink} /><stop offset=".85" stopColor={shade} />
				</linearGradient>
				<linearGradient id={`${id}-edge`} x2=".75" y2="1">
					<stop stopColor="var(--n-950)" /><stop offset=".4" stopColor={highlight} /><stop offset="1" stopColor={ink} />
				</linearGradient>
			</defs>
			<ellipse cx="150" cy="109" rx="175" ry="114" fill={`url(#${id}-halo)`} />
			<g fill={ink} opacity=".65">
				{Array.from({ length: 72 }, (_, i) => <circle key={i} cx={i * 131 % 293} cy={i*i*19 % 211} r={i % 5 === 0 ? 1.3 : .6} />)}
				<path d="M28 72q5 0 5-6 0 6 5 6-5 0-5 6 0-6-5-6 M259 157q6 0 6-7 0 7 6 7-6 0-6 7 0-7-6-7" />
			</g>
			<g transform="translate(150 110)" fill={`url(#${id})`} stroke={`url(#${id}-edge)`} strokeWidth=".9">
				{Array.from({ length: count }, (_, i) => (
					<g key={i} transform={position(i / (count - 1))} fillOpacity={petals || i === count - 1 ? .88 : .12} strokeOpacity={petals ? .84 : .5 + .5*i/count}>
						{shape}
						{petals && <path d="M-5-79-3-13 6-13 14-36Z" fill={shade} fillOpacity=".42" stroke="none" />}
					</g>
				))}
				<g transform={position(1)} stroke="var(--n-950)" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round" fill="none">{mark}</g>
			</g>
		</svg>
	);
}
