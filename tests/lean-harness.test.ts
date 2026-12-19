import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { defineTool } from '@flue/runtime';
import * as v from 'valibot';

const dir = mkdtempSync(path.join(os.tmpdir(), 'anton-lean-'));
process.env.ANTON_DATA_DIR = dir;
after(() => rmSync(dir, { recursive: true, force: true }));

const { callHeld, catalogText, mountTool, startDeferring, stopDeferring, summaryOf, toolSpec } = await import('../src/agents/coder/tools/deferred.ts');
const { innerCall, withInnerCalls } = await import('../src/core/deferred-calls.ts');
const { listedDescription } = await import('../src/agents/coder/tools/files.ts');
const { LEAN_PROMPTS, PROMPTS, leanToolNotes, leanVisualHint } = await import('../src/agents/coder/prompts.ts');

const runs: unknown[] = [];
const echo = defineTool({
	name: 'echo',
	description: 'Say a word back. It is only for tests; nothing else.',
	input: v.object({ word: v.pipe(v.string(), v.minLength(1)), times: v.optional(v.number(), 1) }),
	run: ({ data }) => {
		runs.push(data);
		return { output: data.word.repeat(data.times) };
	},
});
const stopper = defineTool({ name: 'stopper', description: 'Ends the reply.', run: () => ({ output: 'waiting', terminate: true }) });
const plain = defineTool({ name: 'plain', description: 'Answers with a string.', run: () => 'just text' });
const context = { toolCallId: 'call-1', log: {} };

test('a lean render holds the tools it would mount, and every render starts afresh', () => {
	startDeferring(true);
	mountTool(echo);
	mountTool(stopper);
	assert.deepEqual(
		stopDeferring().map((tool) => tool.name),
		['echo', 'stopper'],
	);
	assert.deepEqual(stopDeferring(), [], 'nothing is held once it stops');
	startDeferring(true);
	mountTool(echo);
	// A render that threw before stopping leaves nothing behind for the next one.
	startDeferring(true);
	assert.deepEqual(stopDeferring(), []);
});

test('call_tool runs a held tool with its arguments parsed by its own schema, defaults included', async () => {
	runs.length = 0;
	assert.deepEqual(await callHeld([echo], 'echo', { word: 'hi' }, context), { output: 'hi' });
	assert.deepEqual(runs, [{ word: 'hi', times: 1 }]);
	assert.deepEqual(await callHeld([echo], 'echo', { word: 'ab', times: 2 }, context), { output: 'abab' });
});

