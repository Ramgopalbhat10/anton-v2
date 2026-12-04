import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { Cloud, FileStack, Paperclip, Plug, Plus, Search, Server, Settings2, TriangleAlert } from '@/lib/icons';
import { memo, useRef, useState } from 'react';
import type { Attachments } from '@/components/composer/attachments';
import { GMAIL, MarkTile, useComposioMark } from '@/components/marks/brand-marks';
import { Icon, IconBtn, Menu, MenuContent, MenuGroup, MenuItem, MenuLabel, MenuSeparator, MenuSub, MenuSubContent, MenuSubTrigger, MenuTrigger } from '@/components/kit/signal';
import { api } from '@/lib/api';
import { type Artifact, outputUrl } from '@/lib/api/outputs';
import type { RunOn } from '@/lib/api/sessions';
import { categoryInfo, categoryOf } from '@/lib/artifacts';
import { catalogEntryFor, composioEntryFor } from '@/lib/connector-catalog';
import { type ConnectorItem, connectorItems, setConnectorOn } from '@/lib/connectors';
import { age } from '@/lib/format';
import { cn } from '@/lib/utils';
import { liveStaleTime } from '@/lib/live-updates';

function RowSwitch({ on }: { on: boolean }) {
	return (
		<span aria-hidden className={cn('relative inline-flex h-4 w-7 shrink-0 rounded-full transition-colors duration-(--t-fast)', on ? 'bg-(--accent)' : 'bg-(--track)')}>
			<span className={cn('absolute top-0.5 size-3 rounded-full bg-white transition-transform duration-(--t-fast)', on ? 'translate-x-3.5' : 'translate-x-0.5')} />
		</span>
	);
}

function ConnectorRow({ item, onPick }: { item: ConnectorItem; onPick: (item: ConnectorItem) => void }) {
	const composio = item.kind === 'composio' ? item.account : undefined;
	const composioUrl = composio ? composio.appUrl || composioEntryFor(composio.toolkit)?.url || '' : '';
	const url = item.kind === 'mcp' ? item.server.url : composioUrl;
	const composioMark = useComposioMark(composio?.logo || undefined, url, composio?.name ?? '');
	const mark = item.kind === 'mailbox' ? GMAIL : composioMark;
	const waiting = item.state === 'needs-sign-in';
	// A server from the catalog goes by its product's name; one added by address, by the name it was given.
	const entry = item.kind === 'mcp' ? catalogEntryFor(item.server.url) : undefined;
	const name = entry?.id === item.name ? entry.name : item.name;
	return (
		<MenuItem
			role={waiting ? 'menuitem' : 'menuitemcheckbox'}
			aria-checked={waiting ? undefined : item.state === 'on'}
			title={waiting ? `${item.name} needs you to sign in again` : undefined}
			// A switch keeps the menu open, so several can be flipped in a row.
			onSelect={(event) => {
				if (!waiting) event.preventDefault();
				onPick(item);
			}}
			hint={waiting ? <Icon icon={TriangleAlert} size={13} className="text-(--warn)" /> : <RowSwitch on={item.state === 'on'} />}
		>
			<span className="flex min-w-0 items-center gap-2">
				<MarkTile mark={mark} size={18} className="rounded-control" />
				<span className={cn('truncate', item.kind === 'mcp' && name === item.name && 'text-body')}>{name}</span>
			</span>
		</MenuItem>
	);
}

/** Where a task's commands run, chosen per task; `locked` says why it cannot change now. */
export type RunChoice = { value: RunOn; onChange: (next: RunOn) => void; locked?: string | null; note?: string | null };

export const RUN_ON_PROVIDERS: Record<string, string> = { modal: 'Modal', docker: 'Docker', local: 'a folder' };
export const RUN_ON_NOTE = "This server runs the task's commands in a folder on the machine Anton runs on, from its address. It is not isolated from that machine, so keep it for tasks you trust.";

function RunOnMenu({ run }: { run: RunChoice }) {
	const runners = useQuery({ queryKey: ['runners'], queryFn: api.runners, staleTime: 5 * 60_000 });
	// Only where this server is a place of its own: a server whose sandbox is a local folder already runs everything here.
	if (!runners.data?.host) return null;
	const sandbox = RUN_ON_PROVIDERS[runners.data.sandbox] ?? runners.data.sandbox;
	const pick = (next: RunOn) => {
		if (next !== run.value && !run.locked) run.onChange(next);
	};
	return (
		<MenuSub>
			<MenuSubTrigger icon={run.value === 'host' ? Server : Cloud} hint={run.value === 'host' ? 'This server' : 'Sandbox'}>
				Run on
			</MenuSubTrigger>
			<MenuSubContent className="w-[260px]">
				<MenuItem role="menuitemradio" aria-checked={run.value === 'sandbox'} checked={run.value === 'sandbox'} icon={Cloud} disabled={Boolean(run.locked)} onSelect={() => pick('sandbox')}>
					Sandbox <span className="text-(--text-3)">· {sandbox}</span>
				</MenuItem>
				<MenuItem role="menuitemradio" aria-checked={run.value === 'host'} checked={run.value === 'host'} icon={Server} disabled={Boolean(run.locked)} onSelect={() => pick('host')}>
					This server
				</MenuItem>
				<MenuSeparator />
				<p className="m-0 px-2 pt-0.5 pb-1 text-micro leading-[15px] text-pretty text-(--text-3)">
					{run.locked ?? run.note ?? RUN_ON_NOTE}
				</p>
			</MenuSubContent>
		</MenuSub>
	);
}

