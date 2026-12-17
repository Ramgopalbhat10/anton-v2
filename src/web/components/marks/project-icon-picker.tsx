import { Check, Search } from '@/lib/icons';
import { Popover as PopoverPrimitive } from 'radix-ui';
import { useMemo, useState } from 'react';
import { EmptyLine, Icon } from '@/components/kit/signal';
import { ICON_TINTS, iconValue, PROJECT_ICONS, ProjectIcon, parseIcon, tintColor } from '@/components/marks/project-icon';
import { cn } from '@/lib/utils';

export function suggestIcon(name: string): string {
	const words = name.toLowerCase().split(/[^a-z0-9]+/).filter((word) => word.length > 1);
	for (const word of words) {
		const hit = PROJECT_ICONS.find((entry) => entry.key === word || entry.words.split(' ').some((tag) => tag === word || (word.length > 3 && tag.startsWith(word))));
		if (hit) return hit.key;
	}
	return 'folder';
}

/** Choosing an icon or a tint saves the pair as one value. */
export function IconPicker({ value, name, onChange, size = 36, modal }: { value: string | null; name: string; onChange: (value: string) => void; size?: number; modal?: boolean }) {
	const [open, setOpen] = useState(false);
	const [query, setQuery] = useState('');
	const parsed = parseIcon(value);
	const tint = parsed?.tint ?? 'cyan';
	const key = parsed?.entry.key ?? null;
	const shown = useMemo(() => {
		const needle = query.trim().toLowerCase();
		if (!needle) return PROJECT_ICONS;
		// Words that start with what is typed, so "ai" finds the AI icons and not "maintenance".
		return PROJECT_ICONS.filter((entry) => `${entry.key.replace(/-/g, ' ')} ${entry.label} ${entry.words}`.toLowerCase().split(' ').some((word) => word.startsWith(needle)));
	}, [query]);
	return (
		<PopoverPrimitive.Root
			modal={modal}
			open={open}
			onOpenChange={(next) => {
				setOpen(next);
				if (!next) setQuery('');
			}}
		>
			<PopoverPrimitive.Trigger asChild>
				<button
					type="button"
					aria-label={parsed ? `Project icon: ${parsed.entry.label}. Change icon` : 'Choose an icon'}
					className="group/icon relative inline-flex shrink-0 items-center justify-center rounded-control outline-none focus-visible:shadow-(--focus) data-[state=open]:shadow-(--focus)"
				>
					<ProjectIcon value={value} name={name} size={size} className="transition-[filter] group-hover/icon:brightness-125" />
				</button>
			</PopoverPrimitive.Trigger>
			<PopoverPrimitive.Portal>
				<PopoverPrimitive.Content
					side="bottom"
					align="start"
					sideOffset={6}
					collisionPadding={12}
					onOpenAutoFocus={(event) => {
						const content = event.currentTarget as HTMLElement;
						requestAnimationFrame(() => content.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest' }));
					}}
					className="z-50 flex w-[min(316px,calc(100vw-24px))] in-pop flex-col overflow-hidden text-(--text) outline-none"
				>
					<div className="flex items-center gap-2 border-b border-(--line) px-2.5 py-2">
						<Icon icon={Search} size={13} className="text-(--text-3)" />
						<input
							autoFocus
							aria-label="Search icons"
							value={query}
							onChange={(event) => setQuery(event.target.value)}
							placeholder="Search icons: billing, docs, ai…"
							className="h-6 min-w-0 flex-1 bg-transparent text-body outline-none placeholder:text-(--text-4)"
						/>
					</div>
					<div role="listbox" aria-label="Icons" className="grid max-h-[212px] grid-cols-8 gap-1 overflow-y-auto p-2">
						{shown.map((entry) => {
							const on = entry.key === key;
							return (
								<button
									key={entry.key}
									type="button"
									role="option"
									aria-selected={on}
									aria-label={entry.label}
									title={entry.label}
									onClick={() => {
										onChange(iconValue(entry.key, tint));
										setOpen(false);
									}}
									className={cn(
										'flex aspect-square items-center justify-center rounded-control border outline-none focus-visible:shadow-(--focus)',
										on ? 'border-transparent' : 'border-transparent text-(--text-2) hover:bg-(--bg-hover) hover:text-(--text)',
									)}
									style={on ? { color: tintColor(tint), background: `color-mix(in srgb, ${tintColor(tint)} 16%, transparent)`, borderColor: `color-mix(in srgb, ${tintColor(tint)} 40%, transparent)` } : undefined}
								>
									<entry.icon size={16} strokeWidth={1.6} />
								</button>
							);
						})}
						{shown.length === 0 ? <EmptyLine className="col-span-8 px-1 py-3 text-center">No icon matches “{query}”</EmptyLine> : null}
					</div>
					<div className="flex items-center gap-2 border-t border-(--line) px-2.5 py-2">
						<span className="in-caption">Tint</span>
						<div role="radiogroup" aria-label="Tint" className="flex items-center gap-1.5">
							{ICON_TINTS.map((item) => {
								const on = item.key === tint;
								return (
									<button
										key={item.key}
										type="button"
										role="radio"
										aria-checked={on}
										aria-label={item.label}
										title={item.label}
										onClick={() => onChange(iconValue(key ?? suggestIcon(name), item.key))}
										className="relative flex size-[18px] items-center justify-center rounded-full outline-none focus-visible:shadow-(--focus)"
										style={{ background: item.color, boxShadow: on ? `0 0 0 2px var(--bg-overlay), 0 0 0 3.5px ${item.color}` : undefined }}
									>
										{on ? <Check size={11} strokeWidth={3} className="text-(--bg-app)" /> : null}
									</button>
								);
							})}
						</div>
					</div>
				</PopoverPrimitive.Content>
			</PopoverPrimitive.Portal>
		</PopoverPrimitive.Root>
	);
}
