import { cn } from '@/lib/utils';

/** Anton's mark. The favicon and app icons are drawn from the same shapes (scripts/make-icons.ts); keep them in step. */
export function Logo({ size = 20, className }: { size?: number; className?: string }) {
	return (
		<svg aria-hidden width={size} height={size} viewBox="3.5 5.7 17 17" className={cn('anton-logo shrink-0 overflow-visible', className)}>
			<g className="al-cube">
				<polygon points="12,6 19.1,10.1 12,14.2 4.9,10.1" fill="#A5A8FF" />
				<polygon points="4.9,10.1 12,14.2 12,22.4 4.9,18.3" fill="#6E72F7" />
				<polygon points="12,14.2 19.1,10.1 19.1,18.3 12,22.4" fill="#4547B8" />
				<g className="al-eyes" stroke="#0A0A0B" strokeWidth="1.75" strokeLinecap="round">
					<path className="al-eye" d="M7.03 14.28v2.13" />
					<path className="al-eye" d="M9.87 15.92v2.13" />
				</g>
			</g>
		</svg>
	);
}
