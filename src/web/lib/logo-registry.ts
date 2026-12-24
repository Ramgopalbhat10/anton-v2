import { useEffect, useSyncExternalStore } from 'react';
import anthropic from '@lobehub/icons-static-svg/icons/anthropic.svg?raw';
import claude from '@lobehub/icons-static-svg/icons/claude-color.svg?raw';
import google from '@lobehub/icons-static-svg/icons/google-color.svg?raw';
import openai from '@lobehub/icons-static-svg/icons/openai.svg?raw';
import type { ModelInfo } from './api/plans';

export const tint = (svg: string, color: string) => svg.replace('fill="currentColor"', `fill="${color}"`);

/** Rewrites internal SVG `id` attributes and `#id` references so repeated instances (e.g. masks/filters/gradients) never collide. */
export function scopeSvgIds(svg: string, scope: string): string {
	if (!svg.includes('id="')) return svg;
	const suffix = scope.replace(/[^a-zA-Z0-9_-]/g, '');
	if (!suffix) return svg;
	const ids = new Set<string>();
	for (const match of svg.matchAll(/\bid="([^"]+)"/g)) ids.add(match[1]);
	if (ids.size === 0) return svg;
	let out = svg;
	for (const id of ids) {
		const next = `${id}-${suffix}`;
		out = out.replaceAll(`id="${id}"`, `id="${next}"`).replaceAll(`url(#${id})`, `url(#${next})`).replaceAll(`href="#${id}"`, `href="#${next}"`);
	}
	return out;
}

/**
 * The vendor a model id names: `openrouter/anthropic/…` and `vercel/anthropic/…` are Anthropic's, `openai/…` (a ChatGPT plan's) is OpenAI's,
 * and `claude-code/…` (a Claude plan's), `opencode-go/…` and `cursor/…` take the plan's own logo.
 */
export function vendorSlug(model: Pick<ModelInfo, 'id'>): string {
	const [gateway, vendor] = model.id.split('/');
	return (gateway === 'openrouter' || gateway === 'vercel' ? vendor || gateway : gateway).replace(/^~/, '').toLowerCase();
}

const LAZY_VENDORS = new Set([
	'ai21',
	'alibaba',
	'amazon',
	'antigravity',
	'arcee-ai',
	'baidu',
	'bfl',
	'black-forest-labs',
	'bytedance-seed',
	'bytedance',
	'cohere',
	'cursor',
	'deepseek',
	'devin',
	'dots-studio',
	'fireworks',
	'ibm-granite',
	'ideogram',
	'ideogram-ai',
	'inception',
	'liquid',
	'luma',
	'meituan',
	'meta',
	'meta-llama',
	'microsoft',
	'minimax',
	'mistral',
	'mistralai',
	'moonshotai',
	'nvidia',
	'opencode-go',
	'openrouter',
	'perceptron',
	'perplexity',
	'poolside',
	'qwen',
	'recraft',
	'recraft-ai',
	'rekaai',
	'relace',
	'sakana',
	'stepfun',
	'spacexai',
	'stability',
	'stability-ai',
	'stabilityai',
	'tencent',
	'upstage',
	'vercel',
	'x-ai',
	'xai',
	'xiaomi',
	'z-ai',
	'zai',
]);

const LAZY_HOSTS = new Set([
	'atlas-cloud',
	'azure',
	'baseten',
	'bedrock',
	'amazon-bedrock',
	'cerebras',
	'chutes',
	'claude-on-aws',
	'claudeaws',
	'cloudflare',
	'crusoe',
	'deepinfra',
	'featherless',
	'friendli',
	'gmicloud',
	'google-vertex',
	'groq',
	'hyperbolic',
	'lambda',
	'nebius',
	'novita',
	'parasail',
	'sambanova',
	'siliconflow',
	'together',
	'togetherai',
	'venice',
	'vertex',
]);

type LogoStore = { vendors: Record<string, string>; hosts: Record<string, string>; allLoaded: boolean };

let store: LogoStore = {
	vendors: {
		anthropic: tint(anthropic, '#D97757'),
		claude,
		'claude-code': claude,
		google,
		openai,
	},
	hosts: {
		'google-ai-studio': google,
	},
	allLoaded: false,
};

const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}
const getStore = () => store;

let preloadPromise: Promise<void> | null = null;

export function registerLogos(vendors: Record<string, string>, hosts: Record<string, string>): void {
	store = { vendors, hosts, allLoaded: true };
	for (const listener of listeners) listener();
}

export function preloadLogos(): Promise<void> {
	if (store.allLoaded) return Promise.resolve();
	preloadPromise ??= import('./provider-logos')
		.then(() => undefined)
		.catch(() => {
			preloadPromise = null;
		});
	return preloadPromise;
}

export function useModelLogo(model: Pick<ModelInfo, 'id'>): string | undefined {
	const current = useSyncExternalStore(subscribe, getStore, getStore);
	const slug = vendorSlug(model);
	const svg = current.vendors[slug];
	useEffect(() => {
		if (!svg && !current.allLoaded && LAZY_VENDORS.has(slug)) void preloadLogos();
	}, [svg, current.allLoaded, slug]);
	return svg;
}

export function useHostLogo(slug: string): string | undefined {
	const current = useSyncExternalStore(subscribe, getStore, getStore);
	const name = slug.split('/')[0].toLowerCase();
	const trimmed = name.replace(/ai$/, '');
	const svg = current.hosts[name] ?? current.vendors[name] ?? current.vendors[trimmed];
	useEffect(() => {
		if (!svg && !current.allLoaded && (LAZY_HOSTS.has(name) || LAZY_VENDORS.has(name) || LAZY_VENDORS.has(trimmed))) {
			void preloadLogos();
		}
	}, [svg, current.allLoaded, name, trimmed]);
	return svg;
}
