import { useQuery } from '@tanstack/react-query';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { CodeBlock } from '@/components/content/code-block';
import { HtmlFrame } from '@/components/content/html-frame';
import { EmptyLine, Spinner } from '@/components/kit/signal';
import { outputUrl } from '@/lib/api/outputs';
import { MAX_ROWS, parseCsv } from '@/lib/csv';
import { type Kind, nameOf, type Place, taskPlace } from '@/lib/library';

export function TextFile({ sessionId, path, render }: { sessionId: string; path: string; render: (text: string) => ReactNode }) {
	return <TextAt place={taskPlace(sessionId, path)} render={render} />;
}

export function TextAt({ place, render }: { place: Place; render: (text: string) => ReactNode }) {
	const content = useQuery({ queryKey: place.textKey, queryFn: place.text });
	if (content.isPending) {
		return (
			<div className="flex items-center gap-2 px-3 py-2.5 text-small text-(--text-3)">
				<Spinner size={12} />
				Reading
			</div>
		);
	}
	if (content.isError) return <div className="px-3 py-2.5 text-small text-(--bad)">{content.error.message}</div>;
	return render(content.data);
}

export const plain = (text: string) => (
	<pre className="m-0 overflow-x-auto px-3 py-2.5 font-mono text-small leading-[18px] whitespace-pre text-(--text-2)">{text}</pre>
);

/** The first row is the header; a file cut at MAX_ROWS says so. */
export function Table({ text, separator }: { text: string; separator: string }) {
	const parsed = parseCsv(text, separator, MAX_ROWS + 1);
	const [header = [], ...rows] = parsed.slice(0, MAX_ROWS);
	const cell = 'max-w-[320px] truncate border-b border-(--line) px-3 py-1.5 text-left';
	const head = 'max-w-[320px] truncate border-b border-(--line-strong) px-3 py-2 text-left';
	return (
		<div className="overflow-x-auto">
			<table className="w-full border-collapse text-small">
				<thead className="bg-(--bg-surface)">
					<tr>
						{header.map((name, index) => (
							<th key={index} className={`${head} in-caption font-medium text-(--text-3)`}>
								{name}
							</th>
						))}
					</tr>
				</thead>
				<tbody className="text-(--text-2)">
					{rows.map((row, index) => (
						<tr key={index} className="hover:bg-(--bg-hover)">
							{row.map((value, column) => (
								<td key={column} className={`${cell} ${/^-?[\d.,]+%?$/.test(value) ? 'in-num' : ''}`} title={value}>
									{value}
								</td>
							))}
						</tr>
					))}
				</tbody>
			</table>
			{parsed.length > MAX_ROWS ? (
				<div className="px-3 py-2 text-small text-(--text-3)">Showing the first {MAX_ROWS} rows. Download the file for the rest.</div>
			) : null}
		</div>
	);
}

export function PdfPreview({ url, path }: { url: string; path: string }) {
	return <iframe src={url} title={path} className="block h-full w-full border-0 bg-white" />;
}

