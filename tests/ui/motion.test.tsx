import { render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { ProgressBar } from '@/components/kit/signal';
import { Shimmer } from '@/components/kit/shimmer';

it('scales the progress fill while keeping its announced value clamped', () => {
	const { rerender } = render(<ProgressBar label="Work done" value={-3} />);
	const bar = screen.getByRole('progressbar', { name: 'Work done' });
	const fill = bar.firstElementChild as HTMLElement;
	expect(bar.getAttribute('aria-valuenow')).toBe('0');
	expect(fill.style.transform).toBe('scaleX(0)');
	rerender(<ProgressBar label="Work done" value={25.5} />);
	expect(bar.getAttribute('aria-valuenow')).toBe('26');
	expect(fill.style.transform).toBe('scaleX(0.255)');
	rerender(<ProgressBar label="Work done" value={101} />);
	expect(bar.getAttribute('aria-valuenow')).toBe('100');
	expect(fill.style.transform).toBe('scaleX(1)');
	expect(fill.style.width).toBe('');
});

it('keeps the shimmer highlight out of a label’s accessible name', () => {
	const { rerender } = render(<button><Shimmer>Reading the summary</Shimmer></button>);
	const button = screen.getByRole('button', { name: 'Reading the summary' });
	expect(button.querySelector('[aria-hidden="true"] [data-text]')?.getAttribute('data-text')).toBe('Reading the summary');
	rerender(<button><Shimmer>Reading <strong>the source</strong></Shimmer></button>);
	expect(screen.getByRole('button', { name: 'Reading the source' })).toBe(button);
	expect(button.querySelector('strong')?.textContent).toBe('the source');
	expect(button.querySelector('[data-text]')).toBeNull();
});
