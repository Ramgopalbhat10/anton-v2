/**
 * Stands in for `@flue/sdk` in the UI fixture (`npm run ui:fixture`): every
 * conversation the page opens (a task's, an incognito chat's, a project
 * coordinator's) is a scripted one that starts with long turns and answers
 * whatever is sent with a reply that streams for a few seconds. The real
 * `@flue/react` and the real components run on top, so the page lays out,
 * scrolls and streams as in production, with no server, keys or sandbox.
 *
 * The URL picks the start: `?turns=0` for an empty chat, `?turns=20` for a
 * longer one (8 by default). A script drives the latest conversation the page
 * opened through `window.__chat` (see `ChatControls`).
 */
import { answerText } from '../perf/scenario.ts';
import { pageFixturePath, viewerVideoPaths } from './artifact-fixture.ts';
import { handoffMessage } from '../../src/core/channel-handoff.ts';

type Part = Record<string, unknown> & { type: string };
type Message = { id: string; role: string; purpose: string; display: string; submissionId?: string; parts: Part[]; metadata?: Record<string, unknown> };
type Conversation = { conversationId: string; messages: Message[]; settlements: Array<{ submissionId: string; outcome: string; answeredBySubmissionId?: string }> };
type Snapshot = { conversation: Conversation; offset: string; phase: 'live'; error: undefined };

/** How a script drives the conversation, from the page (`page.evaluate(() => window.__chat.reply())`). */
export type ChatControls = {
	/** Lists a user message and streams the reply; resolves once it settles. It skips the page's own send, so the page shows no Preparing the response for it: send from the composer after `replyNext` for that. */
	send: (text?: string, reply?: ReplyOptions) => Promise<void>;
	/** The reply to the next message sent from the page's composer, which goes through the agent client's submission as a real send does. */
	replyNext: (reply: ReplyOptions) => void;
	/** Streams an assistant reply with no user message before it; resolves once it settles. */
	reply: (options?: ReplyOptions) => Promise<void>;
	/** Whether a reply is still streaming. */
	streaming: () => boolean;
	/** The conversation's URL and its message count. */
	info: () => { url: string; messages: number; streaming: boolean };
};
/** `wait`: ms before the reply is listed at all (the page shows Preparing the response); `think`: ms of streamed reasoning before its text. */
export type ReplyOptions = { chars?: number; ms?: number; text?: string; wait?: number; think?: number };

declare global {
	interface Window {
		__chat?: ChatControls;
	}
}

/** One stream chunk every this many milliseconds. */
const CHUNK_MS = 40;

const text = (value: string, state = 'done'): Part => ({ type: 'text', text: value, state });
/** A finished reply carries its usage, as the runtime's does; the thread reads one without it as still being written. */
const finished = { usage: { inputTokens: 1200, outputTokens: 600, cost: 0.004 } };

function startingTurns(count: number): Message[] {
	return Array.from({ length: count }, (_, index) => [
		{ id: `u${index}`, role: 'user', purpose: 'user', display: 'visible', submissionId: `s${index}`, parts: [text(`Question ${index + 1}: how does this part work?`)] },
		{ id: `a${index}`, role: 'assistant', purpose: 'assistant', display: 'visible', submissionId: `s${index}`, parts: [text(`${answerText(2400)}\n\nEnd of answer ${index + 1}.`)], metadata: finished },
	]).flat();
}

/** A coordinator's last turn passes a follow-up to a thread, so its quiet pill (`NoteRow`) shows on a project page. */
function coordinatorTurn(): Message[] {
	const message = 'New follow-up from the user: check whether the new library can render interactive UI in chat replies. Pull the latest main first and record the commit you inspected. Compare it with the current visual reply pipeline, not the older snapshot: feasibility, interactivity and state, streaming, security boundaries, dependencies and maturity. Analysis only: no implementation, dependency installs, code edits or pull request.';
	return [
		{ id: 'cu', role: 'user', purpose: 'user', display: 'visible', submissionId: 'sc', parts: [text('Check if this new library can be used for rendering interactive UI in the chat. Analysis only.')] },
		{
			id: 'ca',
			role: 'assistant',
			purpose: 'assistant',
			display: 'visible',
			submissionId: 'sc',
			parts: [
				{ type: 'dynamic-tool', toolName: 'message_thread', toolCallId: 'fixture-message', state: 'output-available', input: { thread: 'th-api', message }, output: 'Sent' },
				text('I passed it to the thread; it will pull the latest main and compare the library with the current pipeline, analysis only.'),
			],
		},
	];
}

