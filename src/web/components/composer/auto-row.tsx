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

/** The first row of a picker that offers Auto: Anton picks among the roles set in Settings › General. */
export default function AutoRow({ auto, catalog, chosen, onPick }: { auto: AutoView | undefined; catalog: ModelInfo[]; chosen: boolean; onPick: () => void }) {
	const ready = Boolean(auto?.ready);
	const everyday = nameIn(catalog, auto?.everyday ?? null);
	const strong = nameIn(catalog, auto?.strong ?? null);
	const advisor = nameIn(catalog, auto?.advisor ?? null);
	const about = ready
		? `${everyday} writes, ${strong} takes over risky or stuck work${advisor ? `, ${advisor} advises` : ''}`
		: 'Pick its models in Settings › General first';
	return (
		<div className="border-b border-(--line) p-1.5">
			<button
				type="button"
				disabled={!ready}
				aria-pressed={chosen}
				title={about}
				onClick={onPick}
				className={cn(
					'flex w-full min-w-0 items-center gap-2 rounded-control px-1.5 py-1 text-left outline-none hover:bg-(--bg-hover) focus-visible:shadow-(--focus) disabled:cursor-not-allowed disabled:opacity-60',
					chosen && 'in-chosen',
				)}
			>
				<Icon icon={Sparkles} size={14} className="shrink-0 text-(--accent-text)" />
				<span className="flex min-w-0 flex-1 flex-col">
					<span className={cn('text-body', chosen && 'font-medium')}>Auto</span>
					<span className="truncate text-micro text-(--text-3)">{about}</span>
				</span>
				{chosen ? <Icon icon={Check} size={12} className="shrink-0 text-(--accent-text)" /> : null}
			</button>
		</div>
	);
}

