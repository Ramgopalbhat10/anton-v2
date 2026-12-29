import { Hono } from 'hono';
import * as v from 'valibot';
import { isSingleByteRange } from '../core/byte-range.ts';
import { InvalidInputError, NotFoundError } from '../core/errors.ts';
import { getSpace } from '../db/spaces.ts';
import { listProjects } from '../db/projects.ts';
import { SKILL_NAME } from '../core/plugins.ts';
import { projectSkills } from '../services/settings/plugins.ts';
import { listThreadReplies } from '../db/sessions.ts';
import { MAX_UPLOAD_BYTES } from '../services/artifacts/files.ts';
import { listThreads } from '../services/tasks/sessions.ts';
import { createSpace, editSpace, MAX_INSTRUCTIONS, MAX_SPACE_MEMORY, nudgeThread, removeSpace, spaceUsage, spacesView, spaceView, startThread } from '../services/projects/spaces.ts';
import { createTodo, editTodo, listTodos, removeTodo, startTodo } from '../services/projects/todos.ts';
import { assignToChannel, channelsView, createChannel, createChannelGroup, editChannel, editChannelGroup, openChannel, removeChannel, removeChannelGroup } from '../services/projects/channels.ts';
import { MAX_ASSIGN, MAX_CHANNEL_DESCRIPTION, MAX_CHANNEL_INSTRUCTIONS, MAX_CHANNEL_MEMORY, MAX_CHANNEL_NAME, MAX_CHANNEL_PARALLEL, MAX_GROUP_NAME } from '../core/space-channels.ts';
import { threadStarted } from '../services/projects/thread-reports.ts';
import { DIGEST_MODES } from '../core/project-digest.ts';
import { MAX_CHANNELS } from '../core/space-channels.ts';
import { configureDigest, digestView, postDigest } from '../services/projects/digests.ts';
import { listSpaceFiles, readSpaceFile, readSpaceFileRange, removeSpaceFile, uploadSpaceFile } from '../services/projects/space-files.ts';
import { attachToProject } from '../services/artifacts/attachments.ts';
import { REASONING, AGENT_MODEL, AUTO_MODELS, body, contentType, bytes } from './shared.ts';
import { videoRangeResponse } from './video-response.ts';
import { CREATE_TODO, EDIT_TODO } from './space-todo-input.ts';

const app = new Hono();

const ID = v.pipe(v.string(), v.minLength(1), v.maxLength(200));

