import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, Check, Loader, Maximize2, Minimize2, PanelRight, Pin, Play, Plus } from '@/lib/icons';
import { type ComponentType, lazy, memo, useState } from 'react';
import { WorkspacePane } from '@/components/workspace/workspace-pane';
import { LazyPart } from '@/components/kit/error-boundary';
import { GitTab } from '@/components/workspace/git-tab';
import { useChangesSummary } from '@/lib/changes';
import { LibraryTab } from '@/components/workspace/library-tab';
import { useResume } from '@/components/workspace/source-bar';
import { Count, PanelTab, PanelTabs } from '@/components/kit/instrument';
import { Icon, IconBtn, Menu, MenuContent, MenuLabel, MenuTrigger, SectionLabel } from '@/components/kit/signal';
import { togglePinnedPanel, usePinnedPanels } from '@/lib/pinned-panels';
import { cn } from '@/lib/utils';
import { DropdownMenu as MenuPrimitive } from 'radix-ui';
import { taskQueries } from '@/lib/task-queries';
import { type PanelName, panels } from '@/components/workspace/panels';

/**
 * Each panel takes only the task's id and keeps itself current, so it is memoized: streaming a reply never re-renders a
 * file tree. Most panels load their code on first open, so xterm and noVNC download only when used.
 */
const PANEL_LOADERS: Partial<Record<PanelName, () => Promise<unknown>>> = {
	Progress: () => import('@/components/workspace/progress-tab'),
	PR: () => import('@/components/workspace/pr-tab'),
	Agents: () => import('@/components/workspace/agents-tab'),
	Terminal: () => import('@/components/workspace/terminal-tab'),
	Files: () => import('@/components/workspace/files-tab'),
	Preview: () => import('@/components/workspace/preview-tab'),
	Browser: () => import('@/components/workspace/browser-tab'),
	Computer: () => import('@/components/workspace/computer-tab'),
	History: () => import('@/components/workspace/history-tab'),
};

const preloadedPanels = new Set<PanelName>();
function preloadPanel(name: PanelName) {
	if (preloadedPanels.has(name)) return;
	const load = PANEL_LOADERS[name];
	if (!load) return;
	preloadedPanels.add(name);
	void load().catch(() => preloadedPanels.delete(name));
}

const PrTab = lazy(() => import('@/components/workspace/pr-tab').then((module) => ({ default: module.PrTab })));
const ProgressTab = lazy(() => import('@/components/workspace/progress-tab').then((module) => ({ default: module.ProgressTab })));
const AgentsTab = lazy(() => import('@/components/workspace/agents-tab').then((module) => ({ default: module.AgentsTab })));
const TerminalTab = lazy(() => import('@/components/workspace/terminal-tab').then((module) => ({ default: module.TerminalTab })));
const FilesTab = lazy(() => import('@/components/workspace/files-tab').then((module) => ({ default: module.FilesTab })));
const PreviewTab = lazy(() => import('@/components/workspace/preview-tab').then((module) => ({ default: module.PreviewTab })));
const BrowserTab = lazy(() => import('@/components/workspace/browser-tab').then((module) => ({ default: module.BrowserTab })));
const ComputerTab = lazy(() => import('@/components/workspace/computer-tab').then((module) => ({ default: module.ComputerTab })));
const HistoryTab = lazy(() => import('@/components/workspace/history-tab').then((module) => ({ default: module.HistoryTab })));

const VIEWS: Record<PanelName, ComponentType<{ sessionId: string }>> = {
	Progress: memo(ProgressTab),
	Changes: memo(GitTab),
	PR: memo(PrTab),
	Agents: memo(AgentsTab),
	Terminal: memo(TerminalTab),
	Files: memo(FilesTab),
	Preview: memo(PreviewTab),
	Browser: memo(BrowserTab),
	Computer: memo(ComputerTab),
	Library: memo(LibraryTab),
	History: memo(HistoryTab),
};

