import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, createRootRoute, createRoute, createRouter, Outlet, RouterProvider } from '@tanstack/react-router';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { shadowCodeText } from './render';
import anatomyReadme from '../fixtures/skills/anatomy-readme.md?raw';
import anatomySkill from '../fixtures/skills/SKILL.md?raw';
import type { CatalogItem, EvalRunView, Plugin, PluginPreview, SkillDetail, SkillEvalView, SkillInsights, SkillRow } from '@/lib/api/plugins';
import { skillArt } from '@/components/settings/skill-art';
import { sectionSearch, skillViewSearch } from '@/components/settings/routes';

const installed: Plugin = {
	id: 'plugin_1',
	name: 'document-skills',
	description: 'Excel, Word, PowerPoint and PDF',
	source: { repo: 'anthropics/skills', path: '', ref: null },
	sha: '8a1541c4aaaaaaaa',
	marketplace: 'anthropics/skills',
	skills: [
		{ name: 'pdf', description: 'Work with PDFs', active: true },
		{ name: 'xlsx', description: 'Work with spreadsheets', active: false },
	],
	mcpServers: [],
	skipped: [],
	enabled: true,
	installedAt: '2026-10-03T00:00:00Z',
	pick: { marketplace: 'anthropics/skills', name: 'document-skills' },
};

const entry = (name: string, extra: Partial<CatalogItem> = {}): CatalogItem => ({
	id: name,
	name,
	description: `About ${name}`,
	source: { repo: 'anthropics/skills', path: '', ref: 'abc' },
	skills: null,
	installed: false,
	...extra,
});

const preview: PluginPreview = {
	id: 'plugin_9',
	name: 'brand-kit',
	description: 'Keeps documents on brand',
	source: { repo: 'acme/kit', path: 'plugins/brand', ref: 'f'.repeat(40) },
	sha: 'f'.repeat(40),
	marketplace: 'anthropics/skills',
	pick: { marketplace: 'anthropics/skills', name: 'brand-kit' },
	skills: [
		{ name: 'colors', description: 'Picks brand colors', folder: 'plugins/brand/skills/colors', license: 'MIT' },
		{ name: 'fonts', description: 'Picks brand fonts', folder: 'plugins/brand/skills/fonts', license: null },
	],
	mcpServers: ['figma'],
	skipped: [],
	files: ['plugins/brand/README.md', 'plugins/brand/skills/colors/SKILL.md', 'plugins/brand/skills/fonts/SKILL.md'],
	truncated: false,
	readme: 'plugins/brand/README.md',
	installed: null,
	update: null,
};

const text = (value: string) => new TextEncoder().encode(value);

const api = vi.hoisted(() => ({
	plugins: vi.fn(),
	catalog: vi.fn(async (repo: string) => ({
		entries: repo === 'anthropics/skills' ? [entry('document-skills'), entry('brand-kit'), entry('document-skills/pdf', { bundle: 'document-skills' })] : [entry('devin-tools')],
	})),
	installPlugin: vi.fn(async () => ({ plugins: [] as Plugin[], alwaysOn: [] as string[] })),
	setPluginEnabled: vi.fn(async () => ({ plugins: [] as Plugin[], alwaysOn: [] as string[] })),
	setAlwaysOnSkill: vi.fn(async () => ({ plugins: [] as Plugin[], alwaysOn: [] as string[] })),
	removePlugin: vi.fn(async () => ({ plugins: [] as Plugin[], alwaysOn: [] as string[] })),
	saveMarketplaces: vi.fn(async (marketplaces: string[]) => ({ marketplaces })),
	searchGitHub: vi.fn(async () => ({
		skills: [{ address: 'someone/agents/skills/lint', repo: 'someone/agents', name: 'lint', description: 'Lints before commits' }],
		repos: [{ address: 'someone/agents', description: 'Agent skills', stars: 1200 }],
		problems: ['GitHub’s code search limit is reached; it frees up within a minute.'],
	})),
	previewPlugin: vi.fn(async () => preview),
	skillInsights: vi.fn(),
	skillDetail: vi.fn(),
	skillEvals: vi.fn(async (): Promise<SkillEvalView> => ({ skill: 'tdd', judge: null, candidates: 0, pairCost: null, golden: [], evals: [] })),
	startSkillEval: vi.fn(async () => ({ id: 'eval_2' })),
	stopSkillEval: vi.fn(async () => ({ ok: true as const })),
	judgeEvalRun: vi.fn(async () => ({ ok: true as const })),
	draftSkillFix: vi.fn(async () => ({ draft: '---\nname: tdd\n---\nWrite the failing test first.' })),
	addGoldenCase: vi.fn(),
	removeGoldenCase: vi.fn(async () => ({ ok: true as const })),
	projects: vi.fn(async () => ({ projects: [{ id: 'project_1', repoFullName: 'acme/api' }] })),
	pluginFile: vi.fn(async (_repo: string, _sha: string, path: string) => text(path.endsWith('README.md') ? '# Brand kit\n\nEverything on brand.' : '---\nname: colors\n---\nUse the palette.')),
}));
vi.mock('@/lib/api', async (original) => ({ ...(await original<typeof import('@/lib/api')>()), api }));
vi.mock('@/lib/api/skill-evals', () => ({ api }));

