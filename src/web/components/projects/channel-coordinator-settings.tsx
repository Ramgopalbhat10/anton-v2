import { MAX_CHANNEL_DESCRIPTION } from '../../../core/space-channels';
import { unrouted } from '../../../core/model-route';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Dialog } from 'radix-ui';
import { BookOpen, Hash, Layers, Waypoints, X } from '@/lib/icons';
import { type FormEvent, useState } from 'react';
import { Btn, FloatingLayerContainer, Icon, IconBtn } from '@/components/kit/signal';
import { HelperModel, SaveState, Select, SubBlock } from '@/components/settings/parts';
import { AREA } from '@/components/settings/repo-settings';
import { api } from '@/lib/api';
import type { Channel, ChannelSettings, SpaceChannels } from '@/lib/api/spaces';
import { useModels } from '@/lib/models';
import { useSpace } from '@/lib/spaces';
import { cn } from '@/lib/utils';
import { useSpaceChannels } from './channels';

const PARALLEL = [1, 2, 3, 4, 5, 6, 8];

/** Text you are editing stays yours; untouched, it shows what the coordinator saved since. */
function useDraft(saved: string): [string, (next: string) => void, () => void] {
	const [draft, setDraft] = useState<string | null>(null);
	return [draft ?? saved, (next) => setDraft(next === saved ? null : next), () => setDraft(null)];
}

/**
 * A channel's own coordinator: instructions and memory that add to the project's, and a model, way of starting threads
 * and limit that, left unset, follow the project.
 */