export function VideoPreview({ url, path }: { url: string; path: string }) {
	const [phase, setPhase] = useState<'native' | 'offer' | 'preparing' | 'converted' | 'too-large' | 'failed'>('native');
	const [convertedUrl, setConvertedUrl] = useState<string>();
	const preparedUrl = useRef<string | undefined>(undefined);
	const job = useRef<AbortController | null>(null);
	const stage = useRef<HTMLDivElement>(null);
	const player = useRef<HTMLVideoElement>(null);
	useEffect(() => {
		const box = stage.current;
		if (!box) return;
		// A docked artifact can cover the Library without unmounting it. Don't play behind the viewer.
		const observer = new ResizeObserver(([entry]) => {
			const video = player.current;
			if (entry?.contentRect.width === 0 && video && !video.paused) video.pause();
		});
		observer.observe(box);
		return () => {
			observer.disconnect();
			job.current?.abort();
			if (preparedUrl.current) URL.revokeObjectURL(preparedUrl.current);
		};
	}, []);
	useEffect(() => {
		const video = player.current;
		if (!video) return;
		const onError = () => {
			const error = video.error;
			if (phase === 'converted' || (error && error.code === error.MEDIA_ERR_NETWORK)) {
				if (preparedUrl.current) URL.revokeObjectURL(preparedUrl.current);
				preparedUrl.current = undefined;
				setConvertedUrl(undefined);
				setPhase('failed');
			} else setPhase('offer');
		};
		// Attach before the browser starts probing the media in a newly portaled viewer.
		video.addEventListener('error', onError);
		video.src = (phase === 'converted' ? convertedUrl : url) ?? '';
		return () => video.removeEventListener('error', onError);
	}, [url, phase, convertedUrl]);
	function prepare() {
		if (job.current) return;
		const controller = new AbortController();
		job.current = controller;
		setPhase('preparing');
		void (async () => {
			try {
				const { convertVideo } = await import('@/lib/video-compatibility');
				controller.signal.throwIfAborted();
				const blob = await convertVideo(url, controller.signal);
				if (controller.signal.aborted) return;
				preparedUrl.current = URL.createObjectURL(blob);
				setConvertedUrl(preparedUrl.current);
				setPhase('converted');
			} catch (error) {
				if (!controller.signal.aborted) setPhase(error instanceof RangeError ? 'too-large' : 'failed');
			} finally {
				if (job.current === controller) job.current = null;
			}
		})();
	}
	return (
		<div ref={stage} className="flex h-full min-h-0 items-center justify-center p-3">
			{phase === 'native' || phase === 'converted' ? (
				<video
					ref={player}
					aria-label={nameOf(path)}
					controls
					playsInline
					preload="metadata"
					className="block max-h-full w-full rounded-control bg-black object-contain"
				/>
			) : (
				<div className="flex max-w-[320px] flex-col items-center gap-2.5 text-center text-small text-(--text-3)">
					<p role="status" className="m-0">
						{phase === 'offer' ? 'This format needs to be converted before your browser can play it.'
							: phase === 'preparing' ? 'Preparing video for playback…'
								: phase === 'too-large' ? 'This video is too large to convert here. Download it to try another player.'
									: 'This video couldn’t play here. Download it to try another player.'}
					</p>
					{phase === 'offer' && <button className="sg-btn sg-btn--secondary sg-btn--sm" type="button" onClick={prepare}>Prepare video</button>}
					{phase === 'preparing' && <button className="sg-btn sg-btn--secondary sg-btn--sm" type="button" onClick={() => {
						job.current?.abort();
						job.current = null;
						setPhase('offer');
					}}>Cancel</button>}
				</div>
			)}
		</div>
	);
}

export const PREVIEWS: Record<Kind, (props: { sessionId: string; path: string }) => ReactNode> = {
	page: ({ sessionId, path }) => (
		<div className="p-3">
			<HtmlFrame sessionId={sessionId} path={path} title={nameOf(path)} actions={false} />
		</div>
	),
	image: ({ sessionId, path }) => <img src={outputUrl(sessionId, path)} alt={path} className="block max-w-full" />,
	pdf: ({ sessionId, path }) => <PdfPreview url={outputUrl(sessionId, path)} path={path} />,
	video: ({ sessionId, path }) => {
		const url = outputUrl(sessionId, path);
		return <VideoPreview key={url} url={url} path={path} />;
	},
	table: ({ sessionId, path }) => (
		<TextFile sessionId={sessionId} path={path} render={(text) => <Table text={text} separator={/\.tsv$/i.test(path) ? '\t' : ','} />} />
	),
	text: ({ sessionId, path }) => <TextFile sessionId={sessionId} path={path} render={plain} />,
	other: () => <EmptyLine className="px-3 py-2.5">No preview for this file type. Download it to open it.</EmptyLine>,
};

export function Source({ sessionId, path, fill }: { sessionId: string; path: string; fill?: boolean }) {
	return <SourceAt place={taskPlace(sessionId, path)} fill={fill} />;
}

export function SourceAt({ place, fill }: { place: Place; fill?: boolean }) {
	const language = place.path.split('.').pop()?.toLowerCase() ?? 'txt';
	return <TextAt place={place} render={(text) => <CodeBlock code={text} language={language} source className={fill ? 'h-full' : undefined} />} />;
}
