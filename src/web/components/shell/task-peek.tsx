import { HoverCard } from 'radix-ui';
import { type ComponentType, lazy, type ReactNode, Suspense, useState } from 'react';
import type { Session } from '@/lib/api/sessions';

type PeekBodyComponent = ComponentType<{ session: Session }>;
let resolvedBody: PeekBodyComponent | null = null;
let loadedBody: Promise<{ default: PeekBodyComponent }> | null = null;
function loadTaskPeekBody() {
	loadedBody ??= import('@/components/shell/task-peek-body').then((module) => {
		resolvedBody = module.TaskPeekBody;
		return { default: module.TaskPeekBody };
	});
	return loadedBody;
}
const LazyTaskPeekBody = lazy(loadTaskPeekBody);

/** Never shown while the row's menu is open. */
export function TaskPeek({ session, disabled, children }: { session: Session; disabled: boolean; children: ReactNode }) {
	const [open, setOpen] = useState(false);
	const isOpen = open && !disabled;
	const Body = resolvedBody ?? LazyTaskPeekBody;
	return (
		<HoverCard.Root
			open={isOpen}
			onOpenChange={(next) => {
				if (next) void loadTaskPeekBody();
				setOpen(next);
			}}
			openDelay={450}
			closeDelay={80}
		>
			<HoverCard.Trigger asChild onPointerEnter={() => void loadTaskPeekBody()} onFocus={() => void loadTaskPeekBody()}>
				{children}
			</HoverCard.Trigger>
			<HoverCard.Portal>
				<HoverCard.Content
					side="right"
					align="start"
					sideOffset={12}
					collisionPadding={12}
					className="in-pop z-[var(--z-popover)] w-[320px] p-3 outline-none"
				>
					{isOpen ? (
						<Suspense fallback={null}>
							<Body session={session} />
						</Suspense>
					) : null}
				</HoverCard.Content>
			</HoverCard.Portal>
		</HoverCard.Root>
	);
}