test('arguments that do not fit come back as an error with the tool’s schema, and the tool does not run', async () => {
	runs.length = 0;
	const { output } = await callHeld([echo], 'echo', { word: '' }, context);
	assert.match(String(output), /do not fit its schema \(word: /);
	assert.match(String(output), /Arguments \(JSON Schema\): \{.*"word"/);
	assert.deepEqual(runs, []);
	assert.match(String((await callHeld([echo], 'nope', {}, context)).output), /There is no tool "nope".*echo/);
});

test('a held tool that ends the reply still ends it, and a bare string answer is its output', async () => {
	assert.deepEqual(await callHeld([stopper], 'stopper', undefined, context), { output: 'waiting', terminate: true });
	assert.deepEqual(await callHeld([plain], 'plain', {}, context), { output: 'just text' });
});

test('the catalog is a line a tool, and load_tools shows the whole description, any note and the arguments', () => {
	assert.equal(summaryOf('Say a word back. It is only for tests; nothing else.'), 'Say a word back');
	assert.ok(summaryOf(`${'word '.repeat(60)}end.`).length <= 111);
	assert.equal(catalogText([echo, plain]), '- echo: Say a word back\n- plain: Answers with a string');
	const spec = toolSpec(echo, { echo: 'Use it sparingly.' });
	assert.match(spec, /^## echo\nSay a word back\. It is only for tests; nothing else\.\nUse it sparingly\.\nArguments \(JSON Schema\): /);
	assert.deepEqual(JSON.parse(spec.slice(spec.indexOf('{'))).required, ['word']);
});

test('a call_tool call reads as the call it made; any other part is left as it is', () => {
	assert.deepEqual(innerCall('call_tool', { name: 'show', arguments: { title: 'x' } }), { toolName: 'show', input: { title: 'x' } });
	assert.deepEqual(innerCall('call_tool', { name: 'show' }), { toolName: 'show', input: {} });
	assert.equal(innerCall('call_tool', { arguments: {} }), null);
	assert.equal(innerCall('bash', { name: 'show' }), null);
	const plainMessage = { id: 'm', parts: [{ type: 'text', text: 'hi' }, { type: 'dynamic-tool', toolName: 'bash', input: { command: 'ls' } }] };
	assert.equal(withInnerCalls(plainMessage), plainMessage, 'the same object, so memoized views keep it');
	const called = withInnerCalls({ id: 'n', parts: [{ type: 'dynamic-tool', toolName: 'call_tool', input: { name: 'screenshot', arguments: { name: 'home' } }, output: { path: 'a.png' } }] });
	assert.deepEqual(called.parts[0], { type: 'dynamic-tool', toolName: 'screenshot', input: { name: 'home' }, output: { path: 'a.png' } });
});

test('a skill is listed by its first sentence within about 160 characters', () => {
	assert.equal(listedDescription('Makes PDFs. Use for any PDF work.'), 'Makes PDFs.');
	const long = listedDescription(`Use when the user wants to design, redesign, shape, critique, audit, polish, simplify, harden, animate, or otherwise improve a frontend interface: websites, landing pages, dashboards, product UI. Not for backend work.`);
	assert.ok(long.length <= 161 && long.endsWith('…'), long);
	assert.equal(listedDescription('No full stop at all'), 'No full stop at all');
});

test('the lean prompts keep every fact and boundary of the full ones at well under their length', () => {
	for (const profile of ['edit', 'patch'] as const) {
		for (const kind of ['task', 'workspace', 'chatWorkspace'] as const) {
			const lean = LEAN_PROMPTS[profile][kind];
			const full = PROMPTS[profile][kind];
			assert.ok(lean.length < full.length * 0.65, `${profile} ${kind}: ${lean.length} of ${full.length}`);
			for (const fact of ['../outputs', '/tmp', '$ANTON_PREVIEW_PORTS', 'run_in_background', '3 minutes', '4 hours', 'tests covering your change']) assert.ok(lean.includes(fact), `${profile} ${kind} lacks ${fact}`);
		}
		const task = LEAN_PROMPTS[profile].task;
		for (const fact of ['open_pull_request', 'no push credentials', 'snapshot', 'AGENTS.md as an index', 'without modifying the repo']) assert.ok(task.includes(fact), `${profile} task lacks ${fact}`);
		assert.ok(task.includes(profile === 'patch' ? 'apply_patch' : 'edit call'));
	}
	// The step lists the finish criteria stand in for.
	for (const gone of ['Inspect callers, shared state', 'List every named behaviour', 'citing the check as evidence']) assert.ok(!LEAN_PROMPTS.edit.task.includes(gone), gone);
});

test('workspace prompts keep intermediate captures out of the Library when delivering a contact sheet', () => {
	for (const prompts of Object.values(LEAN_PROMPTS)) {
		for (const prompt of Object.values(prompts)) {
			assert.match(prompt, /capture directly to \/tmp.*tools save to the Library/);
			assert.match(prompt, /verify the sheet, then move only this batch's intermediate captures from the sandbox's \.\.\/outputs to \/tmp/i);
			assert.match(prompt, /cannot move out of the Library, do not use it for a batch/);
			assert.match(prompt, /Keep large images or ones requested separately as individual files/);
		}
	}
});

test('the full prompts are untouched by the lean harness', () => {
	const frozen = JSON.parse(readFileSync(new URL('./fixtures/edit-profile-prompts.json', import.meta.url), 'utf8')) as Record<string, string>;
	assert.equal(PROMPTS.edit.task, frozen.task);
	assert.equal(PROMPTS.edit.workspace, frozen.workspace);
	assert.equal(PROMPTS.edit.chatWorkspace, frozen.chatWorkspace);
});

test('a held-back tool’s how-to comes with its arguments', () => {
	const notes = leanToolNotes('some');
	assert.match(notes.check_preview ?? '', /exact Preview URL/);
	assert.match(notes.check_preview ?? '', /Playwright/);
	assert.match(notes.save_page ?? '', /window\.anton\.setState/);
	assert.match(notes.generate_image ?? '', /generate_image/);
	assert.match(leanToolNotes('more').show ?? '', /^Prefer show/);
});

test('lean visual hints match each setting and Coder mounts show directly when visualReplies is more', () => {
	assert.equal(leanVisualHint('off'), '');
	assert.match(leanVisualHint('some'), /Use show \(via call_tool\)/);
	assert.match(leanVisualHint('more'), /^Prefer show/);
	const coderSource = readFileSync(new URL('../src/agents/coder/index.ts', import.meta.url), 'utf8');
	assert.match(coderSource, /useShow\(id, visual === 'more'\)/);
	assert.match(coderSource, /leanVisualHint\(visual\)/);
	const repliesSource = readFileSync(new URL('../src/agents/coder/tools/replies.ts', import.meta.url), 'utf8');
	assert.match(repliesSource, /if \(direct\) useTool\(tool\);\n\telse mountTool\(tool\);/);
});
