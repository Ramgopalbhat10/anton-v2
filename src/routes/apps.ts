import { Hono } from 'hono';
import * as v from 'valibot';
import { editApp, getApp, listApps, resolveApp } from '../services/apps/apps.ts';
import { body, sameOriginSettings } from './shared.ts';

const app = new Hono();

app.use('/api/apps/resolve', sameOriginSettings);
app.use('/api/apps/:slug', async (c, next) => {
	if (c.req.method === 'PATCH') return sameOriginSettings(c, next);
	await next();
});

app.get('/api/apps', async (c) => c.json({ apps: await listApps() }));
app.post('/api/apps/resolve', async (c) => {
	const { sessionId, path } = await body(
		c,
		v.object({
			sessionId: v.pipe(v.string(), v.minLength(1), v.maxLength(200)),
			path: v.pipe(v.string(), v.minLength(1), v.maxLength(400)),
		}),
	);
	return c.json(await resolveApp(sessionId, path));
});
app.get('/api/apps/:slug', async (c) => c.json(await getApp(c.req.param('slug'))));
app.patch('/api/apps/:slug', async (c) => {
	const patch = await body(
		c,
		v.object({
			title: v.optional(v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(120))),
			pinned: v.optional(v.boolean()),
		}),
	);
	return c.json(await editApp(c.req.param('slug'), patch));
});

export const appRoutes = app;
