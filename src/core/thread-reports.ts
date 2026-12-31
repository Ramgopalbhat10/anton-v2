import { splitAttachments } from './attachments.ts';
import type { ThreadState } from './thread-state.ts';
import type { Session } from './types.ts';

export type Starter = { by: 'you'; brief: string } | { by: 'routine'; routine: string };

const attr = (value: string) => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const body = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;');
const prNumber = (url: string) => /\/pull\/(\d+)/.exec(url)?.[1];
const clip = (text: string, length: number) => (text.length > length ? `${text.slice(0, length - 1).trimEnd()}…` : text).trim();

export function reportLine(thread: Session, state: ThreadState, started?: Starter, earlier: string[] = [], refresh = false): string {
	const pr = thread.prUrl && thread.pullRequest ? ` pr="#${prNumber(thread.prUrl) ?? '?'} ${thread.pullRequest.state}${thread.pullRequest.checks ? `, checks ${thread.pullRequest.checks}` : ''}"` : '';
	const asks = state === 'waiting' && thread.asking ? ` asks="${attr(thread.asking)}"` : '';
	const said = (thread.lastReply ?? '').slice(0, 600).trim();
	const failed = thread.status === 'error' && thread.errorMessage ? `Failed: ${thread.errorMessage}` : thread.stoppedAt && state === 'waiting' ? 'The user stopped this reply before it finished.' : '';
	const why = started?.by === 'routine' ? `Started by the routine that runs ${started.routine}.` : started?.by === 'you' ? clip(splitAttachments(started.brief).text, 600) : '';
	const text = (failed || said || why) + (earlier.length ? `\nEarlier work on this PR: ${earlier.join(' ')}` : '');
	const by = started ? ` started="${started.by}"` : '';
	// When a fast reply or failure takes the body before the start batch flushes, keep the opening brief so the feed can still match the started suggestion.
	const brief = started?.by === 'you' && (failed || said || earlier.length > 0) && why ? ` brief="${attr(why)}"` : '';
	const open = `  <thread id="${thread.id.slice(0, 8)}" title="${attr(thread.title)}" state="${state}"${by}${brief}${pr}${asks}${refresh ? ' refresh="true"' : ''}`;
	return text ? `${open}>${body(text)}</thread>` : `${open}/>`;
}

export function reportMessage(lines: string[]): string {
	return `<thread-reports>\n${lines.join('\n')}\n</thread-reports>`;
}