/** A channel's coordinator (`/coordinator/ch-…`) opens on work the project coordinator handed it, and its reply. */
function channelTurn(url: string): Message[] {
	if (!url.endsWith('/ch-invoices')) return [];
	const handoff = handoffMessage({ request: 'Move invoices to the new ledger and send receipts after each payment.', context: 'Keep invoice numbers stable for existing customers.' });
	return [
		{ id: 'hu', role: 'user', purpose: 'user', display: 'visible', submissionId: 'sh', parts: [text(handoff)] },
		{
			id: 'ha',
			role: 'assistant',
			purpose: 'assistant',
			display: 'visible',
			submissionId: 'sh',
			parts: [
				{ type: 'dynamic-tool', toolName: 'start_thread', toolCallId: 'fixture-start', state: 'output-available', input: { title: 'Name the invoices table' }, output: 'Started [id:th-invoices]' },
				text('The ledger migration is running. The invoice schema is ready, but I need a table name before I can connect the receipt emails.'),
			],
			metadata: finished,
		},
	];
}

/** A reply whose second thread was started for a handoff that joined it. */
function joinedTodos(inferred: boolean): Pick<Conversation, 'messages' | 'settlements'> {
	const user = (id: string, brief: string, todo?: string): Message => ({
		id: `u-${id}`, role: 'user', purpose: 'user', display: 'visible', submissionId: id, parts: [text(todo ? `Start the project to-do [todo:${todo}]: ${brief}` : brief)],
	});
	const start = (thread: string, todo_id?: string, resolved?: string): Part => {
		const output = `Started [id:${thread}]`;
		return { type: 'dynamic-tool', toolName: 'start_thread', toolCallId: `start-${thread}`, state: 'output-available', input: { todo_id }, output: resolved ? { output, todoId: resolved } : output };
	};
	const rejected: Part = { type: 'dynamic-tool', toolName: 'start_thread', toolCallId: 'wrong-brief', state: 'output-error',
		input: { title: 'Start the ledger work again', request: 'Update the ledger columns', todo_id: 'aaaa0002' }, errorText: 'Request is not the user’s words for this to-do' };
	return {
		messages: [
			user('todo-first', 'Update the ledger columns', inferred ? undefined : 'aaaa0001'),
			{ id: 'a-todos', role: 'assistant', purpose: 'assistant', display: 'visible', submissionId: 'todo-first', parts: [
				start('th-schema', inferred ? undefined : 'aaaa0001'), ...(inferred ? [] : [rejected]), start('th-api', inferred ? undefined : 'aaaa0002', 'todo_aaaa0002'), text('Both threads are underway.'),
			] },
			user('todo-second', 'Return invoices from the API', 'aaaa0002'),
		],
		settlements: [
			{ submissionId: 'todo-first', outcome: 'completed' },
			{ submissionId: 'todo-second', outcome: 'completed', answeredBySubmissionId: 'todo-first' },
		],
	};
}

