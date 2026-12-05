import { cn } from '@/lib/utils';
import { setViewerDock } from '@/lib/viewer';

export function OutputViewerDock({ active }: { active: boolean }) {
	return <div ref={setViewerDock} className={cn('min-h-0 min-w-0 flex-1 flex-col', active ? 'flex' : 'hidden')} />;
}
