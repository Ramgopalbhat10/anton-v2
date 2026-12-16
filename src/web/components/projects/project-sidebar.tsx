import { Link } from '@tanstack/react-router';
import { ChevronRight, Plus } from '@/lib/icons';
import { type ReactNode, useState } from 'react';
import { ProjectIcon } from '@/components/marks/project-icon';
import { Icon, SectionLabel } from '@/components/kit/signal';
import { Disclosure } from '@/components/kit/disclosure';
import { Glyph } from '@/components/marks/thread-glyph';
import type { Space } from '@/lib/api/spaces';
import { useSpaces } from '@/lib/spaces';
import { cn } from '@/lib/utils';

export function preloadProjectSidebar() {
	return import('@/components/projects/project-sidebar-body');
}

export function SpaceMark({ space, size = 24, className }: { space: Pick<Space, 'name' | 'icon'>; size?: number; className?: string }) {
	return <ProjectIcon value={space.icon} name={space.name} size={size} className={className} />;
}

function SpaceSignal({ space }: { space: Space }) {
	if (space.counts.waiting) {
		return (
			<span title={`${space.counts.waiting} waiting on you`} className="in-num inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-(--warn-soft) px-1 text-nano text-(--warn)">
				{space.counts.waiting}
			</span>
		);
	}
	if (space.counts.working) return <Glyph kind="working" size={13} title={`${space.counts.working} working`} />;
	return null;
}

export const ROW =
	'group/row relative flex min-w-0 shrink-0 items-center gap-2 rounded-control px-2 text-(--text-2) outline-none hover:bg-(--bg-hover) hover:text-(--text) focus-visible:shadow-(--focus)';

const LIFTED = 'data-[status=active]:bg-(--bg-active) data-[status=active]:text-(--text)';

export function SidebarHeading({ label, count, open, onToggle, children }: { label: string; count?: number; open: boolean; onToggle: () => void; children?: ReactNode }) {
	return (
		<div className="group/header mt-2 flex h-6 items-center gap-1">
			<button
				type="button"
				aria-expanded={open}
				onClick={onToggle}
				className="group/fold flex h-6 min-w-0 items-center gap-1.5 rounded-control px-2 text-(--text-3) outline-none hover:text-(--text-2) focus-visible:shadow-(--focus)"
			>
				<SectionLabel className="truncate">{label}</SectionLabel>
				{count ? <span className="in-num text-micro text-(--text-4)">{count}</span> : null}
				<Icon icon={ChevronRight} size={12} className="text-(--text-3) transition-transform duration-(--t) ease-(--ease)" style={{ transform: open ? 'rotate(90deg)' : undefined }} />
			</button>
			<span className="flex-1" />
			{children}
		</div>
	);
}

/** With `onToggle` the name folds the group away. */
export function GroupHeading({ label, count, open = true, onToggle, children, className, showActions }: { label: string; count?: number; open?: boolean; onToggle?: () => void; children?: ReactNode; className?: string; showActions?: boolean }) {
	const name = (
		<>
			<span className="truncate" title={label}>{label}</span>
			{count ? <span className="in-num font-normal text-(--text-4)">{count}</span> : null}
			{onToggle ? (
				<Icon
					icon={ChevronRight}
					size={11}
					className="text-(--text-4) opacity-0 transition-[opacity,transform] duration-(--t) ease-(--ease) group-hover/group:opacity-100 group-focus-within/group:opacity-100"
					style={{ transform: open ? 'rotate(90deg)' : undefined }}
				/>
			) : null}
		</>
	);
	const look = 'flex h-6 min-w-0 items-center gap-1.5 text-small font-medium text-(--text-3)';
	return (
		<div className={cn('group/group mt-3 flex h-6 items-center gap-1 pl-2', className)}>
			{onToggle ? (
				<button type="button" aria-expanded={open} onClick={onToggle} className={cn(look, 'rounded-control outline-none hover:text-(--text) focus-visible:shadow-(--focus)')}>
					{name}
				</button>
			) : (
				<h2 className={cn(look, 'm-0')}>{name}</h2>
			)}
			<span className="flex-1" />
			{children ? (
				<span className={cn('flex shrink-0 items-center', !showActions && 'opacity-0 transition-opacity duration-(--t-fast) group-focus-within/group:opacity-100 group-hover/group:opacity-100 has-data-[state=open]:opacity-100 [@media(hover:none)]:opacity-100')}>
					{children}
				</span>
			) : null}
		</div>
	);
}

/** A row's shape while its list loads, so the rows that arrive take its place rather than push the sidebar down. */
export function SkeletonRow({ width = '60%' }: { width?: string }) {
	return (
		<div aria-hidden className="flex h-7 shrink-0 items-center gap-2 px-2">
			<span className="in-pulse size-[15px] shrink-0 rounded-mark bg-(--bg-active)" />
			<span className="in-pulse h-2.5 rounded-full bg-(--bg-active)" style={{ width }} />
		</div>
	);
}

export function ProjectsSection({ onNavigate }: { onNavigate: () => void }) {
	const spaces = useSpaces();
	const [open, setOpen] = useState(true);
	const list = (spaces.data?.spaces ?? []).filter((space) => space.state !== 'archived');
	if (!spaces.data && !spaces.isPending) return null;
	return (
		<section aria-label="Projects" aria-busy={spaces.isPending || undefined} className="flex flex-col">
			<GroupHeading label="Projects" count={list.length} open={open} onToggle={() => setOpen((current) => !current)}>
				<Link to="/projects" search={{ create: true }} onClick={onNavigate} aria-label="New project" title="New project" className="sg-btn sg-icon-btn sg-btn--ghost sg-btn--xs">
					<Icon icon={Plus} size={12} />
				</Link>
			</GroupHeading>
			<Disclosure open={open}>
				<div className="flex flex-col gap-px">
					{spaces.isPending ? (
						<>
							<SkeletonRow width="58%" />
							<SkeletonRow width="42%" />
						</>
					) : null}
					{list.map((space) => (
						<Link
							key={space.id}
							to="/projects/$spaceId"
							params={{ spaceId: space.id }}
							onClick={onNavigate}
							onMouseEnter={() => void preloadProjectSidebar()}
							onFocus={() => void preloadProjectSidebar()}
							className={cn(ROW, LIFTED, 'h-7')}
						>
							<SpaceMark space={space} size={15} />
							<span className="min-w-0 flex-1 truncate text-body font-medium">{space.name}</span>
							<SpaceSignal space={space} />
						</Link>
					))}
					{spaces.data && list.length === 0 ? (
						<Link to="/projects" search={{ create: true }} onClick={onNavigate} className="rounded-control px-2 py-1 text-small text-(--text-4) hover:bg-(--bg-hover) hover:text-(--text-3)">
							Group work and run threads in parallel.
						</Link>
					) : null}
				</div>
			</Disclosure>
		</section>
	);
}
