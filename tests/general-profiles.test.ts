import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { Hono } from 'hono';
import type { GitHost, ModelInfo } from '../src/core/ports.ts';
import { statusOf } from '../src/core/errors.ts';
import { NO_AUTO_MODELS } from '../src/core/auto-models.ts';

const dir = mkdtempSync(join(tmpdir(), 'anton-profiles-'));
process.env.ANTON_DATA_DIR = dir;
after(() => rmSync(dir, { recursive: true, force: true }));
const { setProviders } = await import('../src/providers/index.ts');
const { diskStore } = await import('../src/providers/disk/store.ts');
const { localSandboxProvider } = await import('../src/providers/local/sandbox.ts');
const { setSetting } = await import('../src/db/settings.ts');
const { generalSettings, generalProfiles, backgroundModel, backgroundReasoning, compactionCeiling } = await import('../src/services/models/general.ts');
const { createSession } = await import('../src/services/tasks/sessions.ts');
const { settingsRoutes } = await import('../src/routes/settings.ts');
const { modelRoutes } = await import('../src/routes/models.ts');
const first = 'openrouter/test/first';
const second = 'openrouter/test/second';
const models = [first, second].map((id): ModelInfo => ({ id, name: id, vendor: 'Test', description: '', createdAt: 0, contextLength: 128000, maxOutput: null, price: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 }, vision: true, reasoning: ['low', 'high'], defaultReasoning: 'high' }));
setProviders({ git: {} as GitHost, sandbox: localSandboxProvider(dir), store: diskStore(join(dir, 'objects')), models: { name: 'fake', list: async () => models } });
const app = new Hono().route('/', settingsRoutes).route('/', modelRoutes);
app.onError((error, c) => c.json({ error: error.message }, statusOf(error) as 400));
type Profiles = Awaited<ReturnType<typeof generalProfiles>>;
const url = '/api/settings/general/profiles';
const put = (revision: number, change: object) => app.request(url, { method: 'PUT', body: JSON.stringify({ revision, change }) });

test('profiles preserve existing General settings, isolate drafts and activate all defaults together', async () => {
	await setSetting('general', { model: first, codeMode: false, fixLowFindings: true });
	const initial = await generalSettings();
	const view = await (await app.request(url)).json() as Profiles;
	assert.deepEqual(view.profiles, [{ id: 'default', name: 'Default', settings: initial }]);
	const settings = {
		...initial, model: `${second}#sort=price`, reasoning: 'low', codeMode: true, compactAt: 100_000, planMode: true,
		agentModels: { ...initial.agentModels, tester: { model: first, reasoning: 'high' } },
		backgroundModels: { ...initial.backgroundModels, replyCheck: first },
		backgroundReasoning: { ...initial.backgroundReasoning, replyCheck: 'low' },
	};
	const created = await put(view.revision, { action: 'create', name: '  Planning ', settings });
	assert.equal(created.status, 200);
	const { profiles, revision } = await created.json() as Profiles;
	const { id, name } = profiles[1];
	assert.equal(name, 'Planning');
	assert.deepEqual(await generalSettings(), initial);
	assert.equal(backgroundModel('replyCheck'), null);
	assert.equal((await put(revision, { action: 'save', id, settings: { ...settings, visualReplies: 'more' } })).status, 200);
	assert.deepEqual(await generalSettings(), initial);
	assert.equal((await put(revision + 1, { action: 'activate', id })).status, 200);
	assert.equal(backgroundModel('replyCheck'), first);
	assert.equal(backgroundReasoning('replyCheck'), 'low');
	assert.equal(compactionCeiling(), 100_000);
	assert.deepEqual(await generalSettings(), { ...settings, visualReplies: 'more' });
	const catalog = await (await app.request('/api/models')).json() as { default: string };
	assert.equal(catalog.default, settings.model);
	const session = await createSession({});
	assert.equal(session.model, second);
	assert.equal(session.reasoning, 'low');
	assert.equal((await createSession({ model: first })).model, first);
	const legacy = await app.request('/api/settings/general', { method: 'PUT', body: JSON.stringify(settings) });
	assert.equal(legacy.status, 200);
	const saved = await generalProfiles();
	assert.equal(saved.activeId, id);
	assert.deepEqual(saved.profiles[1].settings, settings);
	assert.equal((await put(saved.revision, { action: 'activate', id: 'default' })).status, 200);
	assert.equal(backgroundModel('replyCheck'), null);
	assert.deepEqual(await generalSettings(), initial);
	assert.deepEqual((await generalProfiles()).profiles[1].settings, settings);
});

