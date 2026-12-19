import { announce, type ShowPreview } from '../../core/changes.ts';
import { CALL_TOOL } from '../../core/deferred-calls.ts';
import { callToolName, extractCallToolShowRaw, parsePartialShowSpec, UI_LIMITS } from '../../core/ui-spec.ts';

// Live streaming previews for `show` tool calls (direct or via `call_tool`). Kept in memory like agent-now.ts and cleared once the call executes or settles.

export const PREVIEW_THROTTLE_MS = 150;
const MAX_RAW_CHARS = UI_LIMITS.bytes + 2048;
const MAIN_SESSION = 'default';

type PreviewEvent = {
	type: string;
	instanceId?: string;
	session?: string;
	agentName?: string;
	taskId?: string;
	toolName?: string;
	toolCallId?: string;
	argumentTextDelta?: string;
};

type Entry = {
	toolCallId: string;
	tool: 'show' | typeof CALL_TOOL;
	raw: string;
	ignored: boolean;
	lastJson: string;
	preview: ShowPreview | null;
	timer: ReturnType<typeof setTimeout> | null;
};

const entries = new Map<string, Entry>();

function isMainCoder(event: PreviewEvent): boolean {
	if (!event.instanceId || event.taskId || (event.session !== undefined && event.session !== MAIN_SESSION)) return false;
	return !event.agentName || /^coder$/i.test(event.agentName);
}

export function showPreview(id: string): ShowPreview | null {
	return entries.get(id)?.preview ?? null;
}

export function clearShowPreview(id: string): void {
	const entry = entries.get(id);
	if (!entry) return;
	if (entry.timer) clearTimeout(entry.timer);
	entries.delete(id);
	if (entry.preview !== null) announce({ kind: 'show-preview', id, preview: null });
}

function flush(id: string, entry: Entry): void {
	entry.timer = null;
	if (entries.get(id) !== entry || entry.ignored) return;
	let showRaw: string | null = entry.raw;
	if (entry.tool === CALL_TOOL) {
		const inner = callToolName(entry.raw);
		if (inner && inner !== 'show') {
			entry.ignored = true;
			entry.raw = '';
			return;
		}
		showRaw = extractCallToolShowRaw(entry.raw);
	}
	if (!showRaw) return;
	const spec = parsePartialShowSpec(showRaw);
	if (!spec) return;
	const json = JSON.stringify(spec);
	if (json === entry.lastJson) return;
	entry.lastJson = json;
	entry.preview = { toolCallId: entry.toolCallId, spec };
	announce({ kind: 'show-preview', id, preview: entry.preview });
}

/** Runs in the runtime event observer; never throws. */
export function recordShowPreview(event: PreviewEvent): void {
	if (!isMainCoder(event)) return;
	const id = event.instanceId!;
	switch (event.type) {
		case 'toolcall_delta': {
			if (!event.toolCallId || (event.toolName !== 'show' && event.toolName !== CALL_TOOL)) return;
			let entry = entries.get(id);
			if (!entry || entry.toolCallId !== event.toolCallId) {
				if (entry?.timer) clearTimeout(entry.timer);
				const hadPreview = Boolean(entry?.preview);
				entry = { toolCallId: event.toolCallId, tool: event.toolName, raw: '', ignored: false, lastJson: '', preview: null, timer: null };
				entries.set(id, entry);
				if (hadPreview) announce({ kind: 'show-preview', id, preview: null });
			}
			if (entry.ignored) return;
			const delta = event.argumentTextDelta ?? '';
			if (!delta) return;
			if (entry.raw.length < MAX_RAW_CHARS) {
				entry.raw += delta.slice(0, MAX_RAW_CHARS - entry.raw.length);
			}
			if (entry.tool === CALL_TOOL) {
				const inner = callToolName(entry.raw);
				if (inner && inner !== 'show') {
					entry.ignored = true;
					entry.raw = '';
					if (entry.timer) {
						clearTimeout(entry.timer);
						entry.timer = null;
					}
					return;
				}
			}
			if (!entry.timer) {
				const target = entry;
				entry.timer = setTimeout(() => flush(id, target), PREVIEW_THROTTLE_MS);
			}
			return;
		}
		case 'tool_start': {
			const entry = entries.get(id);
			if (entry && (!event.toolCallId || entry.toolCallId === event.toolCallId)) clearShowPreview(id);
			return;
		}
		case 'tool':
		case 'turn':
		case 'submission_settled':
			clearShowPreview(id);
			return;
	}
}
