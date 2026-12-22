import { type CSSProperties, type ReactNode, useId } from 'react';
import { Check, FlaskConical, GitPullRequest, Globe, type IconComponent, Image, ListTodo, Rows3, Search } from '@/lib/icons';
import { cn } from '@/lib/utils';

/*
 * One family with Anton's mark: everything is a solid in the mark's own projection, neutral but for the one piece that
 * is lit, which takes the mark's three faces. Sheets fanned under a piece show where it came from. Colours are the
 * --art-* tokens, so a drawing holds on either theme.
 */

/* ——— Projection: u runs down to the right, v down to the left, z up ——— */

const COS = Math.sqrt(3) / 2;
const SIN = 0.5;
const n = (value: number) => Math.round(value * 100) / 100;
const at = (u: number, v: number, z = 0) => `${n((u - v) * COS)} ${n((u + v) * SIN - z)}`;
/** A circle lying on the floor is an ellipse with level axes, so a rounded corner is one arc. */
const arc = (r: number, sweep: 0 | 1, to: string) => `A${n(r * COS * Math.SQRT2)} ${n(r * SIN * Math.SQRT2)} 0 0 ${sweep} ${to}`;

type Plate = { u: number; v: number; z?: number; w: number; d: number; r?: number };
type Solid = Plate & { h: number };

function platePath({ u, v, z = 0, w, d, r = 0 }: Plate) {
	const [u1, v1] = [u + w, v + d];
	return `M${at(u + r, v, z)}L${at(u1 - r, v, z)}${arc(r, 1, at(u1, v + r, z))}L${at(u1, v1 - r, z)}${arc(r, 1, at(u1 - r, v1, z))}L${at(u + r, v1, z)}${arc(r, 1, at(u, v1 - r, z))}L${at(u, v + r, z)}${arc(r, 1, at(u + r, v, z))}Z`;
}

/** The two walls that face you, as one shape: down at the outline's leftmost point, along the foot, up at its rightmost, back along the top. */
function wallPath({ u, v, z = 0, w, d, h, r = 0 }: Solid) {
	const [u1, v1, top] = [u + w, v + d, z + h];
	const k = r * (1 - Math.SQRT1_2);
	return (
		`M${at(u + k, v1 - k, top)}L${at(u + k, v1 - k, z)}${arc(r, 0, at(u + r, v1, z))}L${at(u1 - r, v1, z)}${arc(r, 0, at(u1, v1 - r, z))}L${at(u1, v + r, z)}${arc(r, 0, at(u1 - k, v + k, z))}` +
		`L${at(u1 - k, v + k, top)}${arc(r, 1, at(u1, v + r, top))}L${at(u1, v1 - r, top)}${arc(r, 1, at(u1 - r, v1, top))}L${at(u + r, v1, top)}${arc(r, 1, at(u + k, v1 - k, top))}Z`
	);
}

/** A line along the floor, its corners eased. */
function runPath(points: Array<[number, number]>, z = 0, ease = 5) {
	return points
		.map(([u, v], index) => {
			const before = points[index - 1];
			const after = points[index + 1];
			if (!before) return `M${at(u, v, z)}`;
			if (!after) return `L${at(u, v, z)}`;
			const toward = ([a, b]: [number, number]) => {
				const length = Math.hypot(a - u, b - v);
				const step = Math.min(ease, length / 2) / length;
				return at(u + (a - u) * step, v + (b - v) * step, z);
			};
			return `L${toward(before)}Q${at(u, v, z)} ${toward(after)}`;
		})
		.join('');
}

/* ——— Parts ——— */

const INK = 'var(--line-art)';
const FAINT = 'var(--line-art-faint)';
const LIT_INK = 'var(--art-lit-ink)';
const hairline = { vectorEffect: 'non-scaling-stroke' } as const;

/** `view` is the drawing's bounds around the projection's origin: left, top, width, height. */
function Art({ view, label, className, children }: { view: [number, number, number, number]; label: string; className?: string; children: ReactNode }) {
	return (
		<svg role="img" aria-label={label} viewBox={view.join(' ')} width={view[2]} height={view[3]} fill="none" strokeLinecap="round" strokeLinejoin="round" className={cn('fa-art block h-auto max-w-full', className)}>
			{children}
		</svg>
	);
}

