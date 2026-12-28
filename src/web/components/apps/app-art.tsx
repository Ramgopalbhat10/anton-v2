import { AppWindow, ChartColumn, Globe, Layers, Sparkles } from '@/lib/icons';
import { Icon } from '@/components/kit/signal';

const frame = 'absolute overflow-hidden rounded-card border border-(--line-strong) bg-(--bg-raised) text-(--text) shadow-(--sh-2)';

const TINTS = [
	'bg-(--accent-soft)',
	'bg-(--info-soft)',
	'bg-(--ok-soft)',
	'bg-(--warn-soft)',
	'bg-(--merged-soft)',
] as const;

const ACCENTS = [
	'text-(--accent-text)',
	'text-(--info)',
	'text-(--ok)',
	'text-(--warn)',
	'text-(--merged)',
] as const;

export type AppVisual = {
	tint: string;
	accent: string;
	variant: 0 | 1 | 2 | 3;
};

export type AppArtSize = 'hero' | 'large' | 'compact' | 'mini';

function hashSlug(slug: string): number {
	let hash = 0;
	for (let i = 0; i < slug.length; i++) hash = (hash * 31 + slug.charCodeAt(i)) | 0;
	return Math.abs(hash);
}

/** Deterministic Aura tint & artwork variant so every app card has its own editorial look with zero iframe overhead. */
export function appVisualFor(slug: string): AppVisual {
	const hash = hashSlug(slug);
	return {
		tint: TINTS[hash % TINTS.length],
		accent: ACCENTS[hash % ACCENTS.length],
		variant: (hash % 4) as 0 | 1 | 2 | 3,
	};
}

function windowBounds(size: AppArtSize, rotate: string): string {
	if (size === 'hero') return `top-[10%] right-[6%] left-[8%] bottom-[-8%] ${rotate}`;
	if (size === 'compact') return `inset-x-[8%] top-[10%] bottom-[-8%] ${rotate}`;
	return `inset-x-[7%] top-[9%] bottom-[-6%] ${rotate}`;
}

function Chrome({ live }: { live?: boolean }) {
	return (
		<span className="flex items-center gap-1 border-b border-(--line) bg-(--bg-active) px-2.5 py-1.5">
			{[0, 1, 2].map((dot) => (
				<i key={dot} className="size-1.5 rounded-full bg-(--text-4)" />
			))}
			{live ? <span className="ml-auto font-mono text-nano text-(--text-3)">live</span> : null}
		</span>
	);
}

function MiniArt({ visual }: { visual: AppVisual }) {
	const Glyph = visual.variant === 0 ? ChartColumn : visual.variant === 1 ? Layers : visual.variant === 2 ? AppWindow : Globe;
	return (
		<span className="absolute inset-x-1.5 top-1.5 bottom-[-2px] flex flex-col overflow-hidden rounded-inner border border-(--line-strong) bg-(--bg-raised) shadow-(--sh-1)">
			<span className="flex h-2 shrink-0 items-center gap-0.5 border-b border-(--line) bg-(--bg-active) px-1">
				<i className="size-0.5 rounded-full bg-(--text-4)" />
				<i className="size-0.5 rounded-full bg-(--text-4)" />
			</span>
			<span className={`flex min-h-0 flex-1 items-center justify-center bg-(--bg-panel) ${visual.accent}`}>
				<Icon icon={Glyph} size={13} />
			</span>
		</span>
	);
}