/** The most each group lists; a search finds the rest, and the Artifacts page has them all. */
const ARTIFACTS_SHOWN = 30;

const matchesQuery = (artifact: Artifact, query: string) => `${artifact.title} ${artifact.path} ${artifact.task.title}`.toLowerCase().includes(query);

function forContext(artifacts: Artifact[], query: string) {
	const needle = query.trim().toLowerCase();
	const found = needle ? artifacts.filter((item) => matchesQuery(item, needle)) : artifacts;
	return { added: found.filter((item) => item.added).slice(0, ARTIFACTS_SHOWN), made: found.filter((item) => !item.added).slice(0, ARTIFACTS_SHOWN) };
}

const sizeText = (bytes: number) => (bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);

function ArtifactRow({ artifact, added, onAdd }: { artifact: Artifact; added: boolean; onAdd: (artifact: Artifact) => void }) {
	const info = categoryInfo(categoryOf(artifact.path));
	const detail = artifact.added ? sizeText(artifact.size) : artifact.task.title;
	return (
		<MenuItem
			checked={added}
			className="h-auto! items-start py-1.5"
			// Stays open, so several can be added in a row.
			onSelect={(event) => {
				event.preventDefault();
				onAdd(artifact);
			}}
		>
			<span className="flex min-w-0 items-start gap-2">
				<Icon icon={info.icon} size={14} className={cn('mt-0.5 shrink-0', info.tone)} />
				<span className="flex min-w-0 flex-col gap-0.5">
					<span className="truncate text-body leading-[17px]">{artifact.title}</span>
					<span className="truncate text-micro leading-[14px] text-(--text-3)">
						{detail} · {age(new Date(artifact.mtimeMs).toISOString())}
					</span>
				</span>
			</span>
		</MenuItem>
	);
}

function ArtifactsMenu({ attachments }: { attachments: Attachments }) {
	const [open, setOpen] = useState(false);
	const [query, setQuery] = useState('');
	const [problem, setProblem] = useState<string | null>(null);
	const [added, setAdded] = useState<Set<string>>(new Set());
	const artifacts = useQuery({ queryKey: ['artifacts'], queryFn: api.artifacts, enabled: open, staleTime: (query) => liveStaleTime(query, 30_000) });
	const all = artifacts.data?.artifacts ?? [];
	const groups = forContext(all, query);
	const keyOf = (artifact: Artifact) => `${artifact.sessionId}\n${artifact.path}`;
	const add = async (artifact: Artifact) => {
		setProblem(null);
		try {
			const response = await fetch(outputUrl(artifact.sessionId, artifact.path));
			if (!response.ok) throw new Error(`${artifact.title} could not be read`);
			const blob = await response.blob();
			const name = artifact.path.split('/').pop() || artifact.title;
			await attachments.attach([new File([blob], name, { type: blob.type })]);
			setAdded((current) => new Set(current).add(keyOf(artifact)));
		} catch (error) {
			setProblem(error instanceof Error ? error.message : String(error));
		}
	};
	const note = (text: string) => <p className="m-0 px-2 py-1.5 text-small leading-[16px] text-pretty text-(--text-3)">{text}</p>;
	return (
		<MenuSub
			open={open}
			onOpenChange={(next) => {
				setOpen(next);
				if (!next) setQuery('');
			}}
		>
			<MenuSubTrigger icon={FileStack} disabled={attachments.full}>
				From Artifacts
			</MenuSubTrigger>
			<MenuSubContent className="max-h-[min(420px,var(--radix-dropdown-menu-content-available-height))] w-[320px] gap-0 overflow-hidden p-0">
				{all.length > 8 ? (
					<div className="flex items-center gap-2 border-b border-(--line) px-3 py-2">
						<Icon icon={Search} size={13} className="shrink-0 text-(--text-3)" />
						<input
							value={query}
							onChange={(event) => setQuery(event.target.value)}
							// The menu's own keys (typeahead, arrows, Escape) stay out of the field.
							onKeyDown={(event) => {
								if (event.key !== 'ArrowDown' && event.key !== 'Escape') event.stopPropagation();
							}}
							placeholder="Search files"
							aria-label="Search artifacts"
							className="min-w-0 flex-1 border-0 bg-transparent p-0 text-body text-(--text) outline-none placeholder:text-(--text-4)"
						/>
					</div>
				) : null}
				<div className="min-h-0 flex-1 overflow-y-auto p-1.5">
					{artifacts.isPending ? note('Loading…') : null}
					{artifacts.isSuccess && !all.length ? note("Nothing yet. Add files on the Artifacts page, such as a skill's SKILL.md.") : null}
					{artifacts.isSuccess && all.length > 0 && !groups.added.length && !groups.made.length ? note(`No file matches "${query.trim()}".`) : null}
					{groups.added.length ? (
						<MenuGroup>
							<MenuLabel>Added by you</MenuLabel>
							{groups.added.map((artifact) => (
								<ArtifactRow key={keyOf(artifact)} artifact={artifact} added={added.has(keyOf(artifact))} onAdd={(item) => void add(item)} />
							))}
						</MenuGroup>
					) : null}
					{groups.added.length && groups.made.length ? <MenuSeparator /> : null}
					{groups.made.length ? (
						<MenuGroup>
							<MenuLabel>From tasks</MenuLabel>
							{groups.made.map((artifact) => (
								<ArtifactRow key={keyOf(artifact)} artifact={artifact} added={added.has(keyOf(artifact))} onAdd={(item) => void add(item)} />
							))}
						</MenuGroup>
					) : null}
				</div>
				{problem ? <p className="m-0 border-t border-(--line) px-3 py-1.5 text-micro leading-[15px] text-(--bad)">{problem}</p> : null}
			</MenuSubContent>
		</MenuSub>
	);
}

