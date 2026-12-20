import { Check, Sparkles } from '@/lib/icons';
import { Icon } from '@/components/kit/signal';
import type { AutoView, ModelInfo } from '@/lib/api/plans';
import { shortName } from '@/lib/model-catalog';
import { cn } from '@/lib/utils';
import { parseRouted } from '../../../core/model-route';

const nameIn = (catalog: ModelInfo[], id: string | null) => {
	if (!id) return null;
	const found = catalog.find((model) => model.id === parseRouted(id).model);
	return found ? shortName(found) : parseRouted(id).model.replace(/^openrouter\//, '');
};

/**
 * The first row of a picker that offers Auto, one line like a model's: Anton picks the writer for each task among the
 * roles in Settings › General. What each role is shows on hover.
 */
export default function AutoRow({ auto, catalog, chosen, onPick }: { auto: AutoView | undefined; catalog: ModelInfo[]; chosen: boolean; onPick: () => void }) {
	const ready = Boolean(auto?.ready);
	const everyday = nameIn(catalog, auto?.everyday ?? null);
	const strong = nameIn(catalog, auto?.strong ?? null);
	const advisor = nameIn(catalog, auto?.advisor ?? null);
	const about = ready
		? `Anton picks per task: ${everyday} writes easy and contained tasks; ${strong} writes risky ones and takes over a stuck one${advisor ? `; ${advisor} answers the writer's questions` : ''}.`
		: 'Turn on an everyday and a strong writer under Auto in Settings › General.';
	return (
		<div className="border-b border-(--line) px-1.5 py-1">
			<button
				type="button"
				disabled={!ready}
				aria-pressed={chosen}
				title={about}
				onClick={onPick}
				className={cn(
					'flex h-7 w-full min-w-0 items-center gap-2 rounded-control px-1.5 text-left outline-none hover:bg-(--bg-hover) focus-visible:shadow-(--focus) disabled:cursor-not-allowed disabled:opacity-60',
					chosen && 'in-chosen',
				)}
			>
				<Icon icon={Sparkles} size={14} className="shrink-0 text-(--accent-text)" />
				<span className={cn('shrink-0 text-body', chosen && 'font-medium')}>Auto</span>
				<span className="min-w-0 flex-1 truncate text-right text-micro text-(--text-3)">{ready ? `${everyday} → ${strong}` : 'Not set up'}</span>
				{chosen ? <Icon icon={Check} size={12} className="shrink-0 text-(--accent-text)" /> : null}
			</button>
		</div>
	);
}
