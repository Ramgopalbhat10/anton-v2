import { Hono } from 'hono';
import * as v from 'valibot';
import { isSingleByteRange } from '../core/byte-range.ts';
import { ConflictError, InvalidInputError, NotFoundError } from '../core/errors.ts';
import { isIncognitoId } from '../core/incognito.ts';
import { pageFetch } from '../services/browser/page-fetch.ts';
import { PAGE_CSP, pageFrame, pageState, renderPage, savePageState } from '../services/artifacts/renders.ts';
import { changesSummaryView, changesView, checkpointDiffFilesView, diffFilesView, fileTree, MAX_UPLOAD_BYTES, outputsView, readFile, readOutputFile, readOutputFileRange, removeOutput, storedOutputsOf, uploadOutput } from '../services/artifacts/files.ts';
import { wakeMachine } from '../services/sandbox/workspace.ts';
import { sessionSkills } from '../services/settings/plugins.ts';
import { settleSkillEvents, summarizeSkillUsage } from '../services/insights/skill-usage.ts';
import { listSkillEvents, skillPrLinksForSession } from '../db/skill-events.ts';
import { createSession, getSession, listSessionRows, listSessions, editSession, fallbackModel, switchToFallbackModel, forkSession, requireSession, resumeSession, stopSession } from '../services/tasks/sessions.ts';
import { listCheckpoints, readCheckpointPatchAt } from '../services/git/checkpoints.ts';
import { previewsView } from '../services/browser/previews.ts';
import { computerScreenshot, computerView, connectBrowser, connectComputer, setComputerControl, startComputer, stopComputer } from '../services/browser/computer.ts';
import { serveScreen } from '../services/browser/screen-proxy.ts';
import { browserScreenshot, browserView, clearHighlight, closeBrowser, inspectAt, navigate, openBrowser, watchBrowser } from '../services/browser/live-browser.ts';
import { restoreCheckpoint, revertFile } from '../services/git/restore.ts';
import { getSettledTrace, getTrace } from '../db/traces.ts';
import { stopSubagent, subagentRuns, subagentRunSummaries } from '../services/tasks/subagent-runs.ts';
import { scriptCalls } from '../services/tasks/script-runs.ts';
import { todosFor } from '../services/replies/todos.ts';
import { joinsFor } from '../services/tasks/joins.ts';
import { answerWithin } from '../services/tasks/answer-within.ts';
import { waitingMessages } from '../services/tasks/waiting.ts';
import { editQueued, holdForEdit, messageQueue, orderQueue, queuedImage, queueMessage, removeQueued, sendQueued } from '../services/tasks/message-queue.ts';
import { agentNow } from '../services/tasks/agent-now.ts';
import { contextView } from '../services/context/context-usage.ts';
import { chatSecretNames, deleteChatSecret, saveChatSecrets } from '../services/secrets/chat-secrets.ts';
import { deleteTask, moveToSpace } from '../services/projects/spaces.ts';
import { attachToTask } from '../services/artifacts/attachments.ts';
import { decideSend, mailApprovals } from '../services/connectors/mail.ts';
import { decideToolApproval, toolApprovals } from '../services/connectors/tool-approvals.ts';
import { mergePullRequest, pullRequestDetail, pullRequestMetadata, pullRequestDiff, pullRequestDiffFiles, pullRequestsOf, pullRequestView } from '../services/git/pull-requests.ts';
import { requestReview } from '../services/git/code-review.ts';
import { claimFindings, findingsView, postFinding, setFindingStatus } from '../services/git/findings.ts';
import { FINDING_STATUSES } from '../core/findings.ts';
import { secondOpinion } from '../services/git/second-opinion.ts';
import { taskRows } from '../core/task-rows.ts';
import { CHAT_SECRETS, REASONING, ROUTE, RUN_ON, body, contentType, bytes, sameOriginSettings } from './shared.ts';
import { videoRangeResponse } from './video-response.ts';

const app = new Hono();