/** A connector's switch is one state for every task; its tools load only when a task uses them, so flipping one never changes the cached prompt. */
export const ComposerPlus = memo(function ComposerPlus({ attachments, label = 'Attach files', side = 'top', run }: { attachments: Attachments; label?: string; side?: 'top' | 'bottom'; run?: RunChoice }) {
	const picker = useRef<HTMLInputElement>(null);
	const navigate = useNavigate();
	const queryClient = useQueryClient();
	const connectors = useQuery({ queryKey: ['connectors'], queryFn: api.connectors, staleTime: (query) => liveStaleTime(query, 30_000) });
	const items = connectorItems(connectors.data);
	const [problem, setProblem] = useState<string | null>(null);
	// Bumped each time the sub-menu closes, so a toggle that fails after the close cannot post its error into the next opening.
	const opening = useRef(0);
	const waiting = items.filter((item) => item.state === 'needs-sign-in').length;
	const on = items.filter((item) => item.state === 'on').length;
	const open = (search: { c?: string }) => void navigate({ to: '/settings/connectors/view', search });
	const pick = (item: ConnectorItem) => {
		if (item.state === 'needs-sign-in') return open({ c: item.key });
		setProblem(null);
		const at = opening.current;
		setConnectorOn(queryClient, item, item.state !== 'on').catch((error: unknown) => {
			if (opening.current === at) setProblem(error instanceof Error ? error.message : String(error));
		});
	};
	return (
		<>
			<input
				ref={picker}
				type="file"
				multiple
				hidden
				onChange={(event) => {
					void attachments.attach([...(event.target.files ?? [])]);
					event.target.value = '';
				}}
			/>
			<Menu>
				<MenuTrigger asChild>
					<IconBtn icon={Plus} size="sm" label="Add files and connectors" />
				</MenuTrigger>
				<MenuContent align="start" side={side} className="min-w-[220px]">
					<MenuItem icon={Paperclip} disabled={attachments.full} onSelect={() => picker.current?.click()}>
						{label}
					</MenuItem>
					<ArtifactsMenu attachments={attachments} />
					{run ? <RunOnMenu run={run} /> : null}
					<MenuSub
						onOpenChange={(open) => {
							if (!open) {
								opening.current += 1;
								setProblem(null);
							}
						}}
					>
						<MenuSubTrigger
							icon={Plug}
							hint={
								waiting ? (
									<span className="inline-flex items-center gap-1 text-(--warn)">
										<Icon icon={TriangleAlert} size={12} />
										{waiting}
									</span>
								) : on ? (
									`${on} on`
								) : undefined
							}
						>
							Connectors
						</MenuSubTrigger>
						<MenuSubContent className="max-h-[min(420px,var(--radix-dropdown-menu-content-available-height))] w-[260px] gap-0 overflow-hidden p-0">
							<div className="min-h-0 flex-1 overflow-y-auto p-1.5">
								<MenuItem icon={Plus} onSelect={() => void navigate({ to: '/settings/$section', params: { section: 'connectors' } })}>
									Add connector
								</MenuItem>
								<MenuItem icon={Settings2} onSelect={() => void navigate({ to: '/settings/$section', params: { section: 'connectors' } })}>
									Manage connectors
								</MenuItem>
								{items.length ? <MenuSeparator /> : null}
								{items.map((item) => (
									<ConnectorRow key={item.key} item={item} onPick={pick} />
								))}
							</div>
							<MenuSeparator />
							{problem ? (
								<p className="m-0 max-h-24 overflow-y-auto px-2 py-1.5 text-micro leading-[15px] text-pretty text-(--bad)">{problem}</p>
							) : null}
							<p className="m-0 px-2 pt-0.5 pb-1.5 text-micro leading-[15px] text-pretty text-(--text-3)">
								On for every task. Tools load only when a task uses them, so nothing is spent until then.
							</p>
						</MenuSubContent>
					</MenuSub>
				</MenuContent>
			</Menu>
		</>
	);
});
