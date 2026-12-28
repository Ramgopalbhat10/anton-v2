import { AppWindow, ChartColumn, Globe, Layers, Sparkles } from '@/lib/icons';
import { Icon } from '@/components/kit/signal';

const frame = 'absolute overflow-hidden rounded-card bg-(--bg-raised) text-(--text) shadow-(--sh-2)';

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

function DashboardArt({ large, accent }: { large?: boolean; accent: string }) {
	return (
		<>
			<span className={`${frame} ${large ? 'top-[12%] right-[8%] w-72 rotate-3' : 'top-[14%] left-1/2 w-44 -translate-x-1/2 -rotate-3'}`}>
				<span className="flex items-center gap-1 bg-(--bg-active) px-2.5 py-1.5">
					{[0, 1, 2].map((dot) => (
						<i key={dot} className="size-1 rounded-full bg-(--text-4)" />
					))}
					<span className="ml-auto font-mono text-nano text-(--text-4)">live</span>
				</span>
				<span className={large ? 'block bg-(--bg-panel) p-4' : 'block bg-(--bg-panel) p-2.5'}>
					<span className="flex items-center gap-1.5 font-semibold text-micro">
						<Icon icon={ChartColumn} size={large ? 14 : 12} className={accent} />
						<span className="h-1.5 w-16 rounded-full bg-(--line-strong)" />
					</span>
					<svg viewBox="0 0 220 72" className={`mt-2 block w-full ${accent}`}>
						<path d="M0 16h220M0 40h220M0 64h220" stroke="var(--line)" strokeDasharray="3 3" />
						<path d="M0 58l20 -10 20 5 22 -18 22 6 20 -16 24 8 22 -22 24 12 22 -14 24 6V72H0Z" fill="currentColor" opacity="0.16" />
						<path d="M0 58l20 -10 20 5 22 -18 22 6 20 -16 24 8 22 -22 24 12 22 -14 24 6" fill="none" stroke="currentColor" strokeWidth="2" />
						<circle cx="216" cy="17" r="3" fill="currentColor" />
					</svg>
				</span>
			</span>
			{large ? (
				<span className={`${frame} bottom-[10%] left-[4%] flex w-44 -rotate-3 flex-col gap-1.5 bg-(--bg-panel) p-3`}>
					<span className="flex items-center gap-1.5 text-micro text-(--text-2)">
						<Icon icon={Sparkles} size={12} className={accent} />
						Metrics
					</span>
					<span className="flex items-end gap-1.5 pt-1">
						{[40, 68, 52, 88, 62, 78].map((h, i) => (
							<i key={i} className={`flex-1 rounded-mark bg-current ${accent} opacity-70`} style={{ height: `${Math.round(h * 0.42)}px` }} />
						))}
					</span>
				</span>
			) : null}
		</>
	);
}

function WorkspaceArt({ large, accent }: { large?: boolean; accent: string }) {
	return (
		<>
			<span className={`${frame} ${large ? 'top-[14%] right-[8%] w-72 -rotate-2' : 'top-[16%] left-1/2 w-44 -translate-x-1/2 rotate-2'}`}>
				<span className="flex items-center gap-1 bg-(--bg-active) px-2.5 py-1.5">
					{[0, 1, 2].map((dot) => (
						<i key={dot} className="size-1 rounded-full bg-(--text-4)" />
					))}
				</span>
				<span className={`grid grid-cols-3 gap-1.5 bg-(--bg-panel) ${large ? 'p-4' : 'p-2.5'}`}>
					{[0, 1, 2].map((col) => (
						<span key={col} className="flex flex-col gap-1.5 rounded-inner bg-(--bg-app) p-1.5">
							<span className="h-1.5 w-2/3 rounded-full bg-(--line-strong)" />
							<span className={`${large ? 'h-8' : 'h-5'} rounded-mark border border-(--line) bg-(--bg-surface)`} />
							<span className={`${large ? 'h-6' : 'h-4'} rounded-mark border border-(--line) bg-(--bg-surface) ${col === 0 ? `opacity-90 ${accent}` : ''}`} />
						</span>
					))}
				</span>
			</span>
			{large ? (
				<span className={`${frame} bottom-[10%] left-[4%] flex w-44 rotate-3 items-center gap-2 bg-(--bg-panel) p-3`}>
					<span className={`inline-flex size-8 shrink-0 items-center justify-center rounded-control bg-(--bg-active) ${accent}`}>
						<Icon icon={Layers} size={16} />
					</span>
					<span className="flex min-w-0 flex-1 flex-col gap-1.5">
						<span className="h-1.5 w-4/5 rounded-full bg-(--line-strong)" />
						<span className="h-1.5 w-1/2 rounded-full bg-(--line)" />
					</span>
				</span>
			) : null}
		</>
	);
}

