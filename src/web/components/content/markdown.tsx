import { createContext, Fragment, isValidElement, memo, type ReactNode, useContext, useMemo } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { CodeBlock } from '@/components/content/code-block';
import { MermaidDiagram } from '@/components/content/mermaid-diagram';
import { outputUrl } from '@/lib/api/outputs';
import { documentPlugins } from '@/lib/document-markdown';
import { deletedNoun, useDeletedOutput } from '@/lib/deleted-outputs';
import { useSmoothText } from '@/lib/smooth-stream';
import type { ViewerItem } from '@/lib/viewer';

/** `src/app.ts:42` in inline code becomes a link when the task has that file; without a provider, references stay code. */
export type FileLinks = { has: (path: string) => boolean; open: (path: string, line?: number) => void };
export const FileLinks = createContext<FileLinks | null>(null);

/** A path with an extension, optionally `:line` or `:line-line`; a bare name needs a line to count. */
const FILE_REF = /^((?:[\w@+-][\w@.+-]*\/)*[\w@+-][\w@.+-]*\.[A-Za-z0-9]{1,10})(?::(\d+)(?:[-–]\d+)?)?$/;

export function fileRef(text: string): { path: string; line?: number } | null {
	const match = FILE_REF.exec(text.trim().replace(/^\.\//, ''));
	if (!match) return null;
	const path = match[1];
	const line = match[2] ? Number(match[2]) : undefined;
	if (!path.includes('/') && line === undefined) return null;
	return { path, line };
}

function InlineCode({ children }: { children?: ReactNode }) {
	const links = useContext(FileLinks);
	const inLink = useContext(InLink);
	const text = typeof children === 'string' ? children : Array.isArray(children) && children.every((child) => typeof child === 'string') ? children.join('') : null;
	const ref = text && links && !inLink ? fileRef(text) : null;
	if (!ref || !links?.has(ref.path)) return <code>{children}</code>;
	return (
		<button type="button" className="sg-file-ref" title={`Open ${ref.path}${ref.line ? ` at line ${ref.line}` : ''} in Files`} onClick={() => links.open(ref.path, ref.line)}>
			<code>{children}</code>
		</button>
	);
}

function fenced(children: ReactNode): { code: string; language?: string } | null {
	const child = Array.isArray(children) ? children[0] : children;
	if (!isValidElement<{ className?: string; children?: ReactNode }>(child)) return null;
	const { className, children: inner } = child.props;
	const code = typeof inner === 'string' ? inner : Array.isArray(inner) ? inner.join('') : '';
	const language = /language-([\w+#.-]+)/.exec(className ?? '')?.[1]?.toLowerCase();
	return { code, language };
}

/** Raw HTML in replies is never rendered. Images become links, so a reply cannot make the browser load a URL that leaks what the agent read; only the task's own files draw as pictures. */
const InLink = createContext(false);

/** Lets a reply's surroundings draw a link as a chip (the project feed's `#thread-…` links), or null to leave it a link. */
export type InlineLinks = (href: string, children: ReactNode) => ReactNode | null;
export const InlineLinks = createContext<InlineLinks | null>(null);

/** Library files a reply names (`../outputs/shot.png`): a link opens the viewer, an image draws in place. Without a provider they stay as written. */
export type OutputLinks = { resolve: (href: string) => ViewerItem | null; open: (item: ViewerItem) => void };
export const OutputLinks = createContext<OutputLinks | null>(null);

/** Draws a Markdown file's own images (a plugin preview), or null for the usual link. Without a provider images stay links, so a reply cannot make the browser fetch a URL. */
export type FileImages = {
	render?: (src: string, alt: string | undefined, inLink: boolean) => ReactNode | null;
};
export const FileImages = createContext<FileImages | null>(null);

/** A click that means "here": a modified or middle click still opens the link in a tab. */
const plainClick = (event: MouseEvent) => event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;

function repoFile(href: string, links: FileLinks | null): string | null {
	if (!links || /^[a-z][a-z\d+.-]*:|^[#/]/i.test(href)) return null;
	const path = href.replace(/^\.\//, '').replace(/[?#].*$/, '');
	return links.has(path) ? path : null;
}

function OutputLink({ item, open, children }: { item: ViewerItem; open: (item: ViewerItem) => void; children: ReactNode }) {
	const deleted = useDeletedOutput(item.sessionId, item.path);
	if (deleted) {
		return (
			<span className="sg-output-deleted" title={`This ${deletedNoun(item.path)} was deleted`}>
				{children}
				<span className="sg-output-deleted__tag">deleted</span>
			</span>
		);
	}
	return (
		<a
			href={outputUrl(item.sessionId, item.path)}
			target="_blank"
			rel="noreferrer"
			title={`Open ${item.path}`}
			onClick={(event) => {
				if (!plainClick(event.nativeEvent)) return;
				event.preventDefault();
				open(item);
			}}
		>
			{children}
		</a>
	);
}

function OutputImage({ item, alt, open }: { item: ViewerItem; alt?: string; open: (item: ViewerItem) => void }) {
	const deleted = useDeletedOutput(item.sessionId, item.path);
	if (deleted) {
		return (
			<span role="note" className="sg-output-deleted sg-output-deleted--block" title={item.path}>
				This {deletedNoun(item.path)} was deleted
				<span className="sg-output-deleted__tag">{alt || item.path.split('/').pop()}</span>
			</span>
		);
	}
	return (
		<button type="button" className="sg-output-image" title={`Open ${item.path}`} onClick={() => open(item)}>
			<img src={outputUrl(item.sessionId, item.path)} alt={alt || item.path} loading="lazy" />
		</button>
	);
}

/** How each Markdown element draws; exported so tests can parse a reply whole with the same. */
export const components: Components = {
	pre: ({ children }) => {
		const block = fenced(children);
		if (!block) return <pre>{children}</pre>;
		if (block.language === 'mermaid') return <MermaidDiagram source={block.code} />;
		return <CodeBlock code={block.code} language={block.language} />;
	},
	// Fenced code is drawn by pre above, so this is inline code.
	code: ({ children }) => <InlineCode>{children}</InlineCode>,
	a: function Link({ node: _node, ...props }) {
		const inLink = useContext(InLink);
		const inline = useContext(InlineLinks);
		const outputs = useContext(OutputLinks);
		const files = useContext(FileLinks);
		// Markdown inside a README's HTML link must not produce nested anchors.
		if (inLink) return <>{props.children}</>;
		const drawn = inline && props.href ? inline(props.href, props.children) : null;
		if (drawn) return drawn;
		const item = outputs && props.href ? outputs.resolve(props.href) : null;
		if (item && outputs) {
			return (
				<InLink.Provider value={true}>
					<OutputLink item={item} open={outputs.open}>
						{props.children}
					</OutputLink>
				</InLink.Provider>
			);
		}
		const file = props.href ? repoFile(props.href, files) : null;
		if (file && files) {
			return (
				<InLink.Provider value={true}>
					<a
						href={props.href}
						title={`Open ${file} in Files`}
						onClick={(event) => {
							event.preventDefault();
							files.open(file);
						}}
					>
						{props.children}
					</a>
				</InLink.Provider>
			);
		}
		return (
			<InLink.Provider value={true}>
				<a {...props} target={props.href?.startsWith('#') ? undefined : '_blank'} rel="noreferrer" />
			</InLink.Provider>
		);
	},
	// Inside a link (a README's badges) the image's text joins that link, since links can't nest.
	img: function Img({ src, alt }) {
		const inLink = useContext(InLink);
		const outputs = useContext(OutputLinks);
		const images = useContext(FileImages);
		if (typeof src !== 'string' || !src) return null;
		const drawn = images?.render?.(src, alt, inLink);
		if (drawn != null) return drawn;
		if (inLink) return <>{alt || src}</>;
		// The task's own files are Anton's to show: the picture itself, opening full size.
		const item = outputs?.resolve(src);
		if (item && outputs) return <OutputImage item={item} alt={alt} open={outputs.open} />;
		return (
			<a href={src} target="_blank" rel="noreferrer">
				{alt || src}
			</a>
		);
	},
};

type MdastNode = { type: string; value?: string; children?: MdastNode[] };
const HTML_COMMENT = /^\s*<!--[\s\S]*?-->\s*$/;
/** Without raw HTML, react-markdown prints an HTML comment as text; it is meant to be unseen, as GitHub hides the marker Anton leaves on its review answers. */
function dropHtmlComments() {
	const prune = (node: MdastNode) => {
		if (!node.children) return;
		node.children = node.children.filter((child) => !(child.type === 'html' && HTML_COMMENT.test(child.value ?? '')));
		node.children.forEach(prune);
	};
	return (tree: MdastNode) => prune(tree);
}

export const markdownPlugins = [remarkGfm, dropHtmlComments];

const FENCE = /^ {0,3}(`{3,}|~{3,})/;
/** A line that can carry on the block before a blank line: an indented line, a list item, a quote or a table row. */
const CONTINUES = /^(\s|[*+-](\s|$)|\d{1,9}[.)](\s|$)|>|\|)/;
/** What can tie blocks together across a blank line: link references, footnotes, and HTML comments or raw blocks. */
const SPANNING = /^ {0,3}\[[^\]]+\]:|\[\^|<(!--|!\[CDATA\[|\?|pre|script|style|textarea)/im;

type BlockIndex = { starts: number[]; spanningAt: number };
const blockIndexCache = new Map<string, BlockIndex>();
const MAX_BLOCK_INDEX_CACHE = 4;

function scanBlockIndex(text: string): BlockIndex {
	const cached = blockIndexCache.get(text);
	if (cached) {
		blockIndexCache.delete(text);
		blockIndexCache.set(text, cached);
		return cached;
	}
	const starts = [0];
	let spanningAt = Number.POSITIVE_INFINITY;
	const lines = text.split('\n');
	let fence: string | null = null;
	let startLine = 0;
	let offset = 0;
	for (let index = 0; index < lines.length; index++) {
		const line = lines[index];
		const marker = FENCE.exec(line)?.[1];
		if (fence) {
			if (marker && marker[0] === fence[0] && marker.length >= fence.length && !line.slice(line.indexOf(marker) + marker.length).trim()) fence = null;
		} else if (marker) {
			fence = marker;
		} else {
			const match = SPANNING.exec(line);
			if (match) {
				spanningAt = offset + match.index + match[0].length;
				break;
			}
			if (index > startLine && line.trim() && !lines[index - 1].trim() && !CONTINUES.test(line)) {
				starts.push(offset);
				startLine = index;
			}
		}
		offset += line.length + 1;
	}
	const entry = { starts, spanningAt };
	if (blockIndexCache.size >= MAX_BLOCK_INDEX_CACHE) {
		const oldest = blockIndexCache.keys().next().value;
		if (oldest !== undefined) blockIndexCache.delete(oldest);
	}
	blockIndexCache.set(text, entry);
	return entry;
}

/** Splits Markdown into top-level blocks that parse the same apart as together; text that ties blocks together (references, footnotes, raw HTML) stays whole. */
export function markdownBlocks(text: string): string[] {
	const lines = text.split('\n');
	const blocks: string[] = [];
	let start = 0;
	let fence: string | null = null;
	for (let index = 0; index < lines.length; index++) {
		const line = lines[index];
		const marker = FENCE.exec(line)?.[1];
		if (fence) {
			if (marker && marker[0] === fence[0] && marker.length >= fence.length && !line.slice(line.indexOf(marker) + marker.length).trim()) fence = null;
			continue;
		}
		if (marker) {
			fence = marker;
		} else {
			if (SPANNING.test(line)) return [text];
			if (index > start && line.trim() && !lines[index - 1].trim() && !CONTINUES.test(line)) {
				blocks.push(lines.slice(start, index).join('\n'));
				start = index;
			}
		}
	}
	blocks.push(lines.slice(start).join('\n'));
	return blocks;
}

const Block = memo(function Block({ text }: { text: string }) {
	return (
		<ReactMarkdown remarkPlugins={markdownPlugins} components={components}>
			{text}
		</ReactMarkdown>
	);
});

const INLINE_ELEMENTS = ['p', 'strong', 'em', 'del', 'code', 'a', 'br'];
const INLINE_TEXT_ELEMENTS = INLINE_ELEMENTS.filter((element) => element !== 'a');
const inlineComponents: Components = { ...components, p: ({ children }) => <>{children}</> };

/**
 * A line of Markdown inside running text: its emphasis, code and links, in the text's own size, with no paragraph or block around it.
 * Inside a button or summary pass links={false}: a link there would be a second control inside the first.
 */
export const InlineMarkdown = memo(function InlineMarkdown({ text, className, links = true }: { text: string; className?: string; links?: boolean }) {
	return (
		<span className={className ? `sg-markdown sg-markdown--inline ${className}` : 'sg-markdown sg-markdown--inline'}>
			<ReactMarkdown remarkPlugins={markdownPlugins} components={inlineComponents} allowedElements={links ? INLINE_ELEMENTS : INLINE_TEXT_ELEMENTS} unwrapDisallowed>
				{text}
			</ReactMarkdown>
		</span>
	);
});

/** Below this trailing block size, rich Markdown reparsing fits well inside a 60 Hz frame. */
const LARGE_BLOCK_CHARS = 2000;
/** Coarser cadence ceiling for very large growing blocks (such as long GFM tables) so parsing never starves frames. */
const MAX_LARGE_BLOCK_INTERVAL_MS = 250;

export function streamingParseIntervalMs(blockChars: number): number {
	if (blockChars <= LARGE_BLOCK_CHARS) return 0;
	return Math.min(MAX_LARGE_BLOCK_INTERVAL_MS, Math.round((blockChars / LARGE_BLOCK_CHARS) * 40));
}

function revealedBlockParseIntervalMs(target: string, shownLength: number): number {
	if (shownLength <= LARGE_BLOCK_CHARS) return 0;
	const { starts, spanningAt } = scanBlockIndex(target);
	if (shownLength >= spanningAt) return streamingParseIntervalMs(shownLength);
	let lo = 0;
	let hi = starts.length - 1;
	while (lo < hi) {
		const mid = (lo + hi + 1) >> 1;
		if (starts[mid] < shownLength) lo = mid;
		else hi = mid - 1;
	}
	return streamingParseIntervalMs(shownLength - starts[lo]);
}

/** Parsing is the expensive part, so a reply is parsed a block at a time and an unchanged block is not parsed again: while a reply streams, only its last block is. */
export const Markdown = memo(function Markdown({ text, html = false, streaming = false }: {
	text: string;
	/** Sanitized HTML for file/document previews, not replies. */
	html?: boolean;
	/** Smoothly paces newly arrived text while a reply is still streaming. */
	streaming?: boolean;
}) {
	const visible = useSmoothText(text, streaming && !html, html ? 0 : revealedBlockParseIntervalMs);
	// HTML wrappers can span Markdown blocks; parse documents whole, while replies
	// retain their streaming optimization and never opt into HTML.
	const blocks = useMemo(() => html ? [visible] : markdownBlocks(visible), [visible, html]);
	if (html) return (
		<div className="sg-markdown">
			<ReactMarkdown remarkPlugins={markdownPlugins} rehypePlugins={documentPlugins} components={components}>{visible}</ReactMarkdown>
		</div>
	);
	return (
		<div className="sg-markdown">
			{/* Joined by the line break react-markdown puts between blocks, so the page is the same as in one piece. */}
			{blocks.map((block, index) => (
				<Fragment key={index}>
					{index > 0 ? '\n' : null}
					<Block text={block} />
				</Fragment>
			))}
		</div>
	);
});