/** With `?reports`, thread reports the coordinator answers (each thread then a chip in its words) and one it has not answered yet (a line of its own); `?reports=deleted` adds a thread started and reported on, then deleted. */
function reportTurns(deleted = false): Message[] {
	const report = (id: string, thread: string, title: string, state: string): Message => ({ id, role: 'user', purpose: 'user', display: 'visible', submissionId: id, parts: [text(`<thread-reports>\n<thread id="${thread}" title="${title}" state="${state}"/>\n</thread-reports>`)] });
	const reply = (id: string, body: string): Message => ({ id: `${id}-a`, role: 'assistant', purpose: 'assistant', display: 'visible', submissionId: id, parts: [text(body)] });
	return [
		report('r1', 'th-api', 'Expose invoices over the API', 'review'),
		reply('r1', 'Pull request #12 now serves invoices over the API, with green checks.'),
		report('r2', 'th-schema', 'Migrate the ledger schema', 'working'),
		reply('r2', 'Work to migrate the ledger schema resumed after the test fix.'),
		report('r3', 'th-cleanup', 'Prune stale webhook retries', 'resolved'),
		reply('r3', 'Retries older than 7 days are pruned in [Prune stale webhook retries](#thread-th-cleanup), now merged.'),
		...(deleted
			? [
					{ id: 'r-gone-u', role: 'user', purpose: 'user', display: 'visible', submissionId: 'r-gone-u', parts: [text('Add a Run on option to project to-dos')] } satisfies Message,
					{ id: 'r-gone-a', role: 'assistant', purpose: 'assistant', display: 'visible', submissionId: 'r-gone-u', parts: [
						text('I’ve started the update in `billing-api`.'),
						{ type: 'dynamic-tool', toolName: 'start_thread', toolCallId: 'gone-start', state: 'output-available', input: { title: 'Add Run on option for project to-dos' }, output: 'Started "Add Run on option for project to-dos" [id:th-gone-run-on]' },
					] } satisfies Message,
					report('r5', 'th-gone-run-on', 'Add Run on option for project to-dos', 'idle'),
					reply('r5', 'Add Run on option for project to-dos now requires an explicit handoff before the coordinator starts a **This server** thread; type checks and all 22 to-do tests passed.'),
				]
			: []),
		report('r4', 'th-invoices', 'Name the invoices table', 'waiting'),
	];
}

/** With `?approvals`, a reply whose connector calls wait on Run (`tool_wait`) and ran already (`tool_ran`); the mocked API answers both. */
function approvalTurn(): Message[] {
	const tool = (toolCallId: string, toolName: string, output: string): Part => ({ type: 'dynamic-tool', toolName, toolCallId, state: 'output-available', input: {}, output });
	return [
		{ id: 'tu', role: 'user', purpose: 'user', display: 'visible', submissionId: 'st', parts: [text('Build the synthetic news demo in Databricks.')] },
		{
			id: 'ta',
			role: 'assistant',
			purpose: 'assistant',
			display: 'visible',
			submissionId: 'st',
			parts: [
				tool('t-list', 'connector_tools', 'Databricks: on'),
				text('I checked the workspace and ran the first statement.'),
				tool('t-ran', 'composio__databricks__sql_statement_exec_execute_statement', 'Waiting on Run. [approval:tool_ran]'),
				tool('t-read', 'read', 'ok'),
				text('The schema exists. The next statement creates the bronze table.'),
				tool('t-wait', 'composio__databricks__sql_statement_exec_execute_statement', 'Waiting on Run. [approval:tool_wait]'),
			],
		},
	];
}

/** With `?bugs`, a reply whose reviewer subagent found problems; the mocked API lists them (`/findings`) under its row. */
function bugsTurn(): Pick<Conversation, 'messages' | 'settlements'> {
	const prompt = 'The change caches the marketplace catalog and refreshes it in the background. It is `git diff 0123456789ab` in the repository.';
	return {
		messages: [
			{ id: 'bugs-u', role: 'user', purpose: 'user', display: 'visible', submissionId: 'bugs', parts: [text('Speed up Discover skills.')] },
			{
				id: 'bugs-a',
				role: 'assistant',
				purpose: 'assistant',
				display: 'visible',
				submissionId: 'bugs',
				parts: [
					text('The catalog now loads from the saved copy and refreshes in the background. Before pushing, the reviewer reads the change.'),
					{ type: 'dynamic-tool', toolName: 'task', toolCallId: 'task-review', state: 'output-available', input: { agent: 'reviewer', prompt, description: 'Review catalog speedup' }, output: 'Three findings.' },
					text('The reviewer found two medium problems and one low one. I fixed the race with a test, and left the low one for you.'),
				],
			},
		],
		settlements: [{ submissionId: 'bugs', outcome: 'completed' }],
	};
}