export function ChannelCoordinatorSettings({ spaceId, channelId, onClose, trigger }: { spaceId: string; channelId: string; onClose: () => void; trigger?: HTMLElement }) {
	const queryClient = useQueryClient();
	const { data: space } = useSpace(spaceId);
	const { view } = useSpaceChannels(spaceId);
	const models = useModels();
	const channel = view.channels.find((item) => item.id === channelId);
	const [dialog, setDialog] = useState<HTMLDivElement | null>(null);
	const save = useMutation({
		mutationFn: (change: Partial<ChannelSettings & Pick<Channel, 'description'>>) => api.editChannel(spaceId, channelId, change),
		onSuccess: (saved: SpaceChannels) => queryClient.setQueryData(['space-channels', spaceId], saved),
	});
	if (!channel || !space) return null;
	return (
		<Dialog.Root open onOpenChange={(open) => !open && onClose()}>
			<Dialog.Portal>
				<Dialog.Overlay className="fixed inset-0 z-40 bg-(--bg-scrim)" />
				<Dialog.Content ref={setDialog} onCloseAutoFocus={(event) => {
					if (!trigger?.isConnected) return;
					event.preventDefault();
					trigger.focus();
				}} className="in-pop in-pop--modal fixed inset-x-0 top-[8vh] z-50 mx-auto flex max-h-[84dvh] w-[calc(100%-2rem)] max-w-[560px] flex-col">
					<header className="flex shrink-0 items-center gap-2 border-b border-(--line) px-4 py-3">
						<Icon icon={Hash} size={14} className="text-(--text-3)" />
						<Dialog.Title className="min-w-0 flex-1 truncate text-body-lg font-medium">{channel.name} coordinator</Dialog.Title>
						<IconBtn icon={X} size="sm" label="Close" onClick={onClose} />
					</header>
					<FloatingLayerContainer.Provider value={dialog}>
						<Fields
							key={channel.id}
							channel={channel}
							projectName={space.name}
							projectInstructions={space.instructions}
							projectModel={space.coordinatorModel ?? models.data?.default ?? ''}
							modelName={(id) => models.data?.models.find((model) => model.id === unrouted(id))?.name ?? unrouted(id).replace(/^openrouter\//, '')}
							projectAutonomy={space.autonomy}
							projectParallel={space.maxParallel}
							save={save}
							onClose={onClose}
						/>
					</FloatingLayerContainer.Provider>
				</Dialog.Content>
			</Dialog.Portal>
		</Dialog.Root>
	);
}

function Fields({
	channel,
	projectName,
	projectInstructions,
	projectModel,
	modelName,
	projectAutonomy,
	projectParallel,
	save,
	onClose,
}: {
	channel: Channel;
	projectName: string;
	projectInstructions: string;
	projectModel: string;
	modelName: (id: string) => string;
	projectAutonomy: 'start' | 'propose';
	projectParallel: number;
	save: { mutate: (change: Partial<ChannelSettings & Pick<Channel, 'description'>>, options?: { onSuccess?: () => void }) => void; isPending: boolean; isSuccess: boolean; error: Error | null };
	onClose: () => void;
}) {
	const [description, setDescription] = useDraft(channel.description);
	const [instructions, setInstructions, keepInstructions] = useDraft(channel.instructions);
	const [memory, setMemory, keepMemory] = useDraft(channel.memory);
	const [model, setModel] = useState(channel.coordinatorModel ? { model: channel.coordinatorModel, reasoning: channel.coordinatorReasoning } : null);
	const [autonomy, setAutonomy] = useState(channel.autonomy);
	const [maxParallel, setMaxParallel] = useState(channel.maxParallel);
	const submit = (event: FormEvent) => {
		event.preventDefault();
		save.mutate(
			{ ...(description !== channel.description && { description }), instructions, memory, coordinatorModel: model?.model ?? null, coordinatorReasoning: model?.reasoning ?? null, autonomy, maxParallel },
			{
				onSuccess: () => {
					keepInstructions();
					keepMemory();
					onClose();
				},
			},
		);
	};
	const follows = (what: string) => `Project default · ${what}`;
	return (
		<form onSubmit={submit} className="flex min-h-0 flex-1 flex-col">
			<div className="flex min-h-0 flex-col gap-3 overflow-y-auto px-4 py-3.5">
				<Dialog.Description className="m-0 text-small text-(--text-3)">
					#{channel.name} has a coordinator of its own: it starts this channel's threads and hears their reports. Anything left on the project default follows {projectName}.
				</Dialog.Description>
				<label className="flex flex-col gap-1.5 text-small font-medium text-(--text-2)">
					Channel description
					<input value={description} maxLength={MAX_CHANNEL_DESCRIPTION} onChange={(event) => setDescription(event.target.value)} placeholder="What belongs in this channel?" className={cn(AREA, 'h-8 text-body font-normal')} />
				</label>
				<label className="flex flex-col gap-1.5">
					<span className="flex items-center gap-1.5 text-small font-medium text-(--text-2)">
						<Icon icon={BookOpen} size={12} className="text-(--text-3)" />
						Instructions
					</span>
					{projectInstructions ? <span className="line-clamp-2 text-small text-(--text-3)">After {projectName}'s: {projectInstructions}</span> : null}
					<textarea
						value={instructions}
						onChange={(event) => setInstructions(event.target.value)}
						rows={3}
						placeholder="For this channel only, like: Use Stripe test mode. Every webhook handler must be idempotent."
						className={cn(AREA, 'text-body leading-[19px]')}
					/>
				</label>
				<label className="flex flex-col gap-1.5">
					<span className="text-small font-medium text-(--text-2)">Memory</span>
					<span className="text-small text-(--text-3)">What this channel's coordinator saved. Its threads read it too.</span>
					<textarea value={memory} onChange={(event) => setMemory(event.target.value)} rows={3} placeholder="Nothing saved yet." className={cn(AREA, 'font-mono text-small leading-[18px]')} />
				</label>
				<SubBlock label="Coordinator">
					<HelperModel
						title="Model"
						help="Plans, starts and tracks this channel's threads."
						value={model}
						fallback={projectModel}
						fallbackLabel={projectModel ? follows(modelName(projectModel)) : 'Project default'}
						disabled={save.isPending}
						onChange={setModel}
					/>
					<div className="grid gap-3 sm:grid-cols-2">
						<Select
							label="Starting threads"
							icon={Waypoints}
							value={autonomy}
							options={[
								{ value: null, label: follows(projectAutonomy === 'propose' ? 'suggests first' : 'on its own') },
								{ value: 'start', label: 'Starts threads on its own' },
								{ value: 'propose', label: 'Suggests threads for you to start' },
							]}
							onChange={setAutonomy}
						/>
						<Select
							label="At once"
							icon={Layers}
							value={maxParallel}
							options={[{ value: null, label: `Shares the project's ${projectParallel}` }, ...PARALLEL.map((value) => ({ value, label: `${value} at a time` }))]}
							onChange={setMaxParallel}
							info="Within the project's own limit. More wait as queued and start when one finishes."
						/>
					</div>
				</SubBlock>
			</div>
			<footer className="flex shrink-0 items-center justify-end gap-2 border-t border-(--line) px-4 py-3">
				<span className="mr-auto">
					<SaveState pending={save.isPending} success={save.isSuccess} error={save.error} />
				</span>
				<Btn size="sm" variant="ghost" onClick={onClose}>
					Close
				</Btn>
				<Btn type="submit" size="sm" variant="primary" disabled={save.isPending}>
					{save.isPending ? 'Saving…' : 'Save'}
				</Btn>
			</footer>
		</form>
	);
}
