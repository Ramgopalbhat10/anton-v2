import { Link } from '@tanstack/react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Dialog } from 'radix-ui';
import { useState } from 'react';
import { runsInBackground } from '../../../core/background-gateways';
import { DIGEST_MODES, DIGEST_SECTIONS, type DigestMode, type DigestSettings, type DigestView, type ProjectDigest } from '../../../core/project-digest';
import { localTimeZone } from '../../../core/schedule';
import { ModelPicker } from '@/components/composer/model-picker';
import { Btn, FloatingLayerContainer, Icon, IconBtn, Spinner } from '@/components/kit/signal';
import { api } from '@/lib/api';
import type { Channel, Space } from '@/lib/api/spaces';
import type { Session } from '@/lib/api/sessions';
import { CalendarClock, Check, ChevronDown, CircleAlert, CircleCheck, Clock, GitPullRequest, Hash, RotateCcw, Waypoints, X } from '@/lib/icons';
import { useModelName } from '@/lib/models';
import { cn } from '@/lib/utils';
import { useThreadOrigin } from './workspace-views';

const labels: Record<DigestMode, string> = { off: 'Off', lands: 'When work lands', hours: 'Every 2 hours', daily: 'Daily at 9:00' };
const times = (at: number, timeZone?: string) => new Date(at).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone });

function DigestForm({ space, channels, view, close }: { space: Space; channels: Channel[]; view: DigestView; close: () => void }) {
	const client = useQueryClient();
	const [draft, setDraft] = useState<DigestSettings>(view.settings);
	const [result, setResult] = useState('');
	const include = (id: string) => !draft.excluded.includes(id);
	const active = channels.filter((channel) => !channel.archivedAt);
	const empty = !active.some((channel) => include(channel.id));
	const dirty = draft.mode !== view.settings.mode || draft.model !== view.settings.model || draft.timeZone !== view.settings.timeZone
		|| channels.some(({ id }) => draft.excluded.includes(id) !== view.settings.excluded.includes(id));
	const key = ['space-digest', space.id];
	const save = useMutation({
		mutationFn: async (post: boolean) => {
			setResult('');
			if (dirty) {
				const excluded = draft.excluded.filter((id) => channels.some((channel) => channel.id === id));
				const saved = await api.configureDigest(space.id, { ...draft, excluded });
				client.setQueryData(key, saved);
				setDraft(saved.settings);
			}
			if (!post) return null;
			const posted = await api.postDigest(space.id);
			client.setQueryData(key, posted);
			return posted;
		},
		onSuccess: (posted) => {
			if (posted?.skippedAt) setResult('Nothing changed. No model was called.');
			else close();
		},
		onError: () => void client.invalidateQueries({ queryKey: key }),
	});
	const clock = draft.mode === 'daily' || draft.mode === 'hours';
	return (
		<form className="flex min-h-0 flex-1 flex-col" onSubmit={(event) => { event.preventDefault(); save.mutate(false); }}>
			<div className="flex min-h-0 flex-col gap-5 overflow-y-auto px-4 py-4">
				<Dialog.Description className="text-body leading-relaxed text-(--text-2)">
					Post a summary here when channel work changes. See what landed, what’s ready for review and where someone needs your input.
				</Dialog.Description>
				<fieldset disabled={save.isPending} className="flex min-w-0 flex-col gap-2">
					<legend className="mb-2 text-small font-medium">Post a digest</legend>
					<div className="grid grid-cols-2 gap-1 rounded-control bg-(--bg-app) p-1 sm:flex">
						{DIGEST_MODES.map((mode) => (
							<label key={mode} className={cn('relative flex min-h-8 cursor-pointer items-center justify-center rounded-control px-2 text-center text-small outline-none has-focus-visible:shadow-(--focus) sm:grow', draft.mode === mode ? 'bg-(--bg-active) font-medium text-(--text)' : 'text-(--text-2) hover:bg-(--bg-hover)')}>
								<input type="radio" name="frequency" className="sr-only" checked={draft.mode === mode} onChange={() => setDraft({ ...draft, mode, timeZone: clock ? draft.timeZone : localTimeZone() })} />
								{labels[mode]}
							</label>
						))}
					</div>
					{clock ? <span className="text-small text-(--text-3)">{draft.timeZone}{!dirty && view.nextAt ? ` · Next check ${times(view.nextAt, draft.timeZone)}` : ''}</span> : null}
					{draft.mode === 'lands' ? <span className="text-small text-(--text-3)">Nearby completions, review requests and blockers are grouped into one update.</span> : null}
				</fieldset>
				<div className="flex flex-wrap items-center justify-between gap-2">
					<span className="text-small font-medium">Digest model</span>
					<div className="flex min-w-0 items-center gap-1" inert={save.isPending}>
						<ModelPicker height={28} value={{ model: draft.model ?? view.defaultModel, reasoning: null }} only={(model) => runsInBackground(model.id)} effort={false}
							onChange={({ model }) => { if (model) setDraft({ ...draft, model }); }} />
						{draft.model ? <IconBtn icon={RotateCcw} size="sm" label="Use default digest model" onClick={() => setDraft({ ...draft, model: null })} /> : null}
					</div>
				</div>
				<fieldset disabled={save.isPending} className="min-w-0">
					<legend className="mb-2 text-small font-medium">Channels to include</legend>
					<div className="flex flex-wrap gap-1.5">
						{active.map(({ id, name }) => (
							<button key={id} type="button" aria-pressed={include(id)} onClick={() => setDraft({ ...draft, excluded: include(id) ? [...draft.excluded, id] : draft.excluded.filter((item) => item !== id) })}
								className={cn('inline-flex min-h-7 max-w-full items-center gap-1 rounded-control px-2 text-small outline-none focus-visible:shadow-(--focus)', include(id) ? 'bg-(--accent-soft) text-(--accent-text)' : 'bg-(--bg-hover) text-(--text-3)')}>
								<Icon icon={Hash} size={12} /><span className="truncate">{name}</span>{include(id) ? <Icon icon={Check} size={12} /> : <span>· off</span>}
							</button>
						))}
					</div>
					<p className="mt-2 text-small text-(--text-3)">{empty ? 'Include at least one active channel to post a digest.' : 'New channels are included automatically. Archived and unassigned work stays out.'}</p>
				</fieldset>
				<div className="flex items-start gap-2 rounded-control bg-(--bg-hover) p-3 text-small leading-relaxed text-(--text-2)">
					<Icon icon={Clock} size={14} className="mt-0.5 shrink-0" />
					<span>Anton checks for changes first. If nothing changed, it skips the model call. Each digest counts toward project spend.</span>
				</div>
				{space.state !== 'active' ? <span className="text-small text-(--text-3)">Resume the project to post digests.</span> : null}
				{save.error || view.error ? <p className="text-small text-(--bad)" role="alert">{save.error?.message ?? view.error}</p> : null}
				{result && !dirty ? <p role="status" className="text-small text-(--text-2)">{result}</p> : null}
			</div>
			<footer className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-(--line) px-3 py-3">
				<Btn size="sm" variant="ghost" className="mr-auto" disabled={empty || save.isPending || space.state !== 'active'} onClick={() => save.mutate(true)}>
					{save.isPending && save.variables ? <Spinner /> : null}{dirty ? 'Save & post' : 'Post now'}
				</Btn>
				<Btn variant="ghost" size="sm" onClick={close}>{save.isPending ? 'Close' : 'Cancel'}</Btn>
				<Btn type="submit" size="sm" variant="primary" disabled={save.isPending || !dirty || (empty && draft.mode !== 'off')}>Save</Btn>
			</footer>
		</form>
	);
}