/** With `?show-rich`, an interactive `show` card exercising tabs, details, conditional `when`, interactive horizontal-bar chart, and string/numeric formulas. */
function showRichTurn(): Pick<Conversation, 'messages' | 'settlements'> {
	return {
		messages: [
			{ id: 'show-rich-u', role: 'user', purpose: 'user', display: 'visible', submissionId: 'show-rich', parts: [text('Compare model latencies and estimate cost.')] },
			{
				id: 'show-rich-a',
				role: 'assistant',
				purpose: 'assistant',
				display: 'visible',
				submissionId: 'show-rich',
				parts: [
					{
						type: 'dynamic-tool',
						toolName: 'show',
						toolCallId: 'fixture-show-rich',
						state: 'output-available',
						input: {
							title: 'Model comparison',
							children: [
								{
									type: 'row',
									columns: 2,
									children: [
										{ type: 'number', name: 'seats', label: 'Team seats', value: 5, min: 1, max: 30, slider: true },
										{ type: 'toggle', name: 'annual', label: 'Annual billing (20% off)', value: false },
									],
								},
								{
									type: 'row',
									columns: 2,
									children: [
										{ type: 'value', label: 'Monthly estimate', formula: 'round(seats * (annual ? 16 : 20), 2)', format: 'currency', tone: 'accent' },
										{ type: 'value', label: 'Recommended tier', formula: 'seats >= 15 ? "Enterprise" : "Team"' },
									],
								},
								{
									type: 'badge',
									label: 'Volume discount unlocked',
									tone: 'success',
									when: 'seats >= 15 || annual',
								},
								{
									type: 'tabs',
									name: 'view',
									label: 'Comparison view',
									tabs: [
										{
											label: 'Latency',
											value: 'latency',
											children: [
												{
													type: 'chart',
													kind: 'horizontal-bar',
													name: 'picked_model',
													title: 'Median response time',
													x: 'model',
													series: [{ key: 'ms', label: 'Latency' }],
													data: [
														{ model: 'Claude Sonnet', ms: 840 },
														{ model: 'GPT-5', ms: 1120 },
														{ model: 'Gemini Flash', ms: 420 },
													],
													format: 'duration',
												},
												{
													type: 'text',
													text: 'Selected model details shown below.',
													muted: true,
													when: 'picked_model != ""',
												},
												{
													type: 'value',
													label: 'Picked model',
													formula: 'picked_model != "" ? picked_model : "None selected"',
												},
											],
										},
										{
											label: 'Breakdown',
											value: 'breakdown',
											children: [
												{
													type: 'table',
													columns: [{ key: 'model', label: 'Model' }, { key: 'ms', label: 'Median', format: 'duration' }],
													rows: [
														{ model: 'Gemini Flash', ms: 420 },
														{ model: 'Claude Sonnet', ms: 840 },
														{ model: 'GPT-5', ms: 1120 },
													],
												},
											],
										},
									],
								},
								{
									type: 'details',
									summary: 'Methodology notes',
									children: [{ type: 'text', text: 'Measured over 100 cached prompt turns at 8K context.', muted: true }],
								},
							],
						},
						output: 'Shown',
					},
				],
			},
		],
		settlements: [{ submissionId: 'show-rich', outcome: 'completed' }],
	};
}