const SPACE_FIELDS = {
	name: v.optional(v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(80))),
	icon: v.optional(v.nullable(v.pipe(v.string(), v.maxLength(40), v.regex(/^[a-z0-9-]+(:[a-z0-9-]+)?$/, 'Pick an icon from the list')))),
	goal: v.optional(v.pipe(v.string(), v.maxLength(300))),
	instructions: v.optional(v.pipe(v.string(), v.maxLength(MAX_INSTRUCTIONS))),
	autonomy: v.optional(v.picklist(['start', 'propose'])),
	maxParallel: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(10))),
};
app.get('/api/spaces', async (c) => c.json({ spaces: await spacesView() }));
app.post('/api/spaces', async (c) => {
	const input = await body(
		c,
		v.object({ ...SPACE_FIELDS, name: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(80)), repoIds: v.optional(v.pipe(v.array(v.string()), v.maxLength(20)), []) }),
	);
	return c.json(await createSpace(input));
});
app.get('/api/spaces/:id', async (c) => c.json(await spaceView(c.req.param('id'))));
app.patch('/api/spaces/:id', async (c) => {
	const change = await body(
		c,
		v.object({
			...SPACE_FIELDS,
			memory: v.optional(v.pipe(v.string(), v.maxLength(MAX_SPACE_MEMORY))),
			coordinatorModel: v.optional(v.nullable(v.pipe(v.string(), v.minLength(1)))),
			coordinatorReasoning: v.optional(v.nullable(REASONING)),
			threadModel: v.optional(v.nullable(v.pipe(v.string(), v.minLength(1)))),
			threadReasoning: v.optional(v.nullable(REASONING)),
			agentModels: v.optional(v.object({ explorer: AGENT_MODEL, tester: AGENT_MODEL, browser: AGENT_MODEL, computer: AGENT_MODEL, reviewer: AGENT_MODEL, prePushReviewer: v.optional(AGENT_MODEL, null) })),
			autoModels: v.optional(AUTO_MODELS),
			state: v.optional(v.picklist(['active', 'paused', 'archived'])),
			repoIds: v.optional(v.pipe(v.array(v.string()), v.maxLength(20))),
			alwaysOnSkills: v.optional(v.pipe(v.array(v.pipe(v.string(), v.maxLength(64), v.regex(SKILL_NAME, 'A skill name uses lowercase letters, digits and single dashes'))), v.maxLength(50))),
		}),
	);
	return c.json(await editSpace(c.req.param('id'), change));
});
app.get('/api/spaces/:id/skills', async (c) => {
	const [space, projects] = await Promise.all([getSpace(c.req.param('id')), listProjects()]);
	if (!space) throw new NotFoundError('Project not found');
	return c.json({ skills: await projectSkills(projects.filter((project) => space.repoIds.includes(project.id))) });
});
app.delete('/api/spaces/:id', async (c) => {
	await removeSpace(c.req.param('id'));
	return c.json({ ok: true });
});
app.get('/api/spaces/:id/threads', async (c) => {
	const id = c.req.param('id');
	const [space, threads] = await Promise.all([getSpace(id), listThreads(id)]);
	if (!space) throw new NotFoundError('Project not found');
	return c.json({ threads });
});
app.post('/api/spaces/:id/threads', async (c) => {
	const input = await body(
		c,
		v.object({
			// Chosen by the page, so it can open the thread while it is made.
			id: v.optional(v.pipe(v.string(), v.uuid())),
			title: v.optional(v.pipe(v.string(), v.maxLength(200)), ''),
			brief: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(40_000)),
			projectId: v.optional(v.nullable(v.string())),
			repo: v.optional(v.string()),
			model: v.optional(v.string()),
			reasoning: v.optional(REASONING),
			planMode: v.optional(v.boolean()),
			channelId: v.optional(v.nullable(ID)),
		}),
	);
	const spaceId = c.req.param('id');
	// Checked before the thread starts, so a channel gone meanwhile starts nothing.
	if (input.channelId) await openChannel(spaceId, input.channelId);
	// Answered once the thread has its slot; its brief reaches it behind the answer.
	const thread = await startThread(spaceId, input, { wait: false });
	await threadStarted(thread.id, { by: 'you', brief: input.brief });
	return c.json(thread);
});
app.post('/api/spaces/:id/threads/:threadId/nudge', async (c) => {
	const { text } = await body(c, v.object({ text: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(20_000)) }));
	return c.json(await nudgeThread(c.req.param('id'), c.req.param('threadId'), text));
});
app.get('/api/spaces/:id/usage', async (c) => c.json(await spaceUsage(c.req.param('id'))));
app.get('/api/spaces/:id/digest', async (c) => c.json(await digestView(c.req.param('id'))));
app.put('/api/spaces/:id/digest', async (c) => {
	const settings = await body(c, v.object({
		mode: v.picklist(DIGEST_MODES),
		timeZone: v.pipe(v.string(), v.minLength(1), v.maxLength(100)),
		model: v.nullable(v.pipe(v.string(), v.minLength(1), v.maxLength(500))),
		excluded: v.pipe(v.array(ID), v.maxLength(MAX_CHANNELS)),
	}));
	return c.json(await configureDigest(c.req.param('id'), settings));
});
app.post('/api/spaces/:id/digest', async (c) => c.json(await postDigest(c.req.param('id'))));

app.get('/api/spaces/:id/files', async (c) => c.json({ files: await listSpaceFiles(c.req.param('id')) }));
app.get('/api/spaces/:id/file', async (c) => {
	const id = c.req.param('id');
	const path = c.req.query('path') ?? '';
	const type = contentType(path);
	const range = c.req.method === 'GET' && !c.req.header('if-range') ? c.req.header('range') : undefined;
	if (type.startsWith('video/') && isSingleByteRange(range)) {
		const partial = await readSpaceFileRange(id, path, range!);
		if (partial !== 'unsupported') {
			return partial ? videoRangeResponse(partial, type) : c.json({ error: 'Not found' }, 404);
		}
	}
	return bytes(c, await readSpaceFile(id, path), type);
});
app.post('/api/spaces/:id/files', async (c) => {
	const name = c.req.query('name') ?? '';
	if (!name) throw new InvalidInputError('Name the file');
	if (Number(c.req.header('content-length') ?? 0) > MAX_UPLOAD_BYTES) throw new InvalidInputError('Files up to 20 MB can be added to the Library.');
	return c.json(await uploadSpaceFile(c.req.param('id'), name, new Uint8Array(await c.req.arrayBuffer()), c.req.header('content-type') || undefined));
});
app.post('/api/spaces/:id/attachments', async (c) => {
	const name = c.req.query('name') ?? '';
	if (!name) throw new InvalidInputError('Name the file');
	if (Number(c.req.header('content-length') ?? 0) > MAX_UPLOAD_BYTES) throw new InvalidInputError('Files up to 20 MB can be attached.');
	return c.json(await attachToProject(c.req.param('id'), name, new Uint8Array(await c.req.arrayBuffer()), c.req.header('content-type') || undefined));
});
app.delete('/api/spaces/:id/file', async (c) => {
	await removeSpaceFile(c.req.param('id'), c.req.query('path') ?? '');
	return c.json({ ok: true });
});

