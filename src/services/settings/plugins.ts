import { createHash } from 'node:crypto';
import { unzipSync } from 'fflate';
import { InvalidInputError, NotFoundError } from '../../core/errors.ts';
import {
	type CatalogEntry,
	normalizeSkillName,
	type ParsedSkill,
	type PluginSource,
	parseFrontMatter,
	parseGitHub,
	type PluginPick,
	readCatalog,
	readCatalogBundle,
	readPlugin,
	readRepoSkills,
	readSkill,
	type RepoFiles,
} from '../../core/plugins.ts';
import { deletePlugin, getPlugin, type InstalledPlugin, listPlugins, savePlugin, setPluginEnabled } from '../../db/plugins.ts';
import { getProject } from '../../db/projects.ts';
import { getSessionRecord } from '../../db/sessions.ts';
import { withheldSkillsFor } from '../../db/skill-evals.ts';
import { getSetting, setSetting } from '../../db/settings.ts';
import type { FileHit } from '../../core/ports.ts';
import type { SessionRecord } from '../../core/types.ts';
import { getProviders } from '../../providers/index.ts';
import { ADDED_FILES } from '../artifacts/added-files.ts';
import { readOutput } from '../git/checkpoints.ts';
import { logProblem } from '../../core/log.ts';
import { announce } from '../../core/changes.ts';
import { snapshotFiles } from '../sandbox/repo-snapshot.ts';

const DEFAULT_MARKETPLACES = ['anthropics/skills', 'CognitionAI/devin-marketplace'];
const CATALOG_TTL_MS = 10 * 60_000;
/** For a read-only task; a sandbox's agent reads them from its files. */
const MAX_INSTRUCTIONS = 20_000;
const MAX_README = 4_000;

export const marketplaces = () => getSetting<string[]>('marketplaces', DEFAULT_MARKETPLACES);

export async function setMarketplaces(list: string[]): Promise<string[]> {
	const saved: string[] = [];
	for (const item of list) {
		const found = parseGitHub(item);
		if (!found) throw new InvalidInputError(`"${item}" is not a GitHub repository`);
		const name = [found.repo, found.path].filter(Boolean).join('/');
		if (!saved.some((existing) => existing.toLowerCase() === name.toLowerCase())) saved.push(name);
	}
	await setSetting('marketplaces', saved);
	return saved;
}

async function filesAt(repo: string, ref: string | null): Promise<{ files: RepoFiles; sha: string }> {
	const git = getProviders().git;
	const sha = await git.resolveRef(repo, ref ?? (await git.getRepo(repo)).defaultBranch);
	return { files: await snapshotFiles(repo, sha), sha };
}

/** Installing the same plugin again updates it in place. */
const idFor = (source: PluginSource, skills: string[] | null) =>
	`plugin_${createHash('sha256')
		.update(JSON.stringify([source.repo.toLowerCase(), source.path, skills ?? []]))
		.digest('hex')
		.slice(0, 16)}`;

export type CatalogItem = CatalogEntry & { id: string; installed: boolean };
type CachedCatalog = { at: number; sha: string; entries: CatalogEntry[]; expanded: Set<string> };
/** Raised when how skills are found changes, so catalogs kept at the same commit are built again. */
const CATALOG_VERSION = 2;
type StoredCatalog = { version?: number; sha: string; entries: CatalogEntry[]; expanded: string[] };
const catalogs = new Map<string, CachedCatalog>();
const refreshing = new Map<string, Promise<CachedCatalog>>();
/** Only the repository name ignores case; paths and refs are Git's, which do not. */
const catalogKey = (found: PluginSource) => JSON.stringify([found.repo.toLowerCase(), found.path, found.ref]);
const storedKey = (key: string) => `marketplace-catalog:${key}`;

async function readStored(key: string): Promise<CachedCatalog | null> {
	const stored = await getSetting<StoredCatalog | null>(storedKey(key), null).catch(() => null);
	// Stored without its time, so it counts as stale and is checked against GitHub once read.
	return stored?.version === CATALOG_VERSION && stored.sha && Array.isArray(stored.entries) ? { at: 0, sha: stored.sha, entries: stored.entries, expanded: new Set(stored.expanded) } : null;
}

function store(key: string, cached: CachedCatalog): void {
	const value: StoredCatalog = { version: CATALOG_VERSION, sha: cached.sha, entries: cached.entries, expanded: [...cached.expanded] };
	setSetting(storedKey(key), value).catch((error) => logProblem('warn', 'Could not keep a marketplace catalog', error));
}

