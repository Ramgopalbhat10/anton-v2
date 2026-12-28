import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams, useSearch } from '@tanstack/react-router';
import { AppWindow, ArrowUpRight, Blocks, ChevronLeft, Download, Sparkles, Trash2 } from '@/lib/icons';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppChatSidebar } from '@/components/apps/app-chat-sidebar';
import { HtmlFrame } from '@/components/content/html-frame';
import { OutputPreview } from '@/components/content/output-viewer';
import { Segmented, SegmentedItem } from '@/components/kit/instrument';
import { Badge, Btn, EmptyState, Icon, IconBtn, Spinner } from '@/components/kit/signal';
import { ResizeHandle, useStoredState } from '@/components/kit/split-pane';
import { api, SAFETY_NET_MS } from '@/lib/api';
import { appsApi, type AppSummary } from '@/lib/api/apps';
import { outputUrl } from '@/lib/api/outputs';
import { type AppSnapshot, useAppWebMcp, type WebMcpToolDescriptor } from '@/lib/app-webmcp';
import { nameOf } from '@/lib/artifacts';
import { addToComposer } from '@/lib/composer-inbox';
import { cn } from '@/lib/utils';

const CHAT_DEFAULT_W = 420;
const CHAT_MIN_W = 320;
const CHAT_MAX_W = 640;

/** Formats live WebMCP tool schemas + snapshot into a concise `<for-agent>` note (capped to stay lean). */
export function formatAppContextNote(app: AppSummary, tools: WebMcpToolDescriptor[], snapshot: AppSnapshot | null): string {
	const lines = [
		`The user is chatting beside a live Anton app: "${app.title}" (slug: ${app.slug}, path: ../outputs/${app.path}).`,
		'This is a temporary incognito companion chat. Answer questions about the app concisely and clearly.',
	];
	if (tools.length > 0) {
		const catalog = tools
			.filter((tool) => !tool.annotations?.debugging)
			.slice(0, 20)
			.map((tool) => {
				const flags = [
					tool.annotations?.readOnlyHint ? 'read-only' : '',
					tool.annotations?.consequentialHint ? 'needs confirmation' : '',
				]
					.filter(Boolean)
					.join(', ');
				return `- ${tool.name}${flags ? ` (${flags})` : ''}: ${tool.description}${tool.inputSchema ? ` | schema: ${JSON.stringify(tool.inputSchema).slice(0, 300)}` : ''}`;
			});
		if (catalog.length) lines.push(`Available WebMCP tools:\n${catalog.join('\n')}`);
	}
	if (snapshot) {
		if (snapshot.state !== null && snapshot.state !== undefined) {
			lines.push(`Current app state: ${JSON.stringify(snapshot.state).slice(0, 2_000)}`);
		}
		if (snapshot.headings.length) lines.push(`Headings: ${snapshot.headings.slice(0, 10).join(' · ')}`);
		if (snapshot.visibleText) lines.push(`Visible page text (excerpt): ${snapshot.visibleText.slice(0, 2_000)}`);
	}
	return lines.join('\n');
}

