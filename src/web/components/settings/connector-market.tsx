import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { useState } from 'react';
import { Icon, IconBtn } from '@/components/kit/signal';
import { type Mark, MarkTile } from '@/components/marks/brand-marks';
import type { CatalogEntry } from '@/lib/connector-catalog';
import type { ConnectorItem } from '@/lib/connectors';
import { useDragScroll } from '@/lib/drag-scroll';
import { ArrowRight, Pause, Play, RefreshCw } from '@/lib/icons';
import { FeaturedArt } from './connector-art';
import { OnSwitch, type Opened, StateBadge } from './connector-parts';
import './connector-market.css';

export type MarketApp = {
	key: string;
	open: Opened;
	item?: ConnectorItem;
	entry?: CatalogEntry;
	name: string;
	tagline: string;
	category: string;
	mark: Mark;
};

const categories = ['All', 'Development', 'Productivity', 'Communication', 'Design', 'Files', 'Business', 'Media'];

function Suggestions({ apps, paused }: { apps: MarketApp[]; paused: boolean }) {
	const navigate = useNavigate();
	return (
		<div className="connector-wall" data-paused={paused}>
			{[0, 1, 2].map((row) => {
				const entries = apps.filter((_, index) => index % 3 === row);
				return (
					<div key={row} className="connector-ribbon">
						{/* These moving shortcuts duplicate the accessible, stationary catalog below. */}
						{[0, 1].map((copy) => (
							<div key={copy} className="connector-track" aria-hidden>
								{entries.map((app) => (
									<button key={app.key} type="button" tabIndex={-1} onMouseDown={(event) => event.preventDefault()}
										onClick={() => void navigate({ to: '/settings/connectors/view', search: app.open })}
										className="flex h-10 shrink-0 items-center gap-2 rounded-full border border-(--line-strong) bg-(--bg-surface) px-3 text-body font-medium whitespace-nowrap transition-colors hover:bg-(--bg-raised)">
										<MarkTile mark={app.mark} size={20} className="rounded-inner" />
										{app.entry?.name}
									</button>
								))}
							</div>
						))}
					</div>
				);
			})}
		</div>
	);
}

export function ConnectorFilters({ apps, searching, category, onCategory }: {
	apps: MarketApp[];
	searching: boolean;
	category: string;
	onCategory: (category: string) => void;
}) {
	const [paused, setPaused] = useState(false);
	const [offset, setOffset] = useState(0);
	const { collection } = useSearch({ strict: false });
	const drag = useDragScroll();
	return (
		<div className="flex flex-col gap-4">
			{!searching && <Suggestions apps={[...apps.slice(offset), ...apps.slice(0, offset)]} paused={paused || Boolean(collection)} />}
			<div className="flex items-center gap-2 border-b border-(--line) pb-3">
				<div {...drag} data-noscrollbar role="group" aria-label="Filter by category" className="flex min-w-0 flex-1 gap-1 overflow-x-auto">
					{categories.map((name) => (
						<button type="button" key={name} aria-pressed={name === category} onClick={() => onCategory(name)}
							className="h-8 shrink-0 rounded-full px-2.5 text-small font-medium text-(--text-2) outline-none hover:bg-(--bg-hover) focus-visible:shadow-(--focus-inset) aria-pressed:bg-(--bg-inverse) aria-pressed:text-(--text-inverse) @3xl/settings:px-3 @3xl/settings:text-body">
							{name}
						</button>
					))}
				</div>
				{!searching && (
					<div className="flex shrink-0 items-center rounded-full bg-(--bg-hover) p-0.5">
						<IconBtn className="rounded-full motion-reduce:hidden" icon={paused ? Play : Pause} label={paused ? 'Resume suggestions' : 'Pause suggestions'} onClick={() => setPaused(!paused)} />
						<IconBtn className="rounded-full" icon={RefreshCw} label="Shuffle suggestions" onClick={() => setOffset((offset + 7) % apps.length)} />
					</div>
				)}
			</div>
		</div>
	);
}

export function Featured({ apps }: { apps: MarketApp[] }) {
	return (
		<section aria-label="Featured">
			<h2 className="mb-3 text-body-lg font-semibold">Featured</h2>
			<div className="grid grid-cols-1 gap-3 @lg/settings:grid-cols-2">
				{apps.map(({ key, open, mark, entry, item }) => (
					<Link key={key} to="/settings/connectors/view" search={open} aria-label={`${item ? 'Manage' : 'Connect'} ${entry?.name}`}
						className="connector-art connector-feature flex flex-col items-start gap-2.5 rounded-dialog p-4 outline-none focus-visible:shadow-(--focus)" data-app={entry?.id}>
						<FeaturedArt figma={entry?.id === 'figma'} />
						<span className="flex items-center gap-2 text-h3 font-semibold"><MarkTile mark={mark} size={32} />{entry?.name}</span>
						<span className="mb-1.5 max-w-[min(60%,30ch)] text-small text-pretty text-(--text-2)">
							{entry?.id === 'figma' ? 'Bring design files and comments into a task.' : 'Trace errors back to the release that caused them.'}
						</span>
						<span className="mt-auto flex items-center gap-2 text-small font-medium">{item ? 'Manage' : 'Connect'} <Icon icon={ArrowRight} /></span>
					</Link>
				))}
			</div>
		</section>
	);
}

export function ConnectorRow({ app }: { app: MarketApp }) {
	const { item, mark, name, tagline, open } = app;
	return (
		<div className="relative flex min-h-16 min-w-0 items-center gap-3 border-b border-(--line) py-2.5 last:border-b-0">
			<MarkTile mark={mark} size={32} />
			<div className="min-w-0 flex-1">
				<Link to="/settings/connectors/view" search={open}
					className="block truncate text-body font-medium outline-none after:absolute after:-inset-x-1.5 after:inset-y-px after:rounded-control hover:after:bg-(--bg-hover) focus-visible:after:shadow-(--focus)">
					{name}
				</Link>
				<p className="truncate text-small text-(--text-3)" title={tagline}>{tagline}</p>
			</div>
			{!item ? (
				<span aria-hidden className="sg-btn sg-btn--secondary sg-btn--sm pointer-events-none rounded-full">{open.add === 'custom' ? 'Add' : 'Connect'}</span>
			) : item.state === 'needs-sign-in' ? (
				<StateBadge state={item.state} />
			) : (
				<div className="relative flex max-w-1/2 items-center gap-1 wrap-anywhere"><OnSwitch item={item} /></div>
			)}
		</div>
	);
}

export function MarketSection({ title, apps }: { title: string; apps: MarketApp[] }) {
	if (!apps.length) return null;
	return (
		<section aria-label={title}>
			<h2 className="mb-1.5 text-body-lg font-semibold">{title}</h2>
			<div className="grid grid-cols-1 gap-x-7 @xl/settings:grid-cols-2">
				{apps.map((app) => <ConnectorRow key={app.key} app={app} />)}
			</div>
		</section>
	);
}