export function DigestButton({ space, channels, view }: { space: Space; channels: Channel[]; view: DigestView }) {
	const [container, setContainer] = useState<HTMLDivElement | null>(null);
	const [open, setOpen] = useState(false);
	const label = `Digest: ${labels[view.settings.mode]}`;
	return (
		<Dialog.Root open={open} onOpenChange={setOpen}>
			<Dialog.Trigger asChild>
				<button type="button" aria-label={label} title={label} className={cn('sg-btn sg-btn--ghost sg-btn--sm shrink-0 gap-1.5', view.error ? 'text-(--bad)' : view.settings.mode !== 'off' && 'text-(--accent-text)')}>
					<Icon icon={view.error ? CircleAlert : CalendarClock} size={14} />
					<span className="hidden @3xl/channel:inline">Digest</span>
				</button>
			</Dialog.Trigger>
			<Dialog.Portal>
				<Dialog.Overlay className="fixed inset-0 z-40 bg-(--bg-scrim)" />
				<Dialog.Content ref={setContainer} className="in-pop in-pop--modal fixed inset-x-0 top-[8dvh] z-50 mx-auto flex max-h-[84dvh] w-[calc(100%-2rem)] max-w-[540px] flex-col">
					<header className="flex items-center gap-2 border-b border-(--line) px-4 py-3">
						<Icon icon={CalendarClock} size={15} className="text-(--text-3)" />
						<Dialog.Title className="flex-1 text-body-lg font-medium">Project digest</Dialog.Title>
						<Dialog.Close asChild><IconBtn icon={X} size="sm" label="Close" /></Dialog.Close>
					</header>
					<FloatingLayerContainer.Provider value={container}>
						<DigestForm view={view} space={space} channels={channels} close={() => setOpen(false)} />
					</FloatingLayerContainer.Provider>
				</Dialog.Content>
			</Dialog.Portal>
		</Dialog.Root>
	);
}

