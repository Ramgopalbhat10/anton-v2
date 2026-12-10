/** The lean harness's two tools: tools it keeps out of the tool list are read with load_tools and called through call_tool. */
export const LOAD_TOOLS = 'load_tools';
export const CALL_TOOL = 'call_tool';

/**
 * The tool a call_tool call ran and its arguments, or null for any other call. Pages, the mobile app and the live
 * status read a call by the tool's own name, so they read call_tool's as the call it made.
 */
export function innerCall(toolName: string | undefined, input: unknown): { toolName: string; input: Record<string, unknown> } | null {
	if (toolName !== CALL_TOOL || !input || typeof input !== 'object') return null;
	const { name, arguments: args } = input as Record<string, unknown>;
	if (typeof name !== 'string' || !name) return null;
	return { toolName: name, input: args && typeof args === 'object' && !Array.isArray(args) ? (args as Record<string, unknown>) : {} };
}

type Part = { type?: string; toolName?: string; input?: unknown };

/** A message whose call_tool parts read as the calls they made; the same object when it has none, so memoized views keep it. */
export function withInnerCalls<M extends { parts: readonly unknown[] }>(message: M): M {
	let changed = false;
	const parts = message.parts.map((part) => {
		const tool = part as Part;
		if (tool?.type !== 'dynamic-tool') return part;
		const inner = innerCall(tool.toolName, tool.input);
		if (!inner) return part;
		changed = true;
		return { ...tool, toolName: inner.toolName, input: inner.input };
	});
	return changed ? { ...message, parts } : message;
}
