import { QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { Finding } from '@/lib/api/findings';
import type { TodoList } from '@/lib/api/sessions';
import { ShowPanel, useFocusedPullSection } from '@/lib/workspace';
import { renderWithQueries, session } from './render';

const api = vi.hoisted(() => ({ changes: vi.fn(), changesSummary: vi.fn(), claimFindings: vi.fn(), session: vi.fn(), findings: vi.fn(), todos: vi.fn() }));
vi.mock('@/lib/api', async (original) => ({ ...(await original<typeof import('@/lib/api')>()), api }));

const { ComposerDock } = await import('@/components/composer/composer-dock');
const { fixesMessage } = await import('@/components/workspace/bugs');
const { registerThreadSend } = await import('@/lib/thread-send');
const { clearQueuedFixes, queuedFixes, toggleQueuedFix } = await import('@/lib/fix-queue');
const { useChanges } = await import('@/lib/changes');
const { parsePatch } = await import('@/lib/diff');

function PullFocusProbe({ id }: { id: string }) {
	const focus = useFocusedPullSection(id);
	return <span data-testid="pull-focus">{focus?.section ?? ''}</span>;
}

const patch = (path: string, lines: number) => `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1,0 +1,${lines} @@\n${'+x\n'.repeat(lines)}`;
const changes = (text: string) => ({ source: 'saved', at: null, branch: 'anton/task', baseBranch: 'main', scope: 'unpushed', pushedSha: null, patch: text, log: [] });
const changesSummary = (text: string) => ({
	source: 'saved' as const,
	at: null,
	branch: 'anton/task',
	baseBranch: 'main',
	scope: 'unpushed' as const,
	pushedSha: null,
	files: parsePatch(text).map(({ path, status, added, removed }) => ({ path, status, added, removed })),
});
const todos: TodoList = { updatedAt: '', todos: [{ content: 'Read the code', status: 'completed' }, { content: 'Measure renders', status: 'in_progress' }, { content: 'Open a PR', status: 'pending' }] };
const finding = (patch: Partial<Finding>): Finding => ({
	id: `f${patch.number}`, ref: `bug-${patch.number}`, number: 1, source: 'pre-push', runId: null, prUrl: null, severity: 'medium', kind: 'bug', title: 'A problem', body: 'Body.',
	exploit: null, evidence: null, repro: null, second: null, path: 'src/a.ts', line: 2, status: 'open', resolvedBy: null, note: null, commentId: null, postedAt: null, claimedAt: null, url: null, createdAt: '', updatedAt: '', ...patch,
});

function dock(id: string, seed: { changes?: string; todos?: TodoList | null; findings?: Finding[]; working?: boolean }, props: { idle?: boolean; asking?: boolean } = {}) {
	api.changes.mockResolvedValue(changes(seed.changes ?? ''));
	api.changesSummary.mockResolvedValue(changesSummary(seed.changes ?? ''));
	const panels: string[] = [];
	const ui = (idle = props.idle ?? false, asking = props.asking ?? false) => (
		<ShowPanel.Provider value={(name) => panels.push(name)}>
			<ComposerDock sessionId={id} busy={!idle} idle={idle} asking={asking}>
				<textarea aria-label="Message" />
			</ComposerDock>
			<PullFocusProbe id={id} />
		</ShowPanel.Provider>
	);
	const view = renderWithQueries(ui(), [
		[['session', id], session({ id, working: seed.working ?? false })],
		[['changes', id, 'unpushed'], changes(seed.changes ?? '')],
		[['todos', id], { list: seed.todos ?? null }],
		[['findings', id], { findings: seed.findings ?? [] }],
	]);
	const again = (idle: boolean, asking: boolean) => view.rerender(<QueryClientProvider client={view.client}>{ui(idle, asking)}</QueryClientProvider>);
	return { ...view, panels, again };
}

describe('Composer dock', () => {
	it('is only the composer while the task has nothing in hand', () => {
		dock('d0', {});
		expect(screen.getByRole('textbox', { name: 'Message' })).toBeTruthy();
		expect(screen.queryByRole('group', { name: 'What the task has in hand' })).toBeNull();
	});

	it('carries the unpushed changes, the to-dos and the open findings, each opening its drawer above the composer', () => {
		const { panels } = dock('d1', {
			changes: patch('src/a.ts', 3) + patch('src/b.ts', 1),
			todos,
			findings: [finding({ number: 1, severity: 'low' }), finding({ number: 2, severity: 'high', claimedAt: 'now' }), finding({ number: 3, status: 'fixed' })],
			working: true,
		});
		const strip = within(screen.getByRole('group', { name: 'What the task has in hand' }));
		const files = strip.getByRole('button', { name: 'Changes: 2 files, 4 additions, 0 deletions' });
		expect(strip.getByRole('button', { name: 'To-dos: 1 of 3 done. Now: Measure renders' }).textContent).toContain('1/3');
		expect(strip.getByRole('button', { name: 'Open findings: 2, Anton is fixing 1' })).toBeTruthy();

		fireEvent.click(files);
		expect(files.getAttribute('aria-expanded')).toBe('true');
		const list = screen.getByRole('list', { name: 'Changed files' });
		fireEvent.click(within(list).getByRole('button', { name: /^b\.ts/ }));
		expect(panels).toEqual(['Changes']);

		fireEvent.click(strip.getByRole('button', { name: /^To-dos/ }));
		expect(files.getAttribute('aria-expanded')).toBe('false');
		expect(within(screen.getByRole('list', { name: 'To-dos' })).getByText('Measure renders').closest('li')?.getAttribute('aria-current')).toBe('step');

		fireEvent.click(strip.getByRole('button', { name: /^Open findings/ }));
		const bugs = within(screen.getByRole('list', { name: 'Open findings' }));
		expect(bugs.getAllByRole('listitem')).toHaveLength(2);
		expect(bugs.getByText('Anton is fixing')).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'All in Bugs' }));
		expect(panels).toEqual(['Changes', 'PR']);
		expect(screen.getByTestId('pull-focus').textContent).toBe('bugs');
		fireEvent.keyDown(screen.getByRole('list', { name: 'Open findings' }), { key: 'Escape' });
		expect(screen.queryByRole('list', { name: 'Open findings' })).toBeNull();

		// The drawer floats over the chat: a click on the chat puts it away, and so does its own Close.
		fireEvent.click(files);
		fireEvent.pointerDown(document.body);
		expect(screen.queryByRole('list', { name: 'Changed files' })).toBeNull();
		fireEvent.click(files);
		fireEvent.click(screen.getByRole('button', { name: 'Close' }));
		expect(files.getAttribute('aria-expanded')).toBe('false');
	});

	it('sends the queued fixes as one message once the reply ends, but not over a question Anton asked', async () => {
		api.claimFindings.mockResolvedValue({ findings: [] });
		clearQueuedFixes('d2');
		const sent: string[] = [];
		const stop = registerThreadSend('d2', (text) => sent.push(text));
		const mine = [finding({ number: 3, title: 'Third' }), finding({ number: 5, title: 'Fifth', source: 'pr', commentId: 'line-7' }), finding({ number: 6, title: 'Done already', status: 'fixed' })];
		for (const number of [3, 5, 6]) toggleQueuedFix('d2', number);
		const { again } = dock('d2', { findings: mine, working: true });
		const chip = screen.getByRole('button', { name: 'Queued fixes: 3' });
		fireEvent.click(chip);
		expect(screen.getByText('They go to Anton as one message when this reply ends.')).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Take bug-6 out of the queue' }));
		expect(queuedFixes('d2')).toEqual([3, 5]);
		expect(sent).toEqual([]);

		again(true, true);
		expect(sent).toEqual([]);
		expect(screen.getByRole('button', { name: 'Queued fixes: 2, waiting for you' })).toBeTruthy();
		expect(screen.getByText('Anton asked you something first')).toBeTruthy();

		again(true, false);
		await waitFor(() => expect(sent).toHaveLength(1));
		expect(sent[0]).toBe(fixesMessage([mine[0], mine[1]]));
		expect(sent[0]).toMatch(/^Fix these 2 findings\./);
		expect(sent[0]).toMatch(/answer bug-3, line-7 with answer_review_comment\.$/);
		await waitFor(() => expect(api.claimFindings).toHaveBeenCalledWith('d2', [3, 5]));
		expect(queuedFixes('d2')).toEqual([]);
		stop();
	});

	it('queries changesSummary instead of full changes for repo tasks, skips both for chats, and shares WeakMap parsed files', async () => {
		vi.clearAllMocks();
		api.changes.mockResolvedValue(changes(''));
		api.changesSummary.mockResolvedValue(changesSummary(patch('src/sum.ts', 2)));
		renderWithQueries(
			<ComposerDock sessionId="sum1" busy={false} idle={true} asking={false}>
				<textarea aria-label="Message" />
			</ComposerDock>,
			[
				[['session', 'sum1'], session({ id: 'sum1', projectId: 'p1', repo: 'acme/demo' })],
				[['todos', 'sum1'], { list: null }],
				[['findings', 'sum1'], { findings: [] }],
			],
		);
		expect(await screen.findByRole('button', { name: 'Changes: 1 file, 2 additions, 0 deletions' })).toBeTruthy();
		expect(api.changesSummary).toHaveBeenCalledWith('sum1', 'unpushed');
		expect(api.changes).not.toHaveBeenCalled();

		vi.clearAllMocks();
		renderWithQueries(
			<ComposerDock sessionId="chat1" busy={false} idle={true} asking={false}>
				<textarea aria-label="Chat message" />
			</ComposerDock>,
			[
				[['session', 'chat1'], session({ id: 'chat1', projectId: null, repo: undefined })],
				[['todos', 'chat1'], { list: null }],
				[['findings', 'chat1'], { findings: [] }],
			],
		);
		expect(screen.getByRole('textbox', { name: 'Chat message' })).toBeTruthy();
		await new Promise((resolve) => setTimeout(resolve, 25));
		expect(api.changesSummary).not.toHaveBeenCalled();
		expect(api.changes).not.toHaveBeenCalled();

		const payload = changes(patch('src/cached.ts', 2));
		const seen: Array<ReturnType<typeof useChanges>['files']> = [];
		function Probe() {
			const { files } = useChanges('weak1');
			seen.push(files);
			return null;
		}
		renderWithQueries(
			<>
				<Probe />
				<Probe />
			</>,
			[[['changes', 'weak1', 'unpushed'], payload]],
		);
		expect(seen).toHaveLength(2);
		expect(seen[0]).toHaveLength(1);
		expect(seen[0]).toBe(seen[1]);
	});
});
