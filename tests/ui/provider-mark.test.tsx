import { waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ProviderMark } from '@/components/settings/provider-switchboard';
import { renderWithQueries } from './render';

// Shaped like models.dev's own files: 302ai.svg paints opaque light/dark fills, abacus.svg is currentColor-only.
const multicolor = '<svg viewBox="0 0 2048 2048"><path fill="rgb(156,155,155)" d="M0 0h2048v2048H0z"/><path fill="rgb(254,254,254)" d="M500 500h400v400H500z"/><path fill="rgb(117,116,116)" d="M900 900h400v400H900z"/></svg>';
const silhouette = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor"><path d="M4 4h16v16H4z"/></svg>';
const generic = '<svg viewBox="0 0 24 24" fill="none"><path d="M9 5l1 3" stroke="currentColor" stroke-width="1.5"/></svg>';

const url = 'https://models.dev/logos/302ai.svg';
const serve = (body: string | null) => {
	const fetch = vi.fn(async () => body === null ? new Response('', { status: 503 }) : new Response(body, { headers: { 'content-type': 'image/svg+xml' } }));
	vi.stubGlobal('fetch', fetch);
	return fetch;
};

describe('ProviderMark', () => {
	afterEach(() => vi.unstubAllGlobals());

	it('draws a multicolor models.dev logo as an image, keeping its inner detail', async () => {
		serve(multicolor);
		const { container, queryByTestId } = renderWithQueries(<ProviderMark preset="302ai" />);
		expect(container.querySelector('svg')).not.toBeNull();
		await waitFor(() => expect(container.querySelector('img')?.getAttribute('src')).toBe(url));
		expect(queryByTestId('directory-logo')).toBeNull();
		expect(container.querySelector('svg')).toBeNull();
	});

	it.each([['currentColor-only', silhouette], ['stroked generic', generic]])('masks a %s logo over the text colour', async (_, svg) => {
		serve(svg);
		const { container, findByTestId } = renderWithQueries(<ProviderMark preset="302ai" />);
		expect((await findByTestId('directory-logo')).style.maskImage).toBe(`url("${url}")`);
		expect(container.querySelector('img')).toBeNull();
		expect(container.innerHTML).not.toContain('<path');
	});

	it('keeps the globe when models.dev does not answer', async () => {
		const fetch = serve(null);
		const { container, queryByTestId } = renderWithQueries(<ProviderMark preset="302ai" />);
		await waitFor(() => expect(fetch).toHaveBeenCalledWith(url));
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(queryByTestId('directory-logo')).toBeNull();
		expect(container.querySelector('img')).toBeNull();
		expect(container.querySelector('svg')).not.toBeNull();
	});

	it('uses the bundled logo without asking models.dev', () => {
		const fetch = serve(silhouette);
		renderWithQueries(<ProviderMark preset="openai" />);
		expect(fetch).not.toHaveBeenCalled();
	});
});
