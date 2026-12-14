import { useQuery } from '@tanstack/react-query';
import { Link, useCanGoBack, useNavigate, useRouter, useSearch } from '@tanstack/react-router';
import { ArrowLeft, Plus } from '@/lib/icons';
import { type ReactNode, useEffect, useState } from 'react';
import { Segmented, SegmentedItem } from '@/components/kit/instrument';
import { Btn, EmptyState, Icon, InfoTip, SearchField, Spinner } from '@/components/kit/signal';
import { GMAIL, imageMark, MCP, serverMark, useBrands } from '@/components/marks/brand-marks';
import { api } from '@/lib/api';
import type { ComposioToolkitHit, ConnectorsView } from '@/lib/api/connectors';
import { type CatalogEntry, catalogEntryFor, composioEntryFor, COMPOSIO_CATALOG, GMAIL_ENTRY, MCP_CATALOG } from '@/lib/connector-catalog';
import { type ConnectorItem, connectorItems, connectorKey } from '@/lib/connectors';
import { ConnectorCollections } from './connector-collections';
import { ConnectorFilters, Featured, type MarketApp, MarketSection } from './connector-market';
import { type Opened, Returned, useConnectors } from './connector-parts';
import { MailboxDetail } from './connector-mailbox';
import { CustomServer, OfferedServer, ServerDetail } from './connector-mcp';
import { ComposioDetail, entryForToolkit, OfferedComposio, OfferedComposioLookup } from './connector-composio';

function catalogEntry(item: ConnectorItem, entries: CatalogEntry[]) {
	switch (item.kind) {
		case 'mailbox': return GMAIL_ENTRY;
		case 'mcp': return catalogEntryFor(item.server.url);
		case 'composio': return entries.find((entry) => entry.id === item.account.toolkit);
	}
}

function categoryFor(entry: CatalogEntry | undefined, item?: ConnectorItem) {
	if (['googledrive', 'dropbox', 'box'].includes(entry?.id ?? '')) return 'Files';
	const category = entry?.category ?? (item?.kind === 'composio' ? item.account.category : '');
	switch (category) {
		case 'Developer tools': case 'Monitoring': case 'Databases': case 'Hosting': return 'Development';
		case 'Project management': case 'Docs and notes': return 'Productivity';
		case 'Email': return 'Communication';
		case 'CRM': case 'Payments': case 'Commerce': case 'Support': return 'Business';
		case 'Social': return 'Media';
		default: return category;
	}
}

export function useMarketApps(view: ConnectorsView | undefined, hits: ComposioToolkitHit[] = []) {
	const brands = useBrands();
	function app(entry?: CatalogEntry, item?: ConnectorItem): MarketApp {
		const account = item?.kind === 'composio' ? item.account : undefined;
		const url = item?.kind === 'mcp' ? item.server.url : account?.appUrl || entry?.url || '';
		const logo = account?.logo || entry?.logo;
		const mark = entry === GMAIL_ENTRY ? GMAIL : serverMark(url, brands);
		const name = item?.kind === 'mcp' && entry?.id !== item.name ? item.name : entry?.name ?? item?.name ?? 'Custom MCP server';
		const tagline = item?.kind === 'mailbox' ? item.account.email : account?.description;
		const add = !entry ? 'custom' : entry === GMAIL_ENTRY || MCP_CATALOG.includes(entry) ? entry.id : connectorKey.composio(entry.id);
		return {
			key: item?.key ?? add,
			open: item ? { c: item.key } : { add },
			item, entry, name,
			tagline: tagline || entry?.tagline || url || (item ? 'Composio' : 'Connect a remote server by HTTPS with OAuth or a token.'),
			category: categoryFor(entry, item),
			mark: mark === MCP && logo ? imageMark(name, logo) : mark,
		};
	}
	const entries = [...MCP_CATALOG, ...COMPOSIO_CATALOG];
	if (view?.mailboxes.some((mailbox) => mailbox.id === 'gmail')) entries.push(GMAIL_ENTRY);
	const saved = connectorItems(view).map((item) => app(catalogEntry(item, entries), item));
	// Composio can also supply native catalog apps. Prefer the native connection when both exist, but keep both in Yours.
	const catalog = entries.map((entry) =>
		saved.find((candidate) => candidate.entry === entry && candidate.item?.kind !== 'composio')
		?? saved.find((candidate) => candidate.key === connectorKey.composio(entry.id))
		?? app(entry),
	);
	const byId = new Map(entries.map((entry, index) => [entry.id, catalog[index]]));
	const connected = new Set(view?.composio.accounts.map((account) => account.toolkit));
	// A saved native account replaces its setup link, leaving room for the Composio alternative in search.
	const extra = hits.filter((hit) => !connected.has(hit.slug) && !byId.get(hit.slug)?.open.add).map((hit) => app(entryForToolkit(hit)));
	return { saved, catalog, byId, extra, custom: app() };
}

