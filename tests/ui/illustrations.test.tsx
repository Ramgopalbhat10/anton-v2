import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { AgentsArt, ChangesArt, ProjectRouteArt, SandboxArt, StorageArt } from '@/components/marks/illustrations';

afterEach(cleanup);

const EYE = '[stroke="var(--art-eye)"]';

describe('illustrations', () => {
	it('never share a gradient id, within a drawing or across drawings', () => {
		const { container } = render(<><StorageArt /><StorageArt /><AgentsArt /><ProjectRouteArt /></>);
		const ids = [...container.querySelectorAll('[id]')].map((el) => el.id);
		expect(ids.length).toBeGreaterThan(10);
		expect(new Set(ids).size).toBe(ids.length);
		for (const el of container.querySelectorAll('[fill^="url("]')) expect(ids).toContain(el.getAttribute('fill')!.slice(5, -1));
	});

	it('show the agent in its sandbox awake only while the sandbox is up', () => {
		const { container, rerender } = render(<SandboxArt label="ready" />);
		expect(screen.getByRole('img', { name: 'A sandbox on a compute unit, ready' })).toBeTruthy();
		expect(container.querySelectorAll(EYE)).toHaveLength(2);
		expect(container.querySelector('.fa-blink')).toBeTruthy();
		for (const label of ['stopped', 'idle']) {
			rerender(<SandboxArt label={label} />);
			expect(container.querySelector(EYE)).toBeNull();
			expect(container.querySelector('.fa-blink')).toBeNull();
			expect(container.innerHTML).not.toContain('--art-lit');
		}
	});

	it('name the branch a diff is written on, cut to fit', () => {
		const { container, rerender } = render(<ChangesArt branch="anton/redraw" base="main" />);
		expect(container.querySelector('text')?.textContent).toBe('main ← anton/redraw');
		rerender(<ChangesArt branch={`anton/${'long-'.repeat(20)}`} base="main" />);
		expect(container.querySelector('text')?.textContent).toHaveLength(34);
		rerender(<ChangesArt />);
		expect(container.querySelector('text')).toBeNull();
	});
});