const { SkillsPage } = await import('@/components/settings/skills');
const { SkillDetailPage } = await import('@/components/settings/skill-detail');

function open(at = '/settings/skills') {
	const root = createRootRoute({ component: Outlet });
	const tree = root.addChildren([
		createRoute({
			getParentRoute: () => root,
			path: '/settings/$section',
			validateSearch: sectionSearch,
			component: SkillsPage,
		}),
		createRoute({
			getParentRoute: () => root,
			path: '/settings/skills/view',
			validateSearch: skillViewSearch,
			component: SkillDetailPage,
		}),
	]);
	const router = createRouter({ routeTree: tree, history: createMemoryHistory({ initialEntries: [at] }) });
	render(
		<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
			<RouterProvider router={router} />
		</QueryClientProvider>,
	);
	return router;
}

describe('Skills settings', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		api.plugins.mockResolvedValue({ plugins: [installed], marketplaces: ['anthropics/skills', 'CognitionAI/devin-marketplace'] });
	});

	it('shows a single switch and a command count for an installed pack', async () => {
		open();
		const skills = await screen.findByLabelText('Skills in document-skills');
		expect(skills.textContent).toContain('2 skills');
		expect(screen.getByLabelText('1 overlapping skill')).toBeTruthy();
		expect(screen.getByRole('region', { name: 'Skill packs' }).querySelector('.skill-print')).toBeTruthy();
		await userEvent.click(screen.getByRole('switch', { name: 'Use document-skills' }));
		expect(api.setPluginEnabled).toHaveBeenCalledWith('plugin_1', false);
	});

	it('derives repeatable geometry from the plugin identity, including unknown subjects', () => {
		const updated = { ...installed, installedAt: '2026-11-05', sha: 'another-commit', enabled: false };
		expect(skillArt(installed)).toEqual(skillArt(updated));
		expect(skillArt(installed).shape).toBe('pages');
		const custom = { ...installed, id: 'plugin_828efaf1166abc70', name: 'gardening', description: 'Plant a garden' };
		expect(skillArt(custom)).toEqual(skillArt({ ...custom }));
		expect(skillArt(custom)).not.toEqual(skillArt({ ...custom, id: 'plugin_4a0dfa7162c8b87a' }));
	});

	it('copies a standalone command without navigating, and leaves inactive commands disabled', async () => {
		const user = userEvent.setup();
		const single = (name: string, enabled: boolean, active: boolean) => ({ ...installed, id: name, name, enabled, skills: [{ name, description: '', active }] });
		api.plugins.mockResolvedValue({ plugins: [installed, single('slide', true, true), single('notes', false, false), single('pdf', true, false)], marketplaces: [] });
		open();
		await user.click(await screen.findByRole('button', { name: 'Copy /slide' }));
		expect(await screen.findByText('Copied')).toBeTruthy();
		expect(await navigator.clipboard.readText()).toBe('/slide');
		expect(screen.getByRole('button', { name: 'Copy /notes' }).hasAttribute('disabled')).toBe(true);
		expect(screen.getByRole('button', { name: 'Copy /pdf' }).hasAttribute('disabled')).toBe(true);
		expect(api.previewPlugin).not.toHaveBeenCalled();
	});

	it('finds a slash command inside a pack and brings the match to the top of its Skills tab', async () => {
		api.previewPlugin.mockResolvedValueOnce({
			...preview, id: installed.id, name: installed.name, installed: { enabled: true, sha: installed.sha },
			skills: installed.skills.map((skill) => ({ ...skill, folder: skill.name, license: null })),
		});
		open();
		await userEvent.type(await screen.findByLabelText('Search skills'), '/xlsx');
		await userEvent.click(await screen.findByRole('link', { name: 'document-skills' }));
		const match = await screen.findByRole('button', { name: 'Copy /xlsx' });
		expect(match.getAttribute('title')).toMatch(/earlier plugin/);
		expect(screen.getAllByRole('button', { name: /^Copy \// })[0]).toBe(match);
		expect(api.previewPlugin).toHaveBeenCalledWith({ plugin: installed.id });
	});

	it('features available packs from configured catalogs without duplicating them in Browse', async () => {
		const skills = ['skills/pdf', 'skills/xlsx'];
		api.catalog.mockResolvedValueOnce({ entries: [entry('new-pack', { skills }), entry('old-pack', { installed: true, skills }), entry('single', { skills: ['one'] })] });
		open('/settings/skills?tab=discover');
		const featured = within(await screen.findByRole('region', { name: 'Featured packs' }));
		expect(featured.getAllByRole('link')).toHaveLength(1);
		expect(screen.getAllByRole('link', { name: 'new-pack' })).toHaveLength(1);
		expect(screen.getByRole('link', { name: 'single' })).toBeTruthy();
		await userEvent.click(featured.getByRole('button', { name: 'Install new-pack' }));
		expect(api.installPlugin).toHaveBeenCalledWith({ marketplace: 'anthropics/skills', name: 'new-pack' });
	});

	it('previews a GitHub address from Add skill without installing anything', async () => {
		open();
		await userEvent.click(await screen.findByRole('button', { name: 'Add skill' }));
		await userEvent.type(screen.getByLabelText('GitHub repository or folder'), 'owner/repo/skills/design');
		await userEvent.click(screen.getByRole('button', { name: 'Preview' }));
		await waitFor(() => expect(api.previewPlugin).toHaveBeenCalledWith({ address: 'owner/repo/skills/design' }));
		expect(api.installPlugin).not.toHaveBeenCalled();
	});

	it('opens on Discover when nothing is installed, and lists every marketplace', async () => {
		api.plugins.mockResolvedValue({ plugins: [], marketplaces: ['anthropics/skills', 'CognitionAI/devin-marketplace'] });
		open();
		expect(await screen.findByRole('link', { name: 'devin-tools' })).toBeTruthy();
		expect(screen.getByRole('tab', { name: 'Discover' }).getAttribute('aria-selected')).toBe('true');
		// A bundle's own skills wait for its page, or a search.
		expect(screen.queryByRole('link', { name: 'pdf' })).toBeNull();
		await userEvent.click(screen.getByRole('button', { name: 'Install brand-kit' }));
		expect(api.installPlugin).toHaveBeenCalledWith({ marketplace: 'anthropics/skills', name: 'brand-kit' });
	});

	it('searches the marketplaces at once and GitHub when typing pauses', async () => {
		const router = open('/settings/skills?tab=discover');
		await screen.findByRole('link', { name: 'brand-kit' });
		await userEvent.type(screen.getByRole('searchbox', { name: 'Search skills' }), 'pdf');
		expect(screen.getByRole('link', { name: 'pdf' })).toBeTruthy();
		expect(screen.queryByRole('link', { name: 'brand-kit' })).toBeNull();
		expect(router.state.location.search).toMatchObject({ tab: 'discover', q: 'pdf' });

		const github = await screen.findByRole('region', { name: 'On GitHub' });
		await within(github).findByRole('link', { name: 'lint' });
		expect(api.searchGitHub).toHaveBeenCalledTimes(1);
		expect(api.searchGitHub).toHaveBeenCalledWith('pdf', expect.anything());
		expect(within(github).getByText(/code search limit/)).toBeTruthy();
		expect(within(github).getByRole('link', { name: /someone\/agents.*1,200/ })).toBeTruthy();
	});

	it('keeps a matching search in both tabs until explicitly cleared', async () => {
		const router = open();
		const search = await screen.findByRole('searchbox', { name: 'Search skills' });
		await userEvent.type(search, '/pdf');
		await userEvent.click(screen.getByRole('tab', { name: 'Discover' }));
		expect(screen.getByDisplayValue('/pdf')).toBe(search);
		expect(await screen.findByRole('link', { name: 'pdf' })).toBeTruthy();
		expect(router.state.location.search).toMatchObject({ tab: 'discover', q: '/pdf' });
		await userEvent.click(screen.getByRole('tab', { name: /^Installed/ }));
		expect(await screen.findByText('/pdf')).toBeTruthy();
		expect(router.state.location.search).toMatchObject({ tab: 'installed', q: '/pdf' });
		await userEvent.clear(search);
		await userEvent.click(screen.getByRole('tab', { name: 'Discover' }));
		expect(await screen.findByRole('link', { name: 'brand-kit' })).toBeTruthy();
		expect(router.state.location.search.q).toBeUndefined();
	});

	it('keeps the slash in the search field but searches Discover and GitHub by command name', async () => {
		api.catalog.mockResolvedValueOnce({ entries: [entry('lint')] });
		open();
		await userEvent.type(await screen.findByRole('searchbox', { name: 'Search skills' }), '/lint');
		await userEvent.click(await screen.findByRole('button', { name: 'Search Discover instead' }));
		expect(await screen.findByRole('button', { name: 'Install lint' })).toBeTruthy();
		expect(screen.getByDisplayValue('/lint')).toBeTruthy();
		await waitFor(() => expect(api.searchGitHub).toHaveBeenCalledWith('lint', expect.anything()));
	});

	it('offers to open a pasted GitHub address', async () => {
		const router = open('/settings/skills?tab=discover&q=acme/kit');
		await userEvent.click(await screen.findByRole('link', { name: /Open acme\/kit/ }));
		await waitFor(() => expect(router.state.location.pathname).toBe('/settings/skills/view'));
		expect(api.previewPlugin).toHaveBeenCalledWith({ address: 'acme/kit' });
		expect(api.searchGitHub).not.toHaveBeenCalled();
	});

	it.each(['late success', 'late error'])('keeps a second pin when the first request finishes last: %s', async (outcome) => {
		const user = userEvent.setup();
		const view = (...names: string[]) => ({
			plugins: ['alpha', 'beta'].map((name) => ({ ...installed, id: name, name, skills: [{ name, description: name, active: true, alwaysOn: names.includes(name) }] })),
			alwaysOn: names,
			marketplaces: [],
		});
		api.plugins.mockResolvedValue(view());
		const first = Promise.withResolvers<ReturnType<typeof view>>();
		api.setAlwaysOnSkill.mockReturnValueOnce(first.promise).mockResolvedValueOnce(outcome === 'late success' ? view('alpha', 'beta') : view('beta'));
		open();
		await user.click(await screen.findByRole('button', { name: 'Always load /alpha' }));
		await user.click(screen.getByRole('button', { name: 'Always load /beta' }));
		await waitFor(() => expect(screen.getByRole('button', { name: 'Stop always loading /beta' }).hasAttribute('disabled')).toBe(false));
		if (outcome === 'late success') first.resolve(view('alpha'));
		else first.reject(new Error('Save failed'));
		const label = outcome === 'late success' ? 'Stop always loading /alpha' : 'Always load /alpha';
		await waitFor(() => expect(screen.getByRole('button', { name: label }).hasAttribute('disabled')).toBe(false));
		expect(screen.getByRole('button', { name: 'Stop always loading /beta' })).toBeTruthy();
		expect(screen.getByRole('button', { name: 'Remove /beta from always-on skills' })).toBeTruthy();
	});

	it('pins an individual skill always-on without navigating, adds a repo skill by name, removes it, and filters by Always on', async () => {
		const user = userEvent.setup();
		const slide: Plugin = { ...installed, id: 'plugin_slide', name: 'slide', enabled: true, skills: [{ name: 'slide', description: 'Slides', active: true, alwaysOn: false, tokens: 300 }] };
		const withCaveman: Plugin = { ...installed, id: 'plugin_notes', name: 'notes', enabled: true, skills: [{ name: 'notes', description: 'Notes', active: true, alwaysOn: true, tokens: 500 }] };
		api.plugins.mockResolvedValue({ plugins: [installed, slide, withCaveman], marketplaces: ['anthropics/skills'], alwaysOn: ['notes'] });
		api.setAlwaysOnSkill.mockResolvedValueOnce({
			plugins: [installed, { ...slide, skills: [{ ...slide.skills[0]!, alwaysOn: true }] }, withCaveman],
			alwaysOn: ['notes', 'slide'],
		});
		api.setAlwaysOnSkill.mockResolvedValueOnce({
			plugins: [installed, { ...slide, skills: [{ ...slide.skills[0]!, alwaysOn: true }] }, withCaveman],
			alwaysOn: ['notes', 'slide', 'caveman'],
		});
		api.setAlwaysOnSkill.mockResolvedValueOnce({
			plugins: [installed, { ...slide, skills: [{ ...slide.skills[0]!, alwaysOn: true }] }, withCaveman],
			alwaysOn: ['notes', 'slide'],
		});
		open();
		const bar = await screen.findByRole('region', { name: 'Always in system prompt' });
		expect(within(bar).getByText('/notes')).toBeTruthy();

		await user.click(screen.getByRole('button', { name: 'Always load /slide' }));
		expect(api.setAlwaysOnSkill).toHaveBeenCalledWith('slide', true);
		expect(api.previewPlugin).not.toHaveBeenCalled();

		await user.click(within(bar).getByRole('button', { name: 'Add by name' }));
		await user.type(screen.getByLabelText('Skill name to always load'), '/caveman');
		await user.click(screen.getByRole('button', { name: 'Add' }));
		await waitFor(() => expect(api.setAlwaysOnSkill).toHaveBeenCalledWith('caveman', true));
		expect(await within(bar).findByText('/caveman')).toBeTruthy();

		await user.click(within(bar).getByRole('button', { name: 'Remove /caveman from always-on skills' }));
		await waitFor(() => expect(api.setAlwaysOnSkill).toHaveBeenCalledWith('caveman', false));

		await user.click(screen.getByRole('button', { name: 'Filter: All skills' }));
		await user.click(screen.getByRole('menuitem', { name: 'Always on' }));
		expect(screen.queryByRole('link', { name: 'document-skills' })).toBeNull();
		expect(screen.getByRole('link', { name: 'notes' })).toBeTruthy();
	});

	it('shows the always-on count badge on a pack and toggles individual skills in its Skills tab', async () => {
		const user = userEvent.setup();
		const pack: Plugin = {
			...installed,
			skills: [
				{ name: 'pdf', description: 'Work with PDFs', active: true, alwaysOn: true, tokens: 400 },
				{ name: 'xlsx', description: 'Work with spreadsheets', active: true, alwaysOn: false, tokens: 600 },
			],
		};
		api.plugins.mockResolvedValue({ plugins: [pack], marketplaces: ['anthropics/skills'], alwaysOn: ['pdf'] });
		api.previewPlugin.mockResolvedValueOnce({
			...preview,
			id: pack.id,
			name: pack.name,
			installed: { enabled: true, sha: pack.sha },
			skills: pack.skills.map((skill) => ({ name: skill.name, description: skill.description, folder: skill.name, license: null })),
		});
		api.setAlwaysOnSkill.mockResolvedValueOnce({
			plugins: [{ ...pack, skills: [pack.skills[0]!, { ...pack.skills[1]!, alwaysOn: true }] }],
			alwaysOn: ['pdf', 'xlsx'],
		});
		open();
		const badge = await screen.findByLabelText('1 always-on skill in document-skills');
		expect(badge.textContent).toContain('1 always on');
		await user.click(badge);
		expect(await screen.findByRole('button', { name: 'Stop always loading /pdf' })).toBeTruthy();
		await user.click(screen.getByRole('button', { name: 'Always load /xlsx' }));
		expect(api.setAlwaysOnSkill).toHaveBeenCalledWith('xlsx', true);
	});
});

describe('Skills › Usage', () => {
	const row = (skill: string, fields: Partial<SkillRow> = {}): SkillRow => ({
		skill, source: 'installed', versions: 1, tasksOffered: 8, tasksUsing: 4, tasksPutToWork: 3, activations: 5, named: 2, subagent: 0,
		requests: { hits: 2, of: 2 }, repos: 1, repoNames: ['acme/api'], mergedPrs: 0, weeksActive: 2, weeks: 3, coUsed: [], credit: 0, mergedShaped: 0, closedShaped: 0, linesMerged: 0,
		byFile: false, mergeRate: { hits: 2, of: 4 }, lift: { used: { hits: 2, of: 4 }, unused: { hits: 1, of: 4 }, value: null }, severeFindings: 0,
		scriptRuns: 0, failedScripts: 0, problems: 0, spend: 0, costPerCredit: null, windowMinutes: 0, loadTokens: 0, idleListingTokens: 0, ...fields,
	});
	beforeEach(() => {
		vi.clearAllMocks();
		api.plugins.mockResolvedValue({ plugins: [installed], marketplaces: ['anthropics/skills'] });
		api.skillInsights.mockResolvedValue({
			days: 30,
			totals: { tasks: 12, tasksWithSkills: 7, mergedPrs: 5, mergedWithSkills: 3, credit: 2.4, spend: 4.5, idleListingTokens: 12_000 },
			skills: [row('tdd', { source: 'repo', tasksUsing: 6, mergedPrs: 3, spend: 3.6, severeFindings: 1 }), row('pdf', { mergedPrs: 1, problems: 2 })],
			dormant: [{ skill: 'xlsx', source: 'installed', tasksOffered: 9, listingTokens: 40, idleListingTokens: 12_000 }],
		} satisfies SkillInsights);
		api.skillDetail.mockResolvedValue({
			skill: 'tdd', days: 30, row: row('tdd', { coUsed: ['pdf'], mergedPrs: 3, spend: 3.6, windowMinutes: 14, loadTokens: 2400 }),
			funnel: { offered: 8, requested: 2, invoked: 4, used: 3, shaped: 3 },
			weekly: [], versions: [],
			pulls: [{ url: 'https://github.com/acme/api/pull/7', title: 'Add retries', repo: 'acme/api', outcome: 'merged', decidedAt: '2026-12-10T00:00:00Z' }],
			problems: [{ text: 'The test runner is missing', at: '2026-12-10T00:00:00Z', sessionId: 't1' }],
		} satisfies SkillDetail);
	});

	it('ranks skills by merged pull requests, opens one to its funnel and pull requests, and lists dormant skills', async () => {
		const router = open('/settings/skills?tab=usage');
		expect(await screen.findByText(/3 of 5 merged pull requests came from tasks that used one. Model calls while skills were loaded cost \$4.50/)).toBeTruthy();
		const names = screen.getAllByRole('row').map((item) => item.querySelector('button[aria-expanded]')?.textContent).filter(Boolean);
		expect(names).toEqual(['tddapi', 'pdfinstalled']);
		const tdd = screen.getAllByRole('row')[1]!;
		expect([...tdd.querySelectorAll('td')].map((cell) => cell.textContent)).toEqual(['tddapi', '6', '3', '2', '75%', '1', '$3.60']);
		expect(screen.getByRole('button', { name: 'About merged prs' })).toBeTruthy();
		expect(screen.queryByText(/pts$/)).toBeNull();
		expect(screen.getByText('$3.60').getAttribute('title')).toBe('$1.20 per merged pull request');
		expect(api.skillInsights).toHaveBeenCalledWith(30);
		await userEvent.click(screen.getByRole('button', { name: /tdd/ }));
		expect(api.skillDetail).toHaveBeenCalledWith('tdd', 30);
		expect((await screen.findByRole('link', { name: 'Add retries' })).getAttribute('href')).toBe('https://github.com/acme/api/pull/7');
		expect(screen.getByRole('list', { name: 'From offered to merged' }).textContent).toContain('3 PRs');
		expect(screen.queryByText(/%$/, { selector: 'li span' })).toBeNull();
		expect(screen.getByText('The test runner is missing')).toBeTruthy();
		const details = screen.getByLabelText('Details');
		expect(within(details).getByText('14 min')).toBeTruthy();
		expect(within(details).getByText('2.4K tokens')).toBeTruthy();
		expect(within(details).getByText('2 times')).toBeTruthy();
		expect(within(details).getByText('api')).toBeTruthy();
		expect(within(details).getByText('$1.20 per merged PR')).toBeTruthy();
		expect(within(details).getByText('loaded 100% of those')).toBeTruthy();
		expect(within(details).queryByText('Loaded by a subagent')).toBeNull();
		expect(within(details).getByRole('button', { name: 'About stays loaded' })).toBeTruthy();
		expect(screen.getByText(/offered in 9 tasks · 12K tokens/)).toBeTruthy();
		await userEvent.click(screen.getByRole('radio', { name: '90 days' }));
		await waitFor(() => expect(api.skillInsights).toHaveBeenCalledWith(90));
		await userEvent.click(screen.getByRole('button', { name: 'Find in Installed' }));
		await waitFor(() => expect(router.state.location.search).toMatchObject({ tab: 'installed', q: 'xlsx' }));
	});

	it('replays a skill with and without it, keeps the pair blind until picked, and drafts a fix when it loses', async () => {
		const pair = (id: string, fields: Partial<EvalRunView>): EvalRunView => ({
			id, position: 0, caseKind: 'real', grader: 'model', status: 'done', prompt: 'Add retries', verdict: null, reason: null, error: null,
			a: { patch: '+retry()', cost: 0.4, isWith: null }, b: { patch: '+loop()', cost: 0.3, isWith: null }, withActivated: true, ...fields,
		});
		api.skillEvals.mockResolvedValue({
			skill: 'tdd', judge: 'claude-sonnet-5-5', candidates: 7, pairCost: 0.7,
			golden: [{ id: 'case_1', projectId: 'project_1', prompt: 'Fix the flaky clock test', expectation: 'Fake timers', createdAt: '2026-12-10T00:00:00Z' }],
			evals: [{
				id: 'eval_1', status: 'done', createdAt: '2026-12-10T00:00:00Z', finishedAt: '2026-12-11T00:00:00Z', draftFix: null,
				summary: { judged: 2, withWins: 0, withoutWins: 1, ties: 1, activated: 2, finished: 3, costWith: 1.2, costWithout: 0.9, weak: true },
				runs: [
					pair('run_1', { verdict: 'without', reason: 'B handles the timeout.', a: { patch: '+retry()', cost: 0.4, isWith: true }, b: { patch: '+loop()', cost: 0.3, isWith: false } }),
					pair('run_2', { position: 1, grader: 'you', status: 'waiting_you', prompt: 'Cache the plan list' }),
				],
			}],
		} satisfies SkillEvalView);
		open('/settings/skills?tab=usage');
		await userEvent.click(await screen.findByRole('button', { name: /tdd/ }));
		const section = await screen.findByRole('region', { name: 'Does it help?' });
		expect(api.skillEvals).toHaveBeenCalledWith('tdd');
		expect(within(section).getByText('With it won 0 of 2, without it 1 · 1 tie')).toBeTruthy();
		expect(within(section).getByText('Without it was better')).toBeTruthy();
		expect(within(section).getByText('Your pick')).toBeTruthy();
		expect(within(section).getByText('A')).toBeTruthy();
		expect(within(section).queryByText(/with it\)/)).toBeNull();
		await userEvent.click(within(section).getByRole('button', { name: 'B' }));
		expect(api.judgeEvalRun).toHaveBeenCalledWith('run_2', 'B');
		await userEvent.click(within(section).getByRole('button', { name: 'Draft a fix' }));
		expect(api.draftSkillFix).toHaveBeenCalledWith('eval_1');
		expect(await within(section).findByText(/Write the failing test first/)).toBeTruthy();
		expect(within(section).getByText('Fix the flaky clock test')).toBeTruthy();
		expect(within(section).getByText('About $4.20: two runs per pair')).toBeTruthy();
		await userEvent.click(within(section).getByRole('radio', { name: '10 pairs' }));
		await userEvent.click(within(section).getByRole('button', { name: 'Replay 8 pairs' }));
		expect(api.startSkillEval).toHaveBeenCalledWith('tdd', 10);
	});

	it('leaves replays out until a skill has enough merged pull requests to sample', async () => {
		api.skillEvals.mockResolvedValue({ skill: 'tdd', judge: 'claude-sonnet-5-5', candidates: 2, pairCost: 0.7, golden: [], evals: [] } satisfies SkillEvalView);
		open('/settings/skills?tab=usage');
		await userEvent.click(await screen.findByRole('button', { name: /tdd/ }));
		expect(await screen.findByRole('link', { name: 'Add retries' })).toBeTruthy();
		await waitFor(() => expect(api.skillEvals).toHaveBeenCalledWith('tdd'));
		expect(screen.queryByRole('region', { name: 'Does it help?' })).toBeNull();
		expect(screen.queryByText('Your test tasks')).toBeNull();
	});
});

