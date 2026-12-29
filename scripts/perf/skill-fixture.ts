import type { CatalogItem, Plugin, PluginPreview } from '../../src/web/lib/api/plugins.ts';

const anthropic = 'anthropics/skills';
const devin = 'CognitionAI/devin-marketplace';
const artifacts = 'added-files';

function plugin(repo: string, name: string, description: string, commands = name, marketplace: string | null = null): Plugin {
	const source = { repo, path: repo === artifacts ? `${name}.zip` : '', ref: null };
	return {
		id: `plugin_${name}`, name, description, source, sha: 'bcf49cd', marketplace,
		skills: commands.split(' ').map((skill) => ({ name: skill, description, active: true })),
		mcpServers: [], skipped: [], enabled: true, installedAt: '2026-10-01T00:00:00Z',
		pick: marketplace ? { marketplace, name } : repo === artifacts ? null : { address: repo },
	};
}

export function skillFixture() {
	const shelf = [
		plugin('cathrynlavery/diagram-design', 'diagram-design', 'Create architecture diagrams, flowcharts and timelines as branded HTML or SVG.'),
		plugin('wheresryan22/anatomy', 'anatomy', 'Explain how something works with a detailed isometric SVG illustration.'),
		plugin(anthropic, 'frontend-design', 'Build expressive, production-ready interfaces with a clear visual direction.', 'frontend-design', anthropic),
		plugin('jakubkrehel/skills', 'interfaces', 'Design, review and stress-test interfaces, from layout to accessibility.',
			'better-accessibility better-colors better-interface better-layout better-typography better-ui better-writing break build-design explain-interface interface-review state-machine teardown variant'),
		plugin(artifacts, 'indstocks', 'Read account positions and manage orders through the INDstocks API.'),
		plugin(artifacts, 'indstocks-intraday', 'Plan intraday trades and review NSE market activity with INDstocks.'),
		plugin(artifacts, 'personal-notes-api', 'Search, read and edit Markdown files in a personal notes vault.'),
		plugin('emilkowalski/skills', 'emil', 'Fine-tune motion, gestures and the details that make interfaces feel natural.',
			'animate animate-expo animation-performance animation-vocabulary apple-design ask-emil ask-sonner break-ui choreograph emil-design-eng find-animation-opportunities fix-layout-shift gestures improve-animations interrupt-ui learn-taste mobile-native pick-ui-library prototype remove-animations review-animations write-swift'),
		plugin(artifacts, 'anton-prototype', 'Prototype Anton interfaces with the app’s real tokens, components and motion.'),
	];
	const items = [
		...shelf,
		plugin(anthropic, 'document-skills', 'Read, edit and create PDFs, documents, spreadsheets and slide decks.', 'pdf docx pptx xlsx', anthropic),
		plugin(anthropic, 'creative-studio', 'Make posters, generative artwork and themes from a design brief.', 'algorithmic-art canvas-design theme-factory brand-guidelines', anthropic),
		plugin(devin, 'developer-tools', 'Review code, diagnose test failures and explain changes in a project.', 'code-review debug-tests explain-code', devin),
		...['mcp-builder', 'skill-creator', 'web-artifacts-builder', 'webapp-testing'].map((name) => plugin(anthropic, name, `Instructions for /${name}.`, name, anthropic)),
	];
	const plugins = new Map(shelf.map((p) => [p.id, p]));
	const alwaysOn = new Set<string>();
	let marketplaces = [anthropic, devin];
	const view = () => ({
		plugins: [...plugins.values()].map((p) => ({
			...p,
			skills: p.skills.map((skill) => ({ ...skill, alwaysOn: alwaysOn.has(skill.name), tokens: 420 })),
		})),
		marketplaces,
		alwaysOn: [...alwaysOn],
	});
	function setAlwaysOn(raw: unknown, on: unknown) {
		const name = typeof raw === 'string' ? raw.trim().replace(/^\/+/, '').toLowerCase() : '';
		if (!name || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name)) return { error: `"${String(raw ?? '')}": a skill name uses lowercase letters, digits and single dashes` };
		if (on) alwaysOn.add(name);
		else alwaysOn.delete(name);
		return view();
	}
	function remove(id: string) {
		const existing = plugins.get(id);
		plugins.delete(id);
		if (existing) {
			const remaining = new Set([...plugins.values()].flatMap((p) => p.skills.map((s) => s.name)));
			for (const skill of existing.skills) if (!remaining.has(skill.name)) alwaysOn.delete(skill.name);
		}
		return view();
	}
	function saveSources(sources: unknown) {
		if (Array.isArray(sources)) marketplaces = sources.filter((source) => typeof source === 'string');
		return { marketplaces };
	}
	function search(query: string) {
		const skills = items.filter(({ source, name }) => source.repo !== artifacts && name.includes(query.toLowerCase()))
			.map(({ source, name, description }) => ({ address: source.repo, repo: source.repo, name, description }));
		return { skills, repos: [], problems: [] };
	}
	function catalog(repo: string | null): CatalogItem[] {
		return items.filter((item) => item.marketplace === repo).map(({ id, source, name, description, skills }) => ({
			id, source, name, description, skills: skills.map((skill) => `skills/${skill.name}`), installed: plugins.has(id),
		}));
	}
	function preview(params: URLSearchParams): PluginPreview | undefined {
		const item = items.find((p) => p.id === params.get('plugin') || p.name === params.get('name') || p.source.repo === params.get('address'));
		if (!item) return;
		const saved = plugins.get(item.id);
		return {
			...item, pick: item.pick ?? { plugin: item.id }, added: item.source.repo === artifacts ? item.source.path : undefined,
			skills: item.skills.map((skill) => ({ ...skill, folder: `skills/${skill.name}`, license: null })),
			files: item.skills.map((skill) => `skills/${skill.name}/SKILL.md`), readme: null, truncated: false,
			installed: saved ? { enabled: saved.enabled, sha: saved.sha } : null, update: null,
		};
	}
	function change(id: string | undefined, body: Record<string, unknown>) {
		const item = items.find((item) => id ? id === item.id : item.name === body.name || item.id === body.plugin || item.source.repo === body.address);
		if (item) {
			const enabled = body.enabled !== false;
			plugins.set(item.id, { ...item, enabled, skills: item.skills.map((skill) => ({ ...skill, active: enabled })) });
		}
		return view();
	}
	return { view, catalog, preview, change, setAlwaysOn, remove, plugins, saveSources, search };
}
