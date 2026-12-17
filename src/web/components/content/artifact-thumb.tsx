import { useQuery } from '@tanstack/react-query';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { OutputThumb } from '@/components/content/output-viewer';
import { Icon } from '@/components/kit/signal';
import { api } from '@/lib/api';
import type { Artifact } from '@/lib/api/outputs';
import { categoryInfo, categoryOf, extensionOf, isText } from '@/lib/artifacts';
import { kindOf } from '@/lib/library';

/** Mount heavy previews only near the viewport; scrolling away releases them again. */
function useNearViewport<T extends Element>(): [React.RefObject<T | null>, boolean] {
	const ref = useRef<T>(null);
	const [near, setNear] = useState(false);
	useEffect(() => {
		const element = ref.current;
		if (!element || typeof IntersectionObserver === 'undefined') return;
		const observer = new IntersectionObserver(([entry]) => setNear(entry.isIntersecting), { rootMargin: '200px' });
		observer.observe(element);
		return () => observer.disconnect();
	}, []);
	return [ref, near];
}

const SNIPPET_MAX_BYTES = 4800;

function Snippet({ artifact }: { artifact: Artifact }) {
	const text = useQuery({
		queryKey: ['artifact-snippet', artifact.sessionId, artifact.path],
		queryFn: async () => (await api.outputText(artifact.sessionId, artifact.path, SNIPPET_MAX_BYTES)).slice(0, 1200),
		staleTime: 60_000,
		gcTime: 5 * 60_000,
	});
	return (
		<pre className="m-0 h-full overflow-hidden px-3.5 pt-3 font-mono text-nano leading-[14px] whitespace-pre-wrap wrap-anywhere text-(--text-3) [mask-image:linear-gradient(180deg,#000_55%,transparent)]">
			{(text.data ?? '').slice(0, 1200)}
		</pre>
	);
}

/** Drawn, since an app's page runs only when it is open. */
function AppThumb() {
	return (
		<span data-preview="app" aria-hidden className="absolute inset-0 flex items-center justify-center bg-(--bg-app)">
			<span className="flex h-[58%] w-[74%] flex-col overflow-hidden rounded-control shadow-[0_0_0_1px_var(--line-strong)]">
				<span className="flex h-3 shrink-0 items-center gap-1 bg-(--bg-active) px-1.5">
					{[0, 1, 2].map((dot) => (
						<i key={dot} className="size-1 rounded-full bg-(--text-4)" />
					))}
				</span>
				<span className="flex min-h-0 flex-1 items-end gap-1.5 p-2">
					{[40, 70, 55, 90, 65, 80].map((height, bar) => (
						<i key={bar} className="flex-1 rounded-mark bg-(--accent) opacity-70" style={{ height: `${height}%` }} />
					))}
				</span>
			</span>
		</span>
	);
}

/** Apps never execute in the gallery. Only opening one mounts its live frame. */
export function ArtifactThumb({ artifact, fallback }: { artifact: Artifact; fallback?: ReactNode }) {
	const [ref, near] = useNearViewport<HTMLDivElement>();
	const category = categoryOf(artifact.path);
	const info = categoryInfo(category);
	let body: ReactNode = category === 'app' ? <AppThumb /> : fallback ?? (
		<span className="flex h-full flex-col items-center justify-center gap-2">
			<Icon icon={info.icon} size={22} className={info.tone} />
			<span className="text-nano text-(--text-3)">{extensionOf(artifact.path)}</span>
		</span>
	);
	// Large originals stay in the detail view; CSS resizing would still decode the full image here.
	if (near && kindOf(artifact.path) === 'image' && artifact.size <= 2 * 1024 * 1024)
		body = <span className="absolute inset-0"><OutputThumb item={artifact} /></span>;
	else if (near && category !== 'app' && isText(artifact.path) && artifact.size < 256 * 1024) body = <Snippet artifact={artifact} />;
	return (
		<div ref={ref} className="relative aspect-[16/10] overflow-hidden border-b border-(--line) bg-(--bg-app)">
			{body}
		</div>
	);
}