/** A whole archive is read only when the marketplace has a new commit. */
async function fetchCatalog(found: PluginSource, previous: CachedCatalog | null): Promise<CachedCatalog> {
	const git = getProviders().git;
	const sha = await git.resolveRef(found.repo, found.ref ?? (await git.getRepo(found.repo)).defaultBranch);
	if (previous?.sha === sha) {
		// Bundles from other repos may follow a branch, so they are browsed again. A new catalog, so a request still reading the old one sees it whole and its expansions stay there.
		const external = new Set(previous.entries.filter((entry) => entry.browseable).map((entry) => entry.name));
		const entries = previous.entries.filter((entry) => !entry.bundle || !external.has(entry.bundle));
		return { at: Date.now(), sha, entries, expanded: new Set([...previous.expanded].filter((name) => !external.has(name))) };
	}
	const files = await snapshotFiles(found.repo, sha);
	return { at: Date.now(), sha, entries: await readCatalog(files, { ...found, ref: sha }), expanded: new Set() };
}

function refresh(key: string, found: PluginSource, previous: CachedCatalog | null): Promise<CachedCatalog> {
	let pending = refreshing.get(key);
	if (!pending) {
		pending = fetchCatalog(found, previous)
			.then((fresh) => {
				catalogs.set(key, fresh);
				store(key, fresh);
				// An open Discover page showed the stale catalog.
				if (previous && fresh.sha !== previous.sha) announce({ kind: 'catalog' });
				return fresh;
			})
			.finally(() => refreshing.delete(key));
		refreshing.set(key, pending);
	}
	return pending;
}

/** A stale catalog is shown at once and refreshed behind it, unless `current` asks for the newest, as installing does. */
async function cachedCatalog(key: string, found: PluginSource, current: boolean): Promise<CachedCatalog> {
	let cached = catalogs.get(key) ?? null;
	if (!cached) {
		cached = await readStored(key);
		if (cached && !catalogs.has(key)) catalogs.set(key, cached);
		cached = catalogs.get(key) ?? cached;
	}
	if (cached && Date.now() - cached.at <= CATALOG_TTL_MS) return cached;
	if (!cached || current) return refresh(key, found, cached);
	refresh(key, found, cached).catch((error) => logProblem('warn', `Could not refresh the catalog of ${[found.repo, found.path].filter(Boolean).join('/')}`, error));
	return cached;
}

export async function catalog(marketplace: string, bundle?: string, current = false): Promise<CatalogItem[]> {
	const found = parseGitHub(marketplace);
	if (!found) throw new InvalidInputError(`"${marketplace}" is not a GitHub repository`);
	const key = catalogKey(found);
	const cached = await cachedCatalog(key, found, current);
	if (bundle && !cached.expanded.has(bundle)) {
		const entry = cached.entries.find((item) => !item.bundle && item.name === bundle);
		if (!entry) throw new NotFoundError(`${marketplace} does not list ${bundle}`);
		if (entry.browseable) {
			const { files, sha } = await filesAt(entry.source.repo, entry.source.ref);
			const children = await readCatalogBundle(files, { ...entry, source: { ...entry.source, ref: sha } });
			// Replace rather than append, so concurrent requests cannot duplicate rows.
			cached.entries = [...cached.entries.filter((item) => item.bundle !== bundle), ...children];
		}
		cached.expanded.add(bundle);
		if (catalogs.get(key) === cached) store(key, cached);
	}
	const installed = new Set((await listPlugins()).map((plugin) => plugin.id));
	return cached.entries
		.filter((entry) => !bundle || entry.bundle === bundle)
		.map((entry) => {
			const id = idFor({ ...entry.source, ref: null }, entry.skills);
			return { ...entry, id, installed: installed.has(id) };
		});
}

type Resolved = { source: PluginSource; named: string[] | null; fallback: string; marketplace: string | null };

async function resolve(pick: PluginPick): Promise<Resolved> {
	if ('address' in pick) {
		const found = parseGitHub(pick.address);
		if (!found) throw new InvalidInputError('Give a GitHub repository, such as owner/repo or owner/repo/skills/name, or its URL');
		return { source: found, named: null, fallback: '', marketplace: null };
	}
	const entries = await catalog(pick.marketplace, undefined, true);
	let entry = entries.find((item) => item.name === pick.name);
	// Re-resolve a lazily browsed skill after cache expiry or a server restart.
	if (!entry) {
		const parent = entries.filter((item) => item.browseable && pick.name.startsWith(`${item.name}/`)).sort((a, b) => b.name.length - a.name.length)[0];
		if (parent) entry = (await catalog(pick.marketplace, parent.name, true)).find((item) => item.name === pick.name);
	}
	if (!entry) throw new NotFoundError(`${pick.marketplace} does not list ${pick.name}`);
	return { source: entry.source, named: entry.skills, fallback: entry.name, marketplace: pick.marketplace };
}

/** A plugin installed before its pick was kept came from its address. */
const pickOf = (plugin: InstalledPlugin): PluginPick => plugin.pick ?? { address: [plugin.source.repo, plugin.source.path].filter(Boolean).join('/') };

async function installed(id: string): Promise<InstalledPlugin> {
	const plugin = await getPlugin(id);
	if (!plugin) throw new NotFoundError('Plugin not found');
	return plugin;
}

