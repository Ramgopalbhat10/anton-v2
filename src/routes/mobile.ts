import { Hono } from 'hono';
import type { Session } from '../core/types.ts';
import { getSession, listSessionRows, listSessions } from '../services/tasks/sessions.ts';
import { waitingMessages } from '../services/tasks/waiting.ts';
import { subagentRuns } from '../services/tasks/subagent-runs.ts';
import { agentNow } from '../services/tasks/agent-now.ts';
import { pullRequestView } from '../services/git/pull-requests.ts';
import { spacesView, spaceView } from '../services/projects/spaces.ts';
import { listModels, pinnedModels } from '../services/models/models.ts';
import { enabledPickerModels } from '../services/models/subscriptions.ts';
import { defaultModel } from '../services/models/general.ts';
import { NotFoundError } from '../core/errors.ts';
import { type HistoryMessage, withoutUnshownOutputs } from '../core/conversation-window.ts';
import { innerCall } from '../core/deferred-calls.ts';

/** The Flue agent router, asked in-process for a task's conversation instead of speaking Flue's wire protocol. */
export type AgentRouter = { request: (input: string, init?: RequestInit) => Promise<Response> };

function trimSession(session: Session) {
	return {
		id: session.id,
		title: session.title,
		projectId: session.projectId,
		repo: session.repo,
		branch: session.branch,
		baseBranch: session.baseBranch,
		model: session.model,
		status: session.status,
		working: session.working,
		workspace: session.workspace,
		threadState: session.threadState,
		planMode: session.planMode,
		prUrl: session.prUrl,
		pullRequest: session.pullRequest,
		errorMessage: session.errorMessage,
		asking: session.asking,
		plan: session.plan,
		lastReply: session.lastReply,
		spaceId: session.spaceId,
		automationId: session.automationId,
		review: session.review,
		usage: session.usage,
		createdAt: session.createdAt,
		pinnedAt: session.pinnedAt,
		resolvedAt: session.resolvedAt,
	};
}

/** How much of a task's last reply the list sends: the app shows at most its first five lines, 360 characters. */
export const LIST_REPLY_CHARS = 1_000;

/**
 * A task as the list shows it: without its plan, which only the task's own screen reads, and with the start of its
 * last reply. A list of hundreds of tasks was mostly those two, read again on every change.
 */
export function listRow(session: Session) {
	const { plan: _plan, ...row } = trimSession(session);
	const reply = row.lastReply;
	return { ...row, lastReply: reply && reply.length > LIST_REPLY_CHARS ? reply.slice(0, LIST_REPLY_CHARS) : reply };
}

type FluePart = Record<string, unknown> & { type?: string };

/** Unknown part kinds keep their kind under `raw`, so an older app still renders the text around them. */
function partOf(part: FluePart) {
	const type = String(part.type ?? '');
	const data = (part.input ?? part.data ?? part) as Record<string, unknown>;
	if (type === 'text') return { type: 'text', text: String(part.text ?? '') };
	if (type === 'reasoning') return { type: 'reasoning', text: String(part.text ?? '') };
	if (type === 'dynamic-tool' || type.startsWith('tool-')) {
		const inner = innerCall(typeof part.toolName === 'string' ? part.toolName : undefined, part.input);
		return {
			type: 'tool',
			name: inner?.toolName ?? String(part.toolName ?? type.replace(/^tool-/, '')),
			state: String(part.state ?? ''),
			title: typeof part.title === 'string' ? part.title : undefined,
			input: inner?.input ?? data,
			output: part.output,
		};
	}
	if (type === 'file' || type === 'data-file')
		return { type: 'file', path: String(part.filename ?? part.path ?? part.url ?? ''), mediaType: part.mediaType };
	if (type === 'data-ask' || type === 'ask' || 'question' in data)
		return {
			type: 'ask',
			question: String(data.question ?? ''),
			options: data.options ?? [],
			recommended: data.recommended,
			answer: part.output ?? data.answer ?? null,
		};
	return { type: 'raw', hint: type || 'unknown', text: typeof part.text === 'string' ? part.text : undefined };
}

function messageOf(message: Record<string, unknown>) {
	const parts = Array.isArray(message.parts) ? (message.parts as FluePart[]).map(partOf) : [];
	return {
		id: String(message.id ?? ''),
		role: String(message.role ?? 'assistant'),
		at: message.createdAt ?? message.sentAt ?? null,
		joined: message.joined === true,
		submissionId: message.submissionId ?? null,
		parts,
	};
}

async function transcript(agents: AgentRouter, id: string) {
	const res = await agents.request(`/${encodeURIComponent(id)}`);
	if (res.status === 404) throw new NotFoundError('Session not found');
	if (!res.ok) throw new NotFoundError(`Transcript unavailable (${res.status})`);
	const body = (await res.json()) as Record<string, unknown>;
	const list = (body.messages ?? body.conversation ?? body.state ?? body) as unknown;
	const messages = Array.isArray(list)
		? list
		: Array.isArray((list as Record<string, unknown>)?.messages)
			? ((list as Record<string, unknown>).messages as unknown[])
			: [];
	return withoutUnshownOutputs(messages as HistoryMessage[]).map((m) => messageOf(m as unknown as Record<string, unknown>));
}

/** The Android app's stable read API. Sending stays on `POST /api/agents/coder/:id` so budget checks and priming run. */
export function mobileApi(agents: AgentRouter, coordinators?: AgentRouter) {
	const app = new Hono();

	app.get('/sessions', async (c) =>
		c.json({ sessions: (await listSessionRows({ replyChars: LIST_REPLY_CHARS, textChars: 1 })).map(listRow) }),
	);

	app.get('/sessions/:id', async (c) => {
		const id = c.req.param('id');
		const session = await getSession(id);
		const [waiting, runs, pullRequest, now] = await Promise.all([
			waitingMessages(id),
			subagentRuns(id).catch(() => []),
			pullRequestView(id).catch(() => null),
			Promise.resolve(agentNow(id)),
		]);
		return c.json({ session: trimSession(session), waiting, runs, pullRequest, now });
	});

	app.get('/sessions/:id/messages', async (c) => c.json({ messages: await transcript(agents, c.req.param('id')) }));

	app.get('/spaces', async (c) => c.json({ spaces: await spacesView() }));
	app.get('/spaces/:id', async (c) => c.json(await spaceView(c.req.param('id'))));

	app.get('/spaces/:id/messages', async (c) => {
		if (!coordinators) return c.json({ messages: [] });
		return c.json({ messages: await transcript(coordinators, c.req.param('id')) });
	});

	app.get('/models', async (c) => {
		const [models, def, pinned, enabled] = await Promise.all([listModels(), defaultModel(), pinnedModels(), enabledPickerModels()]);
		return c.json({ models, default: def, pinned, enabled });
	});

	return app;
}
