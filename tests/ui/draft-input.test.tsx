import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { DraftInput } from '@/components/composer/draft-input';

const tokens = [{ value: '@src/server.ts', label: '@server.ts', title: 'src/server.ts', kind: 'file' as const }];
function Editor({ initial = '' }: { initial?: string }) {
	const [value, setValue] = useState(initial);
	return (
		<>
			<DraftInput value={value} tokens={tokens} placeholder="Draft" onChange={setValue} onSelect={() => undefined} onKeyDown={() => undefined} />
			<output>{value}</output>
		</>
	);
}
function selectAll(box: HTMLElement) {
	box.focus();
	const range = document.createRange();
	range.selectNodeContents(box);
	window.getSelection()?.removeAllRanges();
	window.getSelection()?.addRange(range);
}
describe('draft editing', () => {
	it('cuts and pastes a chip without losing its full path', () => {
		render(<Editor initial="Check @src/server.ts" />);
		const box = screen.getByRole('textbox');
		selectAll(box);
		const setData = vi.fn();
		fireEvent.cut(box, { clipboardData: { setData } });
		expect(setData).toHaveBeenCalledWith('text/plain', 'Check @src/server.ts');
		expect(screen.getByRole('status').textContent).toBe('');
		fireEvent.paste(box, { clipboardData: { getData: () => 'Check @src/server.ts' } });
		expect(screen.getByLabelText('File src/server.ts')).toBeTruthy();
		expect(screen.getByRole('status').textContent).toBe('Check @src/server.ts');
	});
	it('undoes and redoes text editing across chip boundaries', async () => {
		render(<Editor initial="@src/server.ts " />);
		const box = screen.getByRole('textbox');
		await userEvent.click(box);
		const range = document.createRange();
		range.selectNodeContents(box);
		range.collapse(false);
		window.getSelection()?.removeAllRanges();
		window.getSelection()?.addRange(range);
		await userEvent.keyboard('x');
		expect(screen.getByRole('status').textContent).toBe('@src/server.ts x');
		await userEvent.keyboard('{Control>}z{/Control}');
		expect(screen.getByRole('status').textContent).toBe('@src/server.ts ');
		await userEvent.keyboard('{Control>}{Shift>}z{/Shift}{/Control}');
		expect(screen.getByRole('status').textContent).toBe('@src/server.ts x');
	});
	it('labels the on-screen Enter key with what Enter does', () => {
		render(<DraftInput value="" tokens={[]} placeholder="Draft" enterKeyHint="send" onChange={() => undefined} onSelect={() => undefined} onKeyDown={() => undefined} />);
		expect(screen.getByRole('textbox').getAttribute('enterkeyhint')).toBe('send');
	});
	it('pastes multiline plain text without interpreting HTML', () => {
		render(<Editor />);
		const box = screen.getByRole('textbox');
		box.focus();
		fireEvent.paste(box, { clipboardData: { getData: () => '<b>hello</b>\nsecond line' } });
		expect(box.textContent).toBe('<b>hello</b>\nsecond line');
		expect(box.querySelector('b')).toBeNull();
	});
	it('marks links, a command and file references it does not know as chips, and keeps them editable text', async () => {
		render(<Editor initial="/deploy see https://example.com/a and @docs/x.md" />);
		const box = screen.getByRole('textbox');
		const link = box.querySelector('[data-rich="link"]')!;
		expect(link.textContent).toBe('https://example.com/a');
		expect(box.querySelector('[data-rich="command"]')!.textContent).toBe('/deploy');
		expect(box.querySelector('[data-rich="file"]')!.textContent).toBe('@docs/x.md');
		// Typing inside a link edits it in place.
		box.focus();
		const range = document.createRange();
		range.setStart(link.firstChild!, 'https://example.com/'.length);
		range.collapse(true);
		window.getSelection()?.removeAllRanges();
		window.getSelection()?.addRange(range);
		await userEvent.keyboard('b');
		expect(screen.getByRole('status').textContent).toBe('/deploy see https://example.com/ba and @docs/x.md');
		expect(box.querySelector('[data-rich="link"]')!.textContent).toBe('https://example.com/ba');
	});

	it('keeps the existing text node intact during plain typing without tearing down DOM children', async () => {
		render(<Editor initial="hello" />);
		const box = screen.getByRole('textbox');
		const initialNode = box.firstChild;
		expect(initialNode?.nodeType).toBe(Node.TEXT_NODE);
		box.focus();
		const range = document.createRange();
		range.setStart(initialNode!, 5);
		range.collapse(true);
		window.getSelection()?.removeAllRanges();
		window.getSelection()?.addRange(range);
		await userEvent.keyboard(' world');
		expect(screen.getByRole('status').textContent).toBe('hello world');
		expect(box.firstChild).toBe(initialNode);
	});
});