/** An installed plugin given by its id is installed again from where it came, which updates it. */
export async function installPlugin(input: PluginPick | { plugin: string }): Promise<InstalledPlugin> {
	if ('plugin' in input) {
		const saved = await installed(input.plugin);
		if (isAdded(saved.source)) return installAddedSkill(saved.source.path);
	}
	const pick = 'plugin' in input ? pickOf(await installed(input.plugin)) : input;
	const { source, named, fallback, marketplace } = await resolve(pick);
	const { files, sha } = await filesAt(source.repo, source.ref);
	const plugin = await readPlugin(files, source.path, named, fallback);
	if (plugin.skills.length === 0) {
		const servers = plugin.mcpServers.length ? ` It only adds MCP servers (${plugin.mcpServers.join(', ')}); add them in Settings › Connectors.` : '';
		throw new InvalidInputError(`${plugin.name} has no skills Anton can use.${servers}${plugin.skipped.length ? ` ${plugin.skipped.join('; ')}` : ''}`);
	}
	const saved = await savePlugin({ id: idFor({ ...source, ref: null }, named), ...plugin, source, sha, marketplace, pick });
	pluginsChanged();
	return saved;
}

const ADDED_SOURCE = ADDED_FILES;

export const isAdded = (source: PluginSource) => source.repo === ADDED_SOURCE;

const isZip = (path: string) => /\.zip$/i.test(path);

/** The SKILL.md nearest the top is the skill, whether the zip holds the folder's files or the folder itself. */
function zippedSkill(path: string, bytes: Uint8Array): { files: RepoFiles; dir: string } {
	let entries: Record<string, Uint8Array>;
	try {
		entries = unzipSync(bytes, { filter: (file) => !file.name.endsWith('/') && !file.name.startsWith('__MACOSX/') });
	} catch {
		throw new InvalidInputError(`${path} could not be opened as a zip`);
	}
	const paths = Object.keys(entries).filter((name) => !name.split('/').some((part) => part === '..' || part === ''));
	const skillFile = paths.filter((name) => name === 'SKILL.md' || name.endsWith('/SKILL.md')).sort((a, b) => a.split('/').length - b.split('/').length)[0];
	if (!skillFile) throw new InvalidInputError(`${path} has no SKILL.md. Zip a skill's folder: its SKILL.md with the scripts and references beside it.`);
	return { files: { paths, read: async (at) => entries[at] ?? null }, dir: skillFile.slice(0, -'SKILL.md'.length).replace(/\/$/, '') };
}

/** A SKILL.md is one by its front matter, not its file name. Installing the same file again updates it. */
export async function installAddedSkill(path: string): Promise<InstalledPlugin> {
	const bytes = await readOutput(ADDED_FILES, path);
	if (!bytes) throw new NotFoundError(`${path} is not among the files you added`);
	const { files, dir } = isZip(path) ? zippedSkill(path, bytes) : { files: { paths: ['SKILL.md'], read: async (at: string) => (at === 'SKILL.md' ? bytes : null) } satisfies RepoFiles, dir: '' };
	const skill = await readSkill(files, dir);
	if (typeof skill === 'string') {
		const why = skill.startsWith('. has no') || skill.startsWith(':') ? 'it has no name: line in its front matter' : skill;
		throw new InvalidInputError(`${path} cannot be installed as a skill: ${why}. A skill file starts with ---, then name: and description: lines, then --- again.`);
	}
	const source: PluginSource = { repo: ADDED_SOURCE, path, ref: null };
	const sha = createHash('sha1').update(bytes).digest('hex');
	const { folder: _folder, ...parsed } = skill;
	const saved = await savePlugin({
		id: idFor(source, null),
		name: skill.name,
		description: skill.description,
		source,
		sha,
		marketplace: null,
		pick: null,
		skills: [{ ...parsed, omitted: [] }],
		mcpServers: [],
		skipped: [],
	});
	pluginsChanged();
	return saved;
}

const MAX_LISTED_FILES = 2000;

export type PluginPreview = {
	id: string;
	name: string;
	description: string;
	source: PluginSource;
	sha: string;
	marketplace: string | null;
	pick: PluginPick;
	skills: Array<{ name: string; description: string; folder: string; license: string | null }>;
	mcpServers: string[];
	skipped: string[];
	files: string[];
	truncated: boolean;
	readme: string | null;
	installed: { sha: string; enabled: boolean } | null;
	update: string | null;
	added?: string;
};