// `?view=rows` cuts long texts to what a list row shows; the whole task is `GET /api/sessions/:id`.
app.get('/api/sessions', async (c) => {
	if (c.req.query('view') === 'rows') return c.json({ sessions: taskRows(await listSessionRows()) });
	return c.json({ sessions: await listSessions() });
});
app.get('/api/sessions/:id/skills', async (c) => c.json({ skills: await sessionSkills(c.req.param('id')) }));
app.get('/api/sessions/:id/skill-usage', async (c) => {
	await settleSkillEvents();
	const id = c.req.param('id');
	const [events, links] = await Promise.all([listSkillEvents(id), skillPrLinksForSession(id)]);
	return c.json({ skills: summarizeSkillUsage(events, links) });
});
app.post('/api/sessions', async (c) => {
	const input = await body(
		c,
		v.object({
			// Chosen by the page, so it can open the task while it is made.
			id: v.optional(v.pipe(v.string(), v.uuid())),
			projectId: v.optional(v.string()),
			branch: v.optional(v.string()),
			model: v.optional(v.string()),
			reasoning: v.optional(REASONING),
			route: v.optional(ROUTE),
			title: v.optional(v.pipe(v.string(), v.maxLength(200))),
			titleFrom: v.optional(v.pipe(v.string(), v.maxLength(40_000))),
			planMode: v.optional(v.boolean()),
			runOn: v.optional(RUN_ON),
		}),
	);
	return c.json(await createSession(input));
});
// An incognito chat has no session record: its session lookups get empty views rather than a 404 on every poll.
const INCOGNITO_SESSION_VIEWS: Record<string, unknown> = {
	'': null,
	'/waiting': { messages: [] },
	'/joins': { joins: [] },
	'/files': { paths: [] },
	'/changes/summary': { source: 'base', at: null, branch: '', baseBranch: '', scope: 'unpushed', pushedSha: null, files: [] },
	'/now': { now: null },
	'/subagents': { runs: [] },
	'/outputs': { source: null, at: null, outputs: [], deleted: [] },
};
app.use('/api/sessions/*', async (c, next) => {
	if (c.req.method === 'GET') {
		const rest = c.req.path.slice('/api/sessions/'.length);
		const slash = rest.indexOf('/');
		const id = slash === -1 ? rest : rest.slice(0, slash);
		const sub = slash === -1 ? '' : rest.slice(slash);
		if (isIncognitoId(id) && Object.hasOwn(INCOGNITO_SESSION_VIEWS, sub)) return c.json(INCOGNITO_SESSION_VIEWS[sub]);
	}
	await next();
});
app.get('/api/sessions/:id', async (c) => c.json(await getSession(c.req.param('id'))));
app.patch('/api/sessions/:id', async (c) => {
	const change = await body(
		c,
		v.object({
			title: v.optional(v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(200))),
			model: v.optional(v.string()),
			reasoning: v.optional(v.nullable(REASONING)),
			route: v.optional(ROUTE),
			planMode: v.optional(v.boolean()),
			pinned: v.optional(v.boolean()),
			resolved: v.optional(v.boolean()),
			spaceId: v.optional(v.nullable(v.string())),
			runOn: v.optional(RUN_ON),
		}),
	);
	const { spaceId, ...rest } = change;
	if (spaceId !== undefined) await moveToSpace(c.req.param('id'), spaceId);
	return c.json(await editSession(c.req.param('id'), rest));
});
// Secrets for this task alone. Their names are all a page ever reads back.
app.get('/api/sessions/:id/secrets', async (c) => c.json({ names: await chatSecretNames(await requireSession(c.req.param('id'))) }));
app.put('/api/sessions/:id/secrets', async (c) => {
	const { secrets } = await body(c, v.object({ secrets: CHAT_SECRETS }));
	return c.json({ names: await saveChatSecrets(c.req.param('id'), secrets) });
});
app.delete('/api/sessions/:id/secrets/:name', async (c) => c.json({ names: await deleteChatSecret(await requireSession(c.req.param('id')), c.req.param('name')) }));
app.get('/api/sessions/:id/fallback', async (c) => c.json({ fallback: await fallbackModel(c.req.param('id')) }));
app.post('/api/sessions/:id/fallback', async (c) => c.json(await switchToFallbackModel(c.req.param('id'))));
app.post('/api/sessions/:id/fork', async (c) => c.json(await forkSession(c.req.param('id'))));
// Saving a task's files and stopping its sandbox can outlast the proxy's 100 seconds: past ANSWER_MS the
// page hears it is under way and the work carries on.
app.delete('/api/sessions/:id', async (c) => {
	const id = c.req.param('id');
	return c.json(await answerWithin(deleteTask(id), () => ({ kept: [], pending: true }), 'Deleting the task', id));
});
app.post('/api/sessions/:id/review', async (c) => c.json({ started: await requestReview(c.req.param('id'), { automatic: false }) }));
app.post('/api/sessions/:id/stop', async (c) => {
	const id = c.req.param('id');
	return c.json(await answerWithin(stopSession(id), () => getSession(id), 'Stopping the sandbox', id));
});
app.post('/api/sessions/:id/wake', async (c) => c.json(await wakeMachine(c.req.param('id'))));
app.post('/api/sessions/:id/resume', async (c) => c.json(await resumeSession(c.req.param('id'))));
app.get('/api/sessions/:id/checkpoints', async (c) => {
	const id = await requireSession(c.req.param('id'));
	return c.json({ checkpoints: await listCheckpoints(id) });
});
app.get('/api/sessions/:id/checkpoints/:at', async (c) => {
	const id = await requireSession(c.req.param('id'));
	const patch = await readCheckpointPatchAt(id, c.req.param('at'));
	return c.json({ at: c.req.param('at'), patch });
});
const requiredPath = (c: { req: { query: (name: string) => string | undefined } }) => {
	const path = c.req.query('path') ?? '';
	if (!path) throw new InvalidInputError('Specify a file path');
	return { path, prevPath: c.req.query('prevPath') || undefined };
};
app.get('/api/sessions/:id/checkpoints/:at/diff-files', async (c) => {
	const id = await requireSession(c.req.param('id'));
	return c.json(await checkpointDiffFilesView(id, c.req.param('at'), requiredPath(c)));
});
app.post('/api/sessions/:id/checkpoints/:at/restore', async (c) => c.json(await restoreCheckpoint(c.req.param('id'), c.req.param('at'))));
app.post('/api/sessions/:id/revert', async (c) => {
	const { path, to } = await body(c, v.object({ path: v.pipe(v.string(), v.minLength(1)), to: v.optional(v.picklist(['base', 'pushed'])) }));
	await revertFile(c.req.param('id'), path, to);
	return c.json({ ok: true });
});
app.get('/api/sessions/:id/previews', async (c) => c.json(await previewsView(c.req.param('id'))));
app.get('/api/sessions/:id/browser', async (c) => c.json(await browserView(c.req.param('id'))));
app.post('/api/sessions/:id/browser', async (c) => {
	const { url } = await body(c, v.object({ url: v.optional(v.pipe(v.string(), v.maxLength(4000))) }));
	return c.json(await openBrowser(c.req.param('id'), url));
});
app.delete('/api/sessions/:id/browser', async (c) => {
	await closeBrowser(c.req.param('id'));
	return c.json({ ok: true });
});
app.post('/api/sessions/:id/browser/navigate', async (c) => {
	const input = await body(c, v.union([v.object({ url: v.pipe(v.string(), v.maxLength(4000)) }), v.object({ action: v.picklist(['back', 'forward', 'reload']) })]));
	return c.json(await navigate(c.req.param('id'), input));
});
app.post('/api/sessions/:id/browser/inspect', async (c) => {
	const point = await body(c, v.object({ x: v.number(), y: v.number(), pick: v.optional(v.boolean(), false) }));
	return c.json({ element: await inspectAt(c.req.param('id'), point) });
});
app.post('/api/sessions/:id/browser/highlight/clear', async (c) => {
	await clearHighlight(c.req.param('id'));
	return c.json({ ok: true });
});
app.post('/api/sessions/:id/browser/screenshot', async (c) => c.json(await browserScreenshot(c.req.param('id'))));
app.post('/api/sessions/:id/browser/watch', async (c) => c.json(await watchBrowser(c.req.param('id'))));
// Viewing never starts the computer; Start computer does.
app.get('/api/sessions/:id/computer', async (c) => c.json(await computerView(c.req.param('id'))));
app.post('/api/sessions/:id/computer', async (c) => c.json(await startComputer(c.req.param('id'))));
app.post('/api/sessions/:id/computer/stop', async (c) => c.json(await stopComputer(c.req.param('id'))));
app.post('/api/sessions/:id/computer/connect', async (c) => c.json(await connectComputer(c.req.param('id'))));
app.post('/api/sessions/:id/computer/browser', async (c) => c.json(await connectBrowser(c.req.param('id'))));
app.post('/api/sessions/:id/computer/control', async (c) => {
	const { driver } = await body(c, v.object({ driver: v.picklist(['user', 'agent']) }));
	return c.json(await setComputerControl(c.req.param('id'), driver));
});
app.post('/api/sessions/:id/computer/screenshot', async (c) => c.json(await computerScreenshot(c.req.param('id'))));
// The Selkies screen, through Anton's own address (screen-proxy.ts); its page names its files relative to the trailing slash.
app.get('/api/sessions/:id/computer/screen', (c) => c.redirect(`${new URL(c.req.url).pathname}/`, 308));
app.all('/api/sessions/:id/computer/screen/*', (c) => {
	const path = new URL(c.req.url).pathname.replace(/^\/api\/sessions\/[^/]+\/computer\/screen\//, '');
	return serveScreen(c.req.param('id'), path, c.req.raw);
});
// What a failed or stopped reply's finish hook would have put on its message.
app.get('/api/sessions/:id/settled/:submission', async (c) => {
	const id = await requireSession(c.req.param('id'));
	const trace = await getSettledTrace(id, c.req.param('submission'));
	return c.json({ metadata: trace?.settled?.metadata ?? null });
});
app.get('/api/sessions/:id/traces/:trace', async (c) => {
	const id = await requireSession(c.req.param('id'));
	const trace = await getTrace(id, c.req.param('trace'));
	if (!trace) throw new NotFoundError('That reply has no trace kept');
	return c.json(trace);
});
app.get('/api/sessions/:id/subagents', async (c) => {
	const id = await requireSession(c.req.param('id'));
	return c.json({ runs: await (c.req.query('view') === 'summary' ? subagentRunSummaries(id) : subagentRuns(id)) });
});
app.post('/api/sessions/:id/subagents/:run/stop', async (c) => {
	const id = await requireSession(c.req.param('id'));
	if (!(await stopSubagent(id, c.req.param('run')))) throw new ConflictError('That agent is not running, or cannot be stopped on its own; use Stop to stop the whole reply');
	return c.json({ ok: true });
});
app.get('/api/sessions/:id/findings', async (c) => {
	const id = await requireSession(c.req.param('id'));
	return c.json({ findings: await findingsView(id) });
});
const findingNumber = (c: { req: { param: (name: 'number') => string } }) => {
	const number = Number(c.req.param('number'));
	if (!Number.isInteger(number) || number <= 0) throw new InvalidInputError('Not a finding number');
	return number;
};
app.patch('/api/sessions/:id/findings/:number', async (c) => {
	const id = await requireSession(c.req.param('id'));
	// A reason given with Invalid is kept as the user's note; the Bugs list offers it as a REVIEW.md rule.
	const { status, note } = await body(c, v.object({ status: v.picklist(FINDING_STATUSES), note: v.optional(v.pipe(v.string(), v.maxLength(2_000))) }));
	await setFindingStatus(id, findingNumber(c), status, 'user', note === undefined ? undefined : note.trim() || null);
	return c.json({ findings: await findingsView(id) });
});
// Before the page sends Fix as the user's message, so the list shows those findings as being fixed by that reply.
app.post('/api/sessions/:id/findings/claim', async (c) => {
	const id = await requireSession(c.req.param('id'));
	const { numbers } = await body(c, v.object({ numbers: v.pipe(v.array(v.pipe(v.number(), v.integer(), v.minValue(1))), v.minLength(1), v.maxLength(50)) }));
	await claimFindings(id, numbers);
	return c.json({ findings: await findingsView(id) });
});
app.post('/api/sessions/:id/findings/second-opinion', async (c) => {
	const id = await requireSession(c.req.param('id'));
	await secondOpinion(id, { automatic: false });
	return c.json({ findings: await findingsView(id) });
});
app.post('/api/sessions/:id/findings/:number/post', async (c) => {
	const id = await requireSession(c.req.param('id'));
	await postFinding(id, findingNumber(c));
	return c.json({ findings: await findingsView(id) });
});
app.get('/api/sessions/:id/scripts', async (c) => {
	const id = await requireSession(c.req.param('id'));
	return c.json({ scripts: await scriptCalls(id) });
});
// Only your Send here sends one.
app.get('/api/sessions/:id/mail', async (c) => {
	const id = await requireSession(c.req.param('id'));
	return c.json({ approvals: await mailApprovals(id) });
});
app.post('/api/sessions/:id/mail/:approval', async (c) => {
	const id = await requireSession(c.req.param('id'));
	const { send } = await body(c, v.object({ send: v.boolean() }));
	return c.json(await decideSend(id, c.req.param('approval'), send));
});
// Only your Run here runs one.
app.get('/api/sessions/:id/tool-approvals', async (c) => {
	const id = await requireSession(c.req.param('id'));
	return c.json({ approvals: await toolApprovals(id) });
});
app.post('/api/sessions/:id/tool-approvals/:approval', async (c) => {
	const id = await requireSession(c.req.param('id'));
	const { run } = await body(c, v.object({ run: v.boolean() }));
	return c.json(await decideToolApproval(id, c.req.param('approval'), run));
});
app.get('/api/sessions/:id/todos', async (c) => {
	const id = await requireSession(c.req.param('id'));
	return c.json({ list: await todosFor(id) });
});
app.get('/api/sessions/:id/joins', async (c) => {
	const id = await requireSession(c.req.param('id'));
	return c.json({ joins: await joinsFor(id) });
});
app.get('/api/sessions/:id/waiting', async (c) => {
	const id = await requireSession(c.req.param('id'));
	return c.json({ messages: await waitingMessages(id) });
});
const QUEUE_INPUT = {
	text: v.pipe(v.string(), v.maxLength(1_000_000)),
	message: v.pipe(v.string(), v.minLength(1), v.maxLength(1_000_000)),
	context: v.optional(v.string(), ''),
	files: v.optional(v.array(v.object({ name: v.string(), path: v.string(), size: v.number(), kind: v.string(), text: v.nullable(v.string()), cut: v.nullable(v.number()) })), []),
	images: v.optional(v.array(v.object({ data: v.string(), mimeType: v.pipe(v.string(), v.regex(/^image\/(png|jpeg|gif|webp)$/)), filename: v.string() })), []),
};
// What is queued is later sent as the user's own words, so only Anton's own pages may change it.
app.use('/api/sessions/:id/queue/*', sameOriginSettings);
// Every change answers with the queue as it now is.
app.get('/api/sessions/:id/queue', async (c) => c.json(await messageQueue(await requireSession(c.req.param('id')))));
app.post('/api/sessions/:id/queue', async (c) => {
	const id = await requireSession(c.req.param('id'));
	await queueMessage(id, await body(c, v.object(QUEUE_INPUT)));
	return c.json(await messageQueue(id));
});
app.put('/api/sessions/:id/queue/order', async (c) => {
	const id = await requireSession(c.req.param('id'));
	await orderQueue(id, (await body(c, v.object({ ids: v.array(v.string()) }))).ids);
	return c.json(await messageQueue(id));
});
app.patch('/api/sessions/:id/queue/:message', async (c) => {
	const id = await requireSession(c.req.param('id'));
	await editQueued(id, c.req.param('message'), await body(c, v.object({ ...QUEUE_INPUT, keepFiles: v.array(v.string()), keepImages: v.array(v.string()), keepElement: v.boolean() })));
	return c.json(await messageQueue(id));
});
app.delete('/api/sessions/:id/queue/:message', async (c) => {
	const id = await requireSession(c.req.param('id'));
	await removeQueued(id, c.req.param('message'));
	return c.json(await messageQueue(id));
});
app.post('/api/sessions/:id/queue/:message/send', async (c) => {
	const id = await requireSession(c.req.param('id'));
	await sendQueued(id, c.req.param('message'));
	return c.json(await messageQueue(id));
});
app.post('/api/sessions/:id/queue/:message/editing', async (c) => {
	const id = await requireSession(c.req.param('id'));
	await holdForEdit(id, c.req.param('message'), (await body(c, v.object({ on: v.boolean() }))).on);
	return c.json({ ok: true });
});
app.get('/api/sessions/:id/queue/images/:image', async (c) => {
	const image = await queuedImage(await requireSession(c.req.param('id')), c.req.param('image'));
	return bytes(c, image?.data ?? null, image?.mimeType);
});
app.get('/api/sessions/:id/now', async (c) => {
	const id = await requireSession(c.req.param('id'));
	return c.json({ now: agentNow(id) });
});
app.get('/api/sessions/:id/context', async (c) => {
	const id = await requireSession(c.req.param('id'));
	return c.json(await contextView(id));
});
app.get('/api/sessions/:id/pull-request', async (c) => c.json(await pullRequestView(c.req.param('id'))));
app.get('/api/sessions/:id/pulls', async (c) => c.json({ pulls: await pullRequestsOf(c.req.param('id')) }));
const pullNumber = (c: { req: { param: (name: 'number') => string } }) => {
	const number = Number(c.req.param('number'));
	if (!Number.isInteger(number) || number <= 0) throw new InvalidInputError('Not a pull request number');
	return number;
};
app.get('/api/sessions/:id/pulls/:number', async (c) => c.json(await pullRequestDetail(c.req.param('id'), pullNumber(c))));
app.get('/api/sessions/:id/pulls/:number/metadata', async (c) => c.json(await pullRequestMetadata(c.req.param('id'), pullNumber(c))));
app.get('/api/sessions/:id/pulls/:number/diff', async (c) => c.json({ patch: await pullRequestDiff(c.req.param('id'), pullNumber(c)) }));
app.get('/api/sessions/:id/pulls/:number/diff-files', async (c) => c.json(await pullRequestDiffFiles(c.req.param('id'), pullNumber(c), requiredPath(c))));
app.post('/api/sessions/:id/pulls/:number/merge', async (c) => {
	const input = await body(c, v.object({ method: v.optional(v.picklist(['squash', 'merge', 'rebase'])), sha: v.optional(v.pipe(v.string(), v.regex(/^[0-9a-f]{40}$/))) }));
	return c.json(await mergePullRequest(c.req.param('id'), pullNumber(c), input));
});

app.get('/api/sessions/:id/changes', async (c) => c.json(await changesView(c.req.param('id'), c.req.query('scope') === 'branch' ? 'branch' : 'unpushed')));
app.get('/api/sessions/:id/changes/summary', async (c) =>
	c.json(await changesSummaryView(c.req.param('id'), c.req.query('scope') === 'branch' ? 'branch' : 'unpushed')),
);
app.get('/api/sessions/:id/diff-files', async (c) =>
	c.json(await diffFilesView(c.req.param('id'), { ...requiredPath(c), scope: c.req.query('scope') === 'branch' ? 'branch' : 'unpushed' })),
);
app.get('/api/sessions/:id/files', async (c) => c.json(await fileTree(c.req.param('id'))));
app.get('/api/sessions/:id/file', async (c) => bytes(c, await readFile(c.req.param('id'), c.req.query('path') ?? '')));
app.get('/api/sessions/:id/outputs', async (c) => c.json(await outputsView(c.req.param('id'))));
/** `?ids=a,b,…`: several tasks' saved Libraries at once, for a project's threads (`storedOutputsOf`). */
app.get('/api/outputs', async (c) => {
	const ids = (c.req.query('ids') ?? '').split(',').filter((id) => /^[\w-]{1,80}$/.test(id));
	return c.json({ outputs: await storedOutputsOf(ids) });
});

export function truncateUtf8Prefix(data: Uint8Array, maxBytes: number): Uint8Array {
	if (maxBytes <= 0) return data.subarray(0, 0);
	if (data.byteLength <= maxBytes) return data;
	let end = maxBytes;
	if ((data[end - 1]! & 0xc0) === 0xc0) {
		end -= 1;
	} else if ((data[end - 1]! & 0xc0) === 0x80) {
		let start = end - 1;
		while (start > Math.max(0, end - 4) && (data[start]! & 0xc0) === 0x80) start -= 1;
		const lead = data[start]!;
		const need = (lead & 0xf8) === 0xf0 ? 4 : (lead & 0xf0) === 0xe0 ? 3 : (lead & 0xe0) === 0xc0 ? 2 : 0;
		if (need > 0 && end - start < need) end = start;
	}
	return data.subarray(0, end);
}

app.get('/api/sessions/:id/output', async (c) => {
	const id = c.req.param('id');
	const path = c.req.query('path') ?? '';
	const type = contentType(path);
	const range = c.req.method === 'GET' && !c.req.header('if-range') ? c.req.header('range') : undefined;
	if (type.startsWith('video/') && isSingleByteRange(range) && c.req.query('maxBytes') === undefined) {
		const partial = await readOutputFileRange(id, path, range!);
		if (partial?.kind === 'range') return videoRangeResponse(partial.result, type);
		if (partial?.kind === 'full') return bytes(c, partial.data, type);
	}
	const data = await readOutputFile(id, path);
	const rawMax = c.req.query('maxBytes');
	const maxBytes = rawMax !== undefined ? Number(rawMax) : NaN;
	const sliced = data && Number.isInteger(maxBytes) && maxBytes > 0 && maxBytes < data.byteLength ? truncateUtf8Prefix(data, maxBytes) : data;
	return bytes(c, sliced, type);
});
app.get('/api/sessions/:id/render-frame', async (c) => {
	const mode = c.req.query('theme') === 'light' ? 'light' : 'dark';
	const { html, csp } = await pageFrame(c.req.param('id'), c.req.query('path') ?? '', mode);
	return c.html(html, 200, { 'Content-Security-Policy': csp, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' });
});
app.get('/api/sessions/:id/render', async (c) => {
	const mode = c.req.query('theme') === 'light' ? 'light' : 'dark';
	const html = await renderPage(c.req.param('id'), c.req.query('path') ?? '', mode);
	return c.html(html, 200, { 'Content-Security-Policy': PAGE_CSP, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' });
});
app.get('/api/sessions/:id/page-state', async (c) => c.json(await pageState(c.req.param('id'), c.req.query('path') ?? ''), 200, { 'Cache-Control': 'no-store' }));
app.put('/api/sessions/:id/page-state', async (c) => c.json(await savePageState(c.req.param('id'), c.req.query('path') ?? '', await c.req.json().catch(() => null))));
app.post('/api/sessions/:id/page-fetch', async (c) => c.json(await pageFetch(c.req.param('id'), c.req.query('path') ?? '', await c.req.json().catch(() => null)), 200, { 'Cache-Control': 'no-store' }));

app.post('/api/sessions/:id/outputs', async (c) => {
	const name = c.req.query('name') ?? '';
	if (!name) throw new InvalidInputError('Name the file');
	if (Number(c.req.header('content-length') ?? 0) > MAX_UPLOAD_BYTES) throw new InvalidInputError('Files up to 20 MB can be added to the Library.');
	const body = new Uint8Array(await c.req.arrayBuffer());
	return c.json({ path: await uploadOutput(c.req.param('id'), name, body, c.req.header('content-type') || undefined) });
});
app.post('/api/sessions/:id/attachments', async (c) => {
	const name = c.req.query('name') ?? '';
	if (!name) throw new InvalidInputError('Name the file');
	if (Number(c.req.header('content-length') ?? 0) > MAX_UPLOAD_BYTES) throw new InvalidInputError('Files up to 20 MB can be attached.');
	return c.json(await attachToTask(c.req.param('id'), name, new Uint8Array(await c.req.arrayBuffer()), c.req.header('content-type') || undefined));
});
app.delete('/api/sessions/:id/output', async (c) => {
	await removeOutput(c.req.param('id'), c.req.query('path') ?? '');
	return c.json({ ok: true });
});

export const sessionRoutes = app;
