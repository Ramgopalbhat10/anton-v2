import { waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ProviderMark } from '@/components/settings/provider-switchboard';
import { hostLogo } from '@/lib/provider-logos';
import { renderWithQueries } from './render';

// Shaped like models.dev's own files: regolo-ai.svg paints explicit fills, atomic-chat.svg wraps a raster PNG, abacus.svg is currentColor-only.
const multicolor = '<svg viewBox="0 0 2048 2048"><path fill="rgb(156,155,155)" d="M0 0h2048v2048H0z"/><path fill="rgb(254,254,254)" d="M500 500h400v400H500z"/><path fill="rgb(117,116,116)" d="M900 900h400v400H900z"/></svg>';
const embeddedImage = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200"><image width="200" height="200" href="data:image/png;base64,iVBORw0KGgo="/></svg>';
const silhouette = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor"><path d="M4 4h16v16H4z"/></svg>';
const generic = '<svg viewBox="0 0 24 24" fill="none"><path d="M9 5l1 3" stroke="currentColor" stroke-width="1.5"/></svg>';

const url = 'https://models.dev/logos/abacus.svg';
const serve = (body: string | null) => {
	const fetch = vi.fn(async () => body === null ? new Response('', { status: 503 }) : new Response(body, { headers: { 'content-type': 'image/svg+xml' } }));
	vi.stubGlobal('fetch', fetch);
	return fetch;
};

describe('ProviderMark', () => {
	afterEach(() => vi.unstubAllGlobals());

	it.each([['multicolor fills', multicolor], ['embedded raster image', embeddedImage]])('draws a models.dev logo with %s as an image', async (_, svg) => {
		serve(svg);
		const { container, queryByTestId } = renderWithQueries(<ProviderMark preset="abacus" />);
		expect(container.querySelector('svg')).not.toBeNull();
		await waitFor(() => expect(container.querySelector('img')?.getAttribute('src')).toBe(url));
		expect(queryByTestId('directory-logo')).toBeNull();
		expect(container.querySelector('svg')).toBeNull();
	});

	it.each([['currentColor-only', silhouette], ['stroked generic', generic]])('masks a %s logo over the text colour', async (_, svg) => {
		serve(svg);
		const { container, findByTestId } = renderWithQueries(<ProviderMark preset="abacus" />);
		expect((await findByTestId('directory-logo')).style.maskImage).toBe(`url("${url}")`);
		expect(container.querySelector('img')).toBeNull();
		expect(container.innerHTML).not.toContain('<path');
	});

	it('keeps the globe when models.dev does not answer', async () => {
		const fetch = serve(null);
		const { container, queryByTestId } = renderWithQueries(<ProviderMark preset="abacus" />);
		await waitFor(() => expect(fetch).toHaveBeenCalledWith(url));
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(queryByTestId('directory-logo')).toBeNull();
		expect(container.querySelector('img')).toBeNull();
		expect(container.querySelector('svg')).not.toBeNull();
	});

	it('uses bundled logos without asking models.dev', () => {
		const fetch = serve(silhouette);
		renderWithQueries(<ProviderMark preset="openai" />);
		renderWithQueries(<ProviderMark preset="302ai" />);
		expect(fetch).not.toHaveBeenCalled();
	});

	it('resolves colored LobeHub logos for providers and their regional or plan variants', () => {
		for (const id of [
			'302ai', 'aihubmix', 'amd', 'arcee', 'huggingface', 'inceptron', 'longcat', 'modelscope', 'morph', 'nova',
			'phala', 'poe', 'sensenova', 'submodel', 'volcengine', 'volcengine-coding-plan', 'zhipuai', 'zhipuai-coding-plan',
			'kimi-code-plan-cn', 'kimi-code-plan-global', 'huawei-maas', 'qiniu-ai', 'snowflake-cortex',
			'alibaba-cn', 'alibaba-coding-plan-cn', 'alibaba-token-plan-cn', 'azure-cognitive-services',
			'cloudflare-ai-gateway', 'cloudflare-workers-ai', 'fireworks-ai', 'google-vertex-anthropic',
			'minimax-cn', 'minimax-cn-coding-plan', 'novita-ai', 'perplexity-agent', 'siliconflow-cn',
			'stepfun-ai', 'stepfun-ai-step-plan', 'tencent-coding-plan', 'tencent-token-plan-intl', 'tencent-tokenhub',
		]) {
			const svg = hostLogo(id);
			expect(svg, id).toBeDefined();
			expect(svg, id).toMatch(/fill="(?!currentColor|none)/i);
		}
		expect(hostLogo('abacus')).toBeUndefined();
	});
});