/** Saves nothing. An installed plugin shows as it was installed, with any newer commit. */
export async function previewPlugin(input: PluginPick | { plugin: string }): Promise<PluginPreview> {
	const saved = 'plugin' in input ? await installed(input.plugin) : null;
	if (saved && isAdded(saved.source)) return addedPreview(saved);
	const pick = saved ? pickOf(saved) : (input as PluginPick);
	const { source, named, fallback, marketplace } = await resolve(pick);
	const { files, sha } = await filesAt(source.repo, saved?.sha ?? source.ref);
	const plugin = await readPlugin(files, source.path, named, fallback);
	const id = idFor({ ...source, ref: null }, named);
	const current = saved ?? (await getPlugin(id));
	const prefix = source.path ? `${source.path}/` : '';
	const all = files.paths.filter((path) => path.startsWith(prefix)).sort();
	const readme = all.find((path) => /^readme\.md$/i.test(path.slice(prefix.length))) ?? null;
	// An installed plugin shows as installed, so a newer commit is looked up; otherwise this is the newest.
	const newest = saved ? await newestCommit(source).catch(() => null) : sha;
	return {
		id,
		name: plugin.name,
		description: plugin.description,
		source: { ...source, ref: sha },
		sha,
		marketplace,
		pick,
		skills: plugin.skills.map((skill) => ({ name: skill.name, description: skill.description, folder: skill.folder ?? '', license: skill.license ?? null })),
		mcpServers: plugin.mcpServers,
		skipped: plugin.skipped,
		files: all.slice(0, MAX_LISTED_FILES),
		truncated: all.length > MAX_LISTED_FILES,
		readme,
		installed: current ? { sha: current.sha, enabled: current.enabled } : null,
		update: current && newest && newest !== current.sha ? newest : null,
	};
}

async function newestCommit(source: PluginSource): Promise<string | null> {
	if (/^[0-9a-f]{40}$/.test(source.ref ?? '')) return null;
	const git = getProviders().git;
	return git.resolveRef(source.repo, source.ref ?? (await git.getRepo(source.repo)).defaultBranch);
}

function addedPreview(saved: InstalledPlugin): PluginPreview {
	const files = saved.skills.flatMap((skill) => ['SKILL.md', ...Object.keys(skill.files)]).sort((a, b) => (a === 'SKILL.md' ? -1 : b === 'SKILL.md' ? 1 : a.localeCompare(b)));
	return {
		id: saved.id,
		name: saved.name,
		description: saved.description,
		source: { repo: ADDED_SOURCE, path: '', ref: saved.sha },
		sha: saved.sha,
		marketplace: null,
		pick: { address: saved.source.path },
		skills: saved.skills.map((skill) => ({ name: skill.name, description: skill.description, folder: '', license: skill.license ?? null })),
		mcpServers: [],
		skipped: saved.skills.flatMap((skill) => (skill.omitted?.length ? [`Left out to keep it small: ${skill.omitted.join(', ')}`] : [])),
		files,
		truncated: false,
		readme: 'SKILL.md',
		installed: { sha: saved.sha, enabled: saved.enabled },
		update: null,
		added: saved.source.path,
	};
}

async function addedFile(sha: string, path: string): Promise<Uint8Array | null> {
	const plugin = (await listPlugins()).find((item) => isAdded(item.source) && item.sha === sha);
	const skill = plugin?.skills[0];
	if (!skill) return null;
	if (path === 'SKILL.md') {
		const front = [`name: ${skill.name}`, `description: ${JSON.stringify(skill.description)}`, ...(skill.license ? [`license: ${skill.license}`] : [])];
		return new TextEncoder().encode(`---\n${front.join('\n')}\n---\n\n${skill.instructions}\n`);
	}
	const file = skill.files[path];
	if (!file) return null;
	return 'text' in file ? new TextEncoder().encode(file.text) : new Uint8Array(Buffer.from(file.base64, 'base64'));
}

export async function pluginFile(repo: string, sha: string, path: string): Promise<Uint8Array | null> {
	if (repo === ADDED_SOURCE && /^[0-9a-f]{40}$/.test(sha)) return addedFile(sha, path);
	if (!parseGitHub(repo) || !/^[0-9a-f]{40}$/.test(sha)) throw new InvalidInputError('Give a repository and a commit');
	return (await snapshotFiles(repo, sha)).read(path);
}

export type GitHubSkill = { address: string; repo: string; name: string; description: string };
export type GitHubRepo = { address: string; description: string; stars: number };
export type GitHubSearch = { skills: GitHubSkill[]; repos: GitHubRepo[]; problems: string[] };

const searches = new Map<string, { at: number; result: Promise<GitHubSearch> }>();
const SEARCH_TTL_MS = 10 * 60_000;
const KEEP_SEARCHES = 100;

async function skillHit(hit: FileHit): Promise<GitHubSkill | null> {
	const folder = hit.path.split('/').slice(0, -1).join('/');
	const bytes = await getProviders().git.file(hit.repo, hit.ref, hit.path).catch(() => null);
	if (!bytes) return null;
	const { data } = parseFrontMatter(new TextDecoder().decode(bytes));
	const name = typeof data.name === 'string' && data.name ? data.name : folder.split('/').pop() || hit.repo.split('/')[1];
	const description = typeof data.description === 'string' ? data.description : '';
	return { address: [hit.repo, folder].filter(Boolean).join('/'), repo: hit.repo, name, description };
}

