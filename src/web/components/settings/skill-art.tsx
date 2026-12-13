import { type CSSProperties, useId } from 'react';
import { Icon } from '@/components/kit/signal';
import { Activity, BookOpen, Boxes, Braces, ChartColumn, Layers, Palette, PenTool, Shapes, Workflow, Zap } from '@/lib/icons';
import './skill-art.css';

const themes = [
	{ words: /animat|motion|gesture|transition/, shape: 'orbit', icon: Zap, color: 'orange-400', shade: 'red-400' },
	{ words: /diagram|workflow|automat|flowchart/, shape: 'nodes', icon: Workflow, color: 'sky-400', shade: 'a-500' },
	{ words: /isometric|anatomy|3d\b/, shape: 'planes', icon: Boxes, color: 'orange-400', shade: 'red-400' },
	{ words: /interface|\bui\b|layout|accessibility/, shape: 'frames', icon: Layers, color: 'a-400', shade: 'a-600' },
	{ words: /design|figma|typography/, shape: 'petals', icon: PenTool, color: 'violet-400', shade: 'a-600' },
	{ words: /creative|illustrat|image|canvas|\bart\b/, shape: 'petals', icon: Palette, color: 'orange-400', shade: 'red-400' },
	{ words: /intraday|monitor|performance/, shape: 'orbit', icon: Activity, color: 'amber-400', shade: 'orange-400' },
	{ words: /data|analyt|stock|trad(e|ing)|spreadsheet/, shape: 'bars', icon: ChartColumn, color: 'green-400', shade: 'sky-400' },
	{ words: /document|writ|notes|pdf|markdown|content/, shape: 'pages', icon: BookOpen, color: 'sky-400', shade: 'a-500' },
	{ words: /prototype|code|develop|\bapi\b|test|debug|git/, shape: 'hex', icon: Braces, color: 'a-400', shade: 'a-600' },
] as const;

type Subject = { id: string; name: string; description: string };

export function skillArt({ id, name, description }: Subject) {
	// The plugin id derives from the repository, folder and selected skills, not the commit or installation date.
	let hash = 0;
	for (let i = 0; i < id.length; i++) hash = (Math.imul(hash, 31) + id.charCodeAt(i)) >>> 0;
	const find = (text: string) => {
		const words = text.toLowerCase().replaceAll('_', ' ');
		return themes.find((theme) => theme.words.test(words));
	};
	const theme = find(name) ?? find(description);
	const palette = theme ?? themes[hash % themes.length]!;
	const style = {
		'--skill-ink': `color-mix(in srgb, var(--${palette.color}) ${78 + hash % 23}%, var(--${palette.shade}))`,
		'--skill-back': `var(--${palette.shade})`,
	} as CSSProperties;
	return {
		style,
		icon: theme?.icon ?? Shapes,
		shape: theme?.shape ?? 'orbit',
		layers: 18 + (hash >>> 5) % 9,
		tilt: (hash >>> 10) % 25 - 12,
		spread: 52 + (hash >>> 15) % 23,
		bend: 10 + (hash >>> 20) % 18,
		angle: 60 + (hash >>> 25) % 40,
	};
}

type Art = ReturnType<typeof skillArt>;

export function SkillTile({ art }: { art: Art }) {
	return (
		<span className="skill-tile grid size-8 shrink-0 place-items-center rounded-card" style={art.style}>
			<Icon icon={art.icon} size={17} />
		</span>
	);
}

