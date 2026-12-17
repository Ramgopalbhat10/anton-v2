import { Dialog } from 'radix-ui';
import { Caption, Segmented, SegmentedItem } from '@/components/kit/instrument';
import { Icon, IconBtn } from '@/components/kit/signal';
import { WORKSPACE_VIEWS, type WorkspaceViewId } from '@/components/projects/workspace-views';
import { X } from '@/lib/icons';
import { cn } from '@/lib/utils';
import channels from './art/channels.webp';
import classic from './art/classic.webp';
import list from './art/list.webp';
import studio from './art/studio.webp';

const previews = {
	classic: { image: classic, description: 'Run threads from one conversation and track their progress on a board.' },
	list: { image: list, description: 'Scan threads in a table, filter by repository, and act on several at once.' },
	channels: { image: channels, description: 'Organize work by topic, each with its own coordinator and threads.' },
} satisfies Record<WorkspaceViewId, { image: string; description: string }>;

export function StartingView({ value, onChange }: { value: WorkspaceViewId; onChange: (view: WorkspaceViewId) => void }) {
	return (
		<section
			data-theme="dark"
			className="relative isolate order-first flex min-w-0 flex-col items-center justify-center gap-3 bg-(--bg-panel) bg-cover bg-center px-4 py-4 text-center text-(--text) md:order-none md:col-start-2 md:row-span-2 md:row-start-1 md:gap-5 md:px-8 md:py-10"
			style={{ backgroundImage: `url(${studio})` }}
		>
			<div className="absolute inset-x-0 top-0 -z-10 h-1/4 bg-linear-to-b from-(--bg-panel) to-transparent" />
			<Dialog.Close asChild>
				<IconBtn icon={X} label="Close" className="absolute top-3 right-3" />
			</Dialog.Close>
			<h2 className="text-body-lg font-medium">Starting view</h2>
			<div aria-hidden className="relative my-1 aspect-[5/3] w-3/4 max-w-56 rounded-dialog shadow-(--sh-3) md:my-3 md:w-full md:max-w-[360px]">
				{WORKSPACE_VIEWS.map(({ id }) => (
					<img
						key={id}
						alt=""
						src={previews[id].image}
						className={cn('absolute inset-0 w-full transition-opacity duration-(--t) ease-(--ease)', id !== value && 'opacity-0')}
					/>
				))}
			</div>
			<Segmented label="Starting view" role="radiogroup" className="w-full max-w-[380px] bg-(--bg-panel)">
				{WORKSPACE_VIEWS.map(({ id, label, icon }) => (
					<SegmentedItem key={id} role="radio" on={id === value} onClick={() => onChange(id)} className="h-8 flex-1 gap-1 px-1 md:gap-1.5 md:text-body">
						<Icon icon={icon} size={14} className="hidden min-[360px]:block" />
						{label}
					</SegmentedItem>
				))}
			</Segmented>
			<p aria-live="polite" className="max-w-[340px] text-small leading-4 text-balance md:text-body md:leading-5">{previews[value].description}</p>
			<Caption className="text-(--text-2)">You can switch views anytime.</Caption>
		</section>
	);
}