function DashboardArt({ size, accent }: { size: AppArtSize; accent: string }) {
	const hero = size === 'hero';
	const large = size === 'large' || hero;
	return (
		<>
			<span className={`${frame} flex flex-col ${windowBounds(size, hero ? 'rotate-2' : size === 'compact' ? '-rotate-1' : '-rotate-2')}`}>
				<Chrome live />
				<span className={`flex min-h-0 flex-1 flex-col gap-2 bg-(--bg-panel) ${hero ? 'p-4' : size === 'compact' ? 'p-2.5' : 'p-3'}`}>
					<span className="grid grid-cols-2 gap-2">
						{[0, 1].map((tile) => (
							<span key={tile} className="flex flex-col gap-1 rounded-inner border border-(--line) bg-(--bg-surface) px-2 py-1.5">
								<span className="flex items-center gap-1">
									<Icon icon={ChartColumn} size={hero ? 12 : 10} className={accent} />
									<span className="h-1.5 w-10 rounded-full bg-(--line-strong)" />
								</span>
								<span className={`h-2 rounded-full ${tile === 0 ? `w-12 bg-current opacity-70 ${accent}` : 'w-9 bg-(--text-3) opacity-40'}`} />
							</span>
						))}
					</span>
					<span className="flex min-h-0 flex-1 items-end rounded-inner border border-(--line) bg-(--bg-surface) p-1.5">
						<svg viewBox="0 0 260 92" className={`block h-full w-full ${accent}`} preserveAspectRatio="none">
							<path d="M0 22h260M0 48h260M0 74h260" stroke="var(--line)" strokeDasharray="3 3" />
							<path d="M0 76l24 -12 24 6 26 -24 26 8 24 -22 28 12 26 -30 28 16 26 -18 28 8V92H0Z" fill="currentColor" opacity="0.18" />
							<path d="M0 76l24 -12 24 6 26 -24 26 8 24 -22 28 12 26 -30 28 16 26 -18 28 8" fill="none" stroke="currentColor" strokeWidth="2.5" />
							<circle cx="256" cy="20" r="3.5" fill="currentColor" />
						</svg>
					</span>
				</span>
			</span>
			{large ? (
				<span className={`${frame} ${hero ? 'bottom-[10%] left-[3%] w-40 -rotate-3 p-3' : 'bottom-[8%] left-[4%] w-32 -rotate-2 p-2.5'} flex flex-col gap-1.5 bg-(--bg-panel)`}>
					<span className="flex items-center gap-1 text-micro font-medium text-(--text-2)">
						<Icon icon={Sparkles} size={11} className={accent} />
						Metrics
					</span>
					<span className="flex items-end gap-1 pt-0.5">
						{[42, 70, 54, 92, 64, 80].map((h, i) => (
							<i key={i} className={`flex-1 rounded-mark bg-current ${accent} opacity-75`} style={{ height: `${Math.round(h * (hero ? 0.36 : 0.24))}px` }} />
						))}
					</span>
				</span>
			) : null}
		</>
	);
}

function WorkspaceArt({ size, accent }: { size: AppArtSize; accent: string }) {
	const hero = size === 'hero';
	const large = size === 'large' || hero;
	return (
		<>
			<span className={`${frame} flex flex-col ${windowBounds(size, hero ? '-rotate-2' : 'rotate-1')}`}>
				<Chrome />
				<span className={`grid min-h-0 flex-1 grid-cols-3 gap-2 bg-(--bg-panel) ${hero ? 'p-4' : size === 'compact' ? 'p-2' : 'p-3'}`}>
					{[0, 1, 2].map((col) => (
						<span key={col} className="flex flex-col gap-1.5 rounded-inner border border-(--line) bg-(--bg-surface) p-2">
							<span className="flex items-center gap-1">
								<span className={`size-1.5 rounded-full ${col === 0 ? `bg-current ${accent}` : 'bg-(--line-strong)'}`} />
								<span className="h-1.5 w-2/3 rounded-full bg-(--line-strong)" />
							</span>
							<span className="flex flex-col gap-1 rounded-mark border border-(--line) bg-(--bg-raised) p-1.5">
								{col === 0 ? <span className={`h-1 w-2/3 rounded-full bg-current opacity-80 ${accent}`} /> : null}
								<span className="h-1.5 w-4/5 rounded-full bg-(--line-strong)" />
								<span className="h-1 w-1/2 rounded-full bg-(--line)" />
							</span>
							<span className="flex flex-col gap-1 rounded-mark border border-(--line) bg-(--bg-raised) p-1.5">
								<span className="h-1.5 w-3/4 rounded-full bg-(--line-strong)" />
								<span className="h-1 w-2/5 rounded-full bg-(--line)" />
							</span>
							{large && col !== 2 ? (
								<span className="h-5 rounded-mark border border-(--line) bg-(--bg-raised)" />
							) : null}
						</span>
					))}
				</span>
			</span>
			{large ? (
				<span className={`${frame} ${hero ? 'bottom-[10%] left-[3%] w-40 rotate-2 px-3 py-2.5' : 'right-[4%] bottom-[8%] w-32 rotate-2 px-2.5 py-2'} flex items-center gap-2 bg-(--bg-panel)`}>
					<span className={`inline-flex size-6 shrink-0 items-center justify-center rounded-control bg-(--bg-active) ${accent}`}>
						<Icon icon={Layers} size={13} />
					</span>
					<span className="flex min-w-0 flex-1 flex-col gap-1">
						<span className="h-1.5 w-4/5 rounded-full bg-(--line-strong)" />
						<span className="h-1 w-1/2 rounded-full bg-(--line)" />
					</span>
				</span>
			) : null}
		</>
	);
}

