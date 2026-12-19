import assert from 'node:assert/strict';
import { test } from 'node:test';
import { onChange, type ShowPreview } from '../src/core/changes.ts';
import { noteAgentStopping } from '../src/services/tasks/agent-now.ts';
import { clearShowPreview, PREVIEW_THROTTLE_MS, recordShowPreview, showPreview } from '../src/services/tasks/show-preview.ts';

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test('recordShowPreview streams direct show tool deltas, deduplicates identical frames, and clears on tool_start', async () => {
	const events: Array<ShowPreview | null> = [];
	const stop = onChange((change) => {
		if (change.kind === 'show-preview' && change.id === 'sp-1') events.push(change.preview);
	});
	try {
		recordShowPreview({ type: 'toolcall_delta', instanceId: 'sp-1', toolCallId: 'c1', toolName: 'show', argumentTextDelta: '{"title":"Q4","children":[{"type":"stat","label":"Rev","value":42}' });
		await wait(PREVIEW_THROTTLE_MS + 60);
		assert.equal(events.length, 1);
		assert.equal(events[0]?.toolCallId, 'c1');
		assert.equal(events[0]?.spec.title, 'Q4');
		assert.equal(events[0]?.spec.children.length, 1);
		assert.deepEqual(showPreview('sp-1'), events[0]);

		// Adding whitespace / incomplete next key does not re-emit the identical spec.
		recordShowPreview({ type: 'toolcall_delta', instanceId: 'sp-1', toolCallId: 'c1', toolName: 'show', argumentTextDelta: ', {"type":"text","tex' });
		await wait(PREVIEW_THROTTLE_MS + 60);
		assert.equal(events.length, 1);

		// Streaming text updates the preview once it has content.
		recordShowPreview({ type: 'toolcall_delta', instanceId: 'sp-1', toolCallId: 'c1', toolName: 'show', argumentTextDelta: 't":"Growing fast' });
		await wait(PREVIEW_THROTTLE_MS + 60);
		assert.equal(events.length, 2);
		assert.equal(events[1]?.spec.children.length, 2);

		// Starting the tool clears the streaming preview.
		recordShowPreview({ type: 'tool_start', instanceId: 'sp-1', toolCallId: 'c1', toolName: 'show' });
		assert.equal(showPreview('sp-1'), null);
		assert.equal(events.at(-1), null);
	} finally {
		clearShowPreview('sp-1');
		stop();
	}
});

test('recordShowPreview unwraps call_tool wrapping show, ignores other held tools and subagents, and clears on stop', async () => {
	const events: Array<ShowPreview | null> = [];
	const stop = onChange((change) => {
		if (change.kind === 'show-preview' && change.id === 'sp-2') events.push(change.preview);
	});
	try {
		// Non-show call_tool is ignored immediately.
		recordShowPreview({ type: 'toolcall_delta', instanceId: 'sp-2', toolCallId: 'c-other', toolName: 'call_tool', argumentTextDelta: '{"name":"save_page","arguments":{"title":"App","html":"<p>x</p>"}}' });
		await wait(PREVIEW_THROTTLE_MS + 60);
		assert.equal(events.length, 0);

		// Subagent show calls are ignored.
		recordShowPreview({ type: 'toolcall_delta', instanceId: 'sp-2', taskId: 'sub-1', toolCallId: 'c-sub', toolName: 'show', argumentTextDelta: '{"children":[{"type":"text","text":"sub"}]}' });
		await wait(PREVIEW_THROTTLE_MS + 60);
		assert.equal(events.length, 0);

		// call_tool wrapping show streams cleanly.
		recordShowPreview({
			type: 'toolcall_delta',
			instanceId: 'sp-2',
			toolCallId: 'c-show',
			toolName: 'call_tool',
			argumentTextDelta: '{"name":"show","arguments":{"title":"Summary","children":[{"type":"badge","label":"OK"}]',
		});
		await wait(PREVIEW_THROTTLE_MS + 60);
		assert.equal(events.length, 1);
		assert.equal(events[0]?.toolCallId, 'c-show');
		assert.equal(events[0]?.spec.title, 'Summary');

		// Pressing Stop clears the preview at once.
		noteAgentStopping('sp-2');
		assert.equal(showPreview('sp-2'), null);
		assert.equal(events.at(-1), null);
	} finally {
		clearShowPreview('sp-2');
		stop();
	}
});

test('recordShowPreview handles arguments-first payloads with nested names and split top-level name deltas', async () => {
	const events: Array<ShowPreview | null> = [];
	const stop = onChange((change) => {
		if (change.kind === 'show-preview' && change.id === 'sp-3') events.push(change.preview);
	});
	try {
		// Arguments containing a nested input "name" arrive before top-level "name":"show".
		recordShowPreview({
			type: 'toolcall_delta',
			instanceId: 'sp-3',
			toolCallId: 'c-rev',
			toolName: 'call_tool',
			argumentTextDelta: '{"arguments":{"title":"Contact","children":[{"type":"text_input","name":"email","label":"Email"}',
		});
		await wait(PREVIEW_THROTTLE_MS + 60);
		assert.equal(events.length, 0);

		recordShowPreview({
			type: 'toolcall_delta',
			instanceId: 'sp-3',
			toolCallId: 'c-rev',
			toolName: 'call_tool',
			argumentTextDelta: ']},"name":"show"}',
		});
		await wait(PREVIEW_THROTTLE_MS + 60);
		assert.equal(events.length, 1);
		assert.equal(events[0]?.toolCallId, 'c-rev');
		assert.equal(events[0]?.spec.title, 'Contact');

		// Top-level "name":"show" split mid-string across deltas is not ignored prematurely.
		recordShowPreview({
			type: 'toolcall_delta',
			instanceId: 'sp-3',
			toolCallId: 'c-split',
			toolName: 'call_tool',
			argumentTextDelta: '{"name":"sh',
		});
		await wait(PREVIEW_THROTTLE_MS + 60);
		recordShowPreview({
			type: 'toolcall_delta',
			instanceId: 'sp-3',
			toolCallId: 'c-split',
			toolName: 'call_tool',
			argumentTextDelta: 'ow","arguments":{"children":[{"type":"text","text":"ok"}]}}',
		});
		await wait(PREVIEW_THROTTLE_MS + 60);
		assert.equal(showPreview('sp-3')?.toolCallId, 'c-split');
		assert.equal(showPreview('sp-3')?.spec.children.length, 1);
	} finally {
		clearShowPreview('sp-3');
		stop();
	}
});
