import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

export function Shimmer({ children, className, textClassName = 'truncate' }: { children: ReactNode; className?: string; textClassName?: string }) {
	const text = typeof children === 'string' ? children : null;
	return (
		<span className={cn('in-shimmer', className)}>
			<span className={cn('block', textClassName, text === null && 'in-shimmer-rich')}>{children}</span>
			{text ? (
				<span aria-hidden="true" className="in-shimmer-band">
					<span className={cn('in-shimmer-highlight block', textClassName)} data-text={text} />
				</span>
			) : null}
		</span>
	);
}
