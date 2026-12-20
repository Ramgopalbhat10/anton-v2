import { fireEvent, render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ProviderMark } from '@/components/settings/provider-switchboard';

describe('ProviderMark', () => {
	const probe = (container: HTMLElement) => container.querySelector<HTMLImageElement>('img[src="https://models.dev/logos/302ai.svg"]');

	it('keeps the globe until the models.dev logo loads, then masks it', () => {
		const { container, queryByTestId } = render(<ProviderMark preset="302ai" />);
		expect(container.querySelector('svg')).not.toBeNull();
		expect(queryByTestId('directory-logo')).toBeNull();
		fireEvent.load(probe(container)!);
		expect(queryByTestId('directory-logo')?.style.maskImage).toBe('url("https://models.dev/logos/302ai.svg")');
		expect(probe(container)).toBeNull();
	});

	it('keeps the globe when the models.dev logo fails to load', () => {
		const { container, queryByTestId } = render(<ProviderMark preset="302ai" />);
		fireEvent.error(probe(container)!);
		expect(queryByTestId('directory-logo')).toBeNull();
		expect(probe(container)).toBeNull();
		expect(container.querySelector('svg')).not.toBeNull();
	});

	it('uses the bundled logo without asking models.dev', () => {
		const { container } = render(<ProviderMark preset="openai" />);
		expect(container.querySelector('img')).toBeNull();
	});
});
