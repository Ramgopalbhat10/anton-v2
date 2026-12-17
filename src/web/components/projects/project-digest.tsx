import { Link } from '@tanstack/react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Dialog } from 'radix-ui';
import { useRef, useState } from 'react';
import { runsInBackground } from '../../../core/background-gateways';
import { DIGEST_MODES, DIGEST_SECTIONS, type DigestItem, type DigestMode, type DigestSettings, type DigestView, type ProjectDigest } from '../../../core/project-digest';
import { localTimeZone } from '../../../core/schedule';
import { ModelPicker } from '@/components/composer/model-picker';
import { InlineLinks, InlineMarkdown } from '@/components/content/markdown';
import { Btn, FloatingLayerContainer, Icon, IconBtn, Spinner } from '@/components/kit/signal';
import { PrStatus, prTone } from '@/components/marks/pr-status';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { api } from '@/lib/api';
import type { Channel, Space } from '@/lib/api/spaces';
import type { Session } from '@/lib/api/sessions';
import { ArrowUpRight, CalendarClock, Check, CheckSquare, ChevronDown, Circle, CircleAlert, CircleCheck, CircleDot, CircleX, Clock, GitMerge, GitPullRequest, Hash, type IconComponent, ListChecks, MessageCircleQuestion, MessageCircleReply, RotateCcw, Waypoints, X } from '@/lib/icons';
import { useModelName } from '@/lib/models';
import { cn } from '@/lib/utils';
import { readMarkdown } from './project-feed';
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

const statuses = new Map<string, [IconComponent, string?]>([
	['Checks passed', [CircleCheck, prTone('passed')]],
	['Checks failed', [CircleX, prTone('failing')]],
	['Merge conflict', [CircleAlert, prTone('conflicts')]],
	['Review requested', [GitPullRequest]],
	['Merged', [GitMerge, prTone('merged')]],
	['Resolved', [CircleCheck, 'var(--ok)']],
	['Approve the plan', [ListChecks, 'var(--warn)']],
	['Waiting for a reply', [MessageCircleQuestion, 'var(--warn)']],
	['Queued', [Clock]],
	['Working', [Waypoints, 'var(--accent-text)']],
	['Landing', [GitMerge]],
	['Replied', [MessageCircleReply]],
	['To-do completed', [CheckSquare, 'var(--ok)']],
	['To do', [Circle]],
	['In progress', [CircleDot, 'var(--accent-text)']],
]);

function DigestStatus({ label, status: [icon, color] }: { label: string; status: [IconComponent, string?] }) {
	const [open, setOpen] = useState(false);
	const wasOpen = useRef(false);
	return (
		<Tooltip open={open} onOpenChange={setOpen}>
			<TooltipTrigger asChild>
				<button type="button" aria-label={label} className="inline-flex size-5 shrink-0 items-center justify-center rounded-mark text-(--text-3) focus-visible:shadow-(--focus)"
					onPointerDown={() => { wasOpen.current = open; }} onKeyDown={() => { wasOpen.current = open; }}
					onClick={(event) => { event.preventDefault(); setOpen(!wasOpen.current); }}>
					<Icon icon={icon} size={14} style={{ color }} />
				</button>
			</TooltipTrigger>
			<TooltipContent align="start">{label}</TooltipContent>
		</Tooltip>
	);
}

function ChannelChip({ spaceId, channel }: { spaceId: string; channel: Channel }) {
	return (
		<Link to="/projects/$spaceId" params={{ spaceId }} search={{ view: 'channels', channel: channel.id }}
			className="inline-block max-w-full truncate rounded-control bg-(--bg-hover) px-1.5 align-middle text-small leading-5 text-(--text-2) no-underline hover:text-(--accent-text) focus-visible:shadow-(--focus)">
			#{channel.name}
		</Link>
	);
}

const githubPull = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/(\d+)\/?$/i;

// Older digests name PRs and channels in prose. Never guess between repositories with the same PR number.
function linkMentions(source: string, channelRefs: Map<string, string | null>, prRefs: Map<string, string | null>, rowUrl?: string) {
	if ((!channelRefs.size && !prRefs.size) || !source.includes('#')) return source;
	const rowNumber = rowUrl && githubPull.exec(rowUrl)?.[1];
	const names = [...new Set([...channelRefs.keys(), ...prRefs.keys()])].sort((a, b) => b.length - a.length).map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
	const mention = new RegExp(`(?<![\\p{L}\\p{N}_/])(PR\\s+)?#(${names.join('|')})(?![\\p{L}\\p{N}_-]|\\.[\\p{L}\\p{N}_])`, 'giu');
	let text = source;
	for (const { value, start } of readMarkdown(source).prose.slice().reverse()) {
		const linked = value.replace(mention, (label, pr: string | undefined, name: string) => {
			const key = name.toLowerCase();
			const row = name === rowNumber;
			if (!pr && channelRefs.has(key) && (prRefs.has(name) || row)) return label;
			const href = pr ? (row ? rowUrl : prRefs.get(name)) : row ? rowUrl : prRefs.get(name) ?? channelRefs.get(key);
			return href ? `[${label.replace(/[[\]\\]/g, '\\$&')}](${href})` : label;
		});
		text = text.slice(0, start) + linked + text.slice(start + value.length);
	}
	return text;
}