// The task list cuts last replies; the project page matches copied file links against its newest threads' whole ones.
app.get('/api/spaces/:id/replies', async (c) => c.json({ replies: await listThreadReplies(c.req.param('id')) }));
app.get('/api/spaces/:id/todos', async (c) => c.json({ todos: await listTodos(c.req.param('id')) }));
app.post('/api/spaces/:id/todos', async (c) => {
	const input = await body(c, CREATE_TODO);
	return c.json(await createTodo(c.req.param('id'), input));
});
app.patch('/api/spaces/:id/todos/:todoId', async (c) => {
	const change = await body(c, EDIT_TODO);
	return c.json(await editTodo(c.req.param('id'), c.req.param('todoId'), change));
});
app.delete('/api/spaces/:id/todos/:todoId', async (c) => {
	await removeTodo(c.req.param('id'), c.req.param('todoId'));
	return c.json({ ok: true });
});
app.post('/api/spaces/:id/todos/:todoId/start', async (c) => {
	const { target } = await body(c, v.object({ target: v.picklist(['thread', 'coordinator']) }));
	return c.json(await startTodo(c.req.param('id'), c.req.param('todoId'), target));
});

app.get('/api/spaces/:id/channels', async (c) => c.json(await channelsView(c.req.param('id'))));
const GROUP_NAME = v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(MAX_GROUP_NAME));
// Room for a leading `#` and spaces the service trims.
const CHANNEL_NAME = v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(MAX_CHANNEL_NAME + 10));
const INDEX = v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(1000));
app.post('/api/spaces/:id/channel-groups', async (c) => {
	const input = await body(c, v.strictObject({ name: GROUP_NAME }));
	return c.json(await createChannelGroup(c.req.param('id'), input));
});
app.patch('/api/spaces/:id/channel-groups/:groupId', async (c) => {
	const change = await body(c, v.strictObject({ name: v.optional(GROUP_NAME), index: v.optional(INDEX) }));
	return c.json(await editChannelGroup(c.req.param('id'), c.req.param('groupId'), change));
});
app.delete('/api/spaces/:id/channel-groups/:groupId', async (c) => c.json(await removeChannelGroup(c.req.param('id'), c.req.param('groupId'))));
app.post('/api/spaces/:id/channels', async (c) => {
	const input = await body(c, v.strictObject({ name: CHANNEL_NAME, description: v.optional(v.pipe(v.string(), v.maxLength(MAX_CHANNEL_DESCRIPTION))), groupId: v.optional(v.nullable(ID)) }));
	return c.json(await createChannel(c.req.param('id'), input));
});
app.patch('/api/spaces/:id/channels/:channelId', async (c) => {
	const change = await body(
		c,
		v.strictObject({
			name: v.optional(CHANNEL_NAME),
			description: v.optional(v.pipe(v.string(), v.maxLength(MAX_CHANNEL_DESCRIPTION))),
			archived: v.optional(v.boolean()),
			groupId: v.optional(v.nullable(ID)),
			index: v.optional(INDEX),
			instructions: v.optional(v.pipe(v.string(), v.maxLength(MAX_CHANNEL_INSTRUCTIONS))),
			memory: v.optional(v.pipe(v.string(), v.maxLength(MAX_CHANNEL_MEMORY))),
			coordinatorModel: v.optional(v.nullable(v.pipe(v.string(), v.minLength(1)))),
			coordinatorReasoning: v.optional(v.nullable(REASONING)),
			autonomy: v.optional(v.nullable(v.picklist(['start', 'propose']))),
			maxParallel: v.optional(v.nullable(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(MAX_CHANNEL_PARALLEL)))),
		}),
	);
	return c.json(await editChannel(c.req.param('id'), c.req.param('channelId'), change));
});
app.delete('/api/spaces/:id/channels/:channelId', async (c) => c.json(await removeChannel(c.req.param('id'), c.req.param('channelId'))));
/** Moves threads and to-dos into a channel, or with `channelId` null back to Unassigned. */
app.post('/api/spaces/:id/channels/assign', async (c) => {
	const LIST = v.optional(v.pipe(v.array(ID), v.maxLength(MAX_ASSIGN)), []);
	const input = await body(c, v.strictObject({ channelId: v.nullable(ID), threads: LIST, todos: LIST }));
	return c.json(await assignToChannel(c.req.param('id'), input.channelId, input));
});

export const spaceRoutes = app;