function ControlsArt({ size, accent }: { size: AppArtSize; accent: string }) {
	const hero = size === 'hero';
	const large = size === 'large' || hero;
	return (
		<>
			<span className={`${frame} flex flex-col ${windowBounds(size, hero ? 'rotate-2' : '-rotate-1')}`}>
				<Chrome />
				<span className={`grid min-h-0 flex-1 grid-cols-[1.15fr_0.85fr] gap-2.5 bg-(--bg-panel) ${hero ? 'p-4' : size === 'compact' ? 'p-2.5' : 'p-3'}`}>
					<span className="flex flex-col justify-center gap-2.5">
						{[84, 56, 72].map((width, idx) => (
							<span key={idx} className="flex flex-col gap-1">
								<span className="h-1 w-1/3 rounded-full bg-(--line-strong)" />
								<span className="relative flex h-2 items-center rounded-full bg-(--bg-active)">
									<span className={`h-full rounded-full ${idx === 0 ? `bg-current ${accent}` : 'bg-(--text-3)'}`} style={{ width: `${width}%` }} />
									<span className={`size-2.5 -ml-1.5 rounded-full border border-(--bg-panel) ${idx === 0 ? `bg-current ${accent}` : 'bg-(--text-2)'}`} />
								</span>
							</span>
						))}
						<span className="mt-0.5 grid grid-cols-2 gap-1.5">
							<span className={`h-6 rounded-inner bg-current opacity-25 ${accent}`} />
							<span className="h-6 rounded-inner border border-(--line) bg-(--bg-surface)" />
						</span>
					</span>
					<span className="flex flex-col justify-between gap-2 rounded-inner border border-(--line) bg-(--bg-surface) p-2.5">
						<span className={`h-2 w-10 rounded-full bg-current opacity-75 ${accent}`} />
						<span className="flex flex-1 items-end gap-1 pt-1">
							{[48, 86, 60, 74, 38].map((h, i) => (
								<i key={i} className={`flex-1 rounded-mark ${i === 1 ? `bg-current ${accent}` : 'bg-(--line-strong)'}`} style={{ height: `${h}%` }} />
							))}
						</span>
					</span>
				</span>
			</span>
			{large ? (
				<span className={`${frame} ${hero ? 'bottom-[10%] left-[4%] rotate-[-3deg] px-3 py-2' : 'bottom-[8%] left-[4%] rotate-[-2deg] px-2.5 py-1.5'} flex items-center gap-1.5 bg-(--bg-panel)`}>
					<Icon icon={AppWindow} size={13} className={accent} />
					<span className="text-micro font-medium text-(--text-2)">Interactive</span>
				</span>
			) : null}
		</>
	);
}

