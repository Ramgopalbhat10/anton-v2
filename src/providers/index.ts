import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { config } from '../config.ts';
import type {
	AccountSignIn,
	AgentRuntime,
	AppsConnector,
	BrowserHost,
	CompatibleInference,
	DecisionModel,
	DesktopDriver,
	GatewayAccount,
	GitHost,
	ImageModel,
	KeyPlan,
	Mailbox,
	ModelCatalog,
	OAuthClient,
	OAuthClientSlot,
	ObjectStore,
	PushSender,
	ProviderDirectory,
	SandboxProvider,
	SubscriptionProvider,
	TextModel,
	VisionModel,
} from '../core/ports.ts';
import { getSetting, setSetting } from '../db/settings.ts';
import { acpIsolationKey, acpRuntime, type AcpAgent, type AcpIsolation } from './acp/runtime.ts';
import { antigravityAgent } from './acp/antigravity.ts';
import { devinAgent } from './acp/devin.ts';
import { localAccount } from './acp/local-cli.ts';
import { modalCompute } from './acp/modal.ts';
import { chatGptSubscription } from './chatgpt/subscription.ts';
import { claudeCodeRuntime } from './claude-code/runtime.ts';
import { composioApps } from './composio/index.ts';
import { composioKeySlot } from './composio/key.ts';
import { cursorPlan } from './cursor/plan.ts';
import { diskStore } from './disk/store.ts';
import { fireworksAccount } from './fireworks/account.ts';
import { fireworksCatalog } from './fireworks/catalog.ts';
import { fireworksKeySlot } from './fireworks/key.ts';
import { githubHost } from './github/host.ts';
import { geminiAccount } from './gemini/account.ts';
import { geminiCatalog } from './gemini/catalog.ts';
import { geminiDecisions } from './gemini/decisions.ts';
import { geminiImages } from './gemini/images.ts';
import { geminiKeySlot } from './gemini/key.ts';
import { gmailMailbox } from './google/gmail.ts';
import { googleSignIn } from './google/sign-in.ts';
import { kernelBrowsers } from './kernel/browsers.ts';
import { dockerSandboxProvider } from './docker/sandbox.ts';
import { localSandboxProvider } from './local/sandbox.ts';
import { modalSandboxProvider } from './modal/sandbox.ts';
import { selkiesDesktopDriver } from './selkies/desktop.ts';
import { openRouterAccount } from './openrouter/account.ts';
import { openRouterCatalog } from './openrouter/catalog.ts';
import { openRouterDecisions } from './openrouter/decisions.ts';
import { openRouterImages } from './openrouter/images.ts';
import { openRouterKey } from './openrouter/key.ts';
import { openRouterText } from './openrouter/text.ts';
import { eitherText, eitherVision } from '../flue/background-models.ts';
import { openRouterVision } from './openrouter/vision.ts';
import { openCodeGoPlan } from './opencode-go/plan.ts';
import { combinedImages } from './combined-images.ts';
import { compatibleInference } from './compatible/inference.ts';
import { modelsDevDirectory } from './models-dev/directory.ts';
import type { KeySlot } from './key-slot.ts';
import { vercelAccount } from './vercel/account.ts';
import { vercelCatalog } from './vercel/catalog.ts';
import { vercelImages } from './vercel/images.ts';
import { vercelKeySlot } from './vercel/key.ts';
import { s3Store } from './s3/store.ts';
import { webPushSender } from './webpush/sender.ts';

/** Add a provider by adding one entry; choose it with ANTON_SANDBOX / ANTON_STORE. */
const sandboxes: Record<string, () => SandboxProvider> = {
	modal: () => modalSandboxProvider({ ...config.modal, browserPackage: config.browserPackage, fileApi: config.sandboxFileApi }),
	local: () => localSandboxProvider(config.dataDir),
	docker: () => dockerSandboxProvider({ baseImage: config.modal.baseImage, network: config.dockerNetwork }),
};

const stores: Record<string, () => ObjectStore> = {
	s3: () => s3Store(config.s3),
	disk: () => diskStore(path.join(config.dataDir, 'objects')),
};