function ControlsArt({ large, accent }: { large?: boolean; accent: string }) {
	return (
		<>
			<span className={`${frame} ${large ? 'top-[15%] right-[10%] w-64 rotate-3' : 'top-[15%] left-1/2 w-40 -translate-x-1/2 -rotate-2'}`}>
				<span className="flex items-center gap-1 bg-(--bg-active) px-2.5 py-1.5">
					{[0, 1, 2].map((dot) => (
						<i key={dot} className="size-1 rounded-full bg-(--text-4)" />
					))}
				</span>
				<span className={`flex flex-col gap-2 bg-(--bg-panel) ${large ? 'p-4' : 'p-2.5'}`}>
					{[82, 58, 70].map((width, idx) => (
						<span key={idx} className="flex items-center gap-2">
							<span className={`size-2 shrink-0 rounded-full ${idx === 0 ? `bg-current ${accent}` : 'bg-(--line-strong)'}`} />
							<span className="h-1.5 flex-1 overflow-hidden rounded-full bg-(--bg-active)">
								<span className={`block h-full rounded-full ${idx === 0 ? `bg-current ${accent}` : 'bg-(--text-4)'}`} style={{ width: `${width}%` }} />
							</span>
						</span>
					))}
					<span className="mt-1 grid grid-cols-2 gap-1.5">
						<span className={`h-6 rounded-inner bg-current opacity-20 ${accent}`} />
						<span className="h-6 rounded-inner border border-(--line) bg-(--bg-surface)" />
					</span>
				</span>
			</span>
			{large ? (
				<span className={`${frame} bottom-[10%] left-[6%] flex w-40 -rotate-4 items-center gap-2 bg-(--bg-panel) px-3 py-2.5`}>
					<Icon icon={AppWindow} size={15} className={accent} />
					<span className="text-micro font-medium text-(--text-2)">Interactive tool</span>
				</span>
			) : null}
		</>
	);
}

function CanvasArt({ large, accent }: { large?: boolean; accent: string }) {
	return (
		<>
			<span className={`${frame} ${large ? 'top-[13%] right-[8%] w-72 -rotate-3' : 'top-[14%] left-1/2 w-44 -translate-x-1/2 rotate-2'}`}>
				<span className="flex items-center gap-1 bg-(--bg-active) px-2.5 py-1.5">
					{[0, 1, 2].map((dot) => (
						<i key={dot} className="size-1 rounded-full bg-(--text-4)" />
					))}
				</span>
				<span className={`relative flex items-center justify-center bg-(--bg-panel) ${large ? 'h-36 p-4' : 'h-22 p-2.5'}`}>
					<span className="absolute inset-0 bg-[radial-gradient(var(--line-strong)_1px,transparent_1px)] [background-size:12px_12px] opacity-40" />
					<span className={`relative inline-flex items-center justify-center rounded-card border border-(--line-strong) bg-(--bg-surface) shadow-(--sh-1) ${large ? 'size-16' : 'size-11'} ${accent}`}>
						<Icon icon={Globe} size={large ? 26 : 18} />
					</span>
				</span>
			</span>
			{large ? (
				<span className={`${frame} bottom-[12%] left-[5%] flex w-44 rotate-2 items-center gap-2 bg-(--bg-panel) p-3`}>
					<span className="h-2 w-2 rounded-full bg-(--ok)" />
					<span className="h-1.5 w-20 rounded-full bg-(--line-strong)" />
				</span>
			) : null}
		</>
	);
}

export function AppArtwork({ visual, large = false }: { visual: AppVisual; large?: boolean }) {
	switch (visual.variant) {
		case 0:
			return <DashboardArt large={large} accent={visual.accent} />;
		case 1:
			return <WorkspaceArt large={large} accent={visual.accent} />;
		case 2:
			return <ControlsArt large={large} accent={visual.accent} />;
		default:
			return <CanvasArt large={large} accent={visual.accent} />;
	}
}
