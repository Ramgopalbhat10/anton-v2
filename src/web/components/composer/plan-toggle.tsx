import { ListChecks } from '@/lib/icons';
import { memo } from 'react';
import { Btn } from '@/components/kit/signal';
import { cn } from '@/lib/utils';

export const PlanToggle = memo(function PlanToggle({ on, onChange, tight = false }: { on: boolean; onChange: (on: boolean) => void; /** On a phone the icon says it alone. */ tight?: boolean }) {
	return (
		<Btn
			size="sm"
			variant="ghost"
			icon={ListChecks}
			aria-pressed={on}
			aria-label={on ? 'Plan mode on: the agent proposes a plan and changes nothing until you approve it' : 'Plan mode off: turn on plan mode'}
			title={on ? 'The agent proposes a plan and changes nothing until you approve it' : 'Turn on plan mode'}
			onClick={() => onChange(!on)}
			className={cn(tight && 'max-sm:px-1', on ? 'bg-(--accent-soft) text-(--accent-text) shadow-[inset_0_0_0_1px_var(--accent-line)] hover:bg-(--accent-soft) hover:text-(--accent-text)' : 'text-(--text-2)')}
		>
			<span className={tight ? 'max-sm:hidden' : undefined}>{on ? 'Plan · approval' : 'Plan'}</span>
		</Btn>
	);
});
