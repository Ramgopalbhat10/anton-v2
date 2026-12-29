import { unrouted } from '../../../core/model-route';
import { type FlueConversationMessage, type FlueConversationPart, type UseFlueAgentResult } from '@flue/react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ArrowUp, Bookmark, Check, ChevronRight, CircleAlert, CornerDownRight, FolderGit2, ListPlus, ListTodo, Plus, Send, Square, Waypoints } from '@/lib/icons';
import { createContext, Fragment, memo, type ReactNode, useContext, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ComposerPlus } from '@/components/composer/composer-plus';
import { AttachButton, AttachmentTray, SentAttachments, useAttachments } from '@/components/composer/attachments';
import { besidePictures, SentImages, sentPictures } from '@/components/thread/sent-images';
import { ComposerInput } from '@/components/composer/composer-input';
import { PlanToggle } from '@/components/composer/plan-toggle';
import { Mascot, useMascotMood } from '@/components/marks/mascot';
import { PendingMessage, SentText, useSends } from '@/components/thread/sent-text';
import { Caption } from '@/components/kit/instrument';
import { Shimmer } from '@/components/kit/shimmer';
import { InlineLinks, Markdown, OutputLinks } from '@/components/content/markdown';
import { OutputCards } from '@/components/content/output-viewer';
import { ModelPicker } from '@/components/composer/model-picker';
import { useModels } from '@/lib/models';
import { Btn, Icon, IconBtn, Kbd, Menu, MenuContent, MenuItem, MenuTrigger, PickerChip, Spinner } from '@/components/kit/signal';
import { ProjectRoute } from '@/components/projects/project-viz';
import { ChannelPicker, channelsKey, useSpaceChannels, useWorkChannels } from '@/components/projects/channels';
import { GoneThreadChip, GoneThreadRow, THREAD_CARD, ThreadChip, ThreadRow, ThreadRows, useOpenThread } from '@/components/projects/thread-card';
import { field } from '@/components/thread/tool-describe';
import { api, SAFETY_NET_MS } from '@/lib/api';
import type { ModelChoice } from '@/lib/api/plans';
import type { Session } from '@/lib/api/sessions';
import type { Space, SpaceChannels, SpaceTodo } from '@/lib/api/spaces';
import type { KeptNewThread, Unsent, UnsentDrafts } from './project-drafts';
import { expandCommand } from '@/lib/completion';
import type { WindowedAgent } from '@/lib/conversation-window';
import { useJoinedTodoHandoffs, type HandoffsBeforeTool } from '@/lib/coordinator-handoffs';
import { isDeleting } from '@/lib/deleting';
import { knownThreadIds, rememberKnownThreads } from '@/lib/known-threads';
import { OlderTurnsRow } from '@/components/thread/older-turns';
import { askToNotify } from '@/lib/notifications';
import { takeFromInbox, useInbox } from '@/lib/composer-inbox';
import { useThreadFileResolver } from '@/lib/thread-outputs';
import { openViewer, sameItem, type ViewerItem } from '@/lib/viewer';
import { linkTargets } from '../../../core/outputs';
import { parseReports, type Report, threadsLoaded } from '@/lib/spaces';
import { type ChannelHandoff, handoffRecipient, parseHandoff } from '../../../core/channel-handoff';
import { draftSession, madeAlready, newTaskId, rememberOpeningThread, startInBackground, titleFrom } from '@/lib/starting';
import { cn } from '@/lib/utils';
import { useFollowLatest } from '@/lib/use-follow-latest';
import { JumpToLatest } from '@/components/kit/jump-to-latest';
import { deliveredImages, imageFile } from '@/lib/attachments';
import { splitAttachments, withAttachments } from '../../../core/attachments';
import { uniqueUploadNames } from '../../../core/upload-name';
import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import { unified } from 'unified';
import { type PendingChange, placeholders } from '@/components/thread/pending-send';

type ToolPart = Extract<FlueConversationPart, { type: 'dynamic-tool' }>;

/** Plain text from a tool result, whichever shape the runtime wrapped it in. */
function outputText(output: unknown): string {
	if (typeof output === 'string') return output;
	if (!output || typeof output !== 'object') return '';
	const record = output as Record<string, unknown>;
	if (typeof record.output === 'string') return record.output;
	if (Array.isArray(record.content)) return record.content.map((item) => (item && typeof item === 'object' && 'text' in item ? String((item as { text: unknown }).text) : '')).join('\n');
	return '';
}

const textOf = (message: FlueConversationMessage) => message.parts.map((part) => (part.type === 'text' ? part.text : '')).join('');

const DISPLAYED_TOOLS = new Set(['start_thread', 'message_thread', 'hand_to_channel', 'remember', 'resolve_thread', 'stop_thread', 'add_repo', 'create_todo']);
const isSuggestion = (value: unknown): value is Suggestion => {
	const { title, brief, repo } = (value ?? {}) as Record<string, unknown>;
	return typeof title === 'string' && typeof brief === 'string' && (repo === undefined || typeof repo === 'string');
};
/** The input is the model's own, unchecked: a call the tool refused stays in the conversation as it was sent. */
const suggestionsIn = (part: ToolPart): Suggestion[] => {
	const threads = (part.input as { threads?: unknown } | null | undefined)?.threads;
	return Array.isArray(threads) ? threads.filter(isSuggestion) : [];
};
const shownPart = (part: FlueConversationPart) => part.type === 'text' ? Boolean(part.text.trim())
	: part.type === 'dynamic-tool' && (part.toolName === 'suggest_threads' ? suggestionsIn(part).length > 0 : DISPLAYED_TOOLS.has(part.toolName));

const livePart = (part: FlueConversationPart) => ((part.type === 'text' || part.type === 'reasoning') && part.state === 'streaming')
	|| (part.type === 'dynamic-tool' && part.state === 'input-available');

const threadIdIn = (part: ToolPart) => (part.state === 'output-available' ? (/\[id:([\w-]+)\]/.exec(outputText(part.output))?.[1] ?? null) : null);

function useUnconfirmedStarts(spaceId: string, messages: FlueConversationMessage[], sessions: Session[] | undefined) {
	const queryClient = useQueryClient();
	const [known, setKnown] = useState(() => knownThreadIds(queryClient));
	const startedIds = useMemo(() => {
		const ids = new Set<string>();
		for (const message of messages) {
			if (message.role !== 'assistant') continue;
			for (const part of message.parts) {
				if (part.type !== 'dynamic-tool' || part.toolName !== 'start_thread') continue;
				const id = threadIdIn(part);
				if (id) ids.add(id);
			}
		}
		return ids;
	}, [messages]);
	const listed = useMemo(() => new Set(sessions?.map((thread) => thread.id)), [sessions]);
	const seenIds: string[] = [], missingIds: string[] = [];
	// An optimistically deleted thread is already accounted for, even if this feed just mounted.
	for (const id of startedIds) if (!known.has(id)) (listed.has(id) || isDeleting(id) ? seenIds : missingIds).push(id);
	const seen = seenIds.join(','), missing = missingIds.join(',');
	const confirm = useCallback((ids: string) => {
		const confirmed = ids.split(',');
		rememberKnownThreads(queryClient, confirmed);
		setKnown((previous) => new Set([...previous, ...confirmed]));
	}, [queryClient]);
	useEffect(() => {
		if (seen) confirm(seen);
	}, [seen, confirm]);

	const loaded = sessions !== undefined;
	useEffect(() => {
		if (!loaded || !missing) return;
		const filters = { queryKey: ['sessions'], exact: true };
		const cache = queryClient.getQueryCache();
		const query = cache.find(filters);
		// Tool results and list updates travel separately. Only a fresh server read can confirm absence;
		// a live event may replace this refetch, and optimistic cache writes do not count.
		const unsubscribe = cache.subscribe((event) => {
			if (event.query !== query || event.type !== 'updated' || event.action.type !== 'success' || event.action.manual) return;
			unsubscribe();
			confirm(missing);
		});
		void queryClient.refetchQueries(filters, { cancelRefetch: true });
		void queryClient.invalidateQueries({ queryKey: ['space-todos', spaceId], exact: true });
		return unsubscribe;
	}, [loaded, missing, spaceId, queryClient, confirm]);

	return useMemo(() => new Set(missing ? missing.split(',') : []), [missing]);
}

/** A thread named by the start of its id, as reports and the coordinator name them. */
const byPrefix = (threads: Session[], id: string) => threads.find((thread) => thread.id === id || (id.length >= 6 && thread.id.startsWith(id)));

/** Files show as chips; the text they carry is the coordinator's to read. */
function Bubble({ message, composer }: { message: FlueConversationMessage; composer: string }) {
	const { text, files } = splitAttachments(textOf(message));
	const pictures = sentPictures(message);
	return (
		<div className="flex flex-col items-end gap-1.5">
			<SentImages pictures={pictures} composer={composer} />
			<SentAttachments files={besidePictures(files, pictures)} />
			{text ? <SentText text={text} className="max-w-[min(560px,100%)]" /> : null}
		</div>
	);
}

const REPORTED: Record<Report['state'], string> = {
	waiting: 'is waiting on you',
	working: 'is working',
	queued: 'is queued',
	review: 'is ready for review',
	landing: 'was approved',
	idle: 'replied',
	resolved: 'is done',
};

const said = (report: Report) => REPORTED[report.state];

/** Reports no reply carries: a line each, the thread as the same chip a reply names it by. A deleted thread's reports leave the feed with it. */
function ReportLines({ reports: all, threads }: { reports: Report[]; threads: Session[] }) {
	const reports = threadsLoaded(threads) ? all.filter((report) => byPrefix(threads, report.id)) : all;
	if (!reports.length) return null;
	return (
		<div className="flex flex-col gap-1 text-body-lg leading-[21px] text-(--text-2)">
			{reports.map((report, index) => {
				const thread = byPrefix(threads, report.id);
				return (
					<p key={index} className="m-0 break-words">
						{thread ? <ThreadChip thread={thread}>{report.title}</ThreadChip> : report.title} {said(report)}
						{report.state === 'waiting' && report.text ? `: ${report.text}` : null}
					</p>
				);
			})}
		</div>
	);
}