function pick<T>(kind: string, table: Record<string, () => T>, name: string): T {
	const make = table[name];
	if (!make) throw new Error(`Unknown ${kind} provider "${name}". Options: ${Object.keys(table).join(', ')}`);
	return make();
}

export type Gateway = { account: GatewayAccount; models: ModelCatalog; key: KeySlot };

/**
 * Null ports degrade rather than fail: `decisions` without its gateway key or with ANTON_DECISION_MODEL=off; `browsers`
 * without KERNEL_API_KEY; `vision`, `images` and `text` without a key their providers use. `push` and `apps` are absent in tests.
 */
export type Providers = {
	sandbox: SandboxProvider;
	/** Null when `sandbox` already runs on this server. */
	host?: SandboxProvider | null;
	store: ObjectStore;
	git: GitHost;
	models: ModelCatalog;
	directory?: ProviderDirectory;
	compatible?: CompatibleInference;
	gatewayAccount?: GatewayAccount | null;
	gateways?: Gateway[];
	decisions?: DecisionModel | null;
	subscriptions?: SubscriptionProvider[];
	runtimes?: AgentRuntime[];
	keyPlans?: KeyPlan[];
	browsers?: BrowserHost | null;
	desktop?: DesktopDriver | null;
	vision?: VisionModel | null;
	images?: ImageModel | null;
	text?: TextModel | null;
	push?: PushSender | null;
	accounts?: AccountSignIn[];
	mailboxes?: Mailbox[];
	apps?: AppsConnector | null;
};

let providers: Providers | undefined;
/** Whether `providers` is the real set, which a setting saved in Settings › Connections may rebuild; tests' fakes are left alone. */
let real = false;
let decisionModel: DecisionModel | null = null;

/** This server's id on the ACP containers it starts; it lives in this database, so dev and prod never take each other's for orphans. */
async function acpOwner(): Promise<string> {
	const existing = await getSetting<string | null>('acp.owner', null);
	if (existing) return existing;
	const id = randomUUID();
	await setSetting('acp.owner', id);
	return id;
}

/** An OAuth client kept in the settings table under `key`. */
function savedOAuthClient(key: string): OAuthClientSlot {
	let saved: Promise<OAuthClient | null> | null = null;
	return {
		get: () => (saved ??= getSetting<OAuthClient | null>(key, null)),
		set: async (client) => {
			await setSetting(key, client);
			saved = Promise.resolve(client);
			return client;
		},
	};
}

/** An ACP agent signed in on this host and run in Modal. */
const acpOnModal = (agent: AcpAgent) =>
	acpRuntime(agent, localAccount(agent), modalCompute(agent, config.acp.app, { isolation: () => getSetting<AcpIsolation>(acpIsolationKey(agent.id), 'sidecar'), owner: acpOwner }));

const makeDecisions = (): DecisionModel | null => {
	if (config.decisionModel === 'off') return null;
	if (config.decisionModel.startsWith('google/')) return geminiDecisions({ apiUrl: config.gemini.apiUrl, apiKey: geminiKeySlot.get, model: config.decisionModel });
	return openRouterDecisions({ apiUrl: config.openrouter.apiUrl, apiKey: openRouterKey, model: config.decisionModel });
};