function ToolsInspector({
	tools,
	runningTool,
	onAddWebMcp,
}: {
	tools: WebMcpToolDescriptor[];
	runningTool: string | null;
	onAddWebMcp?: () => void;
}) {
	const [open, setOpen] = useState(false);
	const rootRef = useRef<HTMLDivElement>(null);

	useEffect(() => {
		if (!open) return;
		const onPointer = (event: MouseEvent) => {
			if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
		};
		const onKey = (event: KeyboardEvent) => {
			if (event.key === 'Escape') setOpen(false);
		};
		document.addEventListener('mousedown', onPointer);
		document.addEventListener('keydown', onKey);
		return () => {
			document.removeEventListener('mousedown', onPointer);
			document.removeEventListener('keydown', onKey);
		};
	}, [open]);

	return (
		<div ref={rootRef} className="relative shrink-0">
			<button
				type="button"
				aria-expanded={open}
				aria-label={`WebMCP tools (${tools.length})`}
				onClick={() => setOpen((current) => !current)}
				className={cn(
					'sg-btn sg-btn--ghost sg-btn--sm gap-1.5',
					open && 'in-chosen',
				)}
			>
				{runningTool ? <Spinner size={12} /> : <Icon icon={Blocks} size={13} className={tools.length ? 'text-(--ok)' : 'text-(--text-3)'} />}
				<span className="in-num hidden sm:inline">
					{runningTool ? `Running ${runningTool}…` : `${tools.length} ${tools.length === 1 ? 'tool' : 'tools'}`}
				</span>
			</button>
			{open ? (
				<div
					role="dialog"
					aria-label="WebMCP tools inspector"
					className="in-pop absolute top-[calc(100%+6px)] right-0 z-40 flex w-[320px] max-w-[90vw] flex-col overflow-hidden rounded-card"
				>
					<div className="flex items-center justify-between border-b border-(--line) px-3 py-2">
						<span className="text-small font-semibold text-(--text)">WebMCP tools</span>
						<span className="in-num text-micro text-(--text-3)">{tools.length} registered</span>
					</div>
					{tools.length === 0 ? (
						<div className="p-3 text-small leading-[18px] text-(--text-3)">
							<p className="m-0">
								No WebMCP tools registered yet. The assistant still receives a live snapshot of visible text and state when sharing is on.
							</p>
							{onAddWebMcp ? (
								<Btn
									size="sm"
									variant="secondary"
									className="mt-2.5 w-full"
									onClick={() => {
										setOpen(false);
										onAddWebMcp();
									}}
								>
									Add WebMCP tools in task
								</Btn>
							) : null}
						</div>
					) : (
						<ul className="m-0 flex max-h-[340px] list-none flex-col divide-y divide-(--line) overflow-y-auto p-0">
							{tools.map((tool) => {
								const props =
									tool.inputSchema && typeof tool.inputSchema.properties === 'object' && tool.inputSchema.properties
										? Object.keys(tool.inputSchema.properties as Record<string, unknown>)
										: [];
								return (
									<li key={tool.name} className="flex flex-col gap-1 px-3 py-2.5">
										<div className="flex flex-wrap items-center gap-1.5">
											<code className="font-mono text-small font-medium text-(--text)">{tool.name}</code>
											{tool.annotations?.readOnlyHint ? <Badge tone="success">Read-only</Badge> : null}
											{tool.annotations?.consequentialHint ? <Badge tone="warning">Needs approval</Badge> : null}
											{tool.annotations?.debugging ? <Badge>Debug</Badge> : null}
											{tool.kind === 'declarative' ? <Badge>Form</Badge> : null}
										</div>
										{tool.description ? <p className="m-0 text-micro leading-[16px] text-(--text-2)">{tool.description}</p> : null}
										{props.length > 0 ? (
											<span className="truncate font-mono text-nano text-(--text-4)">args: {props.join(', ')}</span>
										) : null}
									</li>
								);
							})}
						</ul>
					)}
				</div>
			) : null}
		</div>
	);
}

/** Resolves a `(sessionId, path)` pair to its persistent `/apps/$slug` route. */
export function AppOpenRedirect() {
	const { sessionId, path } = useSearch({ from: '/apps/open' });
	const navigate = useNavigate();
	const resolved = useQuery({
		queryKey: ['app-resolve', sessionId, path],
		queryFn: () => appsApi.resolveApp(sessionId, path),
		enabled: Boolean(sessionId && path),
		retry: false,
	});
	useEffect(() => {
		if (resolved.data?.slug) {
			void navigate({ to: '/apps/$slug', params: { slug: resolved.data.slug }, replace: true });
		}
	}, [navigate, resolved.data?.slug]);
	if (resolved.isError) {
		return (
			<div className="flex min-h-0 flex-1 flex-col items-center justify-center p-6">
				<EmptyState title="Could not open app" body={resolved.error.message}>
					<Link to="/apps" className="sg-btn sg-btn--secondary no-underline">
						Back to Apps
					</Link>
				</EmptyState>
			</div>
		);
	}
	return (
		<div className="flex min-h-0 flex-1 items-center justify-center gap-2 text-body text-(--text-3)">
			<Spinner size={14} />
			Opening app…
		</div>
	);
}