function Block({ lit, ...solid }: Solid & { lit?: boolean }) {
	const { u, v, z = 0, w, d, h, r = 0 } = solid;
	const id = `fa${useId().replace(/[^a-zA-Z0-9]/g, '')}`;
	// The walls meet at the front corner; a rounded corner turns from one tone to the other across its width.
	const front = (u + w - (v + d)) * COS;
	const turn = Math.max(0.01, r * 0.75);
	const tone = (face: string) => `var(--art-${lit ? 'lit-' : ''}${face})`;
	return (
		<g>
			<linearGradient id={id} gradientUnits="userSpaceOnUse" x1={n(front - turn)} x2={n(front + turn)} y1={0} y2={0}>
				<stop offset="0" style={{ stopColor: tone('left') }} />
				<stop offset="1" style={{ stopColor: tone('right') }} />
			</linearGradient>
			<path d={wallPath(solid)} fill={`url(#${id})`} stroke={lit ? undefined : 'var(--art-line)'} {...hairline} />
			<path d={platePath({ u, v, z: z + h, w, d, r })} fill={tone('top')} stroke={tone('edge')} {...hairline} />
		</g>
	);
}

/** Where a piece goes, or went from: its outline on the floor. */
function Slot({ lit, ...plate }: Plate & { lit?: boolean }) {
	return <path d={platePath(plate)} stroke={lit ? 'var(--art-lit-left)' : INK} strokeDasharray="2 3" {...hairline} />;
}

/** The way a lifted piece came, as sheets that fade towards where it left. */
function Trail({ from, to, count = 4, ...plate }: Omit<Plate, 'z'> & { from: number; to: number; count?: number }) {
	return Array.from({ length: count }, (_, index) => {
		const part = index / count;
		return <path key={index} d={platePath({ ...plate, z: from + (to - from) * part })} stroke="var(--art-lit-left)" strokeOpacity={n(0.2 + part * 0.6)} {...hairline} />;
	});
}

type Face = { u: number; v: number; z?: number; children: ReactNode };
const plane = (matrix: string, { u, v, z = 0 }: Face) => `matrix(${matrix} ${at(u, v, z)})`;
/** What is drawn on a top, from its back corner: x along u, y along v. */
const OnTop = (face: Face) => <g transform={plane(`${COS} ${SIN} ${-COS} ${SIN}`, face)}>{face.children}</g>;
/** On the wall facing left: x along u, y down. */
const OnLeft = (face: Face) => <g transform={plane(`${COS} ${SIN} 0 1`, face)}>{face.children}</g>;
/** On the wall facing right, from the front corner: x back along v, y down. */
const OnRight = (face: Face) => <g transform={plane(`${COS} ${-SIN} 0 1`, face)}>{face.children}</g>;

function Rules({ x, y, w, gap = 5, color = INK }: { x: number; y: number; w: number[]; gap?: number; color?: string }) {
	return <path d={w.map((width, index) => `M${x} ${n(y + index * gap)}h${width}`).join('')} stroke={color} strokeWidth={1.5} />;
}

function Wire({ d, lit, broken }: { d: string; lit?: boolean; broken?: boolean }) {
	return lit ? (
		<g>
			<path d={d} stroke="var(--accent-line)" strokeWidth={1.5} />
			<path d={d} stroke="var(--art-lit-left)" strokeWidth={1.5} strokeLinecap="butt" strokeDasharray="4 4" className="fa-flow" />
		</g>
	) : (
		<path d={d} stroke={broken ? INK : FAINT} strokeWidth={broken ? 1 : 1.5} strokeDasharray={broken ? '2 3' : undefined} />
	);
}

/** Anton's mark standing on the floor at `u`, `v`: the agent itself. Asleep, it is neutral with its eyes shut. */
function Mark({ u, v, z = 0, size, asleep }: { u: number; v: number; z?: number; size: number; asleep?: boolean }) {
	return (
		<g>
			<Block u={u} v={v} z={z} w={size} d={size} h={size} lit={!asleep} />
			{[0.3, 0.7].map((eye) =>
				asleep ? (
					<path key={eye} d={`M${at(u + size * (eye - 0.1), v + size, z + size * 0.46)}L${at(u + size * (eye + 0.1), v + size, z + size * 0.46)}`} stroke={INK} strokeWidth={n(size * 0.08)} />
				) : (
					<path key={eye} d={`M${at(u + size * eye, v + size, z + size * 0.64)}v${n(size * 0.26)}`} stroke="var(--art-eye)" strokeWidth={n(size * 0.21)} />
				),
			)}
		</g>
	);
}