const reportCache = new WeakMap<FlueConversationPart[], Report[] | null>();

/** A report message's lines. Cached by parts, which stay the same object for a sent message. */
function reportsIn(message: FlueConversationMessage): Report[] | null {
	if (message.role !== 'user') return null;
	let reports = reportCache.get(message.parts);
	if (reports === undefined) {
		reports = parseReports(textOf(message));
		reportCache.set(message.parts, reports);
	}
	return reports;
}

/** The lines about threads whose state changed; a thread just started keeps its own row. */
const changedReports = (message: FlueConversationMessage) => reportsIn(message)?.filter((report) => !report.started) ?? null;

const suggestionKey = (toolCallId: string, index: number) => `${toolCallId}:${index}`;

const squash = (text: string) => splitAttachments(text).text.replace(/\s+/g, ' ').trim();

const NO_REPO = new Set(['none', 'no repository', 'chat']);

/** The repository the start endpoint picks for a suggestion, or '' when it starts a chat. */
function effectiveRepo(suggestion: Suggestion, repos: Space['repos']): string {
	const wanted = suggestion.repo?.trim().toLowerCase();
	if (!wanted) return repos[0]?.repoFullName.toLowerCase() ?? '';
	if (NO_REPO.has(wanted)) return '';
	const match = repos.find((repo) => repo.repoFullName.toLowerCase() === wanted || repo.repoFullName.split('/').pop()?.toLowerCase() === wanted);
	return match?.repoFullName.toLowerCase() ?? wanted;
}

/** Whether a listed thread's repository matches what the start endpoint would pick for a suggestion. */
const inRepo = (suggestion: Suggestion, repo: string | undefined, repos: Space['repos']) => {
	if (repo === undefined) return true;
	const wanted = effectiveRepo(suggestion, repos);
	const actual = repo.toLowerCase();
	return wanted === actual || (Boolean(wanted) && actual.endsWith(`/${wanted}`));
};

/**
 * The suggestions already started, by title and brief: the conversation reports each start after the reply that suggested it,
 * and until that report arrives the project lists a thread made since that reply, where this coordinator starts its own (`isHere`).
 * A start that fits suggestions of different work marks none, so each can still be started.
 */
function startedSuggestions(messages: FlueConversationMessage[], threads: Session[], repos: Space['repos'], isHere: (threadId: string) => boolean): Set<string> {
	const keys = new Set<string>();
	const suggested: Array<{ key: string; suggestion: Suggestion; at: number }> = [];
	const mark = (title: string, brief: string, cut: boolean, repo: string | undefined, from = suggested) => {
		const same = from.filter(({ suggestion }) => suggestion.title.trim() === title.trim() && inRepo(suggestion, repo, repos));
		if (!same.length) return;
		const words = squash(brief);
		const fits = same.filter(({ suggestion }) => (cut && words ? squash(suggestion.brief).startsWith(words) : squash(suggestion.brief) === words));
		if (new Set(fits.map(({ suggestion }) => JSON.stringify([squash(suggestion.brief), effectiveRepo(suggestion, repos)]))).size === 1) for (const { key } of fits) keys.add(key);
	};
	for (const message of messages) {
		for (const report of reportsIn(message) ?? []) {
			if (report.started !== 'you') continue;
			// A report clips a long brief and ends it with an ellipsis; `brief` keeps it when a fast reply or failure took the body.
			const brief = report.brief ?? report.text;
			mark(report.title, brief.replace(/…$/, ''), brief.endsWith('…'), byPrefix(threads, report.id)?.repo);
		}
		if (message.role !== 'assistant') continue;
		const at = message.metadata?.startedAt;
		for (const part of message.parts) {
			if (part.type !== 'dynamic-tool' || part.toolName !== 'suggest_threads') continue;
			suggestionsIn(part).forEach((suggestion, index) => suggested.push({ key: suggestionKey(part.toolCallId, index), suggestion, at: typeof at === 'number' ? at : Date.parse(String(at)) }));
		}
	}
	if (!suggested.length) return keys;
	for (const thread of threads) {
		if (thread.automationId || !isHere(thread.id)) continue;
		const field = (['brief', 'handingBrief', 'lastInput'] as const).find((name) => thread[name]);
		if (field) mark(thread.title, thread[field]!, Boolean(thread.cut?.includes(field)), thread.repo, suggested.filter(({ at }) => Date.parse(thread.createdAt) > at));
	}
	return keys;
}

/**
 * Which reports each reply answers, and the report messages a reply carries so they draw no line of their own.
 * A report is answered by its own submission's reply, or by the one it joined; one whose turn failed or was stopped keeps its line.
 */
function answeredReports(messages: FlueConversationMessage[], settlements: UseFlueAgentResult['settlements']) {
	const answeredBy = new Map(settlements.map((settlement) => [settlement.submissionId, settlement.answeredBySubmissionId ?? settlement.submissionId]));
	// A failed or stopped turn keeps whatever it streamed as a normal message; that text never relayed the report.
	const cut = new Set(settlements.flatMap((settlement) => (settlement.outcome === 'completed' ? [] : [settlement.submissionId])));
	const replies = new Map<string, FlueConversationMessage>();
	for (const message of messages) {
		if (message.settlement || message.role !== 'assistant' || !message.submissionId || replies.has(message.submissionId) || !message.parts.some(shownPart)) continue;
		replies.set(message.submissionId, message);
	}
	const held = new Map<string, FlueConversationMessage[]>();
	const folded = new Set<string>();
	for (const message of messages) {
		if (message.settlement || !message.submissionId || !changedReports(message)?.length) continue;
		const host = answeredBy.get(message.submissionId) ?? message.submissionId;
		const reply = replies.get(host);
		if (!reply || cut.has(message.submissionId) || cut.has(host)) continue;
		held.set(reply.id, [...(held.get(reply.id) ?? []), message]);
		folded.add(message.id);
	}
	const carried = new Map([...held].map(([id, entries]) => [id, entries.length === 1 ? changedReports(entries[0])! : entries.flatMap((entry) => changedReports(entry)!)]));
	return { carried, folded, superseded: supersededReports(messages, answeredBy, carried) };
}