test('invalid, stale and concurrent changes cannot lose another profile or replace the active settings', async () => {
	const before = await generalProfiles();
	const settings = await generalSettings();
	const { activeId, revision } = before;
	for (const name of [' ', ' DEFAULT ', 'x'.repeat(61)]) assert.equal((await put(revision, { action: 'create', name, settings })).status, 400);
	assert.equal((await put(revision, { action: 'create', name: 'Bad', settings: { ...settings, model: 'openrouter/unknown' } })).status, 400);
	assert.equal((await put(revision, { action: 'activate', id: 'missing' })).status, 404);
	assert.equal((await put(revision, { action: 'delete', id: activeId })).status, 400);
	assert.deepEqual(await generalProfiles(), before);
	const results = await Promise.all(['One', 'Two'].map((name) => put(revision, { action: 'create', name, settings })));
	assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
	const id = (await generalProfiles()).profiles.at(-1)!.id;
	assert.equal((await put(revision + 1, { action: 'rename', id, name: 'Renamed' })).status, 200);
	assert.equal((await generalProfiles()).profiles.at(-1)!.name, 'Renamed');
	assert.equal((await put(revision + 2, { action: 'delete', id })).status, 200);
	assert.deepEqual((await generalProfiles()).profiles, before.profiles);
});

test('an unavailable model blocks activation but the profile can be repaired without switching', async () => {
	const initial = await generalSettings();
	await setSetting('general', { ...initial, model: 'openrouter/disconnected' });
	const before = await generalProfiles();
	const id = before.activeId;
	const created = await put(before.revision, { action: 'create', name: 'Available', settings: initial });
	const available = (await created.json() as Profiles).profiles.at(-1)!;
	assert.equal((await put(before.revision + 1, { action: 'activate', id: available.id })).status, 200);
	const active = await generalProfiles();
	assert.equal((await put(active.revision, { action: 'activate', id })).status, 400);
	assert.deepEqual(await generalProfiles(), active);
	assert.equal((await put(active.revision, { action: 'save', id, settings: initial })).status, 200);
	assert.equal((await generalProfiles()).activeId, available.id);
	assert.equal((await put(active.revision + 1, { action: 'activate', id })).status, 200);
	assert.deepEqual(await generalSettings(), initial);
});

test('omitting Auto on save preserves the target profile’s writers, not the active ones', async () => {
	const roles = (model: string) => ({ ...NO_AUTO_MODELS, everyday: { model, reasoning: 'low' }, strong: { model, reasoning: 'high' }, advisorCalls: 1 });
	const initial = await generalSettings();
	const { autoModels, ...settings } = initial;
	const before = await generalProfiles();
	const { revision, activeId } = before;
	assert.equal((await put(revision, { action: 'save', id: activeId, settings: { ...settings, autoModels: roles(first) } })).status, 200);
	const created = await put(revision + 1, { action: 'create', name: 'Second', settings: { ...settings, autoModels: roles(second) } });
	const id = (await created.json() as Profiles).profiles.at(-1)!.id;
	const saved = await put(revision + 2, { action: 'save', id, settings: { ...settings, planMode: true } });
	assert.equal(saved.status, 200);
	const profile = (await saved.json() as Profiles).profiles.find((p) => p.id === id)!;
	assert.deepEqual(profile.settings.autoModels, roles(second));
	assert.equal(profile.settings.planMode, true);
	assert.deepEqual((await generalSettings()).autoModels, roles(first));
	const plain = await put(revision + 3, { action: 'create', name: 'Plain', settings });
	assert.deepEqual((await plain.json() as Profiles).profiles.at(-1)!.settings.autoModels, NO_AUTO_MODELS);
	const legacy = await app.request('/api/settings/general', { method: 'PUT', body: JSON.stringify(settings) });
	assert.equal(legacy.status, 200);
	assert.deepEqual((await generalSettings()).autoModels, roles(first));
});