const problem = (what: string, error: unknown) =>
	error instanceof Error && /rate limit|403|429/i.test(error.message) ? `GitHub's ${what} search limit is reached; it frees up within a minute.` : `GitHub ${what} search failed.`;

async function runSearch(query: string): Promise<GitHubSearch> {
	const git = getProviders().git;
	const [files, repos] = await Promise.allSettled([git.searchFiles(query, 'SKILL.md', 12), git.searchRepos(`${query} skill in:name,description,topics,readme`, 10)]);
	const problems: string[] = [];
	if (files.status === 'rejected') problems.push(problem('code', files.reason));
	if (repos.status === 'rejected') problems.push(problem('repository', repos.reason));
	const hits = files.status === 'fulfilled' ? files.value : [];
	const unique = hits.filter((hit, index) => hits.findIndex((other) => other.repo === hit.repo && other.path === hit.path) === index);
	const skills = (await Promise.all(unique.map(skillHit))).filter((hit): hit is GitHubSkill => hit !== null);
	return {
		skills,
		repos: repos.status === 'fulfilled' ? repos.value.map((repo) => ({ address: repo.fullName, description: repo.description, stars: repo.stars })) : [],
		problems,
	};
}

/** Each search is kept a while, as GitHub allows only a few a minute. */
export async function searchGitHub(raw: string): Promise<GitHubSearch> {
	const query = raw.trim().replace(/\s+/g, ' ').slice(0, 100);
	if (query.length < 2) return { skills: [], repos: [], problems: [] };
	const key = query.toLowerCase();
	const cached = searches.get(key);
	if (cached && Date.now() - cached.at < SEARCH_TTL_MS) return cached.result;
	const result = runSearch(query);
	searches.set(key, { at: Date.now(), result });
	// A search that failed outright, or hit a limit, is tried again next time.
	result.then((found) => found.problems.length && searches.delete(key), () => searches.delete(key));
	if (searches.size > KEEP_SEARCHES) searches.delete(searches.keys().next().value!);
	return result;
}

const ALWAYS_ON_KEY = 'alwaysOnSkills';
let cachedAlwaysOn: Promise<ReadonlySet<string>> | null = null;

export async function alwaysOnSkills(): Promise<string[]> {
	const raw = await getSetting<unknown>(ALWAYS_ON_KEY, []);
	if (!Array.isArray(raw)) return [];
	const seen = new Set<string>();
	const out: string[] = [];
	for (const item of raw) {
		if (typeof item !== 'string') continue;
		const name = normalizeSkillName(item);
		if (name && !seen.has(name)) {
			seen.add(name);
			out.push(name);
		}
	}
	return out;
}

function alwaysOnSet(): Promise<ReadonlySet<string>> {
	if (cachedAlwaysOn) return cachedAlwaysOn;
	const reading = alwaysOnSkills().then((list) => new Set(list));
	cachedAlwaysOn = reading;
	reading.catch(() => {
		if (cachedAlwaysOn === reading) cachedAlwaysOn = null;
	});
	return reading;
}

export async function setAlwaysOnSkill(rawName: string, alwaysOn: boolean): Promise<string[]> {
	const name = normalizeSkillName(rawName);
	if (!name) throw new InvalidInputError(`"${rawName}": a skill name uses lowercase letters, digits and single dashes`);
	const current = await alwaysOnSkills();
	const next = alwaysOn ? (current.includes(name) ? current : [...current, name]) : current.filter((item) => item !== name);
	await setSetting(ALWAYS_ON_KEY, next);
	pluginsChanged();
	return next;
}

const tokensOf = (text: string) => Math.ceil(text.length / 4);

export type PluginView = Omit<InstalledPlugin, 'skills'> & { skills: Array<{ name: string; description: string; active: boolean; alwaysOn: boolean; tokens: number }> };

/** Used when the plugin is on and no earlier plugin has a skill by that name. */
function marked(plugins: InstalledPlugin[]): Array<{ plugin: InstalledPlugin; skill: ParsedSkill; active: boolean }> {
	const taken = new Set<string>();
	return plugins.flatMap((plugin) =>
		plugin.skills.map((skill) => {
			const active = plugin.enabled && !taken.has(skill.name);
			if (active) taken.add(skill.name);
			return { plugin, skill, active };
		}),
	);
}

export async function installedSkillFile(skill: string, path: string): Promise<string | null> {
	const found = marked(await listPlugins()).find((item) => item.active && item.skill.name === skill);
	const file = found?.skill.files[path];
	return file && 'text' in file ? file.text : null;
}

export async function pluginsView(): Promise<PluginView[]> {
	const [plugins, alwaysOn] = await Promise.all([listPlugins(), alwaysOnSet()]);
	const all = marked(plugins);
	return plugins.map(({ skills: _skills, ...plugin }) => ({
		...plugin,
		skills: all
			.filter((item) => item.plugin.id === plugin.id)
			.map(({ skill, active }) => ({ name: skill.name, description: skill.description, active, alwaysOn: alwaysOn.has(skill.name), tokens: tokensOf(skill.instructions) })),
	}));
}

