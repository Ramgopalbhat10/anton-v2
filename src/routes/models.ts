import { Hono } from 'hono';
import * as v from 'valibot';
import { InvalidInputError } from '../core/errors.ts';
import { listModels, modelEndpoints, pinnedModels, setPinnedModels } from '../services/models/models.ts';
import { defaultImageModel, imageModels, imagesAvailable } from '../services/artifacts/images.ts';
import { advisesDirectly, defaultModel, generalSettings } from '../services/models/general.ts';
import { advisorOf, autoReady } from '../core/auto-models.ts';
import { providerDirectory, updateCustom } from '../services/models/custom-providers.ts';
import {
	beginLogin,
	cancelLogin,
	connectKey,
	disconnect,
	enabledPickerModels,
	finishLogin,
	importLogin,
	refreshSubscriptionModels,
	saveCustomProvider,
	setRuntimeClient,
	setSubscriptionModelEnabled,
	setSubscriptionOptions,
	subscriptionsView,
} from '../services/models/subscriptions.ts';
import { body, sameOriginSettings } from './shared.ts';

const app = new Hono();
app.use('/api/models/*', sameOriginSettings);
app.use('/api/subscriptions/*', sameOriginSettings);

app.get('/api/models', async (c) => {
	const [models, def, pinned, enabled, general] = await Promise.all([listModels(), defaultModel(), pinnedModels(), enabledPickerModels(), generalSettings()]);
	// What the pickers' Auto entry offers; a project's own Auto models apply when its threads start.
	const roles = general.autoModels;
	const auto = { ready: autoReady(roles), everyday: roles.everyday?.model ?? null, strong: roles.strong?.model ?? null, advisor: [advisorOf(roles)?.model].find((model) => model && advisesDirectly(model)) ?? null };
	return c.json({ models, default: def, pinned, enabled, auto });
});
app.get('/api/models/endpoints', async (c) => {
	const model = c.req.query('model') ?? '';
	if (!model) throw new InvalidInputError('Name a model.');
	return c.json({ endpoints: await modelEndpoints(model) });
});
app.get('/api/image-models', async (c) => c.json({ models: await imageModels(), default: await defaultImageModel(), available: imagesAvailable() }));
app.put('/api/models/pinned', async (c) => {
	const { pinned } = await body(c, v.object({ pinned: v.pipe(v.array(v.pipe(v.string(), v.minLength(1), v.maxLength(200))), v.maxLength(100)) }));
	return c.json({ pinned: await setPinnedModels(pinned) });
});

app.get('/api/subscriptions', async (c) => c.json({ subscriptions: await subscriptionsView() }));
app.get('/api/subscriptions/directory', async (c) => c.json({ providers: await providerDirectory() }));
app.post('/api/subscriptions/custom', async (c) => {
	const { id, ...input } = await body(c, v.object({
		id: v.optional(v.pipe(v.string(), v.regex(/^custom-[a-f0-9-]{36}$/))),
		name: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(60)),
		baseUrl: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(2048)),
		protocol: v.picklist(['chat', 'responses']),
		auth: v.picklist(['bearer', 'api-key', 'none']),
		key: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(2000))),
		preset: v.optional(v.pipe(v.string(), v.maxLength(100))),
		// Only for an endpoint that lists no models; the rest are discovered and switched on in Settings.
		modelIds: v.optional(v.pipe(v.array(v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(148))), v.maxLength(1)), []),
	}));
	return c.json(await saveCustomProvider(input, id));
});
app.delete('/api/subscriptions/custom/:id', async (c) => {
	await updateCustom(c.req.param('id'), 'remove');
	return c.json({ ok: true });
});
app.put('/api/subscriptions/:id', async (c) => {
	const options = await body(c, v.object({ enabled: v.boolean(), countAtApiPrices: v.boolean() }));
	return c.json(await setSubscriptionOptions(c.req.param('id'), options));
});
app.put('/api/subscriptions/:id/models', async (c) => {
	const { model, enabled } = await body(
		c,
		v.object({ model: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(200)), enabled: v.boolean() }),
	);
	return c.json(await setSubscriptionModelEnabled(c.req.param('id'), model, enabled));
});
app.delete('/api/subscriptions/:id', async (c) => c.json(await disconnect(c.req.param('id'))));
app.post('/api/subscriptions/:id/login', async (c) => c.json(await beginLogin(c.req.param('id'))));
app.delete('/api/subscriptions/:id/login', async (c) => c.json(await cancelLogin(c.req.param('id'))));
app.post('/api/subscriptions/:id/login/complete', async (c) => {
	const { callbackUrl } = await body(c, v.object({ callbackUrl: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(4000)) }));
	return c.json(await finishLogin(c.req.param('id'), callbackUrl));
});
app.post('/api/subscriptions/:id/import', async (c) => {
	const { credential } = await body(c, v.object({ credential: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(50_000)) }));
	return c.json(await importLogin(c.req.param('id'), credential));
});
app.put('/api/subscriptions/:id/key', async (c) => {
	const { key } = await body(c, v.object({ key: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(2000)) }));
	return c.json(await connectKey(c.req.param('id'), key));
});
app.put('/api/subscriptions/:id/client', async (c) => {
	const client = await body(
		c,
		v.object({ clientId: v.pipe(v.string(), v.trim(), v.maxLength(500)), clientSecret: v.pipe(v.string(), v.trim(), v.maxLength(500)) }),
	);
	return c.json(await setRuntimeClient(c.req.param('id'), client));
});
app.post('/api/subscriptions/:id/models/refresh', async (c) => c.json(await refreshSubscriptionModels(c.req.param('id'))));

export const modelRoutes = app;