/** Until it runs, the panels show the files as last saved, or as the branch was when the task began. */
function ResumeButton({ sessionId }: { sessionId: string }) {
	const session = useQuery(taskQueries.session(sessionId));
	const resume = useResume(sessionId);
	const status = session.data?.status;
	if (!session.data || status === 'running') return null;
	const starting = status === 'starting' || resume.isPending;
	const showing = session.data.checkpointAt ? 'the files as last saved' : 'the files as the branch was when the task began';
	return (
		<IconBtn
			icon={starting ? Loader : Play}
			size="sm"
			label={starting ? 'Starting the sandbox' : `Resume: start the sandbox. Until then these panels show ${showing}.`}
			disabled={starting}
			onClick={() => resume.mutate()}
			className={cn(starting && '[&_svg]:animate-spin')}
		/>
	);
}

type VmPanelProps = {
	sessionId: string;
	closingExpanded?: boolean;
	tabs: PanelName[];
	active: PanelName | null;
	onTabsChange: (tabs: PanelName[]) => void;
	onActiveChange: (tab: PanelName | null) => void;
	expanded: boolean;
	onToggleExpanded: () => void;
	onClose: () => void;
};

export const VmPanel = memo(function VmPanel({ contentOpen = true, closingExpanded = false, ...props }: VmPanelProps & { contentOpen?: boolean }) {
	// A viewer-only dock must not initialize a saved Terminal (which starts a sandbox), but an existing panel keeps its state.
	const [initialized, setInitialized] = useState(contentOpen);
	if (contentOpen && !initialized) setInitialized(true);
	const current = props.active && props.tabs.includes(props.active) ? props.active : null;
	return (
		<WorkspacePane expanded={props.expanded} closingExpanded={closingExpanded} narrow={current === null && !props.expanded}>
			{contentOpen || initialized ? <VmPanelContent {...props} contentOpen={contentOpen} /> : null}
		</WorkspacePane>
	);
});

