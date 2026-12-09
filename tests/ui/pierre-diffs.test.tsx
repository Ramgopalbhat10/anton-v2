import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ChangeList, DiffViewControls, useOpenFiles } from '@/components/workspace/diff-list';
import { parsePatch } from '@/lib/diff';
import {
	ANTON_DIFF_LIST_UNSAFE_CSS,
	ANTON_DIFF_UNSAFE_CSS,
	createDiffFilesLoader,
	DEFAULT_DIFF_PREFS,
	filesMatchDiffMetadata,
	getCachedFileDiffMetadata,
	getDiffCommentTargets,
	getDiffViewPrefs,
	getLineTextFromDiff,
	normalizeDiffLine,
	resolveCommentTarget,
	setDiffViewPrefs,
} from '@/lib/pierre-diffs';
import { reviewMessage, type ReviewComment } from '@/lib/review';
import { renderWithQueries } from './render';

const SAMPLE_PATCH = [
	'diff --git a/src/sample.ts b/src/sample.ts',
	'index 1111111..2222222 100644',
	'--- a/src/sample.ts',
	'+++ b/src/sample.ts',
	'@@ -2,3 +2,3 @@',
	' const keepOne = 1;',
	'-const oldVal = "a";',
	'+const newVal = "b";',
	' const keepTwo = 2;',
	'@@ -20,2 +20,3 @@',
	' function tail() {',
	'+  return newVal;',
	' }',
	'',
].join('\n');

