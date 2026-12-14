import { useNavigate, useSearch } from '@tanstack/react-router';
import { Dialog } from 'radix-ui';
import { useRef, useState } from 'react';
import { Btn, Icon, IconBtn } from '@/components/kit/signal';
import { MarkTile } from '@/components/marks/brand-marks';
import { ArrowUpRight, Check, ChevronLeft, ChevronRight, Copy, X } from '@/lib/icons';
import { CollectionArt } from './connector-art';
import { ConnectorRow, type MarketApp } from './connector-market';

const collections = [
	{
		art: 'release', title: 'Ship a release', apps: ['github', 'linear', 'vercel'],
		prompt: 'Check what merged on GitHub since the last release, match the changes to Linear issues and check the latest Vercel deployment.',
	},
	{
		art: 'week', title: 'Plan the week', apps: ['googlecalendar', 'gmail', 'notion'],
		prompt: 'Review my upcoming meetings and unread email. Turn the action items into a weekly plan in Notion.',
	},
	{
		art: 'design', title: 'Review a design', apps: ['figma', 'slack', 'linear'],
		prompt: 'Compare the open comments in Figma with feedback in Slack. List anything that still needs a Linear issue.',
	},
	{
		art: 'bugs', title: 'Triage bugs', apps: ['sentry', 'github', 'slack'],
		prompt: 'Find the most frequent Sentry error, check recent changes on GitHub and draft an update for Slack.',
	},
] as const;

function Collection({ collection, apps }: { collection: typeof collections[number]; apps: MarketApp[] }) {
	const { title, art, prompt } = collection;
	const navigate = useNavigate();
	const search = useSearch({ strict: false });
	const [copy, setCopy] = useState<'idle' | 'copied' | 'failed'>('idle');
	function show(open: boolean) {
		setCopy('idle');
		void navigate({ to: '/settings/$section', params: { section: 'connectors' }, search: { ...search, collection: open ? art : undefined }, replace: true });
	}
	async function copyPrompt() {
		try {
			await navigator.clipboard.writeText(prompt);
			setCopy('copied');
		} catch {
			setCopy('failed');
		}
	}
	return (
		<Dialog.Root open={search.collection === art} onOpenChange={show}>
			<Dialog.Trigger className="connector-art connector-poster flex snap-start flex-col items-start justify-end gap-2 rounded-dialog p-3.5 text-left outline-none focus-visible:shadow-(--focus-inset)">
				<CollectionArt name={art} />
				<span className="flex -space-x-1">
					{apps.map((app) => <MarkTile key={app.key} mark={app.mark} size={26} className="border-2 border-(--bg-surface)" />)}
				</span>
				<span className="flex w-full items-center justify-between gap-1 text-h3 font-semibold tracking-tight @3xl/settings:text-h2">
					{title}<Icon icon={ArrowUpRight} size={17} />
				</span>
			</Dialog.Trigger>
			<Dialog.Portal>
				<Dialog.Overlay className="fixed inset-0 z-50 grid place-items-center bg-(--bg-scrim) p-3">
					<Dialog.Content className="in-pop in-pop--modal max-h-[90dvh] w-full max-w-[510px] overflow-y-auto p-5 outline-none">
						<div className="mb-3 flex items-center justify-between">
							<Dialog.Title className="text-h2 font-semibold">{title}</Dialog.Title>
							<Dialog.Close asChild><IconBtn icon={X} label="Close collection" /></Dialog.Close>
						</div>
						<div className="connector-art aspect-[2.4] rounded-dialog"><CollectionArt name={art} detail /></div>
						<h3 className="mt-4 mb-1 text-body font-semibold">Try this task</h3>
						<Dialog.Description className="select-text text-body leading-5 text-(--text-2)">{prompt}</Dialog.Description>
						<h3 className="mt-4 text-body font-semibold">Connect individually</h3>
						<div className="flex flex-col gap-0.5">{apps.map((app) => <ConnectorRow key={app.key} app={app} />)}</div>
						{copy === 'failed' && <p role="alert" className="text-small text-(--bad)">Couldn’t copy. Select the prompt above and copy it manually.</p>}
						<div className="mt-4 flex justify-end gap-2">
							<Btn icon={copy === 'copied' ? Check : Copy} onClick={() => void copyPrompt()} aria-live="polite">{copy === 'copied' ? 'Copied' : 'Copy prompt'}</Btn>
							<Dialog.Close asChild><Btn variant="primary">Done</Btn></Dialog.Close>
						</div>
					</Dialog.Content>
				</Dialog.Overlay>
			</Dialog.Portal>
		</Dialog.Root>
	);
}

export function ConnectorCollections({ apps }: { apps: Map<string, MarketApp> }) {
	const reel = useRef<HTMLDivElement>(null);
	const available = collections.filter((collection) => collection.apps.every((id) => apps.has(id)));
	function move(direction: number) {
		const el = reel.current;
		if (!el || el.children.length < 2) return;
		const end = el.scrollWidth - el.clientWidth;
		const stride = el.children[1].getBoundingClientRect().left - el.children[0].getBoundingClientRect().left;
		const next = el.scrollLeft + direction * stride;
		el.scrollTo({ left: direction > 0 && el.scrollLeft >= end - 1 ? 0 : direction < 0 && el.scrollLeft <= 1 ? end : next });
	}
	return (
		<section aria-label="Collections">
			<div className="mb-3 flex items-center justify-between">
				<h2 className="text-body-lg font-semibold">Collections</h2>
				<div className={available.length <= 3 ? 'flex gap-1 @2xl/settings:hidden' : 'flex gap-1'}>
					<IconBtn className="rounded-full border border-(--line-strong)" icon={ChevronLeft} label="Previous collection" onClick={() => move(-1)} />
					<IconBtn className="rounded-full border border-(--line-strong)" icon={ChevronRight} label="Next collection" onClick={() => move(1)} />
				</div>
			</div>
			<div ref={reel} data-noscrollbar className="grid snap-x snap-mandatory auto-cols-[79%] grid-flow-col gap-3 overflow-x-auto motion-safe:scroll-smooth @sm/settings:auto-cols-[46%] @2xl/settings:auto-cols-[calc((100%-1.5rem)/3)]">
				{available.map((collection) => <Collection key={collection.art} collection={collection} apps={collection.apps.map((id) => apps.get(id)!)} />)}
			</div>
		</section>
	);
}