/** An icon lying centred on a top, turned to stand upright on the screen. */
function TopIcon({ icon: Glyph, u, v, z, size = 14, color = 'var(--text-2)' }: { icon: IconComponent; u: number; v: number; z: number; size?: number; color?: string }) {
	return (
		<OnTop u={u} v={v} z={z}>
			<g transform="rotate(-45)">
				<Glyph x={-size / 2} y={-size / 2} width={size} height={size} strokeWidth={1.8} color={color} />
			</g>
		</OnTop>
	);
}

/* ——— Empty and quiet states ——— */

/** A sandbox: a glass chamber on a compute unit. Empty when none runs, Anton awake in it when ready, asleep when stopped. */
export function SandboxArt({ className, label = 'idle' }: { className?: string; label?: string }) {
	const on = label === 'ready' || label === 'running';
	const chamber = { u: 8, v: 8, z: 12, w: 56, d: 56, r: 5 };
	const top = chamber.z + 35;
	const lid = platePath({ ...chamber, z: top });
	// The chamber's upright edges, at its left, right and front corners.
	const uprights = [
		[9.5, 62.5],
		[62.5, 9.5],
		[62.5, 62.5],
	].map(([u, v]) => `M${at(u!, v!, chamber.z)}L${at(u!, v!, top)}`);
	return (
		<Art view={[-61, -40, 150, 128]} label={`A sandbox on a compute unit, ${label}`} className={className}>
			<Block u={0} v={0} w={104} d={72} h={12} r={8} />
			<OnLeft u={0} v={72} z={12}>
				<path d="M11 4l2.5 2.5L11 9" stroke={on ? 'var(--accent-text)' : INK} strokeWidth={1.4} />
				<rect x={17} y={4} width={3.5} height={5} rx={0.6} fill={on ? 'var(--accent-text)' : FAINT} className={on ? 'fa-blink' : undefined} />
				<Rules x={74} y={6.5} w={[18]} color={FAINT} />
			</OnLeft>
			<OnRight u={104} v={72} z={12}>
				<path d="M12 4v5M17 4v5M22 4v5M27 4v5M32 4v5" stroke={FAINT} strokeWidth={1.5} />
			</OnRight>
			<OnTop u={0} v={0} z={12}>
				{[6, 4, 3].map((level, column) =>
					Array.from({ length: 8 }, (_, cell) => (
						<rect key={`${column}-${cell}`} x={73 + column * 8} y={58 - cell * 7} width={5} height={4.5} rx={1} fill={on && cell < level ? 'var(--art-lit-left)' : FAINT} />
					)),
				)}
			</OnTop>
			<path d={platePath(chamber)} fill="var(--art-hole)" stroke="var(--art-line)" {...hairline} />
			{label === 'idle' ? <Slot u={23} v={23} z={12} w={26} d={26} /> : <Mark u={23} v={23} z={12} size={26} asleep={!on} />}
			<path d={wallPath({ ...chamber, h: 35 })} fill="var(--art-glass)" />
			<path d={uprights.join('')} stroke="var(--art-edge)" {...hairline} />
			<path d={lid} fill="var(--art-glass)" stroke="var(--art-edge)" {...hairline} />
		</Art>
	);
}

export function StorageArt({ className }: { className?: string }) {
	return (
		<Art view={[-66, -50, 149, 130]} label="A stack of storage drives, one drawn out" className={className}>
			{[0, 1, 2].map((index) => {
				const lit = index === 1;
				const v = lit ? 15 : 0;
				const z = index * 18;
				return (
					<g key={index}>
						<Block u={0} v={v} z={z} w={96} d={62} h={13} r={6} lit={lit} />
						{/* The drawn-out drive covers the front of the lowest. */}
						{index === 0 ? null : (
							<OnLeft u={0} v={v + 62} z={z + 13}>
								<Rules x={11} y={5} w={[26, 17]} gap={3.5} color={lit ? 'var(--art-lit-edge)' : INK} />
								<path d="M58 4v5.5M63 4v5.5M68 4v5.5" stroke={lit ? 'var(--art-lit-edge)' : FAINT} strokeWidth={1.4} strokeOpacity={lit ? 0.5 : 1} />
								<rect x={80} y={4.5} width={4.5} height={4.5} rx={1} fill={lit ? 'var(--art-lit-edge)' : INK} className={lit ? 'in-pulse' : undefined} />
							</OnLeft>
						)}
					</g>
				);
			})}
			<OnTop u={48} v={31} z={49}>
				<circle r={21} stroke={FAINT} strokeWidth={1.25} />
				<circle r={14} stroke={FAINT} strokeWidth={1.25} />
				<circle r={5} fill="var(--art-hole)" stroke={INK} strokeWidth={1.25} />
			</OnTop>
		</Art>
	);
}