type DigestProps = { post: ProjectDigest; spaceId: string; channels: Channel[]; threads: Session[] };

function digestLinks({ post, spaceId, channels, threads }: DigestProps) {
	const channelRefs = new Map<string, string | null>();
	const prRefs = new Map<string, string | null>();
	const pulls = new Map<DigestItem, string>();
	const channelRef = (name: string, href: string) => channelRefs.set(name, channelRefs.has(name) && channelRefs.get(name) !== href ? null : href);
	for (const item of post.items) {
		const channel = channels.find((entry) => entry.id === item.channelId && !entry.archivedAt);
		if (channel) channelRef(item.channel.toLowerCase(), `#channel-${channel.id}`);
		const url = item.prUrl === undefined ? threads.find((thread) => thread.id === item.threadId)?.prUrl : item.prUrl;
		if (!url) continue;
		const number = githubPull.exec(url)?.[1];
		if (!number) continue;
		pulls.set(item, url);
		prRefs.set(number, prRefs.has(number) && prRefs.get(number) !== url ? null : url);
	}
	for (const channel of channels) {
		if (channel.archivedAt) continue;
		const name = channel.name.toLowerCase();
		const href = `#channel-${channel.id}`;
		channelRef(name, href);
	}
	const chips: InlineLinks = (href) => {
		if (githubPull.test(href)) {
			const thread = threads.find((entry) => entry.prUrl === href) ?? { prUrl: href, pullRequest: null };
			return <PrStatus thread={thread} link showConflicts={false} showFailing={false} className="h-5 align-middle text-small no-underline" />;
		}
		const channel = channels.find((entry) => !entry.archivedAt && href === `#channel-${entry.id}`);
		return channel ? <ChannelChip spaceId={spaceId} channel={channel} /> : null;
	};
	return { chips, format: (text: string, item?: DigestItem) => linkMentions(text, channelRefs, prRefs, item && pulls.get(item)) };
}

const inlineSafe = (text: string) => {
	const md = readMarkdown(text);
	return md.shape.join() === 'paragraph' && !md.media;
};

function DigestTitle({ raw, text, thread, spaceId }: { raw: string; text: string; thread?: Session; spaceId: string }) {
	const projectOrigin = useThreadOrigin();
	const linked = inlineSafe(raw) && readMarkdown(text).links.length > 0;
	if (!thread) return linked ? <InlineMarkdown text={text} /> : raw;
	// A title with its own links needs a sibling thread target, not an enclosing anchor.
	return (
		<div className="relative">
			{linked ? <InlineMarkdown text={text} className="[&_a]:relative [&_a]:z-10" /> : null}
			<Link to="/projects/$spaceId/threads/$threadId" params={{ spaceId, threadId: thread.id }} state={{ projectOrigin }}
				aria-label={linked ? `Open thread: ${thread.title}` : undefined}
				className={linked ? 'ml-1 text-(--text-3) after:absolute after:inset-0 hover:text-(--accent-text) focus-visible:after:shadow-(--focus)' : 'hover:underline'}>
				{linked ? <Icon icon={ArrowUpRight} size={13} className="inline" /> : raw}
			</Link>
		</div>
	);
}

function DigestCard(props: DigestProps) {
	const { post, spaceId, channels, threads } = props;
	const name = useModelName();
	const { chips, format } = digestLinks(props);
	const card = (
		<article aria-label="Project digest" className="overflow-hidden rounded-control border border-(--line) text-body">
			<header className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-(--line) px-3 py-2 text-small text-(--text-3)">
				<Icon icon={CalendarClock} size={14} className="text-(--accent-text)" />
				<strong className="font-medium text-(--text)">{post.manual ? 'Project digest' : 'Scheduled digest'}</strong>
				<time dateTime={new Date(post.at).toISOString()}>{times(post.at)}</time>
				<span className="ml-auto truncate">{name(post.model)} · {post.changes} {post.changes === 1 ? 'change' : 'changes'}</span>
			</header>
			<p className="px-3 pt-3 leading-relaxed text-(--text) [overflow-wrap:anywhere]">
				<InlineMarkdown text={format(post.summary)} />
			</p>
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
								const status = statuses.get(item.detail);
								return (
									<div key={index} className="flex min-w-0 items-start gap-2 py-1">
										{status ? <DigestStatus label={item.detail} status={status} /> : <Icon icon={CircleAlert} size={14} className="mx-[3px] mt-[3px] text-(--warn)" />}
										<div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
											<DigestTitle raw={item.title} text={format(item.title, item)} thread={thread} spaceId={spaceId} />
											{!status ? <span className="block text-small text-(--text-3)">{inlineSafe(item.detail) ? <InlineMarkdown text={format(item.detail, item)} /> : item.detail}</span> : null}
										</div>
										<div className="flex max-w-[36%]">{channel ? <ChannelChip spaceId={spaceId} channel={channel} /> : <span className="truncate text-small text-(--text-3)">#{item.channel}</span>}</div>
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
	return <InlineLinks.Provider value={chips}>{card}</InlineLinks.Provider>;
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