/** With `?show-diff`, one finished `show` card whose diff exercises the thread's diff renderer. */
function showDiffTurn(): Pick<Conversation, 'messages' | 'settlements'> {
	const patch = [
		'diff --git a/src/sample.ts b/src/sample.ts',
		'index 1111111..2222222 100644',
		'--- a/src/sample.ts',
		'+++ b/src/sample.ts',
		'@@ -2,3 +2,3 @@',
		' const keepOne = 1;',
		'-const oldVal = "a";',
		'+const newVal = "b";',
		' const keepTwo = 2;',
		'',
	].join('\n');
	return {
		messages: [
			{ id: 'show-diff-u', role: 'user', purpose: 'user', display: 'visible', submissionId: 'show-diff', parts: [text('Show the patch.')] },
			{
				id: 'show-diff-a',
				role: 'assistant',
				purpose: 'assistant',
				display: 'visible',
				submissionId: 'show-diff',
				parts: [
					{
						type: 'dynamic-tool',
						toolName: 'show',
						toolCallId: 'fixture-show-diff',
						state: 'output-available',
						input: { title: 'A patch', children: [{ type: 'diff', path: 'src/sample.ts', patch }] },
						output: 'Shown',
					},
				],
			},
		],
		settlements: [{ submissionId: 'show-diff', outcome: 'completed' }],
	};
}

/** With `?page`, a page the agent saved and then changed with edits: two save_page cards, the second a later version. */
function pageTurn(): Pick<Conversation, 'messages' | 'settlements'> {
	const page = (toolCallId: string, input: Record<string, unknown>, version: number): Part => ({
		type: 'dynamic-tool',
		toolName: 'save_page',
		toolCallId,
		state: 'output-available',
		input,
		output: { output: { path: pageFixturePath, title: 'Chart workspace', version, note: '' } },
	});
	return {
		messages: [
			{ id: 'page-u', role: 'user', purpose: 'user', display: 'visible', submissionId: 'page', parts: [text('Build a chart workspace for NSE intraday.')] },
			{
				id: 'page-a',
				role: 'assistant',
				purpose: 'assistant',
				display: 'visible',
				submissionId: 'page',
				parts: [text('The chart workspace is ready: two charts side by side with VWAP and EMA overlays.'), page('fixture-page-1', { title: 'Chart workspace', html: '<main></main>' }, 1)],
			},
			{ id: 'page-u2', role: 'user', purpose: 'user', display: 'visible', submissionId: 'page2', parts: [text('Add some padding around the app.')] },
			{
				id: 'page-a2',
				role: 'assistant',
				purpose: 'assistant',
				display: 'visible',
				submissionId: 'page2',
				parts: [page('fixture-page-2', { path: pageFixturePath, edits: [{ oldText: 'padding:0', newText: 'padding:32px' }] }, 2), text('Added 32px of padding around the workspace, capped at 1100px wide.')],
			},
		],
		settlements: [
			{ submissionId: 'page', outcome: 'completed' },
			{ submissionId: 'page2', outcome: 'completed' },
		],
	};
}

function videoTurn(): Pick<Conversation, 'messages' | 'settlements'> {
	const links = viewerVideoPaths.map((path) => `[${path.split('/').pop()}](../outputs/${path})`).join(' and ');
	return {
		messages: [
			{ id: 'video-u', role: 'user', purpose: 'user', display: 'visible', submissionId: 'video', parts: [text('Show me the video exports.')] },
			{
				id: 'video-a', role: 'assistant', purpose: 'assistant', display: 'visible', submissionId: 'video',
				parts: [text(`The video exports are ready: ${links}.`)],
				metadata: { usage: { inputTokens: 100, outputTokens: 50, cost: 0 } },
			},
		],
		settlements: [{ submissionId: 'video', outcome: 'completed' }],
	};
}