/** Distraction-free full-viewport app runner with a toggleable ephemeral incognito chat sidebar. */
export function AppViewPage() {
	const { slug } = useParams({ from: '/apps/$slug' });
	const search = useSearch({ from: '/apps/$slug' });
	const navigate = useNavigate();
	const queryClient = useQueryClient();
	const [chatOpen, setChatOpen] = useState(search.chat === 'open');
	const [code, setCode] = useState(search.mode === 'code');
	const [confirming, setConfirming] = useState(false);
	const [prefill, setPrefill] = useState<string | null>(null);
	const [frame, setFrame] = useState<HTMLIFrameElement | null>(null);
	const [storedWidth, setChatWidth] = useStoredState('anton.appChatWidth', CHAT_DEFAULT_W);
	const chatWidth = Number.isFinite(storedWidth) ? Math.min(CHAT_MAX_W, Math.max(CHAT_MIN_W, storedWidth)) : CHAT_DEFAULT_W;

	const appQuery = useQuery({
		queryKey: ['app', slug],
		queryFn: () => appsApi.app(slug),
		refetchInterval: SAFETY_NET_MS,
	});
	const app = appQuery.data;

	const { tools, runningTool, callTool, readSnapshot } = useAppWebMcp(frame, { slug, title: app?.title ?? slug });

	const buildContextNote = useCallback(
		async (currentApp: AppSummary, clientId: string) => {
			const snapshot = await readSnapshot(600);
			return [
				formatAppContextNote(currentApp, tools, snapshot),
				`Connected app clientId: ${clientId}. Use app_call_tool to run supported actions visibly in the app, or app_inspect to refresh state.`,
			].join('\n');
		},
		[readSnapshot, tools],
	);

	const remove = useMutation({
		mutationFn: () => api.deleteOutput(app!.sessionId, app!.path),
		onSuccess: () => {
			void queryClient.invalidateQueries({ queryKey: ['apps'] });
			void queryClient.invalidateQueries({ queryKey: ['artifacts'] });
			void navigate({ to: '/apps' });
		},
	});

	useEffect(() => {
		if (!confirming) return;
		const timer = setTimeout(() => setConfirming(false), 4000);
		return () => clearTimeout(timer);
	}, [confirming]);

	useEffect(() => {
		function onKey(event: KeyboardEvent) {
			if ((event.metaKey || event.ctrlKey) && event.key === '.') {
				event.preventDefault();
				setChatOpen((current) => !current);
			}
		}
		window.addEventListener('keydown', onKey);
		return () => window.removeEventListener('keydown', onKey);
	}, []);

	const handleSendFromApp = useCallback((text: string) => {
		setChatOpen(true);
		setPrefill(text);
	}, []);

	const clearPrefill = useCallback(() => setPrefill(null), []);

	if (appQuery.isPending) {
		return (
			<div className="flex min-h-0 flex-1 items-center justify-center gap-2 text-body text-(--text-3)">
				<Spinner size={14} />
				Loading app…
			</div>
		);
	}

	if (appQuery.isError || !app) {
		return (
			<div className="flex min-h-0 flex-1 flex-col">
				<header className="flex h-11 shrink-0 items-center gap-2 border-b border-(--line) px-3">
					<Link to="/apps" className="sg-btn sg-btn--ghost sg-btn--sm no-underline">
						<Icon icon={ChevronLeft} size={14} />
						Apps
					</Link>
				</header>
				<EmptyState title="App not found" body={appQuery.isError ? appQuery.error.message : 'This app may have been deleted.'}>
					<Link to="/apps" className="sg-btn sg-btn--secondary no-underline">
						Browse all apps
					</Link>
				</EmptyState>
			</div>
		);
	}

	const taskLink = app.task.spaceId
		? { to: '/projects/$spaceId/threads/$threadId' as const, params: { spaceId: app.task.spaceId, threadId: app.sessionId } }
		: { to: '/agents/$sessionId' as const, params: { sessionId: app.sessionId }, search: { app: 'code' as const } };

	const download = () => {
		const link = document.createElement('a');
		link.href = outputUrl(app.sessionId, app.path);
		link.download = nameOf(app.path);
		link.click();
	};

	const visibleToolCount = tools.length || app.tools.length;

	return (
		<div className="flex min-h-0 min-w-0 flex-1 flex-col bg-(--bg-app)">
			<header className="flex h-11 shrink-0 items-center gap-1.5 border-b border-(--line) bg-(--bg-panel) px-2 md:px-3">
				<Link to="/apps" aria-label="Back to Apps" title="Back to Apps" className="sg-btn sg-btn--ghost sg-btn--sm shrink-0 no-underline">
					<Icon icon={ChevronLeft} size={14} />
					<span className="hidden sm:inline">Apps</span>
				</Link>
				<span className="h-4 w-px shrink-0 bg-(--line)" aria-hidden />
				<Icon icon={AppWindow} size={14} className="ml-1 shrink-0 text-(--accent-text)" />
				<div className="flex min-w-0 flex-1 items-baseline gap-2">
					<h1 className="m-0 min-w-0 truncate text-body font-semibold text-(--text)" title={app.title}>
						{app.title}
					</h1>
					{app.revision > 1 ? <span className="in-num shrink-0 text-micro text-(--text-4)">v{app.revision}</span> : null}
					{app.added ? null : (
						<Link
							{...taskLink}
							className="hidden min-w-0 items-center gap-1 truncate text-small text-(--text-3) no-underline hover:text-(--text) md:inline-flex"
							title={`Built in ${app.task.title}`}
						>
							<span className="truncate">{app.task.title}</span>
							<Icon icon={ArrowUpRight} size={11} className="shrink-0" />
						</Link>
					)}
				</div>

				<ToolsInspector
					tools={tools}
					runningTool={runningTool}
					onAddWebMcp={
						app.added
							? undefined
							: () => {
									addToComposer(app.sessionId, {
										kind: 'text',
										text: `Add WebMCP tools (document.modelContext.registerTool) to "${app.title}" (${app.path}) using save_page edits: include a readOnlyHint: true state/summary tool and action tools for its main operations (with annotations and inputSchema). Keep existing visuals and state intact.`,
									});
									void navigate(taskLink);
								}
					}
				/>

				<Segmented label="Show" role="radiogroup" className="shrink-0">
					<SegmentedItem role="radio" size="sm" on={!code} onClick={() => setCode(false)}>
						Preview
					</SegmentedItem>
					<SegmentedItem role="radio" size="sm" on={code} onClick={() => setCode(true)}>
						Code
					</SegmentedItem>
				</Segmented>
				<IconBtn icon={Download} size="sm" label="Download HTML" onClick={download} />
				{confirming || remove.isPending ? (
					<Btn size="sm" variant="danger" icon={Trash2} disabled={remove.isPending} onClick={() => remove.mutate()} className="shrink-0">
						{remove.isPending ? 'Deleting…' : 'Confirm delete'}
					</Btn>
				) : (
					<IconBtn icon={Trash2} size="sm" label="Delete app" onClick={() => setConfirming(true)} />
				)}
				<button
					type="button"
					aria-pressed={chatOpen}
					aria-label={chatOpen ? 'Hide chat sidebar' : 'Ask Anton'}
					title="Toggle chat sidebar (⌘.)"
					onClick={() => setChatOpen((current) => !current)}
					className={cn(
						'sg-btn sg-btn--sm shrink-0',
						chatOpen ? 'in-chosen sg-btn--secondary' : 'sg-btn--primary',
					)}
				>
					<Icon icon={Sparkles} size={13} />
					<span className="hidden sm:inline">Ask Anton</span>
				</button>
			</header>

			<div className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden">
				<div className={cn('min-h-0 min-w-0 flex-1', code ? 'overflow-y-auto' : 'overflow-hidden')}>
					{code ? (
						<OutputPreview item={{ sessionId: app.sessionId, path: app.path }} code title={app.title} />
					) : (
						<HtmlFrame
							sessionId={app.sessionId}
							path={app.path}
							title={app.title}
							fill
							onSendText={handleSendFromApp}
							onFrameRef={setFrame}
						/>
					)}
				</div>
				{chatOpen ? (
					<ResizeHandle
						label="Resize chat sidebar"
						width={chatWidth}
						min={CHAT_MIN_W}
						max={CHAT_MAX_W}
						initial={CHAT_DEFAULT_W}
						grows="left"
						onResize={setChatWidth}
						className="hidden w-1.5 shrink-0 md:flex"
					/>
				) : null}
				<AppChatSidebar
					app={app}
					open={chatOpen}
					width={chatWidth}
					onClose={() => setChatOpen(false)}
					prefill={prefill}
					onPrefillConsumed={clearPrefill}
					tools={tools}
					toolCount={visibleToolCount}
					callTool={callTool}
					readSnapshot={readSnapshot}
					buildContextNote={buildContextNote}
				/>
			</div>
		</div>
	);
}
