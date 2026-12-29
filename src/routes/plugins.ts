import { Hono } from 'hono';
import * as v from 'valibot';
import { alwaysOnSkills, catalog, installPlugin, marketplaces, pluginFile, pluginsView, previewPlugin, removePlugin, searchGitHub, setAlwaysOnSkill, setEnabled, setMarketplaces } from '../services/settings/plugins.ts';
import { valid, body, bytes, sameOriginSettings } from './shared.ts';

const app = new Hono();
app.use('/api/plugins/*', sameOriginSettings);
app.use('/api/settings/marketplaces', sameOriginSettings);

app.get('/api/plugins', async (c) => {
	const [plugins, list, alwaysOn] = await Promise.all([pluginsView(), marketplaces(), alwaysOnSkills()]);
	return c.json({ plugins, marketplaces: list, alwaysOn });
});
app.put('/api/settings/marketplaces', async (c) => {
	const input = await body(c, v.object({ marketplaces: v.pipe(v.array(v.pipe(v.string(), v.trim(), v.minLength(1))), v.maxLength(20)) }));
	return c.json({ marketplaces: await setMarketplaces(input.marketplaces) });
});
app.get('/api/marketplaces/catalog', async (c) => c.json({ entries: await catalog(c.req.query('repo') ?? '', c.req.query('bundle')) }));
const PLUGIN_PICK = v.union([
	v.object({ marketplace: v.pipe(v.string(), v.minLength(1)), name: v.pipe(v.string(), v.minLength(1)) }),
	v.object({ address: v.pipe(v.string(), v.trim(), v.minLength(1)) }),
	v.object({ plugin: v.pipe(v.string(), v.minLength(1)) }),
]);
app.post('/api/plugins', async (c) => {
	await installPlugin(await body(c, PLUGIN_PICK));
	const [plugins, alwaysOn] = await Promise.all([pluginsView(), alwaysOnSkills()]);
	return c.json({ plugins, alwaysOn });
});
app.put('/api/plugins/always-on', async (c) => {
	const { skill, alwaysOn } = await body(c, v.object({ skill: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(65)), alwaysOn: v.boolean() }));
	const list = await setAlwaysOnSkill(skill, alwaysOn);
	return c.json({ plugins: await pluginsView(), alwaysOn: list });
});
app.get('/api/plugins/preview', async (c) => c.json(await previewPlugin(valid(PLUGIN_PICK, c.req.query()))));
app.get('/api/plugins/file', async (c) => bytes(c, await pluginFile(c.req.query('repo') ?? '', c.req.query('sha') ?? '', c.req.query('path') ?? '')));
app.get('/api/skills/search', async (c) => c.json(await searchGitHub(c.req.query('q') ?? '')));
app.patch('/api/plugins/:id', async (c) => {
	const { enabled } = await body(c, v.object({ enabled: v.boolean() }));
	await setEnabled(c.req.param('id'), enabled);
	const [plugins, alwaysOn] = await Promise.all([pluginsView(), alwaysOnSkills()]);
	return c.json({ plugins, alwaysOn });
});
app.delete('/api/plugins/:id', async (c) => {
	await removePlugin(c.req.param('id'));
	const [plugins, alwaysOn] = await Promise.all([pluginsView(), alwaysOnSkills()]);
	return c.json({ plugins, alwaysOn });
});

export const pluginRoutes = app;
