import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { Todo } from '@/lib/api/sessions';

const { TodoItems, TodoProgress } = await import('@/components/composer/todo-list');

const todos: Todo[] = [
	{ content: 'Read the UI code', status: 'completed', evidence: 'Read todo-list.tsx' },
	{ content: 'Measure renders', status: 'in_progress' },
	{ content: 'Fix the hotspots', status: 'pending' },
];

describe('To-do list', () => {
	it('lists every step and marks the one in hand', () => {
		render(<TodoItems list={todos} working />);
		const list = screen.getByRole('list', { name: 'To-dos' });
		expect(within(list).getAllByRole('listitem').map((item) => item.textContent)).toEqual(todos.map((todo) => todo.content));
		expect(within(list).getByText('Measure renders').closest('li')?.getAttribute('aria-current')).toBe('step');
	});

	it('keeps every detail collapsed until its step asks for it', async () => {
		render(<TodoItems list={todos} working />);
		expect(screen.queryByText('Read todo-list.tsx')).toBeNull();
		const toggle = screen.getByRole('button', { name: 'Read the UI code' });
		expect(screen.getByText('Measure renders').closest('button')).toBeNull();
		await userEvent.click(toggle);
		expect(toggle.getAttribute('aria-expanded')).toBe('true');
		expect(screen.getByText('Read todo-list.tsx').tagName).toBe('P');
	});

	it('does not carry an open disclosure to a different step at the same index', async () => {
		const { rerender } = render(<TodoItems list={todos} working />);
		await userEvent.click(screen.getByRole('button', { name: 'Read the UI code' }));
		rerender(<TodoItems list={[{ content: 'Replacement todo', status: 'completed', evidence: 'Replacement evidence' }, ...todos.slice(1)]} working />);
		expect(screen.getByRole('button', { name: 'Replacement todo' }).getAttribute('aria-expanded')).toBe('false');
		expect(screen.queryByText('Replacement evidence')).toBeNull();
	});

	it('fills its ring to what is done, and checks it when all is', () => {
		const { container, rerender } = render(<TodoProgress done={1} total={3} />);
		expect(container.querySelector('svg')).not.toBeNull();
		rerender(<TodoProgress done={3} total={3} />);
		expect(container.querySelector('svg circle')).toBeNull();
	});
});