function CanvasArt({ size, accent }: { size: AppArtSize; accent: string }) {
	const hero = size === 'hero';
	const large = size === 'large' || hero;
	return (
		<>
			<span className={`${frame} flex flex-col ${windowBounds(size, hero ? '-rotate-2' : 'rotate-1')}`}>
				<Chrome />
				<span className={`relative flex min-h-0 flex-1 items-center justify-center bg-(--bg-panel) ${hero ? 'p-4' : 'p-2.5'}`}>
					<span className="absolute inset-0 bg-[radial-gradient(var(--line-strong)_1px,transparent_1px)] [background-size:12px_12px] opacity-45" />
					<svg viewBox="0 0 240 120" className="absolute inset-0 h-full w-full" fill="none" stroke="var(--line-strong)" strokeWidth="1.5">
						<path d="M120 60 C 90 60, 78 30, 52 30" />
						<path d="M120 60 C 152 60, 162 28, 188 28" />
						<path d="M120 60 C 152 60, 164 92, 188 92" />
						<circle cx="52" cy="30" r="3" fill="var(--text-3)" />
						<circle cx="188" cy="28" r="3" fill="var(--text-3)" />
						<circle cx="188" cy="92" r="3" fill="var(--text-3)" />
					</svg>
					<span className="absolute top-[16%] left-[8%] flex h-8 w-16 flex-col justify-center gap-1 rounded-inner border border-(--line-strong) bg-(--bg-surface) px-2 shadow-(--sh-1)">
						<span className="h-1 w-8 rounded-full bg-(--line-strong)" />
						<span className="h-1 w-5 rounded-full bg-(--line)" />
					</span>
					<span className="absolute top-[14%] right-[8%] flex h-8 w-16 flex-col justify-center gap-1 rounded-inner border border-(--line-strong) bg-(--bg-surface) px-2 shadow-(--sh-1)">
						<span className="h-1 w-7 rounded-full bg-(--line-strong)" />
						<span className="h-1 w-9 rounded-full bg-(--line)" />
					</span>
					<span className="absolute right-[8%] bottom-[14%] flex h-8 w-16 flex-col justify-center gap-1 rounded-inner border border-(--line-strong) bg-(--bg-surface) px-2 shadow-(--sh-1)">
						<span className="h-1 w-9 rounded-full bg-(--line-strong)" />
						<span className="h-1 w-6 rounded-full bg-(--line)" />
					</span>
					<span className={`relative inline-flex items-center justify-center rounded-card border border-(--line-strong) bg-(--bg-surface) shadow-(--sh-2) ${hero ? 'size-16' : size === 'compact' ? 'size-11' : 'size-13'} ${accent}`}>
						<Icon icon={Globe} size={hero ? 26 : size === 'compact' ? 18 : 22} />
					</span>
				</span>
			</span>
			{large ? (
				<span className={`${frame} ${hero ? 'bottom-[12%] left-[4%] w-36 rotate-2 px-3 py-2' : 'bottom-[8%] left-[4%] w-28 rotate-2 px-2.5 py-1.5'} flex items-center gap-2 bg-(--bg-panel)`}>
					<span className="size-2 shrink-0 rounded-full bg-(--ok)" />
					<span className="h-1.5 flex-1 rounded-full bg-(--line-strong)" />
				</span>
			) : null}
		</>
	);
}

export function AppArtwork({ visual, size = 'large' }: { visual: AppVisual; size?: AppArtSize }) {
	if (size === 'mini') return <MiniArt visual={visual} />;
	switch (visual.variant) {
		case 0:
			return <DashboardArt size={size} accent={visual.accent} />;
		case 1:
			return <WorkspaceArt size={size} accent={visual.accent} />;
		case 2:
			return <ControlsArt size={size} accent={visual.accent} />;
		default:
			return <CanvasArt size={size} accent={visual.accent} />;
	}
}