export function AgentsArt({ className }: { className?: string }) {
	const size = 26;
	const sub = (u: number, v: number, icon: IconComponent, live?: boolean) => (
		<g>
			<Block u={u - size / 2} v={v - size / 2} w={size} d={size} h={14} r={5} />
			<TopIcon icon={icon} u={u} v={v} z={14} color={live ? 'var(--accent-text)' : undefined} size={15} />
			<OnLeft u={u - size / 2} v={v + size / 2} z={14}>
				<rect x={7} y={5} width={4} height={4} rx={1} fill={live ? 'var(--art-lit-left)' : FAINT} className={live ? 'in-pulse' : undefined} />
			</OnLeft>
		</g>
	);
	return (
		<Art view={[-73, -57, 146, 100]} label="Anton wired to three subagents, one at work" className={className}>
			<Wire d={runPath([[-46, 0], [-13, 0]])} />
			<Wire d={runPath([[0, -46], [0, -13]])} />
			<Wire d={runPath([[13, 0], [46, 0]])} lit />
			{sub(-58, 0, Globe)}
			{sub(0, -58, Search)}
			<Mark u={-14} v={-14} size={28} />
			<Slot u={-13} v={45} w={size} d={size} r={5} />
			{sub(58, 0, FlaskConical, true)}
		</Art>
	);
}

export function ProjectArt({ className }: { className?: string }) {
	const lanes: Array<{ v: number; done: number; lit?: boolean }> = [
		{ v: -40, done: 68 },
		{ v: -12, done: 46, lit: true },
		{ v: 16, done: 31 },
	];
	return (
		<Art view={[-59, -61, 176, 130]} label="A coordinator running three threads side by side" className={className}>
			<Wire d={runPath([[-30, 0], [-14, 0], [-14, -28], [4, -28]])} />
			<Wire d={runPath([[-30, 0], [-14, 0], [-14, 28], [4, 28]])} />
			<Wire d={runPath([[-30, 0], [4, 0]])} lit />
			<Mark u={-52} v={-13} size={26} />
			{lanes.map(({ v, done, lit }) => (
				<g key={v}>
					<Block u={2} v={v} w={94} d={24} h={6} r={6} />
					<OnTop u={2} v={v} z={6}>
						<path d="M12 12H82" stroke={FAINT} strokeWidth={2} />
						<path d={`M12 12H${done}`} stroke={lit ? 'var(--art-lit-left)' : INK} strokeWidth={2} />
					</OnTop>
					<Block u={2 + done - 7} v={v + 5} z={6} w={14} d={14} h={11} r={2.5} lit={lit} />
				</g>
			))}
		</Art>
	);
}

export function TasksArt({ className }: { className?: string }) {
	return (
		<Art view={[-35, -36, 150, 124]} label="A rack of tasks, the next one arriving" className={className}>
			<Block u={0} v={0} w={134} d={42} h={7} r={7} />
			{Array.from({ length: 8 }, (_, index) => {
				const lit = index === 3;
				const card = { u: 9 + index * 15.5, v: 6, w: 7, d: 30, r: 1.5 };
				if (index > 3) return <Slot key={index} {...card} z={7} />;
				const z = lit ? 23 : 7;
				return (
					<g key={index}>
						{lit ? <Trail {...card} from={7} to={z} /> : null}
						<Block {...card} z={z} h={34} lit={lit} />
						<OnRight u={card.u + card.w} v={36} z={z + 34}>
							<circle cx={7} cy={7} r={2.25} stroke={lit ? 'var(--art-lit-edge)' : INK} strokeWidth={1.25} />
							<Rules x={6} y={15} w={[18, 12]} color={lit ? 'var(--art-lit-edge)' : FAINT} />
						</OnRight>
					</g>
				);
			})}
		</Art>
	);
}