const icons = { 'Needs you': CircleAlert, 'Ready for review': GitPullRequest, Landed: CircleCheck, Waiting: Clock, Progress: Waypoints };

function DigestCard({ post, spaceId, channels, threads }: { post: ProjectDigest; spaceId: string; channels: Channel[]; threads: Session[] }) {
	const name = useModelName();
	const projectOrigin = useThreadOrigin();
	return (
		<article aria-label="Project digest" className="overflow-hidden rounded-control border border-(--line) text-body">
			<header className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-(--line) px-3 py-2 text-small text-(--text-3)">
				<Icon icon={CalendarClock} size={14} className="text-(--accent-text)" />
				<strong className="font-medium text-(--text)">{post.manual ? 'Project digest' : 'Scheduled digest'}</strong>
				<time dateTime={new Date(post.at).toISOString()}>{times(post.at)}</time>
				<span className="ml-auto truncate">{name(post.model)} · {post.changes} {post.changes === 1 ? 'change' : 'changes'}</span>
			</header>
			<p className="px-3 pt-3 leading-relaxed break-words text-(--text)">{post.summary}</p>
			<div className="flex flex-col gap-3 p-3">
				{DIGEST_SECTIONS.map((section) => {
					const rows = post.items.filter((item) => item.section === section);
					if (!rows.length) return null;
					return (
						<section key={section}>
							<h3 className="mb-1 text-small font-medium text-(--text-3)">{section}</h3>
							{rows.map((item, index) => {
								const channel = channels.find((entry) => entry.id === item.channelId && !entry.archivedAt);
								const thread = threads.find((entry) => entry.id === item.threadId);
								const contents = <>{item.title} <span className="text-small text-(--text-3)">{item.detail}</span></>;
								return (
									<div key={index} className="flex min-w-0 items-start gap-2 py-1">
										<Icon icon={icons[section]} size={13} className={cn('mt-1 shrink-0', section === 'Needs you' ? 'text-(--warn)' : section === 'Landed' ? 'text-(--ok)' : 'text-(--text-3)')} />
										<div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
											{thread ? <Link className="hover:underline" to="/projects/$spaceId/threads/$threadId" params={{ spaceId, threadId: thread.id }} state={{ projectOrigin }}>{contents}</Link> : contents}
										</div>
										{channel ? <Link to="/projects/$spaceId" params={{ spaceId }} search={{ view: 'channels', channel: channel.id }} className="max-w-[36%] truncate rounded-control bg-(--bg-hover) px-1.5 py-0.5 text-small text-(--text-2) hover:text-(--accent-text)">#{channel.name}</Link> : <span className="max-w-[36%] truncate text-small text-(--text-3)">#{item.channel}</span>}
									</div>
								);
							})}
						</section>
					);
				})}
				{post.changes > post.items.length ? <span className="text-small text-(--text-3)">Showing {post.items.length} of {post.changes} changes, decisions first.</span> : null}
			</div>
		</article>
	);
}

export function DigestPosts({ view, ...props }: { view: DigestView; spaceId: string; channels: Channel[]; threads: Session[] }) {
	const [latest, ...previous] = view.posts;
	return (
		<div className="flex flex-col gap-2 empty:hidden">
			{previous.length ? <details>
				<summary className="flex cursor-pointer items-center gap-1 text-small text-(--text-3) hover:text-(--text)"><Icon icon={ChevronDown} size={12} />Earlier digests ({previous.length})</summary>
				<div className="mt-2 flex flex-col gap-2">{previous.map((post) => <DigestCard key={post.at} post={post} {...props} />)}</div>
			</details> : null}
			{latest ? <DigestCard post={latest} {...props} /> : null}
			{view.error ? <p role="alert" className="text-small text-(--bad)">{view.error}</p> : view.skippedAt ? <p className="text-small text-(--text-3)">No digest at {times(view.skippedAt)}. Nothing changed, so no model was called.</p> : null}
		</div>
	);
}