describe('pierre-diffs helpers & controls', () => {
	it('hides the code columns\' own sideways scrollbar only where DiffList draws its sticky one', () => {
		expect(ANTON_DIFF_UNSAFE_CSS).not.toMatch(/scrollbar-width:\s*none/);
		expect(ANTON_DIFF_LIST_UNSAFE_CSS).toContain(ANTON_DIFF_UNSAFE_CSS);
		expect(ANTON_DIFF_LIST_UNSAFE_CSS).toMatch(/\[data-code\] \{\s*scrollbar-width: none;/);
	});

	beforeEach(() => {
		setDiffViewPrefs(DEFAULT_DIFF_PREFS);
	});

	it('preserves FileDiffMetadata object identity when a patch is unchanged and replaces it when changed', () => {
		const first = getCachedFileDiffMetadata({ path: 'src/sample.ts' }, SAMPLE_PATCH);
		const second = getCachedFileDiffMetadata({ path: 'src/sample.ts' }, SAMPLE_PATCH);
		expect(first).not.toBeNull();
		expect(second).toBe(first);

		const modified = getCachedFileDiffMetadata({ path: 'src/sample.ts' }, SAMPLE_PATCH.replace('"b"', '"c"'));
		expect(modified).not.toBeNull();
		expect(modified).not.toBe(first);
	});

	it('resolves 1-based line text across context, deletions, additions, and multiple hunks', () => {
		const metadata = getCachedFileDiffMetadata({ path: 'src/sample.ts' }, SAMPLE_PATCH)!;
		expect(getLineTextFromDiff(metadata, 'additions', 2)).toBe('const keepOne = 1;');
		expect(getLineTextFromDiff(metadata, 'deletions', 3)).toBe('const oldVal = "a";');
		expect(getLineTextFromDiff(metadata, 'additions', 3)).toBe('const newVal = "b";');
		expect(getLineTextFromDiff(metadata, 'additions', 21)).toBe('  return newVal;');
		expect(getLineTextFromDiff(metadata, 'deletions', 21)).toBe('}');
		expect(getLineTextFromDiff(metadata, 'additions', 99)).toBeNull();
	});

	it('resolves canonical review comment targets across deletions, shifted context lines, additions, and deleted files', () => {
		const metadata = getCachedFileDiffMetadata({ path: 'src/sample.ts' }, SAMPLE_PATCH)!;
		// Removed line on deletions stays on old side
		expect(resolveCommentTarget(metadata, 'deletions', 3)).toEqual({ side: 'old', line: 3 });
		// Context line in first hunk on deletions maps to new side
		expect(resolveCommentTarget(metadata, 'deletions', 2)).toEqual({ side: 'new', line: 2 });
		// Shifted context line after an insertion in second hunk maps to new side line number
		expect(resolveCommentTarget(metadata, 'deletions', 21)).toEqual({ side: 'new', line: 22 });
		// Additions stay on new side
		expect(resolveCommentTarget(metadata, 'additions', 3)).toEqual({ side: 'new', line: 3 });
		expect(resolveCommentTarget(metadata, 'additions', 21)).toEqual({ side: 'new', line: 21 });

		const shiftedHunkPatch = [
			'diff --git a/src/shifted.ts b/src/shifted.ts',
			'index 1111111..2222222 100644',
			'--- a/src/shifted.ts',
			'+++ b/src/shifted.ts',
			'@@ -1,2 +1,3 @@',
			' const a = 1;',
			'+const extra = 2;',
			' const b = 3;',
			'@@ -10,2 +11,2 @@',
			' const tailA = 10;',
			' const tailB = 11;',
			'',
		].join('\n');
		const shifted = getCachedFileDiffMetadata({ path: 'src/shifted.ts' }, shiftedHunkPatch)!;
		expect(resolveCommentTarget(shifted, 'deletions', 10)).toEqual({ side: 'new', line: 11 });

		const deletedPatch = [
			'diff --git a/src/gone.ts b/src/gone.ts',
			'deleted file mode 100644',
			'index 1111111..0000000',
			'--- a/src/gone.ts',
			'+++ /dev/null',
			'@@ -1,2 +0,0 @@',
			'-const gone = 1;',
			'-export default gone;',
			'',
		].join('\n');
		const deleted = getCachedFileDiffMetadata({ path: 'src/gone.ts' }, deletedPatch)!;
		expect(resolveCommentTarget(deleted, 'deletions', 1)).toEqual({ side: 'old', line: 1 });
	});

	it('groups multiple comments on the same line and outdated comments into a single shadow DOM slot each', async () => {
		const files = parsePatch(SAMPLE_PATCH);
		const comments: ReviewComment[] = [
			{ path: 'src/sample.ts', side: 'new', line: 3, code: 'const newVal = "b";', text: 'First comment on line 3' },
			{ path: 'src/sample.ts', side: 'new', line: 3, code: 'const newVal = "b";', text: 'Second comment on line 3' },
			{ path: 'src/sample.ts', side: 'new', line: 9, code: 'stale line one', text: 'First outdated comment' },
			{ path: 'src/sample.ts', side: 'new', line: 12, code: 'stale line two', text: 'Second outdated comment' },
		];
		const review = {
			comments,
			add: vi.fn(),
			remove: vi.fn(),
			removeAll: vi.fn(),
			clear: vi.fn(),
		};

		function Harness() {
			const open = useOpenFiles(files);
			return <ChangeList files={files} open={open} review={review} />;
		}

		const { container } = renderWithQueries(<Harness />);

		expect(await screen.findByText('First comment on line 3')).toBeTruthy();
		expect(screen.getByText('Second comment on line 3')).toBeTruthy();
		expect(screen.getByText('First outdated comment')).toBeTruthy();
		expect(screen.getByText('Second outdated comment')).toBeTruthy();
		expect(screen.getByText('Line 9 has changed since this comment')).toBeTruthy();
		expect(screen.getByText('Line 12 has changed since this comment')).toBeTruthy();

		await waitFor(() => {
			const shadow = container.querySelector('diffs-container')?.shadowRoot;
			expect(shadow).toBeTruthy();
			expect(shadow?.querySelectorAll('slot[name="annotation-additions-3"]')).toHaveLength(1);
			expect(shadow?.querySelectorAll('slot[name="annotation-additions-0"]')).toHaveLength(1);
		});
	});

	it('enumerates ordered visible comment targets across context, deleted, and added lines', () => {
		const metadata = getCachedFileDiffMetadata({ path: 'src/sample.ts' }, SAMPLE_PATCH)!;
		expect(getDiffCommentTargets(metadata)).toEqual([
			{ side: 'additions', lineNumber: 2 },
			{ side: 'deletions', lineNumber: 3 },
			{ side: 'additions', lineNumber: 3 },
			{ side: 'additions', lineNumber: 4 },
			{ side: 'additions', lineNumber: 20 },
			{ side: 'additions', lineNumber: 21 },
			{ side: 'additions', lineNumber: 22 },
		]);

		const deletedPatch = [
			'diff --git a/src/gone.ts b/src/gone.ts',
			'deleted file mode 100644',
			'index 1111111..0000000',
			'--- a/src/gone.ts',
			'+++ /dev/null',
			'@@ -1,2 +0,0 @@',
			'-const gone = 1;',
			'-export default gone;',
			'',
		].join('\n');
		const deleted = getCachedFileDiffMetadata({ path: 'src/gone.ts' }, deletedPatch)!;
		expect(getDiffCommentTargets(deleted)).toEqual([
			{ side: 'deletions', lineNumber: 1 },
			{ side: 'deletions', lineNumber: 2 },
		]);
	});

	it('lets keyboard-only users target diff lines and open inline comments', async () => {
		const user = userEvent.setup();
		const files = parsePatch(SAMPLE_PATCH);
		const add = vi.fn();
		const review = {
			comments: [] as ReviewComment[],
			add,
			remove: vi.fn(),
			removeAll: vi.fn(),
			clear: vi.fn(),
		};

		function Harness() {
			const open = useOpenFiles(files);
			return <ChangeList files={files} open={open} review={review} />;
		}

		renderWithQueries(<Harness />);

		const region = await screen.findByRole('region', { name: /Diff for src\/sample\.ts/ });
		act(() => region.focus());

		fireEvent.keyDown(region, { key: 'ArrowDown' });
		fireEvent.keyDown(region, { key: 'Enter' });

		const textarea = await screen.findByLabelText('Comment');
		expect(document.activeElement).toBe(textarea);
		await user.type(textarea, 'Fix removed line');
		await user.click(screen.getByRole('button', { name: 'Add comment' }));

		expect(add).toHaveBeenCalledWith({
			path: 'src/sample.ts',
			side: 'old',
			line: 3,
			code: 'const oldVal = "a";',
			text: 'Fix removed line',
		});

		act(() => region.focus());
		fireEvent.keyDown(region, { key: 'Home' });
		fireEvent.keyDown(region, { key: 'ArrowDown' });
		fireEvent.keyDown(region, { key: 'ArrowDown' });
		fireEvent.keyDown(region, { key: 'Enter' });

		const nextTextarea = await screen.findByLabelText('Comment');
		await user.type(nextTextarea, 'Review added line');
		await user.click(screen.getByRole('button', { name: 'Add comment' }));

		expect(add).toHaveBeenLastCalledWith({
			path: 'src/sample.ts',
			side: 'new',
			line: 3,
			code: 'const newVal = "b";',
			text: 'Review added line',
		});
	});

	it('preserves unsaved draft text when deleting an earlier saved comment', async () => {
		const user = userEvent.setup();
		const files = parsePatch(SAMPLE_PATCH);

		function Harness() {
			const open = useOpenFiles(files);
			const [comments, setComments] = useState<ReviewComment[]>([
				{ path: 'src/sample.ts', side: 'new', line: 3, code: 'const newVal = "b";', text: 'Saved comment on line 3' },
			]);
			const review = {
				comments,
				add: (comment: ReviewComment) => setComments((now) => [...now, comment]),
				remove: (comment: ReviewComment) => setComments((now) => now.filter((item) => item !== comment)),
				removeAll: (sent: ReviewComment[]) => setComments((now) => now.filter((item) => !sent.includes(item))),
				clear: () => setComments([]),
			};
			return <ChangeList files={files} open={open} review={review} />;
		}

		renderWithQueries(<Harness />);

		expect(await screen.findByText('Saved comment on line 3')).toBeTruthy();

		const region = screen.getByRole('region', { name: /Diff for src\/sample\.ts/ });
		act(() => region.focus());
		fireEvent.keyDown(region, { key: 'End' });
		fireEvent.keyDown(region, { key: 'Enter' });

		const textarea = (await screen.findByLabelText('Comment')) as HTMLTextAreaElement;
		await user.type(textarea, 'Keep this unsaved draft');
		expect(textarea.value).toBe('Keep this unsaved draft');

		await user.click(screen.getByRole('button', { name: 'Delete comment' }));

		expect(screen.queryByText('Saved comment on line 3')).toBeNull();
		const keptTextarea = screen.getByLabelText('Comment') as HTMLTextAreaElement;
		expect(keptTextarea.value).toBe('Keep this unsaved draft');
	});

	it('updates persisted diff display preferences from DiffViewControls', async () => {
		const user = userEvent.setup();
		render(<DiffViewControls />);

		fireEvent.click(screen.getByRole('radio', { name: 'Stacked' }));
		expect(getDiffViewPrefs().diffStyle).toBe('unified');

		await user.click(screen.getByRole('button', { name: 'Diff display options' }));
		await user.click(await screen.findByRole('menuitem', { name: 'Classic (+/-)' }));
		expect(getDiffViewPrefs().diffIndicators).toBe('classic');

		await user.click(screen.getByRole('button', { name: 'Diff display options' }));
		await user.click(await screen.findByRole('menuitem', { name: 'Character' }));
		expect(getDiffViewPrefs().lineDiffType).toBe('char');

		await user.click(screen.getByRole('button', { name: 'Diff display options' }));
		await user.click(await screen.findByRole('menuitem', { name: 'Line backgrounds' }));
		await user.click(screen.getByRole('menuitem', { name: 'Wrap lines' }));
		await user.click(screen.getByRole('menuitem', { name: 'Line numbers' }));
		expect(getDiffViewPrefs()).toMatchObject({
			diffStyle: 'unified',
			diffIndicators: 'classic',
			lineDiffType: 'char',
			disableBackground: true,
			overflow: 'wrap',
			disableLineNumbers: true,
		});
	});

	it('moves Split/Stacked into Diff display options when compact', async () => {
		const user = userEvent.setup();
		render(<DiffViewControls compact />);

		expect(screen.queryByRole('radio', { name: 'Split' })).toBeNull();
		expect(screen.queryByRole('radio', { name: 'Stacked' })).toBeNull();

		await user.click(screen.getByRole('button', { name: 'Diff display options' }));
		await user.click(await screen.findByRole('menuitem', { name: 'Stacked' }));
		expect(getDiffViewPrefs().diffStyle).toBe('unified');

		await user.click(screen.getByRole('button', { name: 'Diff display options' }));
		await user.click(await screen.findByRole('menuitem', { name: 'Split' }));
		expect(getDiffViewPrefs().diffStyle).toBe('split');
	});

	it('treats pre-upgrade CRLF draft comments as inline after stripping trailing CR', async () => {
		expect(normalizeDiffLine('const newVal = "b";\r\n')).toBe('const newVal = "b";');

		const files = parsePatch(SAMPLE_PATCH);
		const review = {
			comments: [
				{ path: 'src/sample.ts', side: 'new' as const, line: 3, code: 'const newVal = "b";\r', text: 'Pre-upgrade CRLF comment' },
			],
			add: vi.fn(),
			remove: vi.fn(),
			removeAll: vi.fn(),
			clear: vi.fn(),
		};

		function Harness() {
			const open = useOpenFiles(files);
			return <ChangeList files={files} open={open} review={review} />;
		}

		const { container } = renderWithQueries(<Harness />);
		expect(await screen.findByText('Pre-upgrade CRLF comment')).toBeTruthy();
		expect(screen.queryByText(/has changed since this comment/)).toBeNull();

		await waitFor(() => {
			const shadow = container.querySelector('diffs-container')?.shadowRoot;
			expect(shadow?.querySelectorAll('slot[name="annotation-additions-3"]')).toHaveLength(1);
			expect(shadow?.querySelectorAll('slot[name="annotation-additions-0"]')).toHaveLength(0);
		});
	});

	it('restores focus to the diff region with preventScroll after Ctrl+Enter comment submission', async () => {
		const user = userEvent.setup();
		const files = parsePatch(SAMPLE_PATCH);
		const add = vi.fn();
		const review = {
			comments: [] as ReviewComment[],
			add,
			remove: vi.fn(),
			removeAll: vi.fn(),
			clear: vi.fn(),
		};

		function Harness() {
			const open = useOpenFiles(files);
			return <ChangeList files={files} open={open} review={review} />;
		}

		renderWithQueries(<Harness />);

		const region = await screen.findByRole('region', { name: /Diff for src\/sample\.ts/ });
		const focusSpy = vi.spyOn(region, 'focus');
		act(() => region.focus());

		fireEvent.keyDown(region, { key: 'ArrowDown' });
		fireEvent.keyDown(region, { key: 'Enter' });

		const textarea = await screen.findByLabelText('Comment');
		await user.type(textarea, 'Submit via shortcut');
		focusSpy.mockClear();
		fireEvent.keyDown(textarea, { key: 'Enter', ctrlKey: true });

		expect(add).toHaveBeenCalledWith({
			path: 'src/sample.ts',
			side: 'old',
			line: 3,
			code: 'const oldVal = "a";',
			text: 'Submit via shortcut',
		});
		expect(focusSpy).toHaveBeenCalledWith({ preventScroll: true });
		expect(document.activeElement).toBe(region);

		fireEvent.keyDown(region, { key: 'ArrowDown' });
		fireEvent.keyDown(region, { key: 'Enter' });
		const nextTextarea = await screen.findByLabelText('Comment');
		await user.type(nextTextarea, 'Immediate next target');
		await user.click(screen.getByRole('button', { name: 'Add comment' }));

		expect(add).toHaveBeenLastCalledWith({
			path: 'src/sample.ts',
			side: 'new',
			line: 3,
			code: 'const newVal = "b";',
			text: 'Immediate next target',
		});
	});

	it('adapts diff file endpoints with createDiffFilesLoader and expands hidden context lines in ChangeList', async () => {
		const middle = Array.from({ length: 15 }, (_, index) => `const mid${index + 5} = ${index + 5};`);
		const oldText = ['// header', 'const keepOne = 1;', 'const oldVal = "a";', 'const keepTwo = 2;', ...middle, 'function tail() {', '}'].join('\n');
		const newText = ['// header', 'const keepOne = 1;', 'const newVal = "b";', 'const keepTwo = 2;', ...middle, 'function tail() {', '  return newVal;', '}'].join('\n');

		const fetchFiles = vi.fn(async () => ({ oldText, newText }));
		const loader = createDiffFilesLoader(fetchFiles);
		const changeMeta = getCachedFileDiffMetadata({ path: 'src/sample.ts' }, SAMPLE_PATCH)!;
		const loaded = await loader({ ...changeMeta, prevName: 'src/old-sample.ts', type: 'change' });
		expect(fetchFiles).toHaveBeenCalledWith({ path: 'src/sample.ts', prevPath: 'src/old-sample.ts' });
		expect(loaded.oldFile).toEqual({
			name: 'src/old-sample.ts',
			contents: oldText,
			cacheKey: expect.stringContaining('anton-file:src/old-sample.ts:'),
		});
		expect(loaded.newFile).toEqual({
			name: 'src/sample.ts',
			contents: newText,
			cacheKey: expect.stringContaining('anton-file:src/sample.ts:'),
		});

		const renamePure = await createDiffFilesLoader(async () => ({ oldText: null, newText }))({
			...changeMeta,
			name: 'src/renamed.ts',
			prevName: 'src/sample.ts',
			type: 'rename-pure',
		});
		expect(renamePure.oldFile).toBeNull();
		expect(renamePure.newFile?.name).toBe('src/renamed.ts');

		await expect(
			createDiffFilesLoader(async () => ({ oldText: null, newText }))(changeMeta),
		).rejects.toThrow(/Could not load full file contents/);

		const files = parsePatch(SAMPLE_PATCH);
		const expandFetch = vi.fn(async () => ({ oldText, newText }));
		const review = {
			comments: [] as ReviewComment[],
			add: vi.fn(),
			remove: vi.fn(),
			removeAll: vi.fn(),
			clear: vi.fn(),
		};

		function Harness() {
			const open = useOpenFiles(files);
			return <ChangeList files={files} open={open} review={review} loadDiffFiles={createDiffFilesLoader(expandFetch)} />;
		}

		const { container } = renderWithQueries(<Harness />);
		const gap = () => container.querySelector('diffs-container')?.shadowRoot?.querySelector('[data-gutter] [data-expand-index="1"]');
		await waitFor(() => expect(gap()?.querySelector('button[data-expand-all-button]')?.textContent).toBe('All 15 lines'));
		fireEvent.click(gap()!.querySelector('button[data-expand-up]')!);

		await waitFor(() => {
			expect(expandFetch).toHaveBeenCalledWith({ path: 'src/sample.ts', prevPath: undefined });
			expect(gap()?.querySelector('button[data-expand-all-button]')?.textContent).toBe('All 10 lines');
		});
		const shadow = gap()!.getRootNode() as ShadowRoot;
		expect(shadow.querySelector('[data-line="9"]')?.textContent).toContain('mid9');
		expect(shadow.querySelector('[data-line="10"]')).toBeNull();

		fireEvent.click(gap()!.querySelector('button[data-expand-down]')!);
		await waitFor(() => expect(gap()?.querySelector('button[data-expand-all-button]')?.textContent).toBe('All 5 lines'));
		expect(gap()?.querySelectorAll('button')).toHaveLength(1);
		expect(shadow.querySelector('[data-line="15"]')?.textContent).toContain('mid15');
		fireEvent.click(gap()!.querySelector('button[data-expand-all-button]')!);
		await waitFor(() => expect(shadow.querySelector('[data-line="10"]')?.textContent).toContain('mid10'));
		expect(gap()).toBeNull();
		expect(expandFetch).toHaveBeenCalledTimes(1);
	});

	it('does not offer context expansion when full file contents are unavailable', async () => {
		const files = parsePatch(SAMPLE_PATCH.replaceAll('src/sample.ts', 'src/partial-only.ts'));
		function Harness() {
			const open = useOpenFiles(files);
			return <ChangeList files={files} open={open} />;
		}
		const { container } = renderWithQueries(<Harness />);
		await waitFor(() => {
			const shadow = container.querySelector('diffs-container')?.shadowRoot;
			expect(shadow?.querySelector('[data-line="20"]')).toBeTruthy();
			expect(shadow?.querySelector('[data-expand-button]')).toBeNull();
		});
	});

	it('re-syncs line annotations after expanded context hydrates the diff', async () => {
		const middle = Array.from({ length: 15 }, (_, index) => `const mid${index + 5} = ${index + 5};`);
		const oldText = ['// header', 'const keepOne = 1;', 'const oldVal = "a";', 'const keepTwo = 2;', ...middle, 'function tail() {', '}'].join('\n');
		const newText = ['// header', 'const keepOne = 1;', 'const newVal = "b";', 'const keepTwo = 2;', ...middle, 'function tail() {', '  return newVal;', '}'].join('\n');
		const files = parsePatch(SAMPLE_PATCH.replaceAll('src/sample.ts', 'src/resync-sample.ts'));
		const review = {
			comments: [{ path: 'src/resync-sample.ts', side: 'new' as const, line: 10, code: 'const mid10 = 10;', text: 'Hidden line note' }],
			add: vi.fn(),
			remove: vi.fn(),
			removeAll: vi.fn(),
			clear: vi.fn(),
		};

		function Harness() {
			const open = useOpenFiles(files);
			return <ChangeList files={files} open={open} review={review} loadDiffFiles={createDiffFilesLoader(async () => ({ oldText, newText }))} />;
		}

		const { container } = renderWithQueries(<Harness />);
		expect(await screen.findByText('Hidden line note')).toBeTruthy();
		expect(screen.getByText('Line 10 has changed since this comment')).toBeTruthy();

		const shadow = container.querySelector('diffs-container')!.shadowRoot!;
		await waitFor(() => expect(shadow.querySelector('button[aria-label="Show all 15 unchanged lines"]')).toBeTruthy());
		fireEvent.click(shadow.querySelector('button[aria-label="Show all 15 unchanged lines"]')!);

		await waitFor(() => expect(shadow.textContent).toContain('mid10'));
		await waitFor(() => expect(screen.queryByText('Line 10 has changed since this comment')).toBeNull());
		expect(screen.getByText('Hidden line note')).toBeTruthy();
	});

	it('rejects stale expanded files when contents diverge from displayed hunks and surfaces expansion errors inline', async () => {
		const user = userEvent.setup();
		const stalePatch = SAMPLE_PATCH.replaceAll('src/sample.ts', 'src/stale.ts');
		const middle = Array.from({ length: 15 }, (_, index) => `const mid${index + 5} = ${index + 5};`);
		const oldText = ['// header', 'const keepOne = 1;', 'const oldVal = "a";', 'const keepTwo = 2;', ...middle, 'function tail() {', '}'].join('\n');
		const editedInGap = ['// header', 'const keepOne = 1;', 'const newVal = "b";', 'const keepTwo = 2;', ...middle.slice(0, 7), 'const mid12 = 999;', ...middle.slice(8), 'function tail() {', '  return newVal;', '}'].join('\n');
		const insertedLine = ['// header', 'const keepOne = 1;', 'const newVal = "b";', 'const keepTwo = 2;', 'const inserted = true;', ...middle, 'function tail() {', '  return newVal;', '}'].join('\n');

		const meta = getCachedFileDiffMetadata({ path: 'src/stale.ts' }, stalePatch)!;
		expect(filesMatchDiffMetadata(meta, oldText, editedInGap)).toBe(false);
		expect(filesMatchDiffMetadata(meta, oldText, insertedLine)).toBe(false);

		const onStale = vi.fn();
		const staleLoader = createDiffFilesLoader(async () => ({ oldText, newText: editedInGap }), { onStale });
		await expect(staleLoader(meta)).rejects.toThrow(/File changed since this diff loaded/);
		expect(onStale).toHaveBeenCalledTimes(1);

		const files = parsePatch(stalePatch);
		function StaleHarness() {
			const open = useOpenFiles(files);
			return <ChangeList files={files} open={open} loadDiffFiles={staleLoader} />;
		}

		const staleView = renderWithQueries(<StaleHarness />);
		const expand = 'button[aria-label="Show all 15 unchanged lines"]';
		await waitFor(() => expect(staleView.container.querySelector('diffs-container')?.shadowRoot?.querySelector(expand)).toBeTruthy());
		const staleShadow = staleView.container.querySelector('diffs-container')!.shadowRoot!;
		fireEvent.click(staleShadow.querySelector(expand)!);

		const staleAlert = await staleView.findByRole('alert');
		expect(staleAlert.textContent).toContain('File changed since this diff loaded. Refreshing diff…');
		expect(staleShadow.textContent).not.toContain('mid12');
		expect(staleShadow.textContent).toContain('const oldVal = "a";');
		staleView.unmount();

		function ErrorHarness() {
			const open = useOpenFiles(files);
			return (
				<ChangeList
					files={files}
					open={open}
					loadDiffFiles={createDiffFilesLoader(async () => {
						throw new Error('File too large to expand context.');
					})}
				/>
			);
		}

		const errView = renderWithQueries(<ErrorHarness />);
		await waitFor(() => expect(errView.container.querySelector('diffs-container')?.shadowRoot?.querySelector(expand)).toBeTruthy());
		const errShadow = errView.container.querySelector('diffs-container')!.shadowRoot!;
		fireEvent.click(errShadow.querySelector(expand)!);

		const errAlert = await errView.findByRole('alert');
		expect(errAlert.textContent).toContain('File too large to expand context.');
		expect(errShadow.textContent).toContain('const newVal = "b";');

		await user.click(errView.getByRole('button', { name: 'Dismiss expansion error' }));
		expect(errView.queryByRole('alert')).toBeNull();
	});
});

describe('multi-line range commenting', () => {
	it('extends the selection with Shift+Arrow and comments on the whole range', async () => {
		const user = userEvent.setup();
		const files = parsePatch(SAMPLE_PATCH);
		const add = vi.fn();
		const review = { comments: [] as ReviewComment[], add, remove: vi.fn(), removeAll: vi.fn(), clear: vi.fn() };
		function Harness() {
			const open = useOpenFiles(files);
			return <ChangeList files={files} open={open} review={review} />;
		}
		renderWithQueries(<Harness />);
		const region = await screen.findByRole('region', { name: /Diff for src\/sample\.ts/ });
		act(() => region.focus());

		// Cursor starts on the first target (additions line 2); extend over the addition and context below it.
		fireEvent.keyDown(region, { key: 'ArrowDown' });
		fireEvent.keyDown(region, { key: 'ArrowDown' });
		fireEvent.keyDown(region, { key: 'ArrowDown', shiftKey: true });
		fireEvent.keyDown(region, { key: 'Enter' });

		const textarea = await screen.findByLabelText('Comment');
		await user.type(textarea, 'Rework these lines');
		await user.click(screen.getByRole('button', { name: 'Add comment' }));

		expect(add).toHaveBeenCalledWith({
			path: 'src/sample.ts',
			side: 'new',
			line: 3,
			endLine: 4,
			code: 'const newVal = "b";\nconst keepTwo = 2;',
			text: 'Rework these lines',
		});
	});

	it('collapses the range back to one line when moving without Shift', async () => {
		const user = userEvent.setup();
		const files = parsePatch(SAMPLE_PATCH);
		const add = vi.fn();
		const review = { comments: [] as ReviewComment[], add, remove: vi.fn(), removeAll: vi.fn(), clear: vi.fn() };
		function Harness() {
			const open = useOpenFiles(files);
			return <ChangeList files={files} open={open} review={review} />;
		}
		renderWithQueries(<Harness />);
		const region = await screen.findByRole('region', { name: /Diff for src\/sample\.ts/ });
		act(() => region.focus());

		fireEvent.keyDown(region, { key: 'ArrowDown' });
		fireEvent.keyDown(region, { key: 'ArrowDown' });
		fireEvent.keyDown(region, { key: 'ArrowDown', shiftKey: true });
		fireEvent.keyDown(region, { key: 'ArrowDown' });
		fireEvent.keyDown(region, { key: 'Enter' });

		const textarea = await screen.findByLabelText('Comment');
		await user.type(textarea, 'Single again');
		await user.click(screen.getByRole('button', { name: 'Add comment' }));

		expect(add).toHaveBeenCalledWith({
			path: 'src/sample.ts',
			side: 'new',
			line: 20,
			endLine: undefined,
			code: 'function tail() {',
			text: 'Single again',
		});
	});

	it('formats ranges in reviewMessage and stays single-line compatible', () => {
		const range = reviewMessage([{ path: 'src/app.ts', side: 'new', line: 12, endLine: 18, code: 'a\nb', text: 'Rewrite this block' }]);
		expect(range).toContain('src/app.ts, lines 12–18');
		const single = reviewMessage([{ path: 'src/app.ts', side: 'old', line: 7, code: 'x', text: 'Why' }]);
		expect(single).toContain('src/app.ts, removed line 7');
	});
});

describe('hunk and file jump navigation', () => {
	const TWO_FILE_PATCH = [
		SAMPLE_PATCH,
		[
			'diff --git a/src/other.ts b/src/other.ts',
			'index 1111111..2222222 100644',
			'--- a/src/other.ts',
			'+++ b/src/other.ts',
			'@@ -1,2 +1,2 @@',
			' const alpha = 1;',
			'-const betaOld = 2;',
			'+const betaNew = 2;',
			'',
		].join('\n'),
	].join('\n');

	it('] jumps the cursor to the next hunk and [ back', async () => {
		const files = parsePatch(SAMPLE_PATCH);
		const review = { comments: [] as ReviewComment[], add: vi.fn(), remove: vi.fn(), removeAll: vi.fn(), clear: vi.fn() };
		function Harness() {
			const open = useOpenFiles(files);
			return <ChangeList files={files} open={open} review={review} />;
		}
		renderWithQueries(<Harness />);
		const region = await screen.findByRole('region', { name: /Diff for src\/sample\.ts/ });
		act(() => region.focus());

		fireEvent.keyDown(region, { key: ']' });
		fireEvent.keyDown(region, { key: 'Enter' });
		expect((await screen.findByLabelText('Comment')).closest('[slot]')).toBeTruthy();
		fireEvent.keyDown(region, { key: 'Escape' });

		// After ] the cursor sits at the second hunk's first line (additions line 20).
		const user = userEvent.setup();
		const add = review.add;
		await user.type(screen.getByLabelText('Comment'), 'Hunk note');
		await user.click(screen.getByRole('button', { name: 'Add comment' }));
		expect(add).toHaveBeenCalledWith(expect.objectContaining({ line: 20, side: 'new' }));
	});

	it('} moves focus to the next file diff region', async () => {
		const files = parsePatch(TWO_FILE_PATCH);
		const review = { comments: [] as ReviewComment[], add: vi.fn(), remove: vi.fn(), removeAll: vi.fn(), clear: vi.fn() };
		function Harness() {
			const open = useOpenFiles(files);
			return <ChangeList files={files} open={open} review={review} />;
		}
		renderWithQueries(<Harness />);
		await screen.findByRole('region', { name: /Diff for src\/sample\.ts/ });
		const regions = [...document.querySelectorAll<HTMLElement>('[role="region"][aria-label^="Diff for"]')];
		expect(regions.map((r) => r.getAttribute('aria-label'))).toEqual(['Diff for src/sample.ts. Use Up or Down arrows to choose a line, Shift with them for a range, Enter to comment, square brackets to jump hunks and files.', 'Diff for src/other.ts. Use Up or Down arrows to choose a line, Shift with them for a range, Enter to comment, square brackets to jump hunks and files.']);
		act(() => regions[0]!.focus());
		fireEvent.keyDown(regions[0]!, { key: '}' });
		await waitFor(() => {
			expect(document.activeElement).toBe(regions[1]);
		});
	});
});

describe('foreign GitHub review annotations', () => {
	it('renders read-only host comments inline at their line', async () => {
		const files = parsePatch(SAMPLE_PATCH);
		function Harness() {
			const open = useOpenFiles(files);
			return <ChangeList files={files} open={open} foreign={[{ path: 'src/sample.ts', side: 'new', line: 3, author: 'octocat', body: 'Can this be a constant?' }]} />;
		}
		renderWithQueries(<Harness />);
		expect(await screen.findByText('octocat')).toBeTruthy();
		expect(screen.getAllByText('Can this be a constant?').length).toBeGreaterThan(0);
		expect(screen.getAllByText(/on GitHub/).length).toBeGreaterThan(0);
		expect(screen.queryByLabelText('Comment')).toBeNull();
	});

	it('renders a host comment and its replies as Markdown, with the first line as the folded preview', async () => {
		const files = parsePatch(SAMPLE_PATCH);
		const body = '**Bug · low** in [the docs](https://example.org/docs)\n\nUse `CATALOG_VERSION` here.\n\n- one\n- two';
		function Harness() {
			const open = useOpenFiles(files);
			return (
				<ChangeList
					files={files}
					open={open}
					foreign={[{ path: 'src/sample.ts', side: 'new', line: 3, author: 'octocat', body, resolved: true, replies: [{ author: 'hubot', body: 'Done in `abc1234`.', at: '2026-10-02T00:00:00Z' }] }]}
				/>
			);
		}
		const { container } = renderWithQueries(<Harness />);
		expect(await screen.findByText('octocat')).toBeTruthy();
		const details = container.querySelector('details')!;
		expect(details.open).toBe(false);
		expect(details.querySelector('summary strong')?.textContent).toBe('Bug · low');
		expect(details.textContent).not.toContain('**');
		// The summary toggles the thread: a link in it would be a second control inside the first.
		expect(details.querySelector('summary a')).toBeNull();
		expect(details.querySelector('summary')?.textContent).toContain('in the docs');
		const shown = details.querySelector('summary + div')!;
		expect(shown.querySelector('code')?.textContent).toBe('CATALOG_VERSION');
		expect(shown.querySelectorAll('li')).toHaveLength(2);
		expect(shown.querySelector('a')?.getAttribute('href')).toBe('https://example.org/docs');
		expect([...shown.querySelectorAll('code')].map((code) => code.textContent)).toContain('abc1234');
	});

	it('puts an outdated host comment at the file top only when the diff no longer shows its line', async () => {
		const files = parsePatch(SAMPLE_PATCH);
		function Harness() {
			const open = useOpenFiles(files);
			return <ChangeList files={files} open={open} foreign={[{ path: 'src/sample.ts', side: 'new', line: 99, author: 'hubot', body: 'Stale note', outdated: true, code: 'nothing like it' }]} />;
		}
		const { container } = renderWithQueries(<Harness />);
		expect(await screen.findByText('hubot')).toBeTruthy();
		expect(screen.getByText(/outdated/)).toBeTruthy();
		expect(container.querySelector('details')?.closest('[slot]')?.getAttribute('slot')).toBe('annotation-additions-0');
	});

	it('finds an outdated host comment again by the text of the line it was left on', async () => {
		const files = parsePatch(SAMPLE_PATCH);
		function Harness() {
			const open = useOpenFiles(files);
			// GitHub keeps the line number of the commit the comment was left on; the code has since moved to line 21.
			return <ChangeList files={files} open={open} foreign={[{ path: 'src/sample.ts', side: 'new', line: 3, author: 'hubot', body: 'Moved note', outdated: true, code: '  return newVal;' }]} />;
		}
		const { container } = renderWithQueries(<Harness />);
		expect(await screen.findByText('hubot')).toBeTruthy();
		expect(container.querySelector('details')?.closest('[slot]')?.getAttribute('slot')).toBe('annotation-additions-21');
	});

	it('keeps an outdated host comment on its old line number while the diff still shows that line', async () => {
		const files = parsePatch(SAMPLE_PATCH);
		function Harness() {
			const open = useOpenFiles(files);
			return <ChangeList files={files} open={open} foreign={[{ path: 'src/sample.ts', side: 'new', line: 4, author: 'hubot', body: 'Edited note', outdated: true, code: 'const changedSince = 3;' }]} />;
		}
		const { container } = renderWithQueries(<Harness />);
		expect(await screen.findByText('hubot')).toBeTruthy();
		expect(container.querySelector('details')?.closest('[slot]')?.getAttribute('slot')).toBe('annotation-additions-4');
	});

	it('hides the HTML comment Anton leaves on its answers', async () => {
		const files = parsePatch(SAMPLE_PATCH);
		function Harness() {
			const open = useOpenFiles(files);
			return (
				<ChangeList
					files={files}
					open={open}
					foreign={[{ path: 'src/sample.ts', side: 'new', line: 3, author: 'octocat', body: 'Off by one.', replies: [{ author: 'hubot', body: '**Fixed:** It counts from zero now.\n<!-- anton-answer -->', at: '2026-10-02T00:00:00Z' }] }]}
				/>
			);
		}
		const { container } = renderWithQueries(<Harness />);
		expect(await screen.findByText('hubot')).toBeTruthy();
		const details = container.querySelector('details')!;
		expect(details.textContent).toContain('It counts from zero now.');
		expect(details.textContent).not.toContain('anton-answer');
	});
});
