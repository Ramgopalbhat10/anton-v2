import { Link } from '@tanstack/react-router';
import { ExternalLink, Maximize2 } from '@/lib/icons';
import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Icon } from '@/components/kit/signal';
import { appOpenUrl } from '@/lib/api/apps';
import { addToComposer } from '@/lib/composer-inbox';
import { onPageChange } from '@/lib/live-updates';
import { usePageRevision } from '@/lib/page-revisions';
import { type Theme, theme, useTheme } from '@/lib/theme';

/* A Library HTML page (save_page) in a sandboxed frame (renders.ts), reaching the web only through Anton (page-fetch.ts); the two speak the MCP Apps protocol over postMessage. */

const MIN_HEIGHT = 60;
const MAX_HEIGHT = 1600;

/** Anton's tokens under the names a page uses (renders.ts lists them for the agent). */
const THEME: Record<string, string> = {
	'--text-primary': '--text',
	'--text-secondary': '--text-2',
	'--text-tertiary': '--text-3',
	'--accent': '--accent',
	'--accent-text': '--accent-text',
	'--border': '--line-strong',
	'--surface': '--bg-surface',
	'--surface-inset': '--bg-app',
	'--success': '--ok',
	'--warning': '--warn',
	'--danger': '--bad',
	'--data-1': '--data-1',
	'--data-2': '--data-2',
	'--data-3': '--data-3',
	'--data-4': '--data-4',
	'--data-5': '--data-5',
	'--font-sans': '--font',
	'--font-mono': '--mono',
};

function themeVariables(): Record<string, string> {
	const style = getComputedStyle(document.documentElement);
	const variables: Record<string, string> = { '--radius': '8px' };
	for (const [name, token] of Object.entries(THEME)) {
		const value = style.getPropertyValue(token).trim();
		if (value) variables[name] = value;
	}
	return variables;
}

/** `revision` only changes the address, so a frame reloads when the agent saves the page again; `mode` only sets `&theme=light` so dark URLs stay compact. */
export const frameUrl = (sessionId: string, path: string, revision = 0, mode?: Theme) =>
	`/api/sessions/${encodeURIComponent(sessionId)}/render-frame?path=${encodeURIComponent(path)}${revision ? `&v=${revision}` : ''}${mode === 'light' ? '&theme=light' : ''}`;

const chrome =
	'inline-flex size-7 items-center justify-center rounded-card border border-(--line) bg-(--bg-overlay) text-(--text-2) outline-none hover:text-(--text) focus-visible:shadow-(--focus)';