/** A refreshed or final PR summary replaces standalone review chatter, never a user exchange, joined turn, action or deliverable. */
function supersededReports(messages: FlueConversationMessage[], answeredBy: Map<string, string>, carried: Map<string, Report[]>) {
	const joined = new Set<string>();
	for (const [id, host] of answeredBy) if (id !== host) joined.add(host);
	const summarized = new Set<string>();
	const hidden = new Set<string>();
	for (let i = messages.length - 1; i >= 0; i--) {
		const message = messages[i];
		if (message.role === 'user' && !changedReports(message)) summarized.clear();
		const reports = carried.get(message.id);
		if (!reports?.length || !message.submissionId || !answeredBy.has(message.submissionId) || joined.has(message.submissionId)) continue;
		const text = textOf(message);
		if (!text.trim()) continue;
		const keyed = reports.flatMap((report) => (report.pr && report.id ? [{ report, key: report.id + report.pr }] : []));
		// A batched reply can summarize several PRs, but only a reply about one PR is safe to hide.
		const replaced = reports.length === 1 && keyed.length === 1 && summarized.has(keyed[0].key);
		for (const { report, key } of keyed) if (report.refresh || report.state === 'resolved') summarized.add(key);
		if (!replaced || (reports[0].state !== 'review' && reports[0].state !== 'landing')) continue;
		if (/[?？؟]/.test(text) || message.parts.some((part) => part.type === 'dynamic-tool')) continue;
		if (readMarkdown(text).links.some((url) => !/^#thread-[\w-]+$/.test(url))) continue;
		hidden.add(message.id);
	}
	return hidden;
}

const labelOf = (text: string) => text.replace(/[[\]\\]/g, '\\$&');
/** A thread a reply names: one the project lists, or a deleted one by the id and title its report gave. */
type Named = { id: string; title: string };
const chipLink = (thread: Named, label = thread.title) => `[${labelOf(label)}](#thread-${thread.id})`;
/** Two ids, either of them perhaps only the start of one, naming the same thread. */
const sameThread = (a: string, b: string) => a === b || (a.length >= 6 && b.startsWith(a)) || (b.length >= 6 && a.startsWith(b));

const markdown = unified().use(remarkParse).use(remarkGfm);

/** Words a reply writes as prose: links, code and raw HTML stay as they are. */
const PROSE_ONLY = new Set(['link', 'linkReference', 'image', 'imageReference', 'definition', 'inlineCode', 'code', 'html']);

type MdNode = { type: string; value?: string; url?: string; children?: MdNode[]; position?: { start: { offset?: number }; end: { offset?: number } } };
type ParsedMarkdown = { prose: Array<{ value: string; start: number }>; links: string[]; shape: string[]; startsWithThreadLink: boolean; media: boolean };

const PARSED_LIMIT = 256;
const PARSED_MAX_CHARS = 200_000;
const parsedCache = new Map<string, ParsedMarkdown>();

/** The prose text nodes of the parsed Markdown whose source is their exact words, their positions, link URLs, and block shape. */
export function readMarkdown(text: string): ParsedMarkdown {
	const hit = text.length <= PARSED_MAX_CHARS ? parsedCache.get(text) : undefined;
	if (hit) {
		parsedCache.delete(text);
		parsedCache.set(text, hit);
		return hit;
	}
	const prose: Array<{ value: string; start: number }> = [];
	const links: string[] = [];
	let media = false;
	const walk = (node: MdNode) => {
		if ((node.type === 'link' || node.type === 'image' || node.type === 'definition') && node.url) links.push(node.url);
		if (node.type === 'image' || node.type === 'imageReference' || node.type === 'html') media = true;
		if (PROSE_ONLY.has(node.type)) return;
		const start = node.position?.start.offset;
		const end = node.position?.end.offset;
		// An escape or entity makes the source differ from the words; that node is left alone.
		if (node.type === 'text' && node.value && start !== undefined && text.slice(start, end) === node.value) prose.push({ value: node.value, start });
		node.children?.forEach(walk);
	};
	const root = markdown.parse(text) as MdNode;
	walk(root);
	const children = root.children ?? [];
	const opening = children[0]?.children?.[0];
	const parsed: ParsedMarkdown = {
		prose,
		links,
		shape: children.map((node) => node.type),
		startsWithThreadLink: opening?.type === 'link' && Boolean(opening.url?.startsWith('#thread-')),
		media,
	};
	if (text.length <= PARSED_MAX_CHARS) {
		if (parsedCache.size >= PARSED_LIMIT) parsedCache.delete(parsedCache.keys().next().value!);
		parsedCache.set(text, parsed);
	}
	return parsed;
}

/** A standalone sentence can carry the missing chip after the result. Never change the shape of more complex Markdown. */
function withChips(source: string, chips: string): string | null {
	const text = source.replace(/^\n+/, '');
	const { shape, prose } = readMarkdown(text);
	if (shape[0] !== 'paragraph' || /^\s/.test(text)) return null;
	if (prose[0]?.value === text && /[.!?]$/.test(text)) {
		const trailing = `${text} ${chips}`;
		if (readMarkdown(trailing).links.length) return trailing;
	}
	const led = `${chips} ${text}`;
	const after = readMarkdown(led);
	const same = after.shape.length === shape.length && after.shape.every((type, index) => type === shape[index]);
	return same && after.startsWithThreadLink ? led : null;
}

/**
 * Place chips where the reply links or names the thread, falling back to its opening paragraph.
 * `lead` holds chips that would change the Markdown if placed inline.
 */
export function chipReports(blocks: Block[], reported: Named[]): { blocks: Block[]; lead: Named[] } {
	const texts = blocks.filter((block): block is Extract<Block, { kind: 'text' }> => block.kind === 'text');
	if (!texts.length || !reported.length) return { blocks, lead: [] };
	const parsedByBlock = texts.map((block) => readMarkdown(block.text));
	const linked = parsedByBlock.flatMap((parsed) =>
		parsed.links.flatMap((url) => {
			const id = /^#thread-([\w-]+)$/.exec(url)?.[1];
			return id ? [id] : [];
		}),
	);
	const states = texts.map((block, index) => ({
		key: block.key,
		text: block.text,
		spans: parsedByBlock[index].prose.map((node) => ({ value: node.value, start: node.start })),
		edits: [] as Array<{ start: number; end: number; replacement: string }>,
	}));
	let lead: Named[] = [];
	for (const thread of reported) {
		if (linked.some((id) => sameThread(id, thread.id))) continue;
		const title = thread.title.trim();
		let matched = false;
		if (title) {
			// Matched on the original words, never a lowercased copy: lowercasing can change a string's length (İ), and with it every offset after.
			const pattern = new RegExp(title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'iu');
			for (const state of states) {
				for (let index = 0; index < state.spans.length; index++) {
					const span = state.spans[index];
					const match = pattern.exec(span.value);
					if (!match) continue;
					const at = span.start + match.index;
					const end = at + match[0].length;
					state.edits.push({ start: at, end, replacement: chipLink(thread, match[0]) });
					const nextSpans: Array<{ value: string; start: number }> = [];
					if (match.index > 0) nextSpans.push({ value: span.value.slice(0, match.index), start: span.start });
					const suffixStart = match.index + match[0].length;
					if (suffixStart < span.value.length) nextSpans.push({ value: span.value.slice(suffixStart), start: span.start + suffixStart });
					state.spans.splice(index, 1, ...nextSpans);
					matched = true;
					break;
				}
				if (matched) break;
			}
		}
		if (!matched) lead.push(thread);
	}
	const edited = new Map<string, string>();
	for (const state of states) {
		if (!state.edits.length) {
			edited.set(state.key, state.text);
			continue;
		}
		state.edits.sort((a, b) => a.start - b.start);
		let out = '';
		let cursor = 0;
		for (const edit of state.edits) {
			out += state.text.slice(cursor, edit.start) + edit.replacement;
			cursor = edit.end;
		}
		edited.set(state.key, out + state.text.slice(cursor));
	}
	if (lead.length) {
		const first = texts[0].key;
		const led = withChips(edited.get(first)!, lead.map((thread) => chipLink(thread)).join(' '));
		if (led !== null) {
			edited.set(first, led);
			lead = [];
		}
	}
	return { blocks: blocks.map((block) => (block.kind === 'text' ? { ...block, text: edited.get(block.key)! } : block)), lead };
}

/** Threads you or a routine started: a line saying who, over the same live card the coordinator's threads get. A deleted thread leaves a struck-through row. */
function StartedRows({ reports, threads }: { reports: Report[]; threads: Session[] }) {
	const loaded = threadsLoaded(threads);
	const rows = reports.flatMap((report) => {
		const thread = byPrefix(threads, report.id);
		if (thread) return [<ThreadRow key={report.id} thread={thread} />];
		return loaded && report.id ? [<GoneThreadRow key={report.id} id={report.id} title={report.title} />] : [];
	});
	if (!rows.length) return null;
	const who = reports.every((report) => report.started === 'routine') ? 'A routine' : 'You';
	const what = rows.length === 1 ? 'a thread' : `${rows.length} threads`;
	return (
		<div className="flex flex-col gap-1.5">
			<ActionRow icon={Waypoints}>
				{who} started {what}
			</ActionRow>
			<ThreadRows label={`${who} started ${what}`}>{rows}</ThreadRows>
		</div>
	);
}

function ActionRow({ icon, children, failed }: { icon: typeof Send; children: ReactNode; failed?: boolean }) {
	return (
		<div className={cn('flex min-w-0 items-center gap-2 px-1 text-small', failed ? 'text-(--bad)' : 'text-(--text-3)')}>
			<Icon icon={failed ? CircleAlert : icon} size={12} className={failed ? undefined : 'text-(--text-3)'} />
			<span className="min-w-0 break-words">{children}</span>
		</div>
	);
}

/** One quiet pill that opens to what the coordinator wrote, so a long message stays out of the conversation's way. */
function NoteRow({ icon, failed, text, thread, children }: { icon: typeof Send; failed?: boolean; text: string; thread?: Session; children: ReactNode }) {
	const [open, setOpen] = useState(false);
	const openThread = useOpenThread();
	return (
		<div className="flex min-w-0 flex-col gap-1">
			<button
				type="button"
				aria-expanded={open}
				disabled={!text}
				onClick={() => setOpen((current) => !current)}
				className={cn(
					'flex h-7 max-w-full min-w-0 items-center gap-2 self-start rounded-control bg-(--bg-raised) pr-2.5 pl-1.5 text-left text-small shadow-[inset_0_0_0_1px_var(--line)] outline-none hover:bg-(--bg-hover) focus-visible:shadow-(--focus)',
					failed ? 'text-(--bad)' : 'text-(--text-3) hover:text-(--text-2)',
				)}
			>
				<Icon icon={ChevronRight} size={12} className="shrink-0 text-(--text-3) transition-transform duration-(--t-fast)" style={{ transform: open ? 'rotate(90deg)' : undefined }} />
				<Icon icon={failed ? CircleAlert : icon} size={12} className={cn('shrink-0', !failed && 'text-(--text-3)')} />
				<span className="min-w-0 truncate">{children}</span>
			</button>
			{open ? (
				<div className="ml-3 flex flex-col items-start gap-1.5 border-l border-(--line) py-1 pl-3">
					<p className="m-0 max-h-60 max-w-full overflow-y-auto text-small leading-[18px] break-words whitespace-pre-wrap text-(--text-2)">{text}</p>
					{thread ? (
						<button type="button" onClick={() => openThread(thread)} className="rounded-inner text-small text-(--text-3) outline-none hover:text-(--text) focus-visible:shadow-(--focus)">
							Open the thread
						</button>
					) : null}
				</div>
			) : null}
		</div>
	);
}

type Suggestion = { title: string; brief: string; repo?: string };

/** The channel whose coordinator the feed shows, for what its replies start there. */
const ShownChannel = createContext<FeedChannel | undefined>(undefined);

const StartedSuggestions = createContext<ReadonlySet<string>>(new Set());

/** What is left to start: a started one shows as its thread's own row instead. */
function SuggestedThreads({ id, space, suggestions }: { id: string; space: Space; suggestions: Suggestion[] }) {
	const queryClient = useQueryClient();
	// Started here, until the conversation reports it.
	const [started, setStarted] = useState<ReadonlySet<number>>(new Set());
	const reported = useContext(StartedSuggestions);
	// A channel's coordinator suggests work for its channel, so it starts there.
	const channel = useContext(ShownChannel);
	const start = useMutation({
		mutationFn: async (indexes: number[]) => {
			await Promise.all(
				indexes.map(async (index) => {
					const suggestion = suggestions[index];
					const thread = await api.startThread(space.id, { title: suggestion.title, brief: suggestion.brief, repo: suggestion.repo, ...(channel && !channel.archived ? { channelId: channel.id } : {}) });
					rememberOpeningThread(queryClient, thread);
					setStarted((current) => new Set(current).add(index));
				}),
			);
		},
		onSettled: () => void queryClient.invalidateQueries({ queryKey: ['sessions'] }),
	});
	const left = suggestions.map((_, index) => index).filter((index) => !started.has(index) && !reported.has(suggestionKey(id, index)));
	if (!left.length) return null;
	return (
		<section className="in-card overflow-hidden" aria-label="Suggested threads">
			<header className="flex items-center gap-2 px-3.5 pt-3 pb-2">
				<Icon icon={ListPlus} size={13} className="text-(--text-3)" />
				<span className="flex-1 text-body font-medium">Suggested threads</span>
				<Caption>{left.length} proposed</Caption>
			</header>
			<ol className="m-0 flex list-none flex-col p-0">
				{left.map((index, position) => {
					const suggestion = suggestions[index];
					return (
						<li key={index} className="flex items-start gap-3 border-t border-(--line) px-3.5 py-2.5">
							<span className="in-num mt-px w-4 shrink-0 text-micro text-(--text-4)">{String(position + 1).padStart(2, '0')}</span>
							<div className="flex min-w-0 flex-1 flex-col gap-0.5">
								<span className="truncate text-body text-(--text)">{suggestion.title}</span>
								<span className="line-clamp-2 text-small leading-[17px] text-(--text-3)">{suggestion.brief}</span>
								{suggestion.repo ? <Caption>{suggestion.repo.split('/').pop()}</Caption> : null}
							</div>
							<Btn size="xs" variant="secondary" disabled={start.isPending} onClick={() => start.mutate([index])}>
								Start
							</Btn>
						</li>
					);
				})}
			</ol>
			{left.length > 1 || start.isError ? (
				<footer className="flex items-center justify-between gap-2 border-t border-(--line) px-3.5 py-2">
					<Caption>{start.isError ? <span role="alert" className="text-(--bad)">{start.error.message}</span> : `Up to ${space.maxParallel} work at once; the rest queue`}</Caption>
					{left.length > 1 ? (
						<Btn size="sm" variant="primary" disabled={start.isPending} onClick={() => start.mutate(left)}>
							Start all {left.length}
						</Btn>
					) : null}
				</footer>
			) : null}
		</section>
	);
}

function Starting({ part }: { part: ToolPart }) {
	const failed = part.state === 'output-error';
	// The title streams in with the coordinator's call; until it does, a bar stands in for it.
	const title = field(part.input, 'title');
	return (
		<div aria-busy={!failed} className={cn(THREAD_CARD, 'min-h-9 justify-center')}>
			<div className="flex min-h-6 min-w-0 items-center gap-2.5">
				{failed ? <Icon icon={CircleAlert} size={14} className="text-(--bad)" /> : <Spinner size={13} />}
				{failed ? (
					<span className="min-w-0 truncate text-body text-(--bad)">Could not start “{title || 'a thread'}”</span>
				) : title ? (
					<span className="min-w-0 truncate text-body text-(--text)">{title}</span>
				) : (
					<span aria-hidden className="in-pulse h-2.5 w-[140px] rounded-full bg-(--bg-active)" />
				)}
				{failed ? null : <Shimmer className="shrink-0 text-small">Starting</Shimmer>}
			</div>
		</div>
	);
}

/** Several threads started at once read as one batch. Keep showing Starting until the list catches up or confirms the thread is gone. */
function Dispatch({ parts, threads, live, unconfirmed }: { parts: ToolPart[]; threads: Session[]; live: boolean; unconfirmed: ReadonlySet<string> }) {
	const rows = parts.flatMap((part) => {
		const id = threadIdIn(part);
		const thread = id ? threads.find((item) => item.id === id) : undefined;
		if (thread) return [<ThreadRow key={part.toolCallId} thread={thread} />];
		const gone = id !== null && !live && !unconfirmed.has(id) && threadsLoaded(threads);
		return gone ? [<GoneThreadRow key={part.toolCallId} id={id} title={field(part.input, 'title') || 'A thread'} />] : [<Starting key={part.toolCallId} part={part} />];
	});
	if (!rows.length) return null;
	return <ThreadRows label={rows.length === 1 ? 'Started a thread' : `Started ${rows.length} threads`}>{rows}</ThreadRows>;
}

function ChannelHandoffRow({ part, spaceId }: { part: ToolPart; spaceId: string }) {
	const { view } = useSpaceChannels(spaceId);
	const ref = field(part.input, 'channel');
	const id = handoffRecipient(part.state === 'output-available' ? outputText(part.output) : '', ref);
	const match = view.channels.find((item) => item.id === id);
	const label = match ? `#${match.name}` : ref || 'channel';
	if (part.state === 'output-error') return <ActionRow icon={CornerDownRight} failed>Could not hand work to {label}</ActionRow>;
	if (part.state !== 'output-available') return <ActionRow icon={CornerDownRight}>Handing work to {label}…</ActionRow>;
	if (!match || match.archivedAt) return <ActionRow icon={CornerDownRight}>Handed over to {label}</ActionRow>;
	return (
		<Link to="/projects/$spaceId" params={{ spaceId }} search={{ view: 'channels', channel: match.id }}
			className="flex min-w-0 items-center gap-2 rounded-control border border-(--line) px-2.5 py-2 text-small outline-none hover:bg-(--bg-hover) focus-visible:shadow-(--focus)">
			<Icon icon={CornerDownRight} size={13} className="shrink-0 text-(--text-3)" />
			<span className="max-w-[40%] truncate font-medium text-(--accent-text)">{label}</span>
			<span className="min-w-0 flex-1 truncate">{field(part.input, 'request')}</span>
			<span className="shrink-0 text-(--text-3)">Handed over</span>
			<Icon icon={ChevronRight} size={12} className="shrink-0 text-(--text-3)" />
		</Link>
	);
}

function ToolBlock({ part, space, threads }: { part: ToolPart; space: Space; threads: Session[] }) {
	const failed = part.state === 'output-error';
	const target = byPrefix(threads, field(part.input, 'thread').replace(/^\[|\]$|^id:/g, ''));
	switch (part.toolName) {
		case 'hand_to_channel':
			return <ChannelHandoffRow part={part} spaceId={space.id} />;
		case 'suggest_threads': {
			const list = suggestionsIn(part);
			return list.length ? <SuggestedThreads id={part.toolCallId} space={space} suggestions={list} /> : null;
		}
		case 'message_thread':
			return (
				// A thread deleted since is gone from the list; the coordinator then starts a new one.
				<NoteRow icon={Send} failed={failed} thread={target} text={field(part.input, 'message')}>
					{failed ? 'Not sent' : 'Sent'} to <span className="text-(--text-2)">{target?.title ?? (failed ? 'a deleted thread' : 'a thread')}</span>
				</NoteRow>
			);
		case 'remember':
			return (
				<NoteRow icon={Bookmark} failed={failed} text={field(part.input, 'note')}>
					Saved to memory
				</NoteRow>
			);
		case 'resolve_thread':
			return <ActionRow icon={Check} failed={failed}>Resolved {target?.title ?? 'a thread'}</ActionRow>;
		case 'stop_thread':
			return <ActionRow icon={Square} failed={failed}>Stopped {target?.title ?? 'a thread'}</ActionRow>;
		case 'add_repo':
			return <ActionRow icon={FolderGit2} failed={failed}>Added {field(part.input, 'repo')}</ActionRow>;
		case 'create_todo':
			return <ActionRow icon={ListTodo} failed={failed}>Added to-do “{field(part.input, 'title')}”</ActionRow>;
		default:
			return null;
	}
}

type Block = { kind: 'text'; text: string; streaming?: boolean; key: string } | { kind: 'tool'; part: ToolPart } | { kind: 'dispatch'; parts: ToolPart[] };

/** The message's parts as blocks: threads started in a row become one dispatch. */
function blocks(parts: FlueConversationPart[], before?: HandoffsBeforeTool): Block[] {
	const out: Block[] = [];
	parts.forEach((part, index) => {
		if (part.type === 'text') return void out.push({ kind: 'text', text: part.text, streaming: part.state === 'streaming', key: String(index) });
		if (part.type !== 'dynamic-tool') return;
		const last = out[out.length - 1];
		if (part.toolName === 'start_thread' && last?.kind === 'dispatch' && !before?.has(part.toolCallId)) last.parts.push(part);
		else if (part.toolName === 'start_thread') out.push({ kind: 'dispatch', parts: [part] });
		else out.push({ kind: 'tool', part });
	});
	return out;
}

const awaitsStart = (id: string, unconfirmed: ReadonlySet<string>) => unconfirmed.has(id) || [...unconfirmed].some((start) => sameThread(start, id));

/** A thread named in a reply as `[title](#thread-<id>)` draws as its chip; one the project confirmed gone is deleted or moved. */
function threadChips(threads: Session[], unconfirmed: ReadonlySet<string>): InlineLinks {
	const loaded = threadsLoaded(threads);
	return (href, children) => {
		const id = /^#thread-([\w-]+)$/.exec(href)?.[1];
		if (!id) return null;
		const thread = byPrefix(threads, id);
		if (thread) return <ThreadChip thread={thread}>{children}</ThreadChip>;
		return loaded && !awaitsStart(id, unconfirmed) ? <GoneThreadChip id={id}>{children}</GoneThreadChip> : <span>{children}</span>;
	};
}

/** The thread files a reply's words link to, each once, in the order it names them. */
function linkedFiles(parts: FlueConversationPart[], resolve: (href: string) => ViewerItem | null): ViewerItem[] {
	const items: ViewerItem[] = [];
	for (const part of parts) {
		if (part.type !== 'text') continue;
		for (const target of linkTargets(part.text)) {
			const item = resolve(target);
			if (item && !items.some((other) => sameItem(other, item))) items.push(item);
		}
	}
	return items;
}

const TARGETED = new Set(['message_thread', 'resolve_thread', 'stop_thread']);

/** The threads a reply had to do with: those whose reports it answered, it started, or it messaged, resolved or stopped. Null when one it started has no id (still starting, or failed), so it counts as news. */
function threadsOf(message: FlueConversationMessage, reports: Report[]): string[] | null {
	const ids = reports.map((report) => report.id);
	for (const part of message.parts) {
		if (part.type !== 'dynamic-tool') continue;
		if (part.toolName === 'start_thread') {
			const id = threadIdIn(part);
			if (!id) return null;
			ids.push(id);
		} else if (TARGETED.has(part.toolName)) {
			const id = field(part.input, 'thread').replace(/^\[|\]$|^id:/g, '');
			if (id) ids.push(id);
		}
	}
	return ids;
}

/**
 * The messages that were only about threads deleted since (not moved to another project): each reply whose threads are all gone, and the messages of yours it answered.
 * They read as history, faded until pointed at, rather than as news. Their words stay: they were true when written, and the coordinator still has them.
 */
function aboutDeletedOnly(
	messages: FlueConversationMessage[],
	settlements: UseFlueAgentResult['settlements'],
	carried: Map<string, Report[]>,
	everyTask: Session[] | undefined,
	live: FlueConversationMessage | undefined,
	unconfirmed: ReadonlySet<string>,
): Set<string> {
	const faded = new Set<string>();
	if (!everyTask) return faded;
	const answeredBy = new Map(settlements.map((settlement) => [settlement.submissionId, settlement.answeredBySubmissionId ?? settlement.submissionId]));
	const fadedSubmissions = new Set<string>();
	for (const message of messages) {
		if (message.role !== 'assistant' || message.settlement || message === live) continue;
		const ids = threadsOf(message, carried.get(message.id) ?? NO_REPORTS);
		if (!ids?.length || ids.some((id) => awaitsStart(id, unconfirmed) || byPrefix(everyTask, id))) continue;
		faded.add(message.id);
		if (message.submissionId) fadedSubmissions.add(message.submissionId);
	}
	for (const message of messages) {
		if (message.role !== 'user' || !message.submissionId) continue;
		if (fadedSubmissions.has(answeredBy.get(message.submissionId) ?? message.submissionId)) faded.add(message.id);
	}
	return faded;
}

const FADED = 'opacity-60 transition-opacity duration-(--t-fast) focus-within:opacity-100 hover:opacity-100';
const FADED_TITLE = 'About a thread since deleted';

const NO_NAMED: Named[] = [];

const CoordinatorMessage = memo(function CoordinatorMessage({
	message,
	live,
	space,
	threads,
	unconfirmed,
	resolveFile,
	reports = NO_REPORTS,
	before,
	stale = false,
}: {
	message: FlueConversationMessage;
	live: boolean;
	/** Only about threads deleted since: faded. */
	stale?: boolean;
	space: Space;
	threads: Session[];
	unconfirmed: ReadonlySet<string>;
	resolveFile: (href: string) => ViewerItem | null;
	/** The thread reports this reply answers: they show as chips in its words. */
	reports?: Report[];
	before?: HandoffsBeforeTool;
}) {
	const parts = useMemo(() => message.parts.filter(shownPart), [message.parts]);
	const chips = useMemo(() => threadChips(threads, unconfirmed), [threads, unconfirmed]);
	const files = useMemo(() => (live ? [] : linkedFiles(message.parts, resolveFile)), [live, message.parts, resolveFile]);
	// A drawing on one of them goes to the coordinator, which passes it on.
	const outputLinks = useMemo<OutputLinks>(() => ({ resolve: resolveFile, open: (item) => openViewer(item, files, space.id) }), [resolveFile, files, space.id]);
	const loaded = threadsLoaded(threads);
	// A report on a deleted thread still names it, by the id and title the report gave, so its words show it as deleted.
	const reported = useMemo(() => {
		if (!reports.length) return NO_NAMED;
		const named = new Map<string, Named>();
		for (const report of reports) {
			const thread = byPrefix(threads, report.id);
			if (thread) named.set(thread.id, { id: thread.id, title: thread.title });
			else if (loaded && report.id && ![...named.keys()].some((id) => sameThread(id, report.id))) named.set(report.id, { id: report.id, title: report.title });
		}
		return [...named.values()];
	}, [reports, threads, loaded]);
	const { blocks: shown, lead } = useMemo(() => chipReports(blocks(parts, before), reported), [parts, before, reported]);
	const firstText = shown.find((block) => block.kind === 'text')?.key;
	if (parts.length === 0 && !live && !reports.length) return null;
	return (
		<OutputLinks.Provider value={outputLinks}>
		<div
			className={cn('flex flex-col gap-2.5 empty:hidden', stale && FADED)}
			title={stale ? FADED_TITLE : undefined}
		>
			{shown.some((block) => block.kind === 'text') ? null : <ReportLines reports={reports} threads={threads} />}
			{shown.map((block) => {
				if (block.kind === 'text') return (
					<div key={block.key} className="text-body-lg leading-[21px]">
						{block.key === firstText && lead.length ? (
							<p className="mt-0 mb-1.5 flex flex-wrap gap-1">
								{lead.map((thread) => <Fragment key={thread.id}>{chips(`#thread-${thread.id}`, thread.title)}</Fragment>)}
							</p>
						) : null}
						<InlineLinks.Provider value={chips}>
							<Markdown text={block.text} streaming={live && Boolean(block.streaming)} />
						</InlineLinks.Provider>
					</div>
				);
				const key = block.kind === 'dispatch' ? block.parts[0].toolCallId : block.part.toolCallId;
				const handoffs = before?.get(key);
				return (
					<Fragment key={key}>
						{handoffs?.length ? (
							<div className="my-2.5 flex flex-col gap-5 first:mt-0">
								{handoffs.map((handoff) => <UserEntry key={handoff.id} message={handoff} threads={threads} composer={space.id} />)}
							</div>
						) : null}
					{block.kind === 'dispatch' ? <Dispatch parts={block.parts} threads={threads} live={live} unconfirmed={unconfirmed} /> : <ToolBlock part={block.part} space={space} threads={threads} />}
					</Fragment>
				);
			})}
			<OutputCards items={files} composer={space.id} />
		</div>
		</OutputLinks.Provider>
	);
}, (prev, next) => prev.message === next.message && prev.live === next.live && prev.stale === next.stale && prev.space === next.space && prev.threads === next.threads && prev.unconfirmed === next.unconfirmed && prev.resolveFile === next.resolveFile && prev.before === next.before && sameReports(prev.reports, next.reports));

const NO_REPORTS: Report[] = [];
const sameReports = (a: Report[] = NO_REPORTS, b: Report[] = NO_REPORTS) => a === b || (a.length === b.length && a.every((report, index) => report === b[index]));

/** Compared by its parts, as the client gives your messages a new object each chunk. */
const UserEntry = memo(
	function UserEntry({ message, threads, composer, answered }: { message: FlueConversationMessage; threads: Session[]; composer: string; answered?: boolean }) {
		const text = textOf(message);
		const reports = useMemo(() => parseReports(text), [text]);
		const handoff = useMemo(() => (reports ? null : parseHandoff(splitAttachments(text).text)), [reports, text]);
		if (handoff) return <HandoffNote handoff={handoff} />;
		if (!reports) return <Bubble message={message} composer={composer} />;
		const started = reports.filter((report) => report.started);
		const changed = reports.filter((report) => !report.started);
		return (
			<>
				{started.length ? <StartedRows reports={started} threads={threads} /> : null}
				{changed.length && !answered ? <ReportLines reports={changed} threads={threads} /> : null}
			</>
		);
	},
	(prev, next) => prev.message.parts === next.message.parts && prev.threads === next.threads && prev.composer === next.composer && prev.answered === next.answered,
);

/** Work the project's coordinator passed to this channel, in the user's words. */
function HandoffNote({ handoff }: { handoff: ChannelHandoff }) {
	return (
		<div className="flex flex-col gap-1.5">
			<ActionRow icon={CornerDownRight}>Handed over from the project coordinator</ActionRow>
			<div className="ml-1 border-l-2 border-(--line-strong) pl-3 text-body-lg leading-[21px] break-words whitespace-pre-wrap text-(--text)">{handoff.request}</div>
			{handoff.context ? <p className="m-0 ml-1 pl-3.5 text-small break-words whitespace-pre-wrap text-(--text-3)">{handoff.context}</p> : null}
		</div>
	);
}

/** The channel whose coordinator a feed shows; none for the project's. */
export type FeedChannel = { id: string; name: string; archived: boolean } | null;

const STARTERS = ['What is running right now?', 'Split this into threads: ', 'Which pull requests are ready for review?'];

function Welcome({ space, channel, onPick }: { space: Space; channel: FeedChannel; onPick: (text: string) => void }) {
	return (
		<div className="mt-[6vh] flex flex-col items-center gap-6 text-center">
			<div className="w-full">
				<ProjectRoute space={space} />
			</div>
			<div className="flex max-w-[52ch] flex-col items-center gap-1.5">
				<h1 className="m-0 text-h2 leading-[26px] font-semibold tracking-[-0.015em]">{channel ? `#${channel.name}` : space.name}</h1>
				<p className="m-0 text-body leading-[19px] text-pretty text-(--text-3)">
					{channel
						? `This channel has a coordinator of its own. It starts #${channel.name}'s threads, follows them and reports here, on this channel's settings.`
						: space.goal || 'Describe the work. The coordinator splits it into threads that run in parallel, each on its own branch and sandbox, and reports back here.'}
				</p>
			</div>
			<div className="flex flex-wrap justify-center gap-1.5">
				{STARTERS.map((starter) => (
					<button
						key={starter}
						type="button"
						onClick={() => onPick(starter)}
						className="h-6 rounded-control px-2 text-small text-(--text-2) shadow-[inset_0_0_0_1px_var(--line-strong)] outline-none transition-colors duration-(--t-fast) hover:bg-(--bg-hover) hover:text-(--text) focus-visible:shadow-(--focus)"
					>
						{starter.trim()}
					</button>
				))}
			</div>
		</div>
	);
}

export function NewThreadForm({ space, onDone: close, kept }: { space: Space; onDone: () => void; kept?: KeptNewThread }) {
	const openThread = useOpenThread();
	const queryClient = useQueryClient();
	const models = useModels();
	const [brief, setBrief] = useState(() => kept?.current?.brief ?? '');
	// null is no repository: the thread works as a chat, as every thread does in a project without repositories.
	const [repoId, setRepoId] = useState<string | null>(() => (kept?.current ? kept.current.repoId : (space.repos[0]?.id ?? null)));
	const [choice, setChoice] = useState<Partial<ModelChoice>>(() => kept?.current?.choice ?? {});
	const [planMode, setPlanMode] = useState(() => kept?.current?.planMode ?? false);
	const channels = useWorkChannels(space.id);
	// Starts in the channel the Board or List shows; picked, it stays as picked.
	const [pickedChannel, setPickedChannel] = useState<string | null | undefined>(() => kept?.current?.pickedChannel);
	const shown = useContext(ShownChannel);
	const home = shown === undefined ? channels.writeIn : shown && !shown.archived ? shown.id : null;
	const channelId = pickedChannel === undefined ? home : pickedChannel;
	// Images preview like the coordinator composer while retaining overflow images as ordinary Library files; original File objects upload directly.
	const attachments = useAttachments({ overflowImagesAsFiles: true, initial: kept?.current ?? undefined, onLate: (read) => kept?.late(read) });
	const { restore } = attachments;
	useLayoutEffect(() => {
		if (kept) kept.current = { brief, repoId, choice, planMode, pickedChannel, images: attachments.images, files: attachments.files };
	});
	useLayoutEffect(() => kept?.show(restore), [kept, restore]);
	const onDone = () => {
		kept?.clear();
		close();
	};
	const repo = repoId === null ? undefined : (space.repos.find((item) => item.id === repoId) ?? space.repos[0]);
	const model = choice.model ?? space.threadModel ?? models.data?.default ?? '';
	const ready = Boolean((brief.trim() || attachments.count) && !attachments.limitError && attachments.reading === 0);
	// The thread opens at once, as a skeleton while the server makes it and gives it its slot.
	function start() {
		const id = newTaskId();
		const uploads = [...attachments.images.map(imageFile), ...attachments.files.map((file) => file.file)];
		const names = uniqueUploadNames(uploads.map((file) => file.name));
		const named = uploads.map((file, index) => (file.name === names[index] ? file : new File([file], names[index]!, { type: file.type, lastModified: file.lastModified })));
		const chosenModel = models.data?.models.find((item) => item.id === unrouted(model));
		const preview =
			chosenModel?.vision === false
				? { pictures: [], files: named.map((file) => ({ name: file.name, size: file.size })) }
				: {
						pictures: attachments.images.map((image, index) => ({ src: image.preview, name: names[index]! })),
						files: attachments.files.map((file, index) => ({ name: names[attachments.images.length + index]!, size: file.size })),
					};
		const input = { id, projectId: repo?.id ?? null, model: choice.model ?? undefined, reasoning: choice.reasoning ?? undefined, planMode: repo ? planMode : false, channelId };
		const draft = draftSession({ id, title: titleFrom(brief.trim() || named[0]?.name || 'New thread'), prompt: brief, projectId: repo?.id, repo: repo?.repoFullName, model, reasoning: choice.reasoning, planMode, spaceId: space.id });
		startInBackground(
			queryClient,
			draft,
			brief,
			async () => {
				// Files and images go to the project's Library, where the thread reads them and receives images as pictures.
				const fullBrief = withAttachments(brief, await Promise.all(named.map((file) => api.attachToProject(space.id, file))), 'project');
				const created = await api
					.startThread(space.id, { ...input, brief: fullBrief })
					.catch((error: unknown) => madeAlready(id, error, api.session));
				return { session: created, opening: fullBrief };
			},
			preview,
		);
		onDone();
		openThread(draft);
	}
	return (
		<form
			className="composer relative mx-auto flex w-full max-w-[720px] flex-col"
			onSubmit={(event) => {
				event.preventDefault();
				if (ready) start();
			}}
			{...attachments.dropZone}
		>
			<div className="flex items-center gap-2 px-3.5 pt-3">
				<Caption className="flex-1">New thread in {space.name}</Caption>
				<button type="button" onClick={onDone} className="text-small text-(--text-3) hover:text-(--text)">
					Cancel
				</button>
			</div>
			<AttachmentTray attachments={attachments} className="px-3.5 pt-2" />
			<ComposerInput
				autoFocus
				value={brief}
				onChange={setBrief}
				projectId={repo?.id}
				submitOn="mod-enter"
				onPaste={attachments.onPaste}
				placeholder={
					repo
						? 'What should this thread do? It works on its own branch and reports back to the coordinator.'
						: 'What should this thread do? It works without a repository, in a scratch sandbox when it needs one, and reports back to the coordinator.'
				}
				className="min-h-[72px] px-3.5 pt-2 text-body-lg leading-[20px]"
			/>
			{attachments.limitError ? (
				<div className="px-3.5 pt-2 text-small text-(--bad)">{attachments.limitError}</div>
			) : attachments.notice ? (
				<div className="px-3.5 pt-2 text-small text-(--warn)">{attachments.notice}</div>
			) : null}
			<div className="mt-2 flex flex-wrap items-center gap-1.5 border-t border-(--line) px-3 py-2">
				<ComposerPlus attachments={attachments} label="Attach files to the brief" side="bottom" />
				<Menu>
					<MenuTrigger asChild>
						<PickerChip icon={FolderGit2} label={repo ? repo.repoFullName.split('/').pop()! : 'No repository'} height={26} />
					</MenuTrigger>
					<MenuContent align="start" className="min-w-[220px]">
						<MenuItem checked={!repo} onSelect={() => setRepoId(null)}>
							No repository
						</MenuItem>
						{space.repos.map((item) => (
							<MenuItem key={item.id} checked={item.id === repo?.id} onSelect={() => setRepoId(item.id)}>
								{item.repoFullName}
							</MenuItem>
						))}
					</MenuContent>
				</Menu>
				<ModelPicker value={{ model, reasoning: choice.reasoning ?? null }} onChange={(change) => setChoice((current) => ({ ...current, ...change }))} side="bottom" offerAuto />
				<ChannelPicker view={channels.view} value={channelId} onChange={setPickedChannel} />
				{/* Plan mode plans changes to code; a thread with no repository has none to plan. */}
				{repo ? <PlanToggle on={planMode} onChange={setPlanMode} /> : null}
				<div className="min-w-0 flex-1" />
				<Btn type="submit" size="sm" variant="primary" icon={Waypoints} disabled={!ready}>
					Start thread
				</Btn>
			</div>
		</form>
	);
}

const CoordinatorComposer = memo(function CoordinatorComposer({
	space,
	busy,
	send,
	draft,
	onDraft,
	onNewThread,
	onPending,
	channel,
	unsent,
}: {
	space: Space;
	channel: FeedChannel;
	/** Where its unsent message and files wait while the pane shows another coordinator. */
	unsent?: UnsentDrafts;
	busy: boolean;
	send: UseFlueAgentResult['sendMessage'];
	draft: string;
	onDraft: (text: string) => void;
	onNewThread: () => void;
	onPending: (change: PendingChange) => void;
}) {
	const queryClient = useQueryClient();
	const models = useModels();
	const budget = useQuery({ queryKey: ['budget'], queryFn: () => api.budget(), refetchInterval: SAFETY_NET_MS });
	const blocked = budget.data?.blocked ?? null;
	const draftKey = channel?.id ?? space.id;
	const [notice, setNotice] = useState<string | null>(() => unsent?.get(draftKey)?.notice ?? null);
	const draftRef = useRef(draft);
	useLayoutEffect(() => {
		draftRef.current = draft;
	}, [draft]);
	const attachments = useAttachments({
		initial: unsent?.get(draftKey),
		onLate: (read) => unsent?.giveBack(draftKey, { text: '', ...read }),
	});
	const { addImages, restore } = attachments;
	// Switching layouts can render another copy of the same composer before this one unmounts.
	useLayoutEffect(() => {
		unsent?.keep(draftKey, { text: draft, images: attachments.images, files: attachments.files, notice });
	}, [unsent, draftKey, draft, attachments.images, attachments.files, notice]);
	/** A failed send's message and files, back before anything typed since. */
	const takeBack = useCallback(
		(back: Unsent) => {
			if (back.text) {
				const next = [back.text, draftRef.current].filter(Boolean).join('\n\n');
				draftRef.current = next;
				onDraft(next);
			}
			if (back.images.length || back.files.length) restore(back);
			if (back.notice) setNotice(back.notice);
		},
		[onDraft, restore],
	);
	useLayoutEffect(() => unsent?.show(draftKey, takeBack), [unsent, draftKey, takeBack]);
	const inbox = useInbox(space.id);
	const form = useRef<HTMLFormElement>(null);
	useEffect(() => {
		if (!inbox.length) return;
		const items = takeFromInbox(space.id);
		const drawn = items.flatMap((item) => (item.kind === 'image' ? [item.image] : []));
		if (drawn.length) addImages(drawn);
		// Text from another view (the List's selection) follows what is already typed, so the question goes after it.
		const text = items.flatMap((item) => (item.kind === 'text' ? [item.text] : []));
		if (!text.length) return;
		const next = [draftRef.current.trimEnd(), ...text].filter(Boolean).join('\n\n') + '\n\n';
		draftRef.current = next;
		onDraft(next);
		// Not cancelled on cleanup: taking the items empties the inbox, which reruns this effect before the frame.
		requestAnimationFrame(() => {
			const input = form.current?.querySelector<HTMLElement>('textarea, [contenteditable="true"]');
			input?.focus();
			if (input instanceof HTMLTextAreaElement) input.setSelectionRange(input.value.length, input.value.length);
			else if (input) {
				const selection = window.getSelection();
				selection?.selectAllChildren(input);
				selection?.collapseToEnd();
			}
		});
	}, [inbox, space.id, addImages, onDraft]);
	const [sending, setSending] = useState(false);
	const { view: channels } = useSpaceChannels(space.id);
	const own = channel ? channels.channels.find((item) => item.id === channel.id) : undefined;
	// A channel's coordinator runs on its own model and effort, each following the project's when unset, as the server picks them.
	const choice = {
		model: own?.coordinatorModel ?? space.coordinatorModel ?? models.data?.default ?? '',
		reasoning: own?.coordinatorReasoning ?? space.coordinatorReasoning ?? 'low',
	};
	const model = models.data?.models.find((item) => item.id === unrouted(choice.model));
	const blind = attachments.images.length > 0 && model !== undefined && !model.vision;
	const ready = (draft.trim() || attachments.count > 0) && !blocked && !blind && !sending && !attachments.limitError;
	const edit = useMutation({
		mutationFn: (change: Partial<ModelChoice>) =>
			api.editSpace(space.id, {
				...(change.model !== undefined ? { coordinatorModel: change.model } : {}),
				...(change.reasoning !== undefined ? { coordinatorReasoning: change.reasoning } : {}),
			}),
		onMutate: async (change) => {
			await Promise.all([queryClient.cancelQueries({ queryKey: ['space', space.id] }), queryClient.cancelQueries({ queryKey: ['spaces'] })]);
			const prevSpace = queryClient.getQueryData<Space>(['space', space.id]);
			const prevSpaces = queryClient.getQueryData<{ spaces: Space[] }>(['spaces']);
			const patch = {
				...(change.model !== undefined ? { coordinatorModel: change.model } : {}),
				...(change.reasoning !== undefined ? { coordinatorReasoning: change.reasoning } : {}),
			};
			queryClient.setQueryData<Space>(['space', space.id], (current) => (current ? { ...current, ...patch } : current));
			queryClient.setQueryData<{ spaces: Space[] }>(['spaces'], (current) =>
				current && { ...current, spaces: current.spaces.map((item) => (item.id === space.id ? { ...item, ...patch } : item)) },
			);
			return { prevSpace, prevSpaces };
		},
		onError: (_, __, context) => {
			if (!context) return;
			if (context.prevSpace !== undefined) queryClient.setQueryData(['space', space.id], context.prevSpace);
			if (context.prevSpaces !== undefined) queryClient.setQueryData(['spaces'], context.prevSpaces);
		},
		onSuccess: (updated) => {
			queryClient.setQueryData(['space', space.id], updated);
			queryClient.setQueryData<{ spaces: Space[] }>(['spaces'], (current) =>
				current && { ...current, spaces: current.spaces.map((item) => (item.id === updated.id ? { ...item, ...updated } : item)) },
			);
		},
	});
	const editChannelModel = useMutation({
		mutationFn: ({ id, change }: { id: string; change: { coordinatorModel: string; coordinatorReasoning: ModelChoice['reasoning'] } }) => api.editChannel(space.id, id, change),
		onMutate: async ({ id, change }) => {
			await queryClient.cancelQueries({ queryKey: channelsKey(space.id) });
			const previous = queryClient.getQueryData<SpaceChannels>(channelsKey(space.id));
			queryClient.setQueryData<SpaceChannels>(channelsKey(space.id), (current) =>
				current && { ...current, channels: current.channels.map((item) => (item.id === id ? { ...item, ...change } : item)) },
			);
			return { previous };
		},
		onError: (_, __, context) => {
			if (context?.previous !== undefined) queryClient.setQueryData(channelsKey(space.id), context.previous);
		},
		onSuccess: (saved) => queryClient.setQueryData(channelsKey(space.id), saved),
	});
	const pickModel = (change: Partial<ModelChoice>) => {
		// Picked in a channel, the whole choice becomes that channel's own, so its effort no longer follows the project.
		if (channel) editChannelModel.mutate({ id: channel.id, change: { coordinatorModel: change.model ?? choice.model, coordinatorReasoning: change.reasoning ?? choice.reasoning } });
		else edit.mutate(change);
	};
	const paused = space.state !== 'active';
	const mood = useMascotMood({ busy, waiting: false, stir: draft });
	return (
		<form
			ref={form}
			className="shrink-0 px-4 pt-1 pb-4"
			onSubmit={async (event) => {
				event.preventDefault();
				const text = draft.trim();
				if (!ready) return;
				const taken = attachments.take();
				askToNotify();
				draftRef.current = '';
				onDraft('');
				setNotice(null);
				const count = taken.images.length + taken.files.length;
				const attaching = count === 0 ? undefined : count === 1 ? (taken.files[0]?.name ?? taken.images[0]!.filename) : `${count} files`;
				const command = text.startsWith('/');
				const preparing = Boolean(attaching) || command;
				// Once prepared, Flue echoes the send itself before waiting for admission.
				if (preparing) {
					setSending(true);
					onPending({ text, attaching, ...placeholders(taken) });
				}
				try {
					// Files go to the project's Library, where the coordinator and every thread read them; the message carries what they say.
					// Images too: the coordinator sees them with the message, and hands them on to the threads it starts by name.
					const uploads = [...taken.images.map(imageFile), ...taken.files.map((file) => file.file)];
					const names = uniqueUploadNames(uploads.map((file) => file.name));
					const named = uploads.map((file, index) => file.name === names[index] ? file : new File([file], names[index]!, { type: file.type, lastModified: file.lastModified }));
					const attached = await Promise.all(named.map((file) => api.attachToProject(space.id, file)));
					const images = taken.images.map((image, index) => ({ ...image, filename: names[index]! }));
					// Saved commands are read only for a message that starts with one, so any other goes out without a round trip.
					const saved = command ? await queryClient.fetchQuery({ queryKey: ['commands'], queryFn: api.commands, staleTime: 60_000 }) : { commands: [] };
					const message = withAttachments(expandCommand(text, saved.commands, true), attached, 'project');
					if (preparing) onPending('sent');
					await (images.length ? send(message, { images: deliveredImages(images) }) : send(message));
				} catch (error) {
					// To this composer, or, when the pane moved to another coordinator meanwhile, kept for this one's return.
					const back = { text, ...taken, notice: `Not sent: ${error instanceof Error ? error.message : String(error)}` };
					if (unsent) unsent.giveBack(draftKey, back);
					else takeBack(back);
				} finally {
					if (preparing) {
						onPending(null);
						setSending(false);
					}
				}
			}}
		>
			<div className="composer relative mx-auto flex max-w-[720px] flex-col gap-2 px-3 pt-3 pb-2" {...attachments.dropZone}>
				<Mascot mood={mood} className="absolute right-5 bottom-[calc(100%-1px)]" />
				<AttachmentTray attachments={attachments} />
				<ComposerInput
					value={draft}
					onChange={(text) => { draftRef.current = text; onDraft(text); }}
					onPaste={attachments.onPaste}
					placeholder={
						channel?.archived
							? `#${channel.name} is archived; restore it to message its coordinator`
							: busy
								? 'Add to what the coordinator is doing'
								: channel
									? `Tell #${channel.name}'s coordinator what it needs`
									: `Tell the coordinator what ${space.name} needs`
					}
				/>
				{blocked || notice || attachments.limitError ? (
					<div role={notice ? 'alert' : undefined} className="text-small text-(--bad)">{[blocked ?? notice, attachments.limitError].filter(Boolean).join(' ')}</div>
				) : blind ? (
					<div className="text-small text-(--warn)">{`${model?.name ?? 'This model'} cannot see images. Pick a model marked Vision to send them.`}</div>
				) : attachments.limitError || attachments.notice || paused ? (
					<div className="text-small text-(--warn)">{attachments.limitError ?? attachments.notice ?? `The project is ${space.state}: new threads wait as queued until it is active again.`}</div>
				) : null}
				<div className="flex flex-nowrap items-center gap-1.5">
					<IconBtn icon={Plus} size="sm" label="Start a thread yourself" onClick={onNewThread} />
					<AttachButton attachments={attachments} />
					<ModelPicker value={choice} onChange={pickModel} />
					<div className="flex min-w-0 flex-[1_1_8px] items-center justify-end gap-1.5 overflow-hidden text-micro whitespace-nowrap text-(--text-4) max-sm:invisible">
						{busy ? (
							<>
								<span className="truncate">Send to the coordinator</span>
								<Kbd keys="enter" size="sm" />
							</>
						) : null}
					</div>
					{busy ? <IconBtn icon={Square} variant="secondary" label="Stop the coordinator" onClick={() => void api.stopCoordinator(channel?.id ?? space.id)} /> : null}
					<IconBtn type="submit" icon={ArrowUp} variant="inverse" label="Send message" disabled={!ready} />
				</div>
			</div>
		</form>
	);
});

export type TodoHandoff = { todo: Pick<SpaceTodo, 'id' | 'title'> } & (
	| { state: 'sending' }
	| { state: 'accepted'; submissionId: string }
	| { state: 'failed'; error: string; settlement?: { submissionId: string; outcome: 'failed' | 'aborted' } }
);
const NO_HANDOFFS: TodoHandoff[] = [];

function CoordinatorProgress({ children }: { children: ReactNode }) {
	return (
		<div className="flex min-w-0 items-center gap-2 text-small text-(--text-2)">
			<span aria-hidden className="inline-flex shrink-0"><Spinner size={12} /></span>
			<span className="min-w-0 [overflow-wrap:anywhere]">{children}</span>
		</div>
	);
}

export function ProjectFeed({
	space,
	agent,
	threads,
	starting = false,
	onStartingChange: setStarting,
	handoffs = NO_HANDOFFS,
	canRetryHandoff,
	onRetryHandoff,
	channel = null,
	unsent,
	digest,
	digestAt,
}: {
	space: Space;
	agent: WindowedAgent;
	digest?: ReactNode;
	digestAt?: number;
	channel?: FeedChannel;
	/** Each coordinator's unsent message and files, by its id, kept while the pane shows another. */
	unsent?: UnsentDrafts;
	threads: Session[];
	/** The new thread's form shows at the end of the conversation, in view. */
	starting?: boolean;
	onStartingChange: (starting: boolean) => void;
	handoffs?: TodoHandoff[];
	canRetryHandoff?: (id: string) => boolean;
	onRetryHandoff?: (id: string) => void;
}) {
	const scroller = useRef<HTMLDivElement>(null);
	const [draft, setDraft] = useState(() => unsent?.get(channel?.id ?? space.id)?.text ?? '');
	const busy = agent.status === 'submitted' || agent.status === 'streaming' || handoffs.some((entry) => entry.state === 'accepted');
	const messages = useMemo(() => agent.messages.filter((message) => message.settlement || (message.display === 'visible' && message.role !== 'system')), [agent.messages]);
	const last = messages.at(-1);
	// Digests are feed entries, not submissions. Keep a subsequent conversation below the latest digest.
	const timeline = useMemo(() => {
		if (!digest) return messages;
		const rows: (FlueConversationMessage | null)[] = [...messages];
		let index = messages.findIndex((message) => {
			const at = message.metadata?.startedAt;
			return digestAt && (typeof at === 'number' ? at : Date.parse(String(at))) > digestAt;
		});
		if (index > 0 && messages[index].role === 'assistant' && messages[index - 1].role === 'user') index--;
		rows.splice(index < 0 ? rows.length : index, 0, null);
		return rows;
	}, [messages, digest, digestAt]);
	const lastAssistant = messages.findLast((message) => message.role === 'assistant' && !message.settlement);
	const assistantSettled = lastAssistant?.submissionId && agent.settlements.some((item) => item.submissionId === lastAssistant.submissionId);
	// A queued or joined user message can be after the assistant message Flue is still updating.
	const liveAssistant = busy && lastAssistant && !assistantSettled && (lastAssistant === last || lastAssistant.parts.some(livePart)
		|| (lastAssistant.metadata?.startedAt !== undefined && lastAssistant.metadata.completedAt === undefined && !lastAssistant.metadata.usage)
		|| handoffs.some((entry) => entry.state === 'accepted' && entry.submissionId === lastAssistant.submissionId)) ? lastAssistant : undefined;
	const newThread = useCallback(() => setStarting(true), [setStarting]);
	const answered = useMemo(() => answeredReports(messages, agent.settlements), [messages, agent.settlements]);
	const { view: channels, loaded: channelsLoaded } = useSpaceChannels(space.id);
	const startsIn = channel && !channel.archived ? channel.id : null;
	const suggestionsStarted = useMemo(
		() => startedSuggestions(messages, threads, space.repos, (id) => channelsLoaded && (channels.threads[id] ?? null) === startsIn),
		[messages, threads, space.repos, channels, channelsLoaded, startsIn],
	);
	const joined = useJoinedTodoHandoffs(space.id, messages, agent.settlements, liveAssistant);
	// Every task, not only this project's: a thread moved to another project is not gone.
	const everyTask = useQuery({ queryKey: ['sessions'], queryFn: api.sessions, refetchOnMount: false }).data?.sessions;
	const unconfirmed = useUnconfirmedStarts(space.id, messages, everyTask);
	const faded = useMemo(
		() => aboutDeletedOnly(messages, agent.settlements, answered.carried, threadsLoaded(threads) ? everyTask : undefined, liveAssistant, unconfirmed),
		[messages, agent.settlements, answered.carried, threads, everyTask, liveAssistant, unconfirmed],
	);
	const resolveFile = useThreadFileResolver(space.id, threads);
	const { pending, onPending, rises } = useSends();
	const sendingTodo = handoffs.findLast((entry) => entry.state === 'sending');
	const waiting = handoffs.filter((entry) => entry.state === 'sending' || (entry.state === 'accepted' && !messages.some((message) => message.submissionId === entry.submissionId)));
	let status: string | null = null;
	if (busy) {
		if (liveAssistant && !liveAssistant.parts.some(shownPart)) status = 'The coordinator is thinking';
		else if (!liveAssistant && waiting.length === 0 && last?.role !== 'assistant' && !last?.settlement) status = 'The coordinator is reading';
	}

	const { following, follow } = useFollowLatest(scroller, { reset: space.id });
	const sendMessage = agent.sendMessage;
	const send = useCallback<UseFlueAgentResult['sendMessage']>(
		(...args) => {
			follow();
			return sendMessage(...args);
		},
		[sendMessage, follow],
	);
	const showPending = useCallback(
		(change: PendingChange) => {
			if (change && change !== 'sent') follow();
			onPending(change);
		},
		[onPending, follow],
	);
	useEffect(() => {
		if (starting || sendingTodo) follow();
	}, [starting, sendingTodo, follow]);
	return (
		<ShownChannel.Provider value={channel}>
		<StartedSuggestions.Provider value={suggestionsStarted}>
		<div className="flex min-h-0 min-w-0 flex-1 flex-col">
			<div ref={scroller} className="min-h-0 flex-1 overflow-y-auto px-4 pt-2 pb-2">
				<div className="mx-auto flex max-w-[720px] flex-col gap-5">
					{!digest && messages.length === 0 && !busy && !pending && handoffs.length === 0 && agent.historyReady ? <Welcome space={space} channel={channel} onPick={setDraft} /> : null}
					<OlderTurnsRow older={agent.older} scroller={scroller} following={following} first={messages[0]?.id ?? null} />
					{timeline.map((message) => {
						if (!message) return <Fragment key="project-digests">{digest}</Fragment>;
						if (joined.moved.has(message.id) || answered.superseded.has(message.id)) return null;
						if (message.settlement) {
							return (
								<ActionRow key={message.id} icon={CircleAlert} failed>
									{textOf(message).trim() || `The coordinator ${message.settlement.outcome === 'aborted' ? 'was stopped' : 'failed'}. Send the message again to retry.`}
								</ActionRow>
							);
						}
						if (message.role === 'user') {
							const entry = <UserEntry message={message} threads={threads} composer={space.id} answered={answered.folded.has(message.id)} />;
							if (faded.has(message.id)) return <div key={message.id} title={FADED_TITLE} className={cn('flex flex-col gap-5 empty:hidden', FADED)}>{entry}</div>;
							return rises(message.id, false) ? (
								<div key={message.id} className="in-sent flex flex-col gap-5">
									{entry}
								</div>
							) : (
								<Fragment key={message.id}>{entry}</Fragment>
							);
						}
						return <CoordinatorMessage key={message.id} message={message} live={message === liveAssistant} space={space} threads={threads} unconfirmed={unconfirmed} resolveFile={resolveFile} reports={answered.carried.get(message.id)} before={joined.byReply.get(message.id)} stale={faded.has(message.id)} />;
					})}
					{pending ? <PendingMessage pending={pending} /> : null}
					<div role="status" className={status || waiting.length ? 'flex flex-col gap-2' : 'sr-only'}>
						{waiting.map(({ todo, state }) => (
							<CoordinatorProgress key={todo.id}>
								{state === 'sending' ? `Handing “${todo.title}” to the coordinator` : `Waiting for the coordinator to pick up “${todo.title}”`}
							</CoordinatorProgress>
						))}
						{status ? <CoordinatorProgress>{status}</CoordinatorProgress> : null}
					</div>
					{handoffs.map((entry) => {
						if (entry.state !== 'failed') return null;
						const id = entry.settlement?.submissionId;
						// Flue terminal advisories can carry their submission id only in the signal attributes.
						if (id && messages.some((message) => message.settlement && (message.submissionId ?? message.signal?.attributes?.submissionId) === id)) return null;
						const action = entry.settlement?.outcome === 'aborted' ? 'The coordinator stopped while working on' : entry.settlement ? 'The coordinator failed while working on' : 'Could not hand off';
						return (
							<div key={entry.todo.id} className="flex min-w-0 flex-wrap items-center gap-1">
								<div role="alert" className="min-w-0"><ActionRow icon={CircleAlert} failed>{action} “{entry.todo.title}”{entry.error ? `: ${entry.error}` : '.'}</ActionRow></div>
								{onRetryHandoff ? <Btn size="sm" variant="ghost" disabled={!canRetryHandoff?.(entry.todo.id)} onClick={() => onRetryHandoff(entry.todo.id)}>Try again</Btn> : null}
							</div>
						);
					})}
					{agent.status === 'error' && !messages.some((message) => message.settlement) ? (
						<ActionRow icon={CircleAlert} failed>
							{agent.error?.message ? `The coordinator failed: ${agent.error.message}` : 'The coordinator failed. Send the message again.'}
						</ActionRow>
					) : null}
					{starting ? <NewThreadForm space={space} kept={unsent?.newThread} onDone={() => setStarting(false)} /> : null}
				</div>
				<JumpToLatest show={!following} live={busy || Boolean(sendingTodo) || Boolean(pending)} onJump={follow} />
			</div>
			<CoordinatorComposer space={space} channel={channel} unsent={unsent} busy={busy} send={send} draft={draft} onDraft={setDraft} onNewThread={newThread} onPending={showPending} />
		</div>
		</StartedSuggestions.Provider>
		</ShownChannel.Provider>
	);
}
