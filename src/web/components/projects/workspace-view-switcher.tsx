import { ChevronDown, Pin } from '@/lib/icons';
import { Icon, Menu, MenuContent, MenuItem, MenuLabel, MenuSeparator, MenuTrigger } from '@/components/kit/signal';
import { WORKSPACE_VIEWS, workspaceView, type WorkspaceViewId } from '@/components/projects/workspace-views';
import { cn } from '@/lib/utils';

/** `compact` keeps only the icon until the header is wide, so Classic's tabs and the project name keep their room. */
export function WorkspaceViewSwitcher({
	spaceName,
	view,
	defaultView,
	compact = false,
	onSelect,
	onSetDefault,
}: {
	spaceName: string;
	view: WorkspaceViewId;
	defaultView: WorkspaceViewId;
	compact?: boolean;
	onSelect: (view: WorkspaceViewId) => void;
	onSetDefault: (view: WorkspaceViewId) => void;
}) {
	const current = workspaceView(view);
	const isDefault = view === defaultView;
	return (
		<Menu>
			<MenuTrigger asChild>
				<button
					type="button"
					aria-label={`Workspace view: ${current.label}`}
					title="Workspace view"
					className="sg-press flex h-6 shrink-0 items-center gap-[5px] rounded-control px-[7px] font-medium whitespace-nowrap text-(--text-2) outline-none hover:bg-(--bg-hover) hover:text-(--text) focus-visible:shadow-(--focus) data-[state=open]:bg-(--bg-hover) data-[state=open]:text-(--text)"
				>
					<Icon icon={current.icon} size={13} className="shrink-0 text-(--text-3)" />
					<span className={cn('text-small', compact && 'hidden @5xl/header:inline')}>{current.label}</span>
					<Icon icon={ChevronDown} size={12} className="shrink-0 text-(--text-3)" />
				</button>
			</MenuTrigger>
			<MenuContent align="start" className="w-[264px]">
				<MenuLabel>Workspace view</MenuLabel>
				{WORKSPACE_VIEWS.map((item) => (
					<MenuItem key={item.id} role="menuitemradio" aria-checked={item.id === view} checked={item.id === view} icon={item.icon} onSelect={() => onSelect(item.id)} className="h-auto min-h-7 py-1.5">
						<span className="flex min-w-0 flex-col">
							<span>{item.label}</span>
							<span className="text-small whitespace-normal text-(--text-3)">{item.description}</span>
						</span>
					</MenuItem>
				))}
				<MenuSeparator />
				<MenuItem icon={Pin} disabled={isDefault} onSelect={() => onSetDefault(view)} className="h-auto min-h-7 py-1.5">
					<span className="whitespace-normal text-pretty">{isDefault ? `${current.label} opens first in ${spaceName}` : `Open ${spaceName} in ${current.label} by default`}</span>
				</MenuItem>
			</MenuContent>
		</Menu>
	);
}