const popular = ['slack', 'notion', 'googledrive', 'vercel', 'googlecalendar', 'supabase'];

export function ConnectorsPage() {
	const connectors = useConnectors();
	const navigate = useNavigate();
	const search = useSearch({ strict: false });
	const yours = search.tab === 'installed';
	const [query, setQuery] = useState(search.q ?? '');
	const [category, setCategory] = useState('All');
	const words = query.trim().toLowerCase();
	const update = (installed: boolean, q: string) => {
		setQuery(q);
		if (installed !== yours || !q) setCategory('All');
		void navigate({
			to: '/settings/$section', params: { section: 'connectors' }, replace: true,
			search: { ...search, tab: installed ? 'installed' : 'discover', q: q || undefined, collection: undefined },
		});
	};
	const view = connectors.data;
	const [live, setLive] = useState('');
	useEffect(() => {
		const timer = setTimeout(() => setLive(words), 300);
		return () => clearTimeout(timer);
	}, [words]);
	const remote = !yours && Boolean(view?.composio.configured) && words.length >= 2;
	const found = useQuery({
		queryKey: ['composio-toolkits', live],
		queryFn: () => api.composioToolkits(live),
		enabled: remote && live === words,
		staleTime: 60_000,
	});
	const hits = remote && live === words ? (found.data?.toolkits ?? []) : [];
	const { saved, catalog, byId, extra, custom } = useMarketApps(view, hits);
	const matches = (app: MarketApp) => {
		if (category !== 'All' && category !== app.category) return false;
		const { entry, item } = app;
		if (!words || hits.some((hit) => hit.slug === entry?.id)) return true;
		const address = item?.kind === 'mcp' ? item.server.url : item?.kind === 'composio' ? item.account.toolkit : '';
		return [app.name, app.tagline, app.category, entry?.name, entry?.category, entry?.id, address]
			.some((value) => value?.toLowerCase().includes(words));
	};
	const discover = !yours && !words && category === 'All';
	const installed = saved.filter(matches);
	const attention = discover ? installed.filter((app) => app.item?.state === 'needs-sign-in') : [];
	const featured = discover ? catalog.filter((app) => app.entry?.id === 'sentry' || app.entry?.id === 'figma') : [];
	const available = yours ? [] : [...catalog, ...extra, custom].filter((app) => !app.item && !featured.includes(app) && matches(app));
	const picks = discover ? available.filter((app) => popular.includes(app.entry?.id ?? '')) : [];
	const pending = remote && (live !== words || found.isFetching);
	const empty = !available.length && !installed.length && !pending && !(remote && found.isError);
	return (
		<>
			<header className="flex flex-wrap items-center justify-between gap-3">
				<h1 className="m-0 flex items-center gap-1.5 text-h2 font-semibold tracking-tight @sm/settings:text-h1">
					Connectors
					<InfoTip label="About Connectors">Turn connectors on or off for every task here or from the + menu in any composer. Tools load on demand. Sign-ins and tokens stay on Anton’s server, never in a sandbox or the model.</InfoTip>
				</h1>
				<Segmented role="radiogroup" label="Connector view" className="rounded-full p-1">
					<SegmentedItem role="radio" className="rounded-full @sm/settings:px-4" on={!yours} onClick={() => update(false, '')}>Discover</SegmentedItem>
					<SegmentedItem role="radio" className="rounded-full @sm/settings:px-4" on={yours} onClick={() => update(true, '')}>
						Yours <span className="in-num hidden rounded-full bg-(--bg-hover) px-1.5 text-micro @sm/settings:inline">{saved.length}</span>
					</SegmentedItem>
				</Segmented>
				<div className="flex w-full min-w-0 items-center gap-2 @2xl/settings:w-auto">
					<SearchField value={query} onChange={(q) => update(yours, q)} placeholder="Search connectors" className="h-8 flex-1 rounded-full px-3 @2xl/settings:w-48 @2xl/settings:flex-none" />
					<Btn className="h-8 rounded-full" icon={Plus} onClick={() => void navigate({ to: '/settings/connectors/view', search: custom.open })}>Add custom</Btn>
				</div>
			</header>
			<Returned search={search} />
			{connectors.isError && <p role="alert" className="text-small text-(--bad)">{connectors.error.message}</p>}
			{connectors.isPending && <Spinner size={12} />}
			{view && <>
				{!yours && <ConnectorFilters apps={catalog} searching={!!words} category={category} onCategory={setCategory} />}
				<MarketSection title="Needs attention" apps={attention} />
				{discover && <>
					<Featured apps={featured} />
					<ConnectorCollections apps={byId} />
				</>}
				<MarketSection title="Your connectors" apps={installed.filter((app) => !attention.includes(app))} />
				{available.length > 0 && <section aria-label="Add a connector" className="flex flex-col gap-6">
					<MarketSection title="Popular connectors" apps={picks} />
					<MarketSection title={words ? 'Search results' : discover ? 'More to explore' : category} apps={available.filter((app) => !picks.includes(app))} />
				</section>}
				{pending && <Spinner size={12} />}
				{remote && !pending && found.isError && <p role="alert" className="text-small text-(--bad)">{found.error.message}</p>}
				{empty && (
					<EmptyState title={yours && !saved.length ? 'No connectors yet' : 'No matching connectors'}>
						<Btn onClick={() => update(false, '')}>Discover connectors</Btn>
					</EmptyState>
				)}
			</>}
		</>
	);
}