export async function setEnabled(id: string, enabled: boolean): Promise<void> {
	if (!(await getPlugin(id))) throw new NotFoundError('Plugin not found');
	await setPluginEnabled(id, enabled);
	pluginsChanged();
}

export async function removePlugin(id: string): Promise<void> {
	const existing = await getPlugin(id);
	await deletePlugin(id);
	if (existing?.skills.length) {
		const [remaining, current] = await Promise.all([listPlugins(), alwaysOnSkills()]);
		const stillInstalled = new Set(remaining.flatMap((plugin) => plugin.skills.map((skill) => skill.name)));
		const removed = new Set(existing.skills.map((skill) => skill.name).filter((name) => !stillInstalled.has(name)));
		const next = current.filter((name) => !removed.has(name));
		if (next.length !== current.length) await setSetting(ALWAYS_ON_KEY, next);
	}
	pluginsChanged();
}

export type MountedSkill = {
	name: string;
	description: string;
	instructions: string;
	license?: string;
	files: Record<string, string | Uint8Array>;
};

const LISTED_OMISSIONS = 20;

function toMounted(skill: ParsedSkill): MountedSkill {
	const files = Object.fromEntries(
		Object.entries(skill.files).map(([path, file]) => [path, 'text' in file ? file.text : new Uint8Array(Buffer.from(file.base64, 'base64'))]),
	);
	return { name: skill.name, description: skill.description, instructions: skill.instructions + omissionNote(skill.omitted ?? []), ...(skill.license ? { license: skill.license } : {}), files };
}

function omissionNote(omitted: string[]): string {
	if (omitted.length === 0) return '';
	const listed = omitted.slice(0, LISTED_OMISSIONS).join(', ');
	const more = omitted.length > LISTED_OMISSIONS ? ` and ${omitted.length - LISTED_OMISSIONS} more` : '';
	return `\n\n(Anton left some of this skill's files out of its copy to keep it small, so they cannot be read: ${listed}${more}.)`;
}

const repacking = new Map<string, Promise<InstalledPlugin>>();

/** Once per server (a failure waits for a restart): skills packed before files were picked by importance could have lost the references their instructions name. */
function repacked(plugin: InstalledPlugin): Promise<InstalledPlugin> {
	if (plugin.skills.every((skill) => skill.omitted || skill.folder === undefined)) return Promise.resolve(plugin);
	let pending = repacking.get(plugin.id);
	if (!pending) {
		pending = (async () => {
			const files = await snapshotFiles(plugin.source.repo, plugin.sha);
			const skills = [];
			for (const skill of plugin.skills) {
				const fresh = skill.omitted || skill.folder === undefined ? skill : await readSkill(files, skill.folder);
				skills.push(typeof fresh === 'string' ? skill : fresh);
			}
			return savePlugin({ ...plugin, skills });
		})().catch((error: unknown) => {
			logProblem('warn', `Could not pack the skills of ${plugin.name} again; they keep the files they had`, error);
			return plugin;
		});
		repacking.set(plugin.id, pending);
	}
	return pending;
}

/** `folders` holds where each of the repository's own skills is in it, by name. */
/** `readme` is the start of the root README, which Auto's routing reads to know what kind of project the repository is. */
type RepoContext = { agents: MountedSkill[]; claude: MountedSkill[]; instructions: string; readme?: string; folders?: Record<string, string>; at?: string };
const NO_CONTEXT: RepoContext = { agents: [], claude: [], instructions: '' };
const repoContexts = new Map<string, Promise<RepoContext>>();
const KEEP_CONTEXTS = 50;

/**
 * Every file under a skill's folder is read for the prompt, one host call each. Read one at a time, a repository with a
 * 67-file skill held each new thread 25 to 31 s before its brief reached the agent (prod, Dec 2026), on every new base commit.
 */
const REPO_READS_AT_ONCE = 16;