function VmPanelContent({ sessionId, tabs, active, onTabsChange, onActiveChange, expanded, onToggleExpanded, onClose, contentOpen = true }: VmPanelProps & { contentOpen?: boolean }) {
	const [menuOpen, setMenuOpen] = useState(false);
	const changed = useChangesSummary(sessionId, 'unpushed', { enabled: tabs.includes('Changes') }).files.length;
	const pinned = usePinnedPanels();

	function show(name: PanelName) {
		if (!tabs.includes(name)) onTabsChange([...tabs, name]);
		onActiveChange(name);
	}

	function close(name: PanelName) {
		const next = tabs.filter((item) => item !== name);
		onTabsChange(next);
		if (active === name) {
			const index = tabs.indexOf(name);
			onActiveChange(next[Math.max(0, index - 1)] ?? null);
		}
	}

	const pinnedSet = new Set(pinned);
	const tabSet = new Set(tabs);
	const current = active && tabSet.has(active) ? active : null;
	const fixedPanel = current === 'Terminal' || current === 'Preview' || current === 'Browser' || current === 'Files' || current === 'Changes' || current === 'Agents' || current === 'Progress';
	const scrollingFlexPanel = current === 'PR' || current === 'History';
	const suspendHidden = !contentOpen && (current === 'Computer' || current === 'Browser' || current === 'Progress');
	const View = current ? VIEWS[current] : null;

	return (
		<>
			<div className="flex h-11 min-w-0 shrink-0 items-center gap-2 border-b border-(--line) px-2">
				<IconBtn icon={ArrowLeft} size="sm" label="Back to the conversation" onClick={onClose} className="shrink-0 @min-[700px]/workspace:hidden" />
				<PanelTabs label="Workspace panels">
					{tabs.map((name) => (
						<PanelTab
							key={name}
							on={current === name}
							mark={<Icon icon={panels.find((panel) => panel.name === name)!.icon} size={13} />}
							onSelect={() => onActiveChange(name)}
							onIntent={() => preloadPanel(name)}
							onClose={() => close(name)}
							closeLabel={`Close ${name}`}
						>
							{name}
							{name === 'Changes' && changed ? <Count>{changed}</Count> : null}
						</PanelTab>
					))}
				</PanelTabs>
				<div className="relative flex shrink-0 items-center gap-0.5">
					<ResumeButton sessionId={sessionId} />
					<Menu open={menuOpen} onOpenChange={setMenuOpen}>
						<MenuTrigger asChild>
							<IconBtn icon={Plus} size="sm" label="Add a panel" />
						</MenuTrigger>
						<MenuContent align="end" className="w-[224px]">
							<MenuLabel>Add a panel</MenuLabel>
							{panels.map((panel) => {
								const isPinned = pinnedSet.has(panel.name);
								return (
									<div key={panel.name} className="group/row flex items-center gap-0.5">
										<MenuPrimitive.Item
											onMouseEnter={() => preloadPanel(panel.name)}
											onFocus={() => preloadPanel(panel.name)}
											onSelect={() => show(panel.name)}
											className="flex h-7 min-w-0 flex-1 items-center gap-2 rounded-inner px-2 outline-none data-highlighted:bg-(--bg-active)"
										>
											<span className="inline-flex shrink-0 text-(--text-2)">
												<Icon icon={panel.icon} size={13} />
											</span>
											<span className="min-w-0 flex-1 truncate text-body text-(--text)">{panel.name}</span>
											{tabSet.has(panel.name) ? (
												<span className="inline-flex shrink-0 text-(--accent-text)">
													<Icon icon={Check} size={12} />
												</span>
											) : null}
										</MenuPrimitive.Item>
										{/* Its own item, so the keyboard reaches it; pinning keeps the menu open. */}
										<MenuPrimitive.Item
											aria-label={`${isPinned ? 'Unpin' : 'Pin'} ${panel.name}`}
											aria-pressed={isPinned}
											onSelect={(event) => {
												event.preventDefault();
												togglePinnedPanel(panel.name);
											}}
											className={cn(
												'inline-flex size-7 shrink-0 items-center justify-center rounded-inner outline-none data-highlighted:bg-(--bg-active)',
												isPinned ? 'text-(--accent-text)' : 'text-(--text-3) opacity-40 group-hover/row:opacity-100 data-highlighted:opacity-100',
											)}
										>
											<Icon icon={Pin} size={12} className={cn(isPinned && '[&_path]:fill-current')} />
										</MenuPrimitive.Item>
									</div>
								);
							})}
							<div className="px-2 pt-1.5 pb-1 text-micro leading-[15px] text-(--text-3)">
								{pinned.length ? 'Tasks open with the pinned panels.' : 'Pin panels to open them with every task.'}
							</div>
						</MenuContent>
					</Menu>
					<IconBtn
						icon={expanded ? Minimize2 : Maximize2}
						size="sm"
						label={expanded ? 'Restore the conversation' : 'Expand workspace'}
						onClick={onToggleExpanded}
						className="hidden @min-[700px]/workspace:inline-flex"
					/>
					<IconBtn icon={PanelRight} size="sm" label="Hide workspace" onClick={onClose} className="hidden @min-[700px]/workspace:inline-flex" />
				</div>
			</div>

			<div
				className={cn(
					'min-h-0 flex-1',
					fixedPanel ? 'flex flex-col p-3' : scrollingFlexPanel ? 'flex flex-col overflow-y-auto p-3' : 'overflow-y-auto p-3',
				)}
			>
				{current === null ? (
					<nav aria-label="Open a panel" className="flex flex-col gap-px pb-4">
						<SectionLabel className="px-2 pb-1.5">Open a panel</SectionLabel>
						{panels.map((panel) => (
							<button
								type="button"
								key={panel.name}
								title={panel.desc}
								onMouseEnter={() => preloadPanel(panel.name)}
								onFocus={() => preloadPanel(panel.name)}
								onClick={() => show(panel.name)}
								className="group/panel flex h-7 items-center gap-2 rounded-control px-2 text-left text-body font-medium text-(--text-2) outline-none hover:bg-(--bg-hover) hover:text-(--text) focus-visible:shadow-(--focus)"
							>
								<Icon icon={panel.icon} size={14} className="text-(--text-3) group-hover/panel:text-(--text-2)" />
								{panel.name}
							</button>
						))}
					</nav>
				) : null}
				{current && !suspendHidden ? (
					<LazyPart key={`${sessionId} ${current}`} label={`The ${current} panel`} className="m-3">
						{current === 'Preview' ? <PreviewTab sessionId={sessionId} onWatchTest={() => show('Computer')} /> : View ? <View sessionId={sessionId} /> : null}
					</LazyPart>
				) : null}
			</div>
		</>
	);
}
