import { useMemo } from 'react';
import { ModelLogo } from '@/components/marks/model-marks';
import type { AutoView } from '@/lib/api/plans';
import { Sparkles } from '@/lib/icons';
import { useModels } from '@/lib/models';
import { useSpace } from '@/lib/spaces';
import { AUTO_MODEL } from '../../../core/auto-models';

/** Auto's writers for a project with its own Auto choices, when they make Auto ready; otherwise undefined, and pickers use Settings › General's. */
export function useProjectAuto(spaceId: string): AutoView | undefined {
	const space = useSpace(spaceId).data;
	const general = useModels().data?.auto;
	return useMemo(() => {
		const own = space?.autoModels;
		if (!own || !general) return undefined;
		const everyday = own.everyday?.model ?? general.everyday;
		const strong = own.strong?.model ?? general.strong;
		if (!everyday || !strong) return undefined;
		return { ready: true, everyday, strong, advisor: own.advisor?.model ?? (own.strong ? strong : general.advisor) };
	}, [space?.autoModels, general]);
}

/** A model's logo, or Auto's sparkle for a choice on Auto. */
export function ChoiceLogo({ model, size }: { model: string; size: number }) {
	return model === AUTO_MODEL ? <Sparkles aria-hidden size={size} className="shrink-0 text-(--accent-text)" /> : <ModelLogo model={model} size={size} />;
}
