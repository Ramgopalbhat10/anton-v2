import type { LlmMessage, ModelRequestInput } from '@flue/runtime';
import { onMainCoder } from './context-usage.ts';

/*
 * The advisor reads the writer's own conversation, as it stands at the writer's last model call, so it never opens a
 * file the writer already read (Cognition's "fork of the full context"). Kept in memory for tasks on Auto only.
 */

type ForkEvent = { type: string; instanceId?: string; taskId?: string; session?: string; agentName?: string; purpose?: string; request?: { input?: ModelRequestInput } };

const latest = new Map<string, ModelRequestInput>();
let wanted: (id: string) => boolean = () => false;

/** Which tasks keep their conversation for a fork; set by the Auto service, which this file must not import. */
export function keepForksFor(test: (id: string) => boolean): void {
	wanted = test;
}

export function keepForkSource(event: ForkEvent): void {
	if (event.type !== 'turn_request' || !event.instanceId || !event.request?.input) return;
	if (event.purpose && event.purpose !== 'agent') return;
	if (!onMainCoder(event) || !wanted(event.instanceId)) return;
	latest.set(event.instanceId, event.request.input);
}

export function forgetFork(id: string): void {
	latest.delete(id);
}

export const forkSource = (id: string): ModelRequestInput | null => latest.get(id) ?? null;

/** Older tool results are cut to this; the newest stay whole, as the writer is likely working from them. */
const OLD_RESULT_CHARS = 1_500;
const NEWEST_WHOLE_CHARS = 60_000;
const ARGS_CHARS = 2_000;

const clip = (text: string, max: number) => (text.length <= max ? text : `${text.slice(0, Math.floor(max * 0.7))}\n… [${text.length - max} characters cut] …\n${text.slice(-Math.floor(max * 0.3))}`);

function textOf(content: LlmMessage['content']): string {
	if (typeof content === 'string') return content;
	return content
		.map((part) => {
			if (part.type === 'text') return part.text;
			if (part.type === 'image') return '[image]';
			if (part.type === 'toolCall') return `→ ${part.name}(${clip(JSON.stringify(part.arguments ?? {}), ARGS_CHARS)})`;
			return '';
		})
		.filter(Boolean)
		.join('\n');
}

/**
 * The conversation as text, oldest first, within `maxChars`: the newest tool results whole, older ones cut, and the
 * oldest turns dropped last of all, after the first message (the request), which always stays.
 */
export function transcriptOf(messages: readonly LlmMessage[], maxChars = 240_000): string {
	let budget = NEWEST_WHOLE_CHARS;
	const parts: string[] = [];
	for (let index = messages.length - 1; index >= 0; index--) {
		const message = messages[index];
		let text = textOf(message.content);
		if (message.role === 'toolResult') {
			const whole = budget > 0;
			budget -= text.length;
			if (!whole) text = clip(text, OLD_RESULT_CHARS);
			parts.push(`[${message.toolName} result${message.isError ? ', error' : ''}]\n${text}`);
		} else {
			parts.push(`[${message.role === 'user' ? 'user / anton' : 'writer'}]\n${text}`);
		}
	}
	parts.reverse();
	const first = parts.shift() ?? '';
	let total = first.length;
	const kept: string[] = [];
	for (let index = parts.length - 1; index >= 0; index--) {
		if (total + parts[index].length > maxChars) break;
		total += parts[index].length;
		kept.unshift(parts[index]);
	}
	const dropped = parts.length - kept.length;
	return [first, ...(dropped ? [`[… ${dropped} earlier messages left out …]`] : []), ...kept].join('\n\n');
}
