import { Box, CircleCheck, Code, Database, FileCode, Globe, Layers } from '@/lib/icons';
import { Icon } from '@/components/kit/signal';

function Trend() {
	return (
		<svg viewBox="0 0 220 78" className="block w-full text-(--ok)">
			<path d="M0 10h220M0 32h220M0 54h220M0 76h220" stroke="var(--line)" strokeDasharray="3 3" />
			<path d="M0 70l12 -7 12 2 12 -14 10 -4 11 8 18 -13 12 3 10 -9 10 3 15 -18 8 6 10 -2 14 13 11 -5 12 1 18 -20 9 4 12 -11V80H0Z" fill="var(--ok-soft)" stroke="currentColor" strokeWidth="2" />
			<circle cx="216" cy="7" r="3" fill="currentColor" />
		</svg>
	);
}

const windowFrame = 'absolute overflow-hidden rounded-card bg-(--bg-raised) text-(--text) shadow-(--sh-2)';

export function WebAppArt({ large = false }: { large?: boolean }) {
	return (
		<>
			<span className={`${windowFrame} ${large ? 'top-[13%] left-[16%] w-72 rotate-6' : 'top-4 left-0 w-36 -rotate-6'}`}>
				<span className="flex items-center gap-1 bg-(--bg-active) px-2 py-1.5">
					{[0, 1, 2].map((dot) => <i key={dot} className="size-1 rounded-full bg-(--text-4)" />)}
					{large && <span className="mx-auto pr-5 text-nano text-(--text-3)">orbit.app</span>}
				</span>
				<span className={large ? 'block bg-(--bg-panel) p-4' : 'block p-2'}>
					<span className="flex items-center gap-1 font-semibold"><Icon icon={Layers} size={large ? 18 : 12} className="text-(--accent-text)" />Orbit</span>
					{large && <span className="my-3 block border-b border-(--line) pb-3 text-small text-(--text-2)">Overview　 Usage</span>}
					<span className="mt-1 block text-nano text-(--text-2)">Requests</span>
					<b className={large ? 'text-h1' : 'text-micro'}>18,420</b>
					<Trend />
				</span>
			</span>
			{large && <>
				<span className={`${windowFrame} bottom-[6%] left-0 w-max -rotate-6 px-4 py-3`}>
					<span className="mb-2 flex items-center gap-1.5 text-micro text-(--text-2)"><Icon icon={FileCode} size={14} />app.tsx</span>
					<code className="block font-mono text-micro leading-5"><span className="text-(--syntax-keyword)">export default</span> <span className="text-(--syntax-type)">function</span> App() {'{'}<br />　<span className="text-(--syntax-keyword)">return</span> &lt;<span className="text-(--syntax-function)">Dashboard</span> /&gt;<br />{'}'}</code>
				</span>
				<svg viewBox="0 0 34 34" className="absolute top-[36%] left-[62%] size-9 -rotate-12">
					<path d="M3 3L30 15L19 19L15 30Z" fill="var(--accent)" stroke="var(--accent-fg)" strokeWidth="2" strokeLinejoin="round" />
				</svg>
			</>}
		</>
	);
}

export function NotesArt() {
	return (
		<>
			<span className={`${windowFrame} top-6 left-5 h-28 w-40 rotate-6`} />
			<span className="absolute top-6 left-0 w-40 -rotate-6 rounded-card bg-(--bg-inverse) p-4 text-(--text-inverse) shadow-(--sh-2)">
				<b className="text-body">Release notes</b>
				{[92, 80, 55, 87, 70].map((width) => <i key={width} className="mt-2 block h-1 rounded-mark bg-current opacity-30" style={{ width: `${width}%` }} />)}
			</span>
			<span className="absolute top-[58%] right-[10%] rotate-6 rounded-inner bg-(--warn) px-3 py-2 text-small font-medium text-(--bg-app) shadow-(--sh-2)">v2.4.0</span>
		</>
	);
}

export function MapArt() {
	return (
		<span className="absolute top-1/2 left-1/2 flex h-28 w-40 -translate-1/2 -rotate-6 scale-90 items-center justify-between text-(--info)">
			<svg viewBox="0 0 160 112" className="absolute inset-0" fill="none" stroke="currentColor">
				<path d="M36 56H72Q82 56 82 46V26Q82 16 92 16H140M36 56H140M36 56H72Q82 56 82 66V86Q82 96 92 96H140" />
				{[16, 56, 96].map((y) => <circle key={y} cx="104" cy={y} r="2" fill="currentColor" />)}
			</svg>
			<span className="in-pop relative p-3"><Icon icon={Box} size={24} /></span>
			<span className="relative flex flex-col gap-2">
				{[Globe, Code, Database].map((icon, i) => <span key={i} className="in-pop grid size-8 place-items-center"><Icon icon={icon} size={16} className="text-(--info)" /></span>)}
			</span>
		</span>
	);
}

export function PerformanceArt() {
	return <span className={`${windowFrame} top-6 left-0 w-40 rotate-6 p-3`}><b className="mb-2 block text-micro">Response time</b><Trend /></span>;
}

export function ReviewArt() {
	return (
		<span className={`${windowFrame} top-4 left-0 w-40 -rotate-6 py-3 font-mono text-nano leading-4`}>
			<b className="mb-1 block px-3">auth.ts</b>
			<span className="block bg-(--diff-del) px-3 text-(--bad)">− if (user) {'{'}</span>
			<span className="block bg-(--diff-add) px-3 text-(--ok)">+ if (user?.id) {'{'}</span>
			<span className="mt-1 flex items-center gap-1 px-3 font-sans text-(--ok)"><Icon icon={CircleCheck} size={12} />Approved</span>
		</span>
	);
}

export function ChecksArt() {
	return (
		<span className={`${windowFrame} top-5 left-0 w-40 rotate-6 p-3 text-micro`}>
			<b>Test suite</b>
			{['auth', 'routes', 'cache'].map((name) => <span key={name} className="mt-1 flex items-center gap-1 font-mono text-nano"><Icon icon={CircleCheck} size={12} className="text-(--ok)" />{name}.test.ts</span>)}
		</span>
	);
}