export function BranchArt({ className }: { className?: string }) {
	const commit = (u: number, v: number) => <Block key={`${u}-${v}`} u={u - 5} v={v - 5} w={10} d={10} h={5} r={2.5} />;
	return (
		<Art view={[-86, -34, 160, 88]} label="A branch leaving main, its newest commit lit, headed for a pull request" className={className}>
			<Wire d={runPath([[-74, 22], [82, 22]])} />
			<Wire d={runPath([[-46, 22], [-46, -22], [38, -22]], 0, 12)} lit />
			<Wire d={runPath([[38, -22], [62, -22], [62, 22]], 0, 12)} broken />
			{commit(-22, -22)}
			{commit(4, -22)}
			<Block u={26} v={-34} w={24} d={24} h={16} r={4} lit />
			<TopIcon icon={GitPullRequest} u={38} v={-22} z={16} color={LIT_INK} size={13} />
			{[-66, -46, -14, 18].map((u) => commit(u, 22))}
			<Slot u={56} v={16} w={12} d={12} r={3} />
		</Art>
	);
}

export function LibraryArt({ className }: { className?: string }) {
	const chart = { u: 54, v: 0, w: 48, d: 48, r: 5 };
	return (
		<Art view={[-88, -14, 176, 117]} label="Saved pages, images and charts, one lifted out" className={className}>
			{[0, 5, 10].map((z) => (
				<Block key={z} u={0} v={0} z={z} w={48} d={48} h={3} r={5} />
			))}
			<OnTop u={0} v={0} z={13}>
				<Rules x={10} y={12} w={[16]} />
				<Rules x={10} y={20} w={[28, 24, 28, 14]} gap={6} color={FAINT} />
			</OnTop>
			<Slot {...chart} />
			<Trail {...chart} from={0} to={18} />
			<Block {...chart} z={18} h={4} lit />
			{[10, 22, 15].map((h, index) => (
				<Block key={h} u={64 + index * 10.5} v={18} z={22} w={7} d={12} h={h} r={1} lit />
			))}
			<Block u={0} v={54} w={48} d={48} h={4} r={5} />
			<OnTop u={0} v={54} z={4}>
				<path d="M0 12H48" stroke={FAINT} strokeWidth={1.25} />
				<path d="M8 6.5h.01M13 6.5h.01M18 6.5h.01" stroke={INK} strokeWidth={2.25} />
				<rect x={8} y={19} width={13} height={21} rx={2} fill={FAINT} />
				<Rules x={27} y={21} w={[13, 13, 8]} gap={6} />
			</OnTop>
			<Block u={54} v={54} w={48} d={48} h={4} r={5} />
			<TopIcon icon={Image} u={78} v={78} z={4} size={24} />
		</Art>
	);
}

const shortName = (name: string, max = 34) => (name.length > max ? `${name.slice(0, max - 1)}…` : name);

export function ChangesArt({ className, branch, base }: { className?: string; branch?: string; base?: string }) {
	const rows: Array<[number, 'add' | 'keep' | 'drop']> = [
		[64, 'keep'],
		[88, 'add'],
		[70, 'add'],
		[52, 'drop'],
		[76, 'keep'],
	];
	return (
		<Art view={[-78, -6, 182, branch ? 138 : 113]} label={branch ? `A file's diff being written on ${branch}` : "A file's diff being written, line by line"} className={className}>
			<Block u={0} v={0} w={122} d={92} h={6} r={8} />
			<OnTop u={0} v={0} z={6}>
				<Rules x={12} y={10} w={[30]} />
				<path d="M0 19.5H122" stroke={FAINT} />
			</OnTop>
			{rows.map(([width, kind], index) => {
				const v = 27 + index * 12.5;
				return kind === 'add' ? (
					<Block key={v} u={18} v={v} z={6} w={width} d={6} h={5} r={1.5} lit />
				) : kind === 'drop' ? (
					<Slot key={v} u={18} v={v} z={6} w={width} d={6} r={1.5} />
				) : (
					<path key={v} d={platePath({ u: 18, v, z: 6, w: width, d: 6, r: 1.5 })} fill={FAINT} />
				);
			})}
			{branch ? (
				<text x={13} y={127} textAnchor="middle" fontFamily="var(--mono)" fontSize={8.5} fill="var(--text-3)">
					{shortName(base ? `${base} ← ${branch}` : branch)}
				</text>
			) : null}
		</Art>
	);
}