function pattern({ shape, spread, bend }: Art) {
	switch (shape) {
		case 'frames':
		case 'nodes':
			return {
				shape: <rect x="-56" y="-53" width="112" height="106" rx={bend * .75} />,
				transform: (t: number) => `translate(${spread * (t - .6)} ${12 - 17 * t}) rotate(${-36 + bend * t}) skewY(5)`,
				mark: shape === 'frames' ? <>
					<path d="M-56 -24H56M-28 -24V53" opacity=".65" />
					{[-42, -35, -28].map((x) => <circle key={x} cx={x} cy="-38" r="1" />)}
					<path d="M-11 -8L25 15 9 18 3 33Z M10 18 20 31" fill="var(--skill-back)" />
				</> : <>
					<path d="M-30 0H-7V-22H27M-7 0V22H27" />
					{[[-30, 0], [27, -22], [27, 22]].map(([x, y]) => <rect key={`${x}:${y}`} x={x! - 8} y={y! - 7} width="16" height="14" rx="3" fill="var(--skill-back)" />)}
				</>,
			};
		case 'planes':
			return {
				shape: <rect x="-54" y="-54" width="108" height="108" rx="9" />,
				transform: (t: number) => `translate(0 ${spread * (.5 - t)}) scale(1 .55) rotate(42)`,
				mark: <><path d="M-54 0H54M0 -54V54" /><circle r="28" /></>,
			};
		case 'pages':
			return {
				shape: <rect x="-46" y="-57" width="92" height="114" rx="12" />,
				transform: (t: number) => `translate(${-25 + 42 * t} 4) rotate(${spread * (t - .84)} 0 38)`,
				mark: <path d="M-25 -29H-3M-25 -10H25M-25 4H25M-25 18H11" />,
			};
		case 'hex':
			return {
				shape: <path d="M0 -62 54 -31 54 31 0 62 -54 31 -54 -31Z" />,
				transform: (t: number) => `translate(${spread * (t - .52)} ${12 - t * 22}) rotate(${bend * t})`,
				mark: <path d="M-16 -20L-35 0 -16 20M16 -20 35 0 16 20M8 -26 -8 26" />,
			};
		case 'bars':
			return {
				shape: <rect x="-7" y="-36" width="14" height="72" rx="6" />,
				transform: (t: number) => `translate(${spread * (2 * t - 1)} ${32 - 62 * t + Math.sin(4 * t * Math.PI) * bend}) rotate(26) scale(1 ${.7 + t / 2})`,
			};
		case 'petals':
			return {
				shape: <path d="M-9 -17L-26 -51Q-31 -64 -20 -72L-7 -79Q0 -81 1 -70L5 -27Z" />,
				transform: (t: number) => `rotate(${t * 360}) skewX(${bend - 18})`,
			};
		case 'orbit':
			return {
				shape: <ellipse rx={bend + 10} ry="70" />,
				transform: (t: number) => `rotate(-28) translate(${(t - .5) * spread} 0) rotate(${t * 139 - 32})`,
			};
	}
}

export function SkillIllustration({ art }: { art: Art }) {
	const id = useId();
	const { shape, transform, mark } = pattern(art);
	const solid = art.shape === 'bars' || art.shape === 'petals';
	const layers = art.shape === 'orbit' ? art.layers * 2 : art.layers;
	return (
		<svg aria-hidden="true" className="skill-print" viewBox="-104 -89 208 178" strokeLinecap="round" strokeLinejoin="round" style={art.style}>
			<defs>
				<linearGradient id={id} x2={`${art.angle}%`} y2="94%">
					<stop stopColor="var(--skill-lit)" />
					<stop offset=".5" stopColor="var(--skill-ink)" />
					<stop offset="1" stopColor="var(--skill-back)" />
				</linearGradient>
				<linearGradient id={`${id}-edge`} x1="0" y1=".1" x2=".75" y2="1">
					<stop stopColor="var(--skill-light)" />
					<stop offset=".5" stopColor="var(--skill-lit)" />
					<stop offset="1" stopColor="var(--skill-ink)" />
				</linearGradient>
			</defs>
			<g transform={`rotate(${art.tilt})`} stroke={`url(#${id}-edge)`} fill={`url(#${id})`} strokeWidth=".9">
				{Array.from({ length: layers }, (_, i) => (
					<g key={i} transform={transform(i / layers)} fillOpacity={solid ? .78 : .095}>{shape}</g>
				))}
				{mark && <g transform={transform(1)}>
					{shape}
					<g stroke="var(--skill-light)" fill="none" strokeWidth="1.8">{mark}</g>
				</g>}
			</g>
		</svg>
	);
}
