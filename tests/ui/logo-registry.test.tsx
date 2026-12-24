import { render, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ModelMark } from '@/components/marks/model-marks';
import type { ModelInfo } from '@/lib/api/plans';

function model(patch: Partial<ModelInfo> & Pick<ModelInfo, 'id' | 'vendor'>): ModelInfo {
	return {
		name: patch.id,
		description: '',
		createdAt: 0,
		contextLength: 128000,
		maxOutput: null,
		price: { input: 1, output: 2 },
		vision: false,
		reasoning: [],
		defaultReasoning: 'off',
		...patch,
	};
}

describe('logo registry', () => {
	it('renders core vendor logos synchronously before lazy logos load', () => {
		for (const entry of [
			{ id: 'openrouter/anthropic/claude-opus-4', vendor: 'Anthropic' },
			{ id: 'openai/gpt-5', vendor: 'OpenAI' },
			{ id: 'openrouter/google/gemini-2.5-pro', vendor: 'Google' },
			{ id: 'claude-code/claude-sonnet-4', vendor: 'Anthropic' },
		]) {
			const { container } = render(<ModelMark model={model(entry)} />);
			expect(container.querySelector('svg')).toBeTruthy();
		}
	});

	it('draws fallback initials for unknown vendors without fetching lazy logos', () => {
		const { container } = render(<ModelMark model={model({ id: 'openrouter/acme/fast', vendor: 'Acme' })} />);
		expect(container.querySelector('svg')).toBeNull();
		expect(container.textContent).toBe('Ac');
	});

	it('lazy-loads non-core vendor logos via provider-logos and renders subsequent ones synchronously', async () => {
		const { container } = render(<ModelMark model={model({ id: 'openrouter/deepseek/deepseek-r1', vendor: 'DeepSeek' })} />);
		await waitFor(() => expect(container.querySelector('svg')).toBeTruthy());

		const next = render(<ModelMark model={model({ id: 'openrouter/mistralai/mistral-large', vendor: 'Mistral' })} />);
		expect(next.container.querySelector('svg')).toBeTruthy();
	});

	it('renders logos for image-model vendors once lazy logos are loaded', () => {
		for (const entry of [
			{ id: 'vercel/bfl/flux-2-pro', vendor: 'Black Forest Labs' },
			{ id: 'openrouter/black-forest-labs/flux-2-pro', vendor: 'Black Forest Labs' },
			{ id: 'vercel/ideogram/ideogram-v3', vendor: 'Ideogram' },
			{ id: 'vercel/recraft/recraft-v3', vendor: 'Recraft' },
			{ id: 'vercel/stability/sd-3.5', vendor: 'Stability AI' },
			{ id: 'vercel/luma/photon-1', vendor: 'Luma' },
		]) {
			const { container } = render(<ModelMark model={model(entry)} />);
			expect(container.querySelector('svg'), entry.id).toBeTruthy();
		}
	});
});