export function LinkArt({ className }: { className?: string }) {
	const plug = { u: 79, v: 13, w: 16, d: 16, r: 2.5 };
	return (
		<Art view={[-35, -14, 157, 106]} label="A row of ports with a plug lined up to one" className={className}>
			<Block u={0} v={0} w={142} d={42} h={12} r={8} />
			{[11, 43, 75, 107].map((u) => (
				<path key={u} d={platePath({ u, v: 9, z: 12, w: 24, d: 24, r: 4 })} fill="var(--art-hole)" stroke={u === 75 ? 'var(--art-lit-left)' : 'var(--art-edge)'} {...hairline} />
			))}
			<OnLeft u={0} v={42} z={12}>
				{[23, 55, 87, 119].map((x) => (
					<rect key={x} x={x - 2} y={4} width={4} height={4} rx={1} fill={x === 87 ? 'var(--accent-text)' : FAINT} />
				))}
			</OnLeft>
			<Trail {...plug} from={12} to={40} count={5} />
			<Block {...plug} z={40} h={18} lit />
		</Art>
	);
}

export function HistoryArt({ className }: { className?: string }) {
	return (
		<Art view={[-67, -46, 160, 139]} label="Saved states of the files in a row, an earlier one lifted out" className={className}>
			<Wire d={runPath([[-4, 70], [110, 70]])} />
			{Array.from({ length: 7 }, (_, index) => {
				const u = index * 17;
				const lit = index === 3;
				const now = index === 6;
				const z = lit ? 16 : 0;
				return (
					<g key={u}>
						<path d={`M${at(u + 2, 67)}L${at(u + 2, 73)}`} stroke={lit ? 'var(--art-lit-left)' : INK} strokeWidth={1.5} />
						{lit ? <Trail u={u} v={0} w={4} d={60} r={1.5} from={0} to={z} /> : null}
						<g opacity={lit || now ? 1 : n(0.3 + index * 0.1)}>
							<Block u={u} v={0} z={z} w={4} d={60} h={44} r={1.5} lit={lit} />
						</g>
						{lit || now ? (
							<OnRight u={u + 4} v={60} z={z + 44}>
								<Rules x={8} y={9} w={[22]} color={lit ? 'var(--art-lit-edge)' : INK} />
								<Rules x={8} y={17} w={[42, 34, 40]} gap={7} color={lit ? 'var(--art-lit-edge)' : FAINT} />
							</OnRight>
						) : null}
					</g>
				);
			})}
		</Art>
	);
}

/* ——— The project's route: four stations on a wire, lit in turn ——— */

const STATIONS: IconComponent[] = [ListTodo, Rows3, GitPullRequest, Check];

/** The project's route; `active` lights the stages that are under way instead of taking turns. */
export function ProjectRouteArt({ className, active }: { className?: string; active?: boolean[]; waiting?: boolean }) {
	// Each station stands over its caption, a quarter of the width each.
	const centres = [50, 150, 250, 350];
	const key = { u: -16, v: -16, w: 32, d: 32, h: 9, r: 6 };
	return (
		<Art view={[0, 0, 400, 60]} label="A project's route: plan, threads, review, done" className={className}>
			{[0, 1, 2].map((index) => (
				<path key={index} d={`M${centres[index]! + 32} 28H${centres[index + 1]! - 32}`} stroke={INK} strokeDasharray="2 4" />
			))}
			{STATIONS.map((icon, index) => (
				<g key={index} transform={`translate(${centres[index]} 32)`}>
					<Block {...key} />
					<TopIcon icon={icon} u={0} v={0} z={9} size={17} />
					<g
						className={active ? undefined : 'fa-stage'}
						data-first={index === 0 ? true : undefined}
						style={{ '--stage': index, opacity: active ? (active[index] ? 1 : 0) : undefined } as CSSProperties}
					>
						<Block {...key} lit />
						<TopIcon icon={icon} u={0} v={0} z={9} size={17} color={LIT_INK} />
					</g>
				</g>
			))}
		</Art>
	);
}
