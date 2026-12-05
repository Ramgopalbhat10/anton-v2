import { ListChecks } from '@/lib/icons';
import { memo } from 'react';
import { Btn } from '@/components/kit/signal';

export const PlanToggle = memo(function PlanToggle({ on, onChange }: { on: boolean; onChange: (on: boolean) => void }) {
	return (
		<Btn
			size="sm"
			variant="ghost"
			icon={ListChecks}
			aria-pressed={on}
			aria-label={on ? 'Plan mode on: the agent proposes a plan and changes nothing until you approve it' : 'Plan mode off: turn on plan mode'}
			title={on ? 'The agent proposes a plan and changes nothing until you approve it' : 'Turn on plan mode'}
			onClick={() => onChange(!on)}
			className={on ? 'bg-(--accent-soft) text-(--accent-text) shadow-[inset_0_0_0_1px_var(--accent-line)] hover:bg-(--accent-soft) hover:text-(--accent-text)' : 'text-(--text-2)'}
		>
			{on ? 'Plan · approval' : 'Plan'}
		</Btn>
	);
});