describe('A plugin page', () => {
	beforeEach(() => vi.clearAllMocks());

	it('shows the README, the skills and every file before installing, then installs', async () => {
		open('/settings/skills/view?marketplace=anthropics%2Fskills&name=brand-kit');
		expect(await screen.findByRole('heading', { name: 'brand-kit' })).toBeTruthy();
		expect(api.previewPlugin).toHaveBeenCalledWith({ marketplace: 'anthropics/skills', name: 'brand-kit' });
		expect(await screen.findByText('Everything on brand.')).toBeTruthy();
		expect(screen.getByText(/Also declares MCP servers \(figma\)/)).toBeTruthy();

		// The Files tab opens the README the Overview already read.
		await userEvent.click(screen.getByRole('tab', { name: /Files/ }));
		expect(await screen.findByText('Everything on brand.')).toBeTruthy();
		expect(screen.getByRole('button', { name: 'README.md' }).getAttribute('aria-current')).toBe('true');

		await userEvent.click(screen.getByRole('tab', { name: /Skills/ }));
		expect(screen.getByText('/fonts')).toBeTruthy();
		expect(screen.queryByRole('button', { name: 'Copy /fonts' })).toBeNull();
		await userEvent.click(screen.getAllByRole('button', { name: 'View SKILL.md' })[0] as HTMLElement);
		expect(await screen.findByText('Use the palette.')).toBeTruthy();
		expect(api.pluginFile).toHaveBeenCalledWith('acme/kit', 'f'.repeat(40), 'plugins/brand/skills/colors/SKILL.md');
		expect(screen.getByRole('button', { name: 'SKILL.md' }).getAttribute('aria-current')).toBe('true');

		await userEvent.click(screen.getByRole('button', { name: 'Install 2 skills' }));
		expect(api.installPlugin).toHaveBeenCalledWith({ marketplace: 'anthropics/skills', name: 'brand-kit' });
	});

	it('uses the sanitized document renderer in Overview and Files without changing source mode', async () => {
		api.pluginFile.mockImplementationOnce(async () => text(anatomyReadme));
		open('/settings/skills/view?plugin=plugin_9');
		expect(await screen.findByRole('heading', { name: 'Anatomy' })).toBeTruthy();
		expect(screen.getByRole('img', { name: 'Claude Code skill' })).toBeTruthy();
		expect(screen.getByText('precise figures').tagName).toBe('STRONG');
		expect(document.querySelector('.sg-markdown script, .sg-markdown iframe')).toBeNull();
		api.pluginFile.mockImplementationOnce(async () => text(anatomyReadme));
		await userEvent.click(screen.getByRole('tab', { name: /Files/ }));
		expect(await screen.findByRole('heading', { name: 'Anatomy' })).toBeTruthy();
		await userEvent.click(screen.getByRole('radio', { name: 'Source' }));
		expect(await shadowCodeText()).toContain('<h1 align="center">Anatomy</h1>');
		await userEvent.click(screen.getByRole('radio', { name: 'Preview' }));
		expect(screen.getByRole('heading', { name: 'Anatomy' })).toBeTruthy();
	});

	it.each(['SKILL.md', null])('renders a root-only SKILL.md identically in Overview and Files (readme: %s)', async (readme) => {
		api.previewPlugin.mockResolvedValueOnce({
			...preview,
			source: { ...preview.source, path: '' },
			skills: [{ ...preview.skills[0]!, folder: '' }],
			files: ['SKILL.md'],
			readme,
			added: readme ? 'anatomy.md' : undefined,
		});
		api.pluginFile.mockImplementationOnce(async () => text(anatomySkill));
		open('/settings/skills/view?plugin=plugin_9');
		const overview = await screen.findByRole('region', { name: 'Frontmatter' });
		expect(overview.textContent).toContain('wheresryan22');
		expect(overview.textContent).toContain('webgl');
		expect(screen.getByRole('heading', { name: 'Anatomy instructions' })).toBeTruthy();
		const metadata = overview.innerHTML;
		api.pluginFile.mockImplementationOnce(async () => text(anatomySkill));
		await userEvent.click(screen.getByRole('tab', { name: /Files/ }));
		expect((await screen.findByRole('region', { name: 'Frontmatter' })).innerHTML).toBe(metadata);
		const toggle = screen.getByRole('radiogroup', { name: 'Show Markdown as' });
		const header = toggle.closest('[data-plugin-file-header]');
		expect(header).not.toBeNull();
		expect(within(header as HTMLElement).getByText('SKILL.md')).toBeTruthy();
		expect(screen.getAllByRole('radiogroup', { name: 'Show Markdown as' })).toHaveLength(1);
		await userEvent.click(within(toggle).getByRole('radio', { name: 'Source' }));
		expect(screen.queryByRole('region', { name: 'Frontmatter' })).toBeNull();
		expect(await shadowCodeText()).toContain('metadata:');
		await userEvent.click(within(toggle).getByRole('radio', { name: 'Preview' }));
		expect(screen.getByRole('region', { name: 'Frontmatter' }).innerHTML).toBe(metadata);
	});

	it('updates an installed plugin to its newer commit', async () => {
		api.previewPlugin.mockResolvedValueOnce({ ...preview, installed: { sha: preview.sha, enabled: true }, update: 'e'.repeat(40) });
		open('/settings/skills/view?plugin=plugin_9');
		await userEvent.click(await screen.findByRole('button', { name: 'Update' }));
		expect(api.installPlugin).toHaveBeenCalledWith({ plugin: 'plugin_9' });
	});
	it('requires confirmation on the preview before removing an installed pack', async () => {
		api.previewPlugin.mockResolvedValue({ ...preview, id: installed.id, installed: { sha: installed.sha, enabled: true } });
		api.removePlugin.mockResolvedValue({ plugins: [], alwaysOn: [] });
		open('/settings/skills/view?plugin=plugin_1');
		await userEvent.click(await screen.findByRole('button', { name: 'Remove' }));
		expect(api.removePlugin).not.toHaveBeenCalled();
		await userEvent.click(screen.getByRole('button', { name: 'Click again to remove' }));
		expect(api.removePlugin).toHaveBeenCalledWith(installed.id);
	});

	it('draws a README\'s images: plugin files fetched on demand, remote badges directly', async () => {
		const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:img');
		api.previewPlugin.mockResolvedValueOnce({
			...preview,
			files: [...preview.files, 'plugins/brand/images/diagram.png', 'plugins/brand/assets/logo.svg'],
		});
		api.pluginFile.mockImplementation(async (_repo: string, _sha: string, path: string) => {
			if (path.endsWith('README.md'))
				return text('# Brand kit\n\n![Diagram](images/diagram.png)\n\n<img src="assets/logo.svg" alt="Logo">\n\n<img src="https://img.shields.io/x" alt="build">');
			return new Uint8Array([137, 80, 78, 71]);
		});
		open('/settings/skills/view?marketplace=anthropics%2Fskills&name=brand-kit');
		await screen.findByRole('heading', { name: 'brand-kit' });
		// A markdown image and an <img> tag both resolve to files inside the plugin.
		await waitFor(() => expect(api.pluginFile).toHaveBeenCalledWith('acme/kit', 'f'.repeat(40), 'plugins/brand/images/diagram.png'));
		await waitFor(() => expect(api.pluginFile).toHaveBeenCalledWith('acme/kit', 'f'.repeat(40), 'plugins/brand/assets/logo.svg'));
		expect(await screen.findByRole('img', { name: 'Diagram' })).toBeTruthy();
		expect(await screen.findByRole('img', { name: 'Logo' })).toBeTruthy();
		expect(await screen.findByRole('img', { name: 'build' })).toBeTruthy();
		create.mockRestore();
	});

	it('hides and shows the file tree', async () => {
		localStorage.removeItem('anton.plugin.tree-hidden');
		open('/settings/skills/view?marketplace=anthropics%2Fskills&name=brand-kit');
		await userEvent.click(await screen.findByRole('tab', { name: /Files/ }));
		expect(await screen.findByRole('button', { name: 'README.md' })).toBeTruthy();
		await userEvent.click(screen.getByRole('button', { name: 'Hide the file tree' }));
		expect(screen.queryByRole('button', { name: 'README.md' })).toBeNull();
		await userEvent.click(screen.getByRole('button', { name: 'Show the file tree' }));
		expect(await screen.findByRole('button', { name: 'README.md' })).toBeTruthy();
		localStorage.removeItem('anton.plugin.tree-hidden');
	});
});
