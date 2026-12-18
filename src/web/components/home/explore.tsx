import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { ArtifactThumb } from '@/components/content/artifact-thumb';
import { Segmented, SegmentedItem } from '@/components/kit/instrument';
import { Btn, Icon, Spinner } from '@/components/kit/signal';
import { api } from '@/lib/api';
import { categoryInfo, categoryOf, extensionOf } from '@/lib/artifacts';
import { age } from '@/lib/format';
import { ChartColumn, Code, FileText, Globe, LayoutGrid, Palette, Rows3, Waypoints } from '@/lib/icons';
import { openViewer } from '@/lib/viewer';
import { Heading } from './parts';
import { TemplateCard, TemplateMenu, type TemplateProps, TemplateRow } from './templates';

const scratch = [
	{ label: 'Code', icon: Code, prompt: 'Write code to ' },
	{ label: 'Web app', icon: Globe, prompt: 'Build a web app that ' },
	{ label: 'Design', icon: Palette, prompt: 'Design a mockup for ' },
	{ label: 'Document', icon: FileText, prompt: 'Write a document about ' },
	{ label: 'Diagram', icon: Waypoints, prompt: 'Draw a diagram of ' },
	{ label: 'Data', icon: ChartColumn, prompt: 'Analyze the data in ' },
];

function FileCover({ path }: { path: string }) {
	const info = categoryInfo(categoryOf(path));
	const video = info.key === 'video';
	return (
		<span className={`absolute inset-0 flex items-center justify-center ${info.tone}`}>
			<span className="absolute inset-0 bg-current opacity-10" />
			<span className={`relative flex flex-col items-center justify-center gap-2 rounded-card bg-(--bg-surface) shadow-(--sh-2) ${video ? 'h-[66%] w-[70%]' : 'h-[76%] w-[38%] -rotate-6'}`}>
				{video && <span className="absolute inset-x-3 inset-y-2 border-y-4 border-dotted border-(--line-strong)" />}
				<Icon icon={info.icon} size={25} />
				<span className="max-w-full truncate px-2 font-mono text-nano text-(--text-2)">{extensionOf(path)}</span>
			</span>
		</span>
	);
}

function RecentArtifacts() {
	const [list, setList] = useState(false);
	const query = useQuery({ queryKey: ['artifacts'], queryFn: api.artifacts });
	const recent = query.data?.artifacts.slice(0, 4) ?? [];
	return (
		<section>
			<Heading title="Recent artifacts">
				{recent.length > 0 && (
					<Segmented label="Artifact layout" role="radiogroup">
						<SegmentedItem role="radio" size="sm" on={!list} onClick={() => setList(false)} title="Grid">
							<Icon icon={LayoutGrid} size={14} /><span className="sr-only">Grid</span>
						</SegmentedItem>
						<SegmentedItem role="radio" size="sm" on={list} onClick={() => setList(true)} title="List">
							<Icon icon={Rows3} size={14} /><span className="sr-only">List</span>
						</SegmentedItem>
					</Segmented>
				)}
			</Heading>
			{query.isPending ? <Spinner tone="neutral" /> : !query.data ? (
				<div className="flex items-center gap-2 text-small text-(--text-2)">Couldn’t load artifacts. <Btn size="sm" onClick={() => void query.refetch()}>Try again</Btn></div>
			) : !recent.length ? (
				<p className="text-body text-(--text-3)">Files Anton creates for you will appear here.</p>
			) : (
				<div className={list ? 'flex flex-col gap-1' : 'grid grid-cols-2 gap-3 @min-[680px]:grid-cols-4'}>
					{recent.map((item) => (
						<button type="button" key={`${item.sessionId}:${item.path}`} title={item.title} onClick={() => openViewer(item, recent, null)}
							className={`flex min-w-0 gap-2 rounded-card text-left outline-none focus-visible:shadow-(--focus) ${list ? 'items-center p-1.5 hover:bg-(--bg-hover)' : 'group flex-col'}`}>
							<div aria-hidden className={`overflow-hidden rounded-card border border-(--line) group-hover:border-(--line-strong) ${list ? 'w-20 shrink-0' : 'w-full'}`}>
								<ArtifactThumb artifact={item} fallback={list ? undefined : <FileCover path={item.path} />} />
							</div>
							<span className="min-w-0 max-w-full">
								<span className="block truncate text-body font-medium">{item.title}</span>
								<span className="block truncate text-small text-(--text-3)">{categoryInfo(categoryOf(item.path)).one} · {age(new Date(item.mtimeMs).toISOString())}</span>
							</span>
						</button>
					))}
				</div>
			)}
		</section>
	);
}

export default function Explore(props: TemplateProps) {
	return (
		<div className="@container flex flex-col gap-8">
			<section>
				<Heading title="Start with a template"><TemplateMenu {...props} /></Heading>
				<div className="grid grid-cols-1 gap-3 @min-[560px]:grid-cols-2 @min-[780px]:auto-rows-[128px] @min-[780px]:grid-cols-[1.42fr_1fr]">
					<TemplateCard name="app" feature {...props} />
					<TemplateCard name="notes" {...props} />
					<TemplateCard name="map" {...props} />
				</div>
			</section>
			<section>
				<Heading title="Start from scratch" />
				<div className="grid grid-cols-3 gap-2 @min-[720px]:grid-cols-6 @min-[880px]:gap-3">
					{scratch.map(({ label, icon, prompt }) => (
						<button key={label} type="button" onClick={() => props.onPick(prompt)} className="in-card min-h-14 items-center justify-center gap-1.5 font-medium outline-none hover:bg-(--bg-hover) focus-visible:shadow-(--focus) @min-[440px]:flex-row">
							<Icon icon={icon} size={18} className="text-(--text-2)" />{label}
						</button>
					))}
				</div>
			</section>
			<RecentArtifacts />
			<section>
				<Heading title="More templates" />
				<TemplateRow names={['review', 'checks', 'profile']} {...props} />
			</section>
		</div>
	);
}