export function ConnectorDetailPage() {
	const search = useSearch({ from: '/settings/connectors/view' });
	const router = useRouter();
	const canGoBack = useCanGoBack();
	const navigate = useNavigate();
	const connectors = useConnectors();
	const back = () => (canGoBack ? router.history.back() : void navigate({ to: '/settings/$section', params: { section: 'connectors' } }));
	const data = connectors.data;
	let page: ReactNode = null;
	if (data && search.c?.startsWith('mail:')) {
		const mailbox = data.mailboxes.find((item) => connectorKey.mailbox(item.id) === search.c);
		const account = mailbox && data.accounts.find((item) => item.id === mailbox.account);
		if (mailbox && account) page = <MailboxDetail mailbox={mailbox} account={account} search={search} />;
	} else if (data && search.c?.startsWith('mcp:')) {
		const server = data.mcpServers.find((item) => connectorKey.mcp(item.name) === search.c);
		if (server) page = <ServerDetail key={server.name} server={server} search={search} />;
	} else if (data && search.c?.startsWith('composio:')) {
		const account = data.composio.accounts.find((item) => connectorKey.composio(item.toolkit) === search.c);
		if (account) page = <ComposioDetail key={account.toolkit} account={account} search={search} />;
	} else if (data && search.add === 'custom') {
		page = <CustomServer />;
	} else if (data && search.add === GMAIL_ENTRY.id) {
		const mailbox = data.mailboxes.find((item) => item.id === 'gmail');
		const account = mailbox && data.accounts.find((item) => item.id === mailbox.account);
		if (mailbox && account) page = <MailboxDetail mailbox={mailbox} account={account} search={search} />;
	} else if (data && search.add?.startsWith('composio:')) {
		const entry = COMPOSIO_CATALOG.find((item) => `composio:${item.id}` === search.add);
		if (entry) page = <OfferedComposio entry={entry} />;
		else page = <OfferedComposioLookup slug={search.add.slice('composio:'.length)} />;
	} else if (data && search.add) {
		const entry = MCP_CATALOG.find((item) => item.id === search.add);
		if (entry) page = <OfferedServer entry={entry} />;
	}
	return (
		<>
			<button
				type="button"
				onClick={back}
				className="inline-flex items-center gap-1.5 self-start text-small text-(--text-3) outline-none hover:text-(--text) focus-visible:shadow-(--focus)"
			>
				<Icon icon={ArrowLeft} size={12} />
				Connectors
			</button>
			{page ??
				(connectors.isPending ? (
					<Spinner size={12} />
				) : connectors.isError ? (
					<p className="m-0 text-small text-(--bad)">{connectors.error.message}</p>
				) : (
					<EmptyState title="No such connector" body="It may have been removed. Every connector is on the Connectors page.">
						<Link to="/settings/$section" params={{ section: 'connectors' }}>
							<Btn size="sm">Back to Connectors</Btn>
						</Link>
					</EmptyState>
				))}
		</>
	);
}

export function ConnectorCrumb() {
	const search = useSearch({ strict: false }) as Opened;
	const data = useConnectors().data;
	const addSlug = search.add?.startsWith('composio:') ? search.add.slice('composio:'.length) : null;
	const catalogHit = addSlug ? composioEntryFor(addSlug) : undefined;
	const found = useQuery({
		queryKey: ['composio-toolkit', addSlug],
		queryFn: () => api.composioToolkit(addSlug!),
		enabled: Boolean(addSlug) && !catalogHit,
		staleTime: Infinity,
	});
	if (search.c?.startsWith('mail:') || search.add === 'gmail') return <>Gmail</>;
	if (search.c?.startsWith('composio:')) {
		const toolkit = search.c.slice('composio:'.length);
		return <>{data?.composio.accounts.find((item) => item.toolkit === toolkit)?.name ?? composioEntryFor(toolkit)?.name ?? 'App'}</>;
	}
	if (search.add?.startsWith('composio:')) return <>{catalogHit?.name ?? found.data?.name ?? 'App'}</>;
	if (search.add === 'custom') return <>Custom MCP server</>;
	if (search.add) return <>{MCP_CATALOG.find((entry) => entry.id === search.add)?.name ?? search.add}</>;
	const server = data?.mcpServers.find((item) => connectorKey.mcp(item.name) === search.c);
	const entry = server && catalogEntryFor(server.url);
	return <>{entry && entry.id === server?.name ? entry.name : (server?.name ?? 'Connector')}</>;
}