async function readRepoContext(repo: string, sha: string): Promise<RepoContext> {
	const git = getProviders().git;
	const all = await git.tree(repo, sha);
	const readmePath = all.find((path) => /^readme(\.(md|markdown|rst|txt))?$/i.test(path)) ?? null;
	const paths = all.filter((path) => /^\.(agents|claude)\/skills\//.test(path) || path === 'AGENTS.md' || path === 'CLAUDE.md' || path === readmePath);
	const fetched = new Map<string, Promise<Uint8Array>>();
	const fetch = (path: string) => {
		let pending = fetched.get(path);
		if (!pending) {
			pending = git.file(repo, sha, path);
			fetched.set(path, pending);
		}
		return pending;
	};
	let next = 0;
	const prefetch = Promise.all(
		Array.from({ length: Math.min(REPO_READS_AT_ONCE, paths.length) }, async () => {
			while (next < paths.length) await fetch(paths[next++]!).catch(() => undefined);
		}),
	);
	const known = new Set(paths);
	const files: RepoFiles = { paths, read: async (path) => (known.has(path) ? fetch(path) : null) };
	const { agents, claude } = await readRepoSkills(files);
	const parts: string[] = [];
	for (const name of ['AGENTS.md', 'CLAUDE.md']) {
		const bytes = await files.read(name);
		if (bytes) parts.push(new TextDecoder().decode(bytes).trim());
	}
	// Only Auto's routing reads it: a README that cannot be read leaves the skills as they are.
	const readme = readmePath ? await files.read(readmePath).catch(() => null) : null;
	const folders = Object.fromEntries([...agents, ...claude].filter((skill) => skill.folder).map((skill) => [skill.name, skill.folder!]));
	await prefetch;
	return {
		agents: agents.map(toMounted),
		claude: claude.map(toMounted),
		instructions: parts.join('\n\n').slice(0, MAX_INSTRUCTIONS),
		readme: readme ? new TextDecoder().decode(readme).slice(0, MAX_README) : '',
		folders,
		at: `${repo}@${sha}`,
	};
}

function repoContext(repo: string, sha: string): Promise<RepoContext> {
	const key = `${repo}@${sha}`;
	let pending = repoContexts.get(key);
	if (!pending) {
		pending = readRepoContext(repo, sha);
		repoContexts.set(key, pending);
		pending.catch(() => repoContexts.delete(key));
		if (repoContexts.size > KEEP_CONTEXTS) repoContexts.delete(repoContexts.keys().next().value!);
	}
	return pending;
}

/** The agent renders synchronously; filled before every message. */
const primed = new Map<string, { repo: RepoContext; plugins: MountedSkill[]; alwaysOn: ReadonlySet<string> }>();

/**
 * Every task mounts the same installed skills, so they are read and unpacked once and the tasks share them: a copy per
 * task (every task is primed at startup) grew to gigabytes with a few large plugins. Any change to the plugins reads them again.
 */
let installedSkills: Promise<MountedSkill[]> | null = null;

function pluginsChanged(): void {
	installedSkills = null;
	cachedAlwaysOn = null;
	announce({ kind: 'plugins' });
}

function mountedPluginSkills(): Promise<MountedSkill[]> {
	if (installedSkills) return installedSkills;
	const reading = (async () => {
		const plugins = await Promise.all((await listPlugins()).map((plugin) => (plugin.enabled ? repacked(plugin) : plugin)));
		return marked(plugins)
			.filter((item) => item.active)
			.map((item) => toMounted(item.skill));
	})();
	installedSkills = reading;
	reading.catch(() => {
		if (installedSkills === reading) installedSkills = null;
	});
	return reading;
}

export async function primeSkills(id: string, preloaded?: SessionRecord | null): Promise<void> {
	const session = preloaded !== undefined ? preloaded : await getSessionRecord(id);
	const project = session && (await getProject(session.projectId));
	if (!session || (session.projectId && !project)) return;
	// A chat has no repository, so only the installed plugins' skills.
	const repo = !project
		? NO_CONTEXT
		: await repoContext(project.repoFullName, session.baseSha).catch((error: unknown) => {
				logProblem('warn', "Could not read the repository's skills", error, id);
				return NO_CONTEXT;
			});
	// A with-and-without replay's arm without a skill is never offered it, by the repository or a plugin (`skill-evals.ts`); fixed before its first reply.
	const [plugins, withheld, alwaysOn] = await Promise.all([mountedPluginSkills(), withheldSkillsFor(id), alwaysOnSet()]);
	primed.set(id, withheld.length ? { repo: without(repo, new Set(withheld)), plugins: plugins.filter((skill) => !withheld.includes(skill.name)), alwaysOn } : { repo, plugins, alwaysOn });
}

export async function primeIncognitoSkills(id: string): Promise<void> {
	const [plugins, alwaysOn] = await Promise.all([mountedPluginSkills(), alwaysOnSet()]);
	primed.set(id, { repo: NO_CONTEXT, plugins, alwaysOn });
}

export function forgetPrimedSkills(id: string): void {
	primed.delete(id);
}

function without(repo: RepoContext, names: Set<string>): RepoContext {
	const keep = (list: MountedSkill[]) => list.filter((skill) => !names.has(skill.name));
	return { ...repo, agents: keep(repo.agents), claude: keep(repo.claude) };
}

/** The repo's own come first and win a name. `.agents/skills` is read by Flue itself once there is a sandbox, so only `.claude/skills` is mounted then. */
export function skillsFor(id: string, workspace: boolean): MountedSkill[] {
	const { repo, plugins } = primed.get(id) ?? { repo: NO_CONTEXT, plugins: [] };
	const own = [...repo.agents, ...repo.claude];
	const taken = new Set(own.map((skill) => skill.name));
	return [...(workspace ? repo.claude : own), ...plugins.filter((skill) => !taken.has(skill.name))];
}

/** Always-on skills for this task; includes repo `.agents/skills` even in a sandbox because they go in the system prompt. */
export function alwaysOnSkillsFor(id: string): MountedSkill[] {
	const entry = primed.get(id);
	if (!entry || entry.alwaysOn.size === 0) return [];
	return skillsFor(id, false).filter((skill) => entry.alwaysOn.has(skill.name));
}

/** Skills listed on demand via `useSkill`, excluding those injected into the system prompt. */
export function onDemandSkillsFor(id: string, workspace: boolean): MountedSkill[] {
	const entry = primed.get(id);
	const list = skillsFor(id, workspace);
	if (!entry || entry.alwaysOn.size === 0) return list;
	return list.filter((skill) => !entry.alwaysOn.has(skill.name));
}

export function pluginSkillsFor(id: string): MountedSkill[] {
	const { repo, plugins } = primed.get(id) ?? { repo: NO_CONTEXT, plugins: [] };
	const taken = new Set([...repo.agents, ...repo.claude].map((skill) => skill.name));
	return plugins.filter((skill) => !taken.has(skill.name));
}

/**
 * Where a skill's files are in the sandbox, from the working folder: a repository's own in the repository, an installed
 * one's copy beside it (copySkillFiles). Null for one with no files, or not known to this task.
 */
export function skillFolder(id: string, name: string): string | null {
	const { repo, plugins } = primed.get(id) ?? { repo: NO_CONTEXT, plugins: [] };
	if ([...repo.agents, ...repo.claude].some((skill) => skill.name === name)) return repo.folders?.[name] ?? null;
	const installed = plugins.find((skill) => skill.name === name);
	return installed && Object.keys(installed.files).length > 0 ? `../skills/${name}` : null;
}

/**
 * A skill as a task is offered it, with a version that changes whenever its instructions or files do. `listingTokens`:
 * its line in the prompt's skill list, sent on every model call; `bodyTokens`: its instructions, added once activated.
 * Both estimated at four characters a token.
 */
export type OfferedSkill = { name: string; version: string; source: 'repo' | 'installed'; origin: string; listingTokens: number; bodyTokens: number };

const versions = new WeakMap<MountedSkill, string>();

export function skillVersion(skill: MountedSkill): string {
	let version = versions.get(skill);
	if (!version) {
		const hash = createHash('sha256').update(`${skill.name}\0${skill.instructions}\0`);
		for (const path of Object.keys(skill.files).sort()) hash.update(`${path}\0`).update(skill.files[path]!).update('\0');
		version = hash.digest('hex').slice(0, 16);
		versions.set(skill, version);
	}
	return version;
}

/** What `skillsFor` lists, in its order; empty until the task is primed. */
export function offeredSkills(id: string): OfferedSkill[] {
	const { repo, plugins } = primed.get(id) ?? { repo: NO_CONTEXT, plugins: [] as MountedSkill[] };
	const own = new Set([...repo.agents, ...repo.claude]);
	return onDemandSkillsFor(id, false).map((skill) => ({
		name: skill.name,
		version: skillVersion(skill),
		source: own.has(skill) ? 'repo' : 'installed',
		origin: own.has(skill) ? `${repo.at ?? ''}:${repo.folders?.[skill.name] ?? ''}` : plugins.includes(skill) ? 'installed' : '',
		// Flue lists each skill as `- **name** — description`.
		listingTokens: tokensOf(`- **${skill.name}**${skill.description ? ` — ${skill.description}` : ''}`),
		bodyTokens: tokensOf(skill.instructions),
	}));
}

/** For a task without a sandbox; one with a sandbox reads them from its files. */
export function repoInstructionsFor(id: string): string {
	return primed.get(id)?.repo.instructions ?? '';
}

/** What Auto's routing reads about the repository: its agent instructions and the start of its README. Empty until primed. */
export function repoSummaryFor(id: string): { instructions: string; readme: string } {
	const repo = primed.get(id)?.repo;
	return { instructions: repo?.instructions ?? '', readme: repo?.readme ?? '' };
}

/** A skill's name, description and instructions as this task is offered it; null when it is not. */
export async function sessionSkill(id: string, name: string): Promise<{ name: string; description: string; instructions: string } | null> {
	if (!primed.has(id)) await primeSkills(id);
	const skill = skillsFor(id, false).find((item) => item.name === name);
	return skill ? { name: skill.name, description: skill.description, instructions: skill.instructions } : null;
}

export async function sessionSkills(id: string): Promise<Array<{ name: string; description: string; alwaysOn: boolean }>> {
	if (!primed.has(id)) await primeSkills(id);
	const alwaysOn = primed.get(id)?.alwaysOn ?? new Set<string>();
	return skillsFor(id, false).map(({ name, description }) => ({ name, description, alwaysOn: alwaysOn.has(name) }));
}