function progressFixture(): Pick<Conversation, 'messages' | 'settlements'> {
	const tool = (id: string, toolName: string, input: unknown, output: unknown): Part => ({ type: 'dynamic-tool', toolCallId: id, toolName, input, output, state: 'output-available' });
	const turns = [
		['Check the lightbox and confirm where focus goes on close.', [tool('lightbox-read', 'read', { path: 'src/Lightbox.tsx' }, 'document.body.focus()'), tool('lightbox-search', 'mcp__web__web_search', { objective: 'Find dialog keyboard guidance' }, '[Dialog pattern](https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/)'), text('Focus is lost when the lightbox closes.')]],
		['Restore focus and verify it.', [
			{ type: 'reasoning', text: 'Check the focus target before and after the change.', state: 'done' },
			tool('lightbox-fail', 'bash', { command: 'npm test -- lightbox.test.tsx' }, 'Focus test failed\n\nCommand exited with code 1'),
			tool('lightbox-patch', 'apply_patch', { input: '*** Begin Patch\n*** Update File: src/Lightbox.tsx\n@@\n-  document.body.focus();\n+  opener.current?.focus();\n*** End Patch' }, 'Updated src/Lightbox.tsx'),
			tool('lightbox-verify', 'bash', { command: 'npm test -- lightbox.test.tsx' }, 'Focus restored · 2 tests passed'),
			tool('lightbox-shot', 'computer', { action: 'key', keys: 'Escape' }, { screenshot: '../outputs/screenshots/progress-preview.svg', window: 'Lightbox fixture' }),
			text('Both keyboard tests pass. I saved a screenshot of the focus after closing the lightbox.'),
		]],
	] as const;
	return {
		messages: turns.flatMap(([prompt, parts], i) => [
			{ id: `pu${i}`, role: 'user', purpose: 'user', display: 'visible', submissionId: `ps${i}`, parts: [text(prompt)] },
			{ id: `pa${i}`, role: 'assistant', purpose: 'assistant', display: 'visible', submissionId: `ps${i}`, parts: [...parts], metadata: { ...finished, timestamp: `2026-12-31T14:0${i}:00.000Z` } },
		]),
		settlements: turns.map((_, i) => ({ submissionId: `ps${i}`, outcome: 'completed' })),
	};
}

function turnsFromUrl(): number {
	const turns = Number(new URLSearchParams(location.search).get('turns') ?? 8);
	return Number.isFinite(turns) && turns >= 0 ? Math.min(Math.floor(turns), 200) : 8;
}

const clients = new Map<string, ReturnType<typeof fixtureClient>>();

export function createFlueClient({ url }: { url: string }) {
	const known = clients.get(url);
	if (known) return known;
	const made = fixtureClient(url);
	clients.set(url, made);
	return made;
}