/** In the thread it is as tall as the page says; with `fill` it fills its box and scrolls inside it. */
export const HtmlFrame = memo(function HtmlFrame({
	sessionId,
	path,
	title,
	height: initial = 360,
	fill = false,
	actions = true,
	onSendText,
	onFrameRef,
}: {
	sessionId: string;
	path: string;
	title: string;
	height?: number;
	fill?: boolean;
	actions?: boolean;
	/** Optional override for `window.anton.send(...)` (e.g. fills the ephemeral `/apps/$slug` chat sidebar). */
	onSendText?: (text: string) => void;
	/** Exposes the outer `<iframe>` element to host bridges such as WebMCP. */
	onFrameRef?: (element: HTMLIFrameElement | null) => void;
}) {
	const frame = useRef<HTMLIFrameElement>(null);
	const setFrame = (element: HTMLIFrameElement | null) => {
		frame.current = element;
		onFrameRef?.(element);
	};
	const current = useTheme();
	const [initialTheme] = useState(current);
	const revision = usePageRevision(sessionId, path);
	const [height, setHeight] = useState(() => Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, initial)));
	// Push live theme switches to the frame without reloading it and losing page state.
	useEffect(() => {
		frame.current?.contentWindow?.postMessage(
			{ jsonrpc: '2.0', method: 'ui/notifications/host-context-changed', params: { theme: current, styles: { variables: themeVariables() } } },
			window.location.origin,
		);
	}, [current]);
	// Another copy saved the page's state: the frame page fetches it, unless the save was its own.
	useEffect(
		() =>
			onPageChange((change) => {
				if (change.id !== sessionId || change.path !== path) return;
				frame.current?.contentWindow?.postMessage(
					{ jsonrpc: '2.0', method: 'anton/page-changed', params: { version: change.version, from: change.from } },
					window.location.origin,
				);
			}),
		[sessionId, path],
	);
	useEffect(() => {
		const onMessage = (event: MessageEvent) => {
			if (event.source !== frame.current?.contentWindow || event.origin !== window.location.origin) return;
			const data = event.data as { jsonrpc?: string; method?: string; params?: Record<string, unknown> } | null;
			if (!data || data.jsonrpc !== '2.0' || typeof data.method !== 'string') return;
			const params = data.params ?? {};
			switch (data.method) {
				case 'ui/notifications/initialized':
					frame.current?.contentWindow?.postMessage(
						{ jsonrpc: '2.0', method: 'ui/notifications/host-context-changed', params: { theme: theme(), styles: { variables: themeVariables() } } },
						window.location.origin,
					);
					break;
				case 'ui/notifications/size-changed':
					if (typeof params.height === 'number' && Number.isFinite(params.height)) setHeight(Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, Math.ceil(params.height))));
					break;
				case 'ui/open-link': {
					const url = typeof params.url === 'string' ? params.url : '';
					if (/^https?:\/\//.test(url) && window.confirm(`Open this link from "${title}"?\n\n${url}`)) window.open(url, '_blank', 'noopener,noreferrer');
					break;
				}
				case 'ui/message': {
					const content = Array.isArray(params.content) ? params.content : [];
					const text = content
						.map((item) => (item && typeof item === 'object' && typeof (item as { text?: unknown }).text === 'string' ? (item as { text: string }).text : ''))
						.join('\n')
						.trim();
					if (text) {
						const clipped = text.slice(0, 4000);
						if (onSendText) onSendText(clipped);
						else addToComposer(sessionId, { kind: 'text', text: clipped });
					}
					break;
				}
			}
		};
		window.addEventListener('message', onMessage);
		return () => window.removeEventListener('message', onMessage);
	}, [onSendText, sessionId, title]);
	const url = frameUrl(sessionId, path, revision, initialTheme);
	const openAppUrl = appOpenUrl(sessionId, path);
	if (fill) {
		return <iframe ref={setFrame} src={url} title={title} className="block size-full border-0 bg-transparent" style={{ colorScheme: current }} />;
	}
	return (
		<figure className="group/page relative m-0">
			<iframe ref={setFrame} src={url} title={title} loading="lazy" className="block w-full rounded-control border-0 bg-transparent" style={{ height, colorScheme: current }} />
			{actions ? (
			<div className="absolute top-2 right-2 flex gap-1 opacity-0 transition-opacity duration-(--t-fast) group-hover/page:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100">
				<Link to="/apps/open" search={{ sessionId, path }} aria-label={`Open ${title} in Apps`} title="Open in Apps" className={chrome}>
					<Icon icon={Maximize2} size={13} />
				</Link>
				<a href={openAppUrl} target="_blank" rel="noreferrer" aria-label={`Open ${title} in a new tab`} title="Open in a new tab" className={chrome}>
					<Icon icon={ExternalLink} size={13} />
				</a>
			</div>
			) : null}
		</figure>
	);
});

/** The width a thumbnail lays the page out at, about the thread's, before scaling it down to its card. */
const THUMBNAIL_WIDTH = 520;

/** Laid out at the thread's width and scaled to fit, behind the card's own link, so it can be seen but not used. */
export function PageThumbnail({ sessionId, path }: { sessionId: string; path: string }) {
	const box = useRef<HTMLDivElement>(null);
	const current = useTheme();
	const revision = usePageRevision(sessionId, path);
	const [size, setSize] = useState<{ scale: number; height: number } | null>(null);
	useLayoutEffect(() => {
		const element = box.current;
		if (!element) return;
		const observer = new ResizeObserver(([entry]) => {
			const { width, height } = entry.contentRect;
			if (width > 0) setSize({ scale: width / THUMBNAIL_WIDTH, height: height / (width / THUMBNAIL_WIDTH) });
		});
		observer.observe(element);
		return () => observer.disconnect();
	}, []);
	return (
		// Inset from the card's edges, as the page sits inside a reply's margins.
		<div ref={box} aria-hidden className="pointer-events-none absolute inset-x-3 top-3 bottom-0 overflow-hidden">
			{size ? (
				<iframe
					src={frameUrl(sessionId, path, revision, current)}
					title=""
					tabIndex={-1}
					loading="lazy"
					className="block origin-top-left border-0 bg-transparent"
					style={{ width: THUMBNAIL_WIDTH, height: size.height, transform: `scale(${size.scale})`, colorScheme: current }}
				/>
			) : null}
		</div>
	);
}