/** Provider keys are read on each call or getter, so a key pasted in Settings › Subscriptions needs no restart. */
function production(): Providers {
	const { apiUrl, ttlMs } = config.openrouter;
	decisionModel = makeDecisions();
	const vision = openRouterVision({ apiUrl, apiKey: openRouterKey });
	const images = openRouterImages({ apiUrl, apiKey: openRouterKey, ttlMs });
	const googleImages = geminiImages({ apiUrl: config.gemini.apiUrl, apiKey: geminiKeySlot.get, ttlMs: config.gemini.ttlMs });
	const vercelImageProvider = vercelImages({ apiUrl: config.vercel.apiUrl, apiKey: vercelKeySlot.get, ttlMs: config.vercel.ttlMs });
	const text = openRouterText({ apiUrl, apiKey: openRouterKey });
	return {
		sandbox: pick('sandbox', sandboxes, config.sandbox),
		host: config.sandbox === 'local' ? null : localSandboxProvider(config.dataDir),
		store: pick('store', stores, config.store),
		git: githubHost(config.github),
		models: openRouterCatalog({ apiUrl, ttlMs, apiKey: openRouterKey }),
		directory: modelsDevDirectory(),
		compatible: compatibleInference(config.customModelOrigins),
		gatewayAccount: openRouterAccount({ apiUrl }),
		gateways: [
			{
				account: vercelAccount({ apiUrl: config.vercel.apiUrl }),
				models: vercelCatalog({ apiUrl: config.vercel.apiUrl, ttlMs: config.vercel.ttlMs, apiKey: vercelKeySlot.get }),
				key: vercelKeySlot,
			},
			{
				account: geminiAccount({ apiUrl: config.gemini.apiUrl }),
				models: geminiCatalog({ apiUrl: config.gemini.apiUrl, ttlMs: config.gemini.ttlMs, apiKey: geminiKeySlot.get }),
				key: geminiKeySlot,
			},
			{
				account: fireworksAccount({ apiUrl: config.fireworks.apiUrl }),
				models: fireworksCatalog({ apiUrl: config.fireworks.apiUrl, ttlMs: config.fireworks.ttlMs, apiKey: fireworksKeySlot.get }),
				key: fireworksKeySlot,
			},
		],
		get decisions() {
			if (!decisionModel) return null;
			return decisionModel.name.startsWith('google/') ? (geminiKeySlot.get() ? decisionModel : null) : openRouterKey() ? decisionModel : null;
		},
		subscriptions: [chatGptSubscription()],
		runtimes: [
			claudeCodeRuntime({ configDir: config.claudeCode.configDir, executable: config.claudeCode.path || undefined }),
			// ACP agents need Modal for their jailed containers; without its token there is nowhere to run them.
			...(process.env.MODAL_TOKEN_ID
				? [
						acpOnModal(devinAgent),
						...(() => {
							const antigravity = antigravityAgent({
								credentialFile: path.join(config.dataDir, 'antigravity', 'oauth-token.json'),
								client: savedOAuthClient('oauthClient.antigravity'),
							});
							return [acpOnModal(antigravity)];
						})(),
					]
				: []),
		],
		keyPlans: [openCodeGoPlan(), cursorPlan({ dir: path.join(config.dataDir, 'cursor') })],
		browsers: config.kernel.apiKey ? kernelBrowsers(config.kernel) : null,
		desktop:
			process.env.ANTON_DESKTOP_BACKEND === 'legacy' || process.env.ANTON_DESKTOP_BACKEND === 'off'
				? null
				: selkiesDesktopDriver({
						...(process.env.ANTON_SELKIES_URL ? { baseUrl: process.env.ANTON_SELKIES_URL } : {}),
						token: process.env.ANTON_SELKIES_TOKEN,
						pelorusToken: process.env.ANTON_SELKIES_PELORUS_TOKEN,
					}),
		// Other gateways' and plans' models answer too, through the agents' providers (src/flue/background-models.ts).
		get vision() {
			return eitherVision(openRouterKey() ? vision : null);
		},
		get images() {
			return combinedImages([
				openRouterKey() ? images : null,
				geminiKeySlot.get() ? googleImages : null,
				vercelKeySlot.get() ? vercelImageProvider : null,
			]);
		},
		get text() {
			return eitherText(openRouterKey() ? text : null);
		},
		push: webPushSender(),
		accounts: [googleSignIn()],
		mailboxes: [gmailMailbox()],
		apps: composioApps({ key: composioKeySlot }),
	};
}

export function getProviders(): Providers {
	if (!providers) {
		providers = production();
		real = true;
	}
	return providers;
}

/** Only the code host (its token) and the decision model are rebuilt when saved; the rest wait for a restart. */
export function refreshLiveProviders(): void {
	if (!providers || !real) return;
	providers.git = githubHost(config.github);
	decisionModel = makeDecisions();
}

export function setProviders(next: Providers): void {
	providers = next;
	real = false;
}