function fixtureClient(url: string) {
	const turns = turnsFromUrl();
	const params = new URLSearchParams(location.search);
	const coordinator = url.includes('/coordinator/');
	const channel = url.includes('/coordinator/ch-');
	const todos = coordinator && params.has('joined-todos') ? joinedTodos(params.get('joined-todos') === 'inferred') : { messages: [], settlements: [] };
	const fixtureTurn = params.has('progress') ? progressFixture() : params.has('show-rich') ? showRichTurn() : params.has('show-diff') ? showDiffTurn() : params.has('bugs') ? bugsTurn() : params.has('page') ? pageTurn() : params.has('video') ? videoTurn() : { messages: [], settlements: [] };
	if (params.has('bugs')) void fetch('/__fixture/bugs', { method: 'POST' });
	let conversation: Conversation = {
		conversationId: url,
		messages: [...startingTurns(turns), ...(coordinator ? [...(channel ? channelTurn(url) : coordinatorTurn()), ...(params.has('reports') ? reportTurns(params.get('reports') === 'deleted') : [])] : []), ...todos.messages, ...(params.has('approvals') ? approvalTurn() : []), ...fixtureTurn.messages],
		settlements: [...Array.from({ length: turns }, (_, index) => ({ submissionId: `s${index}`, outcome: 'completed' })), { submissionId: 'st', outcome: 'completed' }, { submissionId: 'sh', outcome: 'completed' }, ...todos.settlements, ...fixtureTurn.settlements],
	};
	let snapshot: Snapshot = { conversation, offset: '0', phase: 'live', error: undefined };
	const listeners = new Set<() => void>();
	let sent = 0;
	let live = 0;
	let nextReply: ReplyOptions | undefined;
	const publish = (next: Conversation) => {
		conversation = next;
		snapshot = { conversation, offset: String(conversation.messages.length), phase: 'live', error: undefined };
		for (const listener of listeners) listener();
	};
	const setReply = (id: string, value: string, state: string, lead: Part[] = []) =>
		publish({ ...conversation, messages: conversation.messages.map((message) => (message.id === id ? { ...message, parts: [...lead, text(value, state)] } : message)) });

	/** Streams a reply to `submissionId` in even chunks over `ms`, then settles it. */
	async function stream(submissionId: string, { chars = 3000, ms = 3000, text: body, wait = 0, think = 0 }: ReplyOptions = {}): Promise<void> {
		const id = `reply-${submissionId}`;
		const whole = body ?? answerText(chars);
		const chunks = Math.max(1, Math.round(ms / CHUNK_MS));
		live++;
		if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
		publish({ ...conversation, messages: [...conversation.messages, { id, role: 'assistant', purpose: 'assistant', display: 'visible', submissionId, parts: think ? [{ type: 'reasoning', text: 'Weighing the question.', state: 'streaming' }] : [] }] });
		// The thought ends with the first chunk of text: with nothing streaming in between, the page would read the reply as idle.
		if (think) await new Promise((resolve) => setTimeout(resolve, think));
		const lead: Part[] = think ? [{ type: 'reasoning', text: 'Weighing the question.', state: 'done' }] : [];
		return new Promise((resolve) => {
			let chunk = 0;
			const timer = setInterval(() => {
				chunk++;
				const done = chunk >= chunks;
				setReply(id, whole.slice(0, Math.ceil((whole.length * chunk) / chunks)), done ? 'done' : 'streaming', lead);
				if (!done) return;
				clearInterval(timer);
				live--;
				publish({
					...conversation,
					messages: conversation.messages.map((message) => (message.id === id ? { ...message, metadata: finished } : message)),
					settlements: [...conversation.settlements, { submissionId, outcome: 'completed' }],
				});
				resolve();
			}, CHUNK_MS);
		});
	}

	function send(body: string, reply?: ReplyOptions, submissionId = `sent-${++sent}`, pictures: object[] = []): { submissionId: string; done: Promise<void> } {
		publish({ ...conversation, messages: [...conversation.messages, { id: `user-${submissionId}`, role: 'user', purpose: 'user', display: 'visible', submissionId, parts: [text(body), ...pictures] }] });
		return { submissionId, done: stream(submissionId, reply) };
	}

	const controls: ChatControls = {
		send: (body = 'Another question about this.', reply) => send(body, reply).done,
		reply: (options) => stream(`reply-only-${++sent}`, options),
		replyNext: (reply) => {
			nextReply = reply;
		},
		streaming: () => live > 0,
		info: () => ({ url, messages: conversation.messages.length, streaming: live > 0 }),
	};

	return {
		observe: () => {
			const own = new Set<() => void>();
			return {
				subscribe: (listener: () => void) => {
					listeners.add(listener);
					own.add(listener);
					// The conversation the page shows now is the one a script drives.
					window.__chat = controls;
					return () => { listeners.delete(listener); own.delete(listener); };
				},
				getSnapshot: () => snapshot,
				refresh: () => undefined,
				close: () => { for (const listener of own) listeners.delete(listener); own.clear(); },
			};
		},
		send: async ({ message }: { message: { body?: string; attachments?: Array<{ data: string; mimeType: string; filename?: string }> } }) => {
			// The reply starts a beat later, as the runtime's would.
			const submissionId = `sent-${++sent}`;
			// Pictures come back as the runtime stores them: at a URL of their own, which takes a moment to load.
			const pictures = await Promise.all(
				(message.attachments ?? []).map(async (image, index) => {
					const name = `${submissionId}-${index}-${image.filename ?? 'image.png'}`;
					const url = `/api/fixture/attachments/${encodeURIComponent(name)}`;
					await fetch(url, { method: 'POST', body: Uint8Array.from(atob(image.data), (char) => char.charCodeAt(0)), headers: { 'content-type': image.mimeType } });
					return { type: 'file', mediaType: image.mimeType, url, filename: image.filename };
				}),
			);
			const reply = nextReply;
			nextReply = undefined;
			setTimeout(() => void send(message.body ?? '', reply, submissionId, pictures), 150);
			return { submissionId };
		},
	};
}
