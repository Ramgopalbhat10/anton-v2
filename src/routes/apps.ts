import { Hono } from 'hono';
import * as v from 'valibot';
import { editApp, getApp, listApps, resolveApp } from '../services/apps/apps.ts';
import { decideAppApproval, registerBridge, resolveAppCall, unregisterBridge } from '../services/apps/bridge.ts';
import { body, sameOriginSettings } from './shared.ts';

const app = new Hono();

app.use('/api/apps/resolve', sameOriginSettings);
app.use('/api/apps/bridge/*', sameOriginSettings);
app.use('/api/apps/:slug', async (c, next) => {
	if (c.req.method === 'PATCH') return sameOriginSettings(c, next);
	await next();
});

const TOOL_DESCRIPTOR = v.object({
	name: v.pipe(v.string(), v.minLength(1), v.maxLength(64)),
	title: v.optional(v.pipe(v.string(), v.maxLength(120))),
	description: v.optional(v.pipe(v.string(), v.maxLength(500)), ''),
	inputSchema: v.optional(v.nullable(v.record(v.string(), v.unknown()))),
	outputSchema: v.optional(v.nullable(v.record(v.string(), v.unknown()))),
	annotations: v.optional(
		v.nullable(
			v.object({
				readOnlyHint: v.optional(v.boolean()),
				consequentialHint: v.optional(v.boolean()),
				untrustedContentHint: v.optional(v.boolean()),
				debugging: v.optional(v.boolean()),
			}),
		),
	),
});

app.post('/api/apps/bridge/register', async (c) => {
	const input = await body(
		c,
		v.object({
			clientId: v.pipe(v.string(), v.minLength(1), v.maxLength(120)),
			chatSessionId: v.pipe(v.string(), v.minLength(1), v.maxLength(120)),
			slug: v.pipe(v.string(), v.minLength(1), v.maxLength(120)),
			appSessionId: v.pipe(v.string(), v.minLength(1), v.maxLength(120)),
			appPath: v.pipe(v.string(), v.minLength(1), v.maxLength(400)),
			title: v.pipe(v.string(), v.maxLength(200)),
			tools: v.optional(v.array(TOOL_DESCRIPTOR), []),
		}),
	);
	return c.json(registerBridge(input));
});

app.post('/api/apps/bridge/unregister', async (c) => {
	const { clientId } = await body(c, v.object({ clientId: v.pipe(v.string(), v.minLength(1), v.maxLength(120)) }));
	return c.json(unregisterBridge(clientId));
});

app.post('/api/apps/bridge/result', async (c) => {
	const input = await body(
		c,
		v.object({
			clientId: v.pipe(v.string(), v.minLength(1), v.maxLength(120)),
			callId: v.pipe(v.string(), v.minLength(1), v.maxLength(120)),
			result: v.optional(v.unknown()),
			isError: v.optional(v.boolean()),
			error: v.optional(v.pipe(v.string(), v.maxLength(4000))),
		}),
	);
	return c.json(resolveAppCall(input));
});

app.post('/api/apps/bridge/approve', async (c) => {
	const input = await body(
		c,
		v.object({
			clientId: v.pipe(v.string(), v.minLength(1), v.maxLength(120)),
			approvalId: v.pipe(v.string(), v.minLength(1), v.maxLength(120)),
			approved: v.boolean(),
			result: v.optional(v.unknown()),
			isError: v.optional(v.boolean()),
			error: v.optional(v.pipe(v.string(), v.maxLength(4000))),
		}),
	);
	return c.json(decideAppApproval(input));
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
