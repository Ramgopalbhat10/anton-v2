/*
 * This oracle owns how a long conversation is cut into pages of whole turns: the window it opens at (`latestTurns`),
 * the older pages read while scrolling up (`turnsBefore`), the window read again after a dropped connection
 * (`turnsFrom`), and the `turns` query count (`turnsParam`), all in `src/core/conversation-window.ts`.
 *
 * ```ts
 * latestTurns(history, 3) // → the latest 3 turns whole; window.before = the id of their first message
 * latestTurns(history, 10) // → the whole history, window.before = null, when it has no more than 10 turns
 * turnsBefore(history, before, 2) // → the 2 turns before `before`, ending right before it; null when it is gone
 * turnsFrom(history, 'joined', 10) // → from its host turn on, when that input has since settled as a join
 * turnsParam('9999') // → 50; turnsParam('2.5') → null
 * ```
 *
 * Where does a turn start? At a message you sent, but not at one that joined a reply already under way: that one
 * belongs to the reply's turn. Flue marks a join only by a settlement whose `answeredBySubmissionId` names another
 * submission (older snapshots set `joined: true`), so an input that has not settled yet starts a turn of its own,
 * and moves into its host's turn once it settles, after a client may already hold it as a cursor.
 *
 * Three parts decide every answer. The turn starts: each `user` message that has not joined. The cut: the `n`-th
 * last turn start before an end, or the first message when no more than `n` turns come before that end, so whatever
 * precedes the first turn (a system advisory, an input whose host was compacted away) goes with the oldest turn
 * instead of making a page with no turn in it. The cursor: a page's `before` is the id of its first message, or
 * null when the page reaches the start.
 *
 * The window: for every history and `n`, `latestTurns` keeps the messages from the cut on, with its cursor, the
 * history's length, and every other field of the snapshot whole. Paging: for every message `m` and `k`,
 * `turnsBefore(m, k)` is the messages from the cut before `m` up to `m`, with its cursor and the snapshot's
 * incarnation (null when it has none), and null for an id the history does not hold; reading back page by page from
 * the window's cursor gives every message once, in order. Re-reading: for every message `m`, `turnsFrom(m, n)` starts
 * at `m`, or at the first message left of its host turn (an advisory never opens one) when that comes before `m` and
 * `m` is an input that has since settled as a join, and for an id
 * the history does not hold, it is the window. The count: a `turns` query is a whole number from 1, capped at 50,
 * or null.
 *
 * Histories are generated turn by turn: replies, joins anywhere in a reply (settled, settled short of a reply with
 * an advisory of their own, not settled yet, or flagged the legacy way), advisories, settlements that answer
 * themselves, carry no link, or are missing, a preamble before the first turn, and a first turn whose opening message
 * was compacted away, so that its first reply, or nothing before a join, is what is left of the host turn. The model finds the turn starts front to back from the settlement index and cuts by counting them;
 * it never scans back as production does. Each driver calls its function at every message and at an id the history
 * does not hold, and the check compares every answer whole.
 *
 * Limits: every message you send carries a submission id, and a join's host is a turn you sent, so a user message
 * without one, or a join answered by another join, is never generated. A message's `purpose` is not read: a
 * user-role message starts a turn whatever its purpose, Flue's `dispatch` inputs included.
 */
import fc from 'fast-check';
import { differs, type Observation, type OracleLaw, oracleProperty, pass, violation } from '@tanstack/oracles';
import { latestTurns, turnsBefore, turnsFrom, turnsParam } from '../src/core/conversation-window.ts';

type Message = { id: string; role: 'user' | 'assistant' | 'system'; submissionId?: string; joined?: true };
type Settlement = { submissionId: string; answeredBySubmissionId?: string };
type Snapshot = { v: 1; conversationId: string; offset: string; incarnation?: string; messages: Message[]; settlements: Settlement[] };

type Join = { after: number; link: 'settled' | 'short' | 'pending' | 'flag' };
type Turn = { replies: number; joins: Join[]; advisory: boolean; settlement: 'self' | 'unlinked' | 'none' };
type History = { preamble: Array<'system' | 'assistant' | 'orphan'>; compacted: boolean; turns: Turn[]; n: number; k: number; incarnation: boolean };
type Plan = { snapshot: Snapshot; n: number; k: number };
type Expected = Array<[checkpoint: string, value: unknown]>;

const SOURCE = 'Source: src/core/conversation-window.ts';
const GONE = 'gone';
/** The host a join whose host was compacted away still names. */
const COMPACTED = 'compacted';

// Histories. A join sits after `after` of its host's replies (clamped to how many there are); a settled one is linked
// by its settlement (a short one also has the advisory Flue appends when an input settles short of a reply), a
// pending one has none yet, and a flagged one carries the legacy `joined: true`. `compacted` drops the first turn's
// opening message.
const join = fc.record({ after: fc.integer({ min: 0, max: 2 }), link: fc.constantFrom('settled' as const, 'short' as const, 'pending' as const, 'flag' as const) });
const turn = fc.record({
	replies: fc.integer({ min: 0, max: 2 }),
	joins: fc.array(join, { maxLength: 2 }),
	advisory: fc.boolean(),
	settlement: fc.constantFrom('self' as const, 'unlinked' as const, 'none' as const),
});
const conversation = fc.record({
	preamble: fc.array(fc.constantFrom('system' as const, 'assistant' as const, 'orphan' as const), { maxLength: 2 }),
	compacted: fc.boolean(),
	turns: fc.array(turn, { maxLength: 6 }),
	n: fc.integer({ min: 1, max: 24 }),
	k: fc.integer({ min: 1, max: 24 }),
	incarnation: fc.boolean(),
});

function resolve(history: History): Plan {
	const messages: Message[] = [];
	const settlements: Settlement[] = [];
	const id = () => `m${messages.length}`;
	history.preamble.forEach((kind, index) => {
		if (kind !== 'orphan') return messages.push({ id: id(), role: kind });
		messages.push({ id: id(), role: 'user', submissionId: `p${index}` });
		settlements.push({ submissionId: `p${index}`, answeredBySubmissionId: COMPACTED });
	});
	history.turns.forEach((turn, index) => {
		const host = `s${index}`;
		if (!(history.compacted && index === 0)) messages.push({ id: id(), role: 'user', submissionId: host });
		for (let reply = 0; reply <= turn.replies; reply++) {
			turn.joins.forEach((joined, at) => {
				if (Math.min(joined.after, turn.replies) !== reply) return;
				const submissionId = `${host}j${at}`;
				messages.push({ id: id(), role: 'user', submissionId, ...(joined.link === 'flag' ? { joined: true as const } : {}) });
				if (joined.link === 'settled' || joined.link === 'short') settlements.push({ submissionId, answeredBySubmissionId: host });
				if (joined.link === 'short') messages.push({ id: id(), role: 'system', submissionId });
			});
			if (reply < turn.replies) messages.push({ id: id(), role: 'assistant', submissionId: host });
		}
		if (turn.advisory) messages.push({ id: id(), role: 'system', submissionId: host });
		if (turn.settlement === 'self') settlements.push({ submissionId: host, answeredBySubmissionId: host });
		if (turn.settlement === 'unlinked') settlements.push({ submissionId: host });
	});
	const snapshot: Snapshot = { v: 1, conversationId: 'c', offset: '0000_0042', ...(history.incarnation ? { incarnation: 'inc-1' } : {}), messages, settlements };
	return { snapshot, n: history.n, k: history.k };
}

// The model.

/** A user message starts a turn unless it joined: its settlement names another submission, or it has the legacy flag. */
function turnStarts({ messages, settlements }: Snapshot): number[] {
	const joined = new Set(settlements.filter((entry) => entry.answeredBySubmissionId !== undefined && entry.answeredBySubmissionId !== entry.submissionId).map((entry) => entry.submissionId));
	return messages.flatMap((message, index) => message.role === 'user' && message.joined !== true && !(message.submissionId !== undefined && joined.has(message.submissionId)) ? [index] : []);
}

/** The cut before `end`: the `turns`-th last turn start before it, or the first message when no more turns precede it. */
function cut(starts: number[], end: number, turns: number): number {
	const before = starts.filter((start) => start < end);
	return before.length <= turns ? 0 : before[before.length - turns];
}

/**
 * Where a re-read at `anchor` starts: when it is an input settled as a join, the first message left of its host turn
 * if that comes first. An advisory closes a turn, never opens it.
 */
function rereadStart({ messages, settlements }: Snapshot, anchor: number): number {
	const { role, submissionId } = messages[anchor];
	const host = settlements.find((entry) => entry.submissionId === submissionId)?.answeredBySubmissionId;
	if (role !== 'user' || host === undefined || host === submissionId) return anchor;
	const hostTurn = messages.flatMap((message, index) => message.submissionId === host && message.role !== 'system' ? [index] : []);
	return hostTurn.length > 0 && hostTurn[0] < anchor ? hostTurn[0] : anchor;
}

const ids = (messages: ReadonlyArray<{ id: string }>) => messages.map((message) => message.id);

/** A window as a caller reads it: its messages, its cursor and count, and the rest of the snapshot. */
function windowFrom(snapshot: Snapshot, start: number) {
	const { messages, ...rest } = snapshot;
	return { messages: ids(messages.slice(start)), window: { before: start > 0 ? messages[start].id : null, total: messages.length }, rest };
}

// Drivers: each calls one production function and records its whole answer, or the error it threw.

function attempt(observe: (checkpoint: string, value: unknown) => void, checkpoint: string, answer: () => unknown) {
	try {
		observe(checkpoint, answer());
	} catch (error) {
		observe(checkpoint, { threw: String(error) });
	}
}

function readWindow(window: { messages: Message[]; window: unknown }) {
	const { messages, window: info, ...rest } = window;
	return { messages: ids(messages), window: info, rest };
}

/** Page by page back from the window's cursor, as the thread does while scrolling up; the messages read, oldest first. */
function readBack({ snapshot, n, k }: Plan): string[] {
	const window = latestTurns(snapshot, n);
	const pages = [ids(window.messages)];
	let cursor = window.window.before;
	for (let read = 0; cursor !== null; read++) {
		if (read > snapshot.messages.length) throw new Error('older pages never reach the start');
		const page = turnsBefore(snapshot, cursor, k);
		if (!page) throw new Error(`the cursor ${cursor} was refused`);
		pages.unshift(ids(page.messages));
		cursor = page.before;
	}
	return pages.flat();
}

/** Every answer the model predicts, exactly once each, and nothing else. */
function compare<TPlan>(law: string) {
	return (_plan: TPlan, observations: ReadonlyArray<Observation>, expected: Expected) => {
		for (const [checkpoint, value] of expected) {
			const seen = observations.filter((observation) => observation.checkpoint === checkpoint).map((observation) => observation.value);
			const verdict = differs(checkpoint, law, seen, [value]);
			if (verdict) return verdict;
		}
		const predicted = new Set(expected.map(([checkpoint]) => checkpoint));
		const extra = observations.find((observation) => !predicted.has(observation.checkpoint));
		return extra ? violation(extra.checkpoint, 'an answer the law does not predict', law) : pass;
	};
}

/** Replaces the value at one checkpoint, for a calibration. */
function corruptAt(trace: ReadonlyArray<Observation>, checkpoint: string, change: (value: any) => unknown): ReadonlyArray<Observation> | undefined {
	if (!trace.some((observation) => observation.checkpoint === checkpoint)) return undefined;
	return trace.map((observation) => (observation.checkpoint === checkpoint ? { checkpoint, value: change(observation.value) } : observation));
}

// Reach: the situations where a cut is easy to get wrong, read off the plan.

const STATES = {
	fewer: 'fewer turns than the window',
	exactAfterPreamble: 'exactly the window’s turns after a preamble',
	more: 'more turns than the window',
	joinInOldest: 'a settled join inside the oldest kept turn',
	pending: 'a join that has not settled',
	flag: 'a join with the legacy flag',
	orphan: 'a join whose host is gone',
	pageAfterPreamble: 'exactly a page’s turns before a cursor, after a preamble',
	cursorAtJoin: 'a cursor at a settled join',
	rereadAtJoin: 'a re-read at a settled join',
	openingGone: 'a re-read at a join whose host turn lost its opening message',
	nothingBefore: 'a re-read at a join with nothing of its host turn before it',
	advisoryOfJoin: 'a re-read at the advisory of a joined input',
} as const;

function reached({ snapshot, n, k }: Plan): string[] {
	const { messages, settlements } = snapshot;
	const starts = turnStarts(snapshot);
	const settledJoins = messages.flatMap((message, index) => message.role === 'user' && rereadStart(snapshot, index) < index ? [index] : []);
	const states: string[] = [];
	if (starts.length < n) states.push(STATES.fewer);
	if (starts.length > n) states.push(STATES.more);
	if (starts.length === n && starts[0] > 0) states.push(STATES.exactAfterPreamble);
	const oldest = cut(starts, messages.length, n);
	if (starts.length > n && settledJoins.some((index) => index > oldest && !starts.some((start) => start > oldest && start < index))) states.push(STATES.joinInOldest);
	if (messages.some((message) => message.submissionId?.includes('j') && message.joined !== true && !settlements.some((entry) => entry.submissionId === message.submissionId))) states.push(STATES.pending);
	if (messages.some((message) => message.joined === true)) states.push(STATES.flag);
	if (settlements.some((entry) => entry.answeredBySubmissionId === COMPACTED)) states.push(STATES.orphan);
	if (starts[0] > 0 && messages.some((_, end) => starts.filter((start) => start < end).length === k)) states.push(STATES.pageAfterPreamble);
	if (settledJoins.length > 0) states.push(STATES.cursorAtJoin, STATES.rereadAtJoin);
	const hostOf = (message: Message) => settlements.find((entry) => entry.submissionId === message.submissionId && entry.answeredBySubmissionId !== message.submissionId)?.answeredBySubmissionId;
	const opened = (host: string) => messages.some((message) => message.role === 'user' && message.submissionId === host);
	const joins = messages.flatMap((message, index) => (message.role === 'user' && hostOf(message) ? [{ index, host: hostOf(message)! }] : []));
	if (joins.some(({ index, host }) => !opened(host) && messages.findIndex((message) => message.submissionId === host) < index)) states.push(STATES.openingGone);
	if (joins.some(({ index, host }) => host !== COMPACTED && !messages.slice(0, index).some((message) => message.submissionId === host))) states.push(STATES.nothingBefore);
	if (messages.some((message) => message.role === 'system' && message.submissionId !== undefined && hostOf(message) !== undefined)) states.push(STATES.advisoryOfJoin);
	return states;
}

const plain: Turn = { replies: 1, joins: [], advisory: false, settlement: 'self' };
const constructed = [
	{
		name: 'a system advisory, then exactly n turns',
		enters: [STATES.exactAfterPreamble, STATES.pageAfterPreamble],
		build: (base: History): History => ({ ...base, preamble: ['system'], compacted: false, turns: [plain, plain], n: 2, k: 2 }),
	},
	{
		name: 'a settled join in the oldest kept turn',
		enters: [STATES.more, STATES.joinInOldest, STATES.cursorAtJoin, STATES.rereadAtJoin],
		build: (base: History): History => ({ ...base, preamble: [], compacted: false, turns: [plain, { ...plain, replies: 2, joins: [{ after: 1, link: 'settled' }] }, plain], n: 2, k: 1 }),
	},
	{
		name: 'a join that has not settled',
		enters: [STATES.pending, STATES.more],
		build: (base: History): History => ({ ...base, compacted: false, turns: [{ ...plain, joins: [{ after: 1, link: 'pending' }] }, plain], n: 1, k: 1 }),
	},
	{
		name: 'a join with the legacy flag',
		enters: [STATES.flag, STATES.more],
		build: (base: History): History => ({ ...base, compacted: false, turns: [{ ...plain, joins: [{ after: 0, link: 'flag' }] }, plain], n: 1, k: 1 }),
	},
	{
		name: 'a join whose host was compacted away',
		enters: [STATES.orphan, STATES.fewer],
		build: (base: History): History => ({ ...base, preamble: ['orphan'], compacted: false, turns: [plain], n: 3, k: 3 }),
	},
	{
		name: 'a join in a turn that lost its opening message',
		enters: [STATES.openingGone],
		build: (base: History): History => ({ ...base, preamble: [], compacted: true, turns: [{ ...plain, replies: 2, joins: [{ after: 1, link: 'settled' }], advisory: true }, plain], n: 1, k: 1 }),
	},
	{
		name: 'a join before anything left of its host turn',
		enters: [STATES.nothingBefore],
		build: (base: History): History => ({ ...base, preamble: [], compacted: true, turns: [{ ...plain, joins: [{ after: 0, link: 'settled' }] }, plain], n: 1, k: 1 }),
	},
	{
		name: 'a joined input that settled short of a reply',
		enters: [STATES.advisoryOfJoin],
		build: (base: History): History => ({ ...base, compacted: false, turns: [{ ...plain, joins: [{ after: 1, link: 'short' }] }, plain], n: 1, k: 1 }),
	},
];
/** A law's histories: the states it needs, each entered by a constructed history, and the rest only counted. */
const histories = (states: string[]) => ({
	arbitrary: conversation,
	states,
	measured: Object.values(STATES).filter((state) => !states.includes(state)),
	runs: 100,
	fixedSeeds: [1],
	constructed: constructed
		.map((history) => ({ ...history, enters: history.enters.filter((state) => states.includes(state)) }))
		.filter((history) => history.enters.length > 0),
});
/** The join in 'a settled join in the oldest kept turn': m0 m1 are turn 0, m2 m3 begin turn 1, and m4 joins it. */
const JOINED = 'm4';

const windowLaw: OracleLaw = {
	statement:
		'For every history and n ≥ 1, latestTurns(history, n) keeps the messages from the cut on (the n-th last turn start, or the first message when the history has no more than n turns), with window.before the id of its first message (null when that is the first), window.total the length of the history, and every other field of the snapshot whole.',
	authority: `${SOURCE}: latestTurns ("The snapshot with only its latest \`turns\` turns, and where the rest begins. Everything else in it, settlements included, is kept whole."), turnStart ("0 when there are no more turns than that"), and the module comment (a joined message belongs to its reply's turn). tests/conversation-window.test.ts: "a conversation shorter than the window is sent whole, with nothing before it".`,
	limits: 'Snapshots as Flue builds them: one settlement per submission, every message you send tracked by a submission. The message parts are not generated; the cut never reads them.',
};

oracleProperty<History, Expected, Plan>({
	id: 'conversation-window/window',
	law: windowLaw,
	owns: ['src/core/conversation-window.ts#latestTurns'],
	histories: histories([STATES.fewer, STATES.more, STATES.exactAfterPreamble, STATES.joinInOldest, STATES.pending, STATES.flag, STATES.orphan]),
	resolve,
	model: ({ snapshot, n }) => [['window', windowFrom(snapshot, cut(turnStarts(snapshot), snapshot.messages.length, n))]],
	reached,
	driver: ({ snapshot, n }, observe) => attempt(observe, 'window', () => readWindow(latestTurns(snapshot, n))),
	check: compare<Plan>('window'),
	calibrations: [
		{
			name: 'a window that leaves out the start of its oldest turn',
			law: 'window',
			history: { constructed: 'a settled join in the oldest kept turn' },
			corrupt: (trace) => corruptAt(trace, 'window', (value) => ({ ...value, messages: value.messages.slice(1) })),
		},
	],
});

const pagingLaw: OracleLaw = {
	statement:
		'For every history, message m in it and k ≥ 1, turnsBefore(history, m, k) is the messages from the cut before m (its k-th last turn start, or the first message when no more than k turns precede m) up to and not including m, with before the id of its first message (null when that is the first) and the snapshot’s incarnation (null when it has none); for an id the history does not hold it is null. Reading back from the window’s cursor page by page gives every message once, in order.',
	authority: `${SOURCE}: turnsBefore ("The \`turns\` turns before the message \`before\`, or null when that message is gone"), turnStart ("0 when there are no more turns than that"). tests/conversation-window.test.ts: "older pages walk back turn by turn, never starting at a message that joined a reply" ("Every message once, in order").`,
	limits: 'As for the window. A cursor is always an id the history holds, or one it does not; the conversation does not change between pages here.',
};

oracleProperty<History, Expected, Plan>({
	id: 'conversation-window/paging',
	law: pagingLaw,
	owns: ['src/core/conversation-window.ts#turnsBefore'],
	histories: histories([STATES.pageAfterPreamble, STATES.cursorAtJoin, STATES.more]),
	resolve,
	model: ({ snapshot, k }) => {
		const starts = turnStarts(snapshot);
		const { messages } = snapshot;
		const pages: Expected = messages.map((message, end) => {
			const start = cut(starts, end, k);
			return [`before ${message.id}`, { messages: ids(messages.slice(start, end)), before: start > 0 ? messages[start].id : null, incarnation: snapshot.incarnation ?? null }];
		});
		return [...pages, [`before ${GONE}`, null], ['read back', ids(messages)]];
	},
	reached,
	driver: (plan, observe) => {
		for (const message of plan.snapshot.messages) {
			attempt(observe, `before ${message.id}`, () => {
				const page = turnsBefore(plan.snapshot, message.id, plan.k);
				return page && { messages: ids(page.messages), before: page.before, incarnation: page.incarnation };
			});
		}
		attempt(observe, `before ${GONE}`, () => turnsBefore(plan.snapshot, GONE, plan.k));
		attempt(observe, 'read back', () => readBack(plan));
	},
	check: compare<Plan>('paging'),
	calibrations: [
		{
			name: 'reading back skips a message',
			law: 'paging',
			history: { constructed: 'a settled join in the oldest kept turn' },
			corrupt: (trace) => corruptAt(trace, 'read back', (value: string[]) => value.filter((_, index) => index !== 1)),
		},
	],
});

const rereadLaw: OracleLaw = {
	statement:
		'For every history, message m in it and n ≥ 1, turnsFrom(history, m, n) keeps the messages from m on, or, when m is an input whose settlement names another turn as its host, from the first message left of that turn (an advisory never opens one) if it comes before m, with window.before the id of its first message (null when that is the first), window.total the length of the history, and every other field of the snapshot whole; for an id the history does not hold, it is latestTurns(history, n).',
	authority: `${SOURCE}: turnsFrom ("The snapshot from the message \`from\` on ... If that input has since settled as a join, include its host turn too. When the message is gone, take the latest \`turns\` turns."). tests/conversation-window.test.ts: "a re-read starting at an input that has since joined includes its host turn".`,
	limits: 'As for the window. A join whose host is no longer in the history re-reads from the join itself.',
};

oracleProperty<History, Expected, Plan>({
	id: 'conversation-window/re-read',
	law: rereadLaw,
	owns: ['src/core/conversation-window.ts#turnsFrom'],
	histories: histories([STATES.rereadAtJoin, STATES.orphan, STATES.pending, STATES.flag, STATES.openingGone, STATES.nothingBefore, STATES.advisoryOfJoin]),
	resolve,
	model: ({ snapshot, n }) => {
		const rereads: Expected = snapshot.messages.map((message, anchor) => [`from ${message.id}`, windowFrom(snapshot, rereadStart(snapshot, anchor))]);
		return [...rereads, [`from ${GONE}`, windowFrom(snapshot, cut(turnStarts(snapshot), snapshot.messages.length, n))]];
	},
	reached,
	driver: ({ snapshot, n }, observe) => {
		for (const { id } of [...snapshot.messages, { id: GONE }]) attempt(observe, `from ${id}`, () => readWindow(turnsFrom(snapshot, id, n)));
	},
	check: compare<Plan>('re-read'),
	calibrations: [
		{
			name: 'a re-read at a settled join that leaves out its host turn',
			law: 're-read',
			history: { constructed: 'a settled join in the oldest kept turn' },
			corrupt: (trace) => corruptAt(trace, `from ${JOINED}`, (value) => ({ ...value, messages: value.messages.slice(value.messages.indexOf(JOINED)) })),
		},
	],
});

// The count. Query text is drawn mostly from digits and the characters a count is easily mistaken with.
const query = fc.record({
	text: fc.option(fc.oneof(fc.string({ unit: fc.constantFrom('0', '1', '2', '5', '7', '9', '-', '+', '.', 'e', ' ', '٣', 'x'), maxLength: 25 }), fc.string({ unit: 'binary' })), { nil: null }),
});
type Query = { text: string | null };

const COUNT = { capped: 'a count above the cap', smallest: 'the smallest count', zero: 'zero', notWhole: 'not a whole number', leadingZeros: 'leading zeros' } as const;

/** The count a query asks for, read digit by digit: null unless only ASCII digits, and from 1; at most 50. */
function count(text: string | null): number | null {
	if (text === null || text === '' || [...text].some((character) => character < '0' || character > '9')) return null;
	const value = BigInt(text);
	return value === 0n ? null : value > 50n ? 50 : Number(value);
}

oracleProperty<Query, Expected, Query>({
	id: 'conversation-window/turns-count',
	law: {
		statement: 'For every query text (or none), turnsParam(text) is null unless the text is one or more ASCII digits with a value of at least 1, and otherwise that value, capped at 50.',
		authority: `${SOURCE}: turnsParam ("A count of turns from a query: a whole number from 1 to the cap, or null"), MAX_WINDOW_TURNS = 50. tests/conversation-window.test.ts: "turns must be a whole number from 1, capped".`,
		limits: 'None beyond the strings generated: digits and look-alikes up to 25 characters, and any string without lone surrogates.',
	},
	owns: ['src/core/conversation-window.ts#turnsParam'],
	histories: {
		arbitrary: query,
		states: Object.values(COUNT),
		runs: 200,
		fixedSeeds: [1],
		constructed: [
			{ name: 'far above the cap', enters: [COUNT.capped], build: (): Query => ({ text: '99999999999999999999' }) },
			{ name: 'one', enters: [COUNT.smallest], build: (): Query => ({ text: '1' }) },
			{ name: 'zero', enters: [COUNT.zero, COUNT.leadingZeros], build: (): Query => ({ text: '000' }) },
			{ name: 'a fraction', enters: [COUNT.notWhole], build: (): Query => ({ text: '2.5' }) },
			{ name: 'leading zeros', enters: [COUNT.leadingZeros], build: (): Query => ({ text: '007' }) },
		],
	},
	model: ({ text }) => [['count', count(text)]],
	reached: ({ text }) => {
		const value = count(text);
		const states: string[] = [];
		if (text !== null && /^[0-9]+$/.test(text) && BigInt(text) > 50n) states.push(COUNT.capped);
		if (value === 1) states.push(COUNT.smallest);
		if (text !== null && /^0+$/.test(text)) states.push(COUNT.zero);
		if (text !== null && text !== '' && value === null && !/^0+$/.test(text)) states.push(COUNT.notWhole);
		if (text !== null && /^0+[0-9]/.test(text)) states.push(COUNT.leadingZeros);
		return states;
	},
	driver: ({ text }, observe) => attempt(observe, 'count', () => turnsParam(text ?? undefined)),
	check: compare<Query>('turns count'),
	calibrations: [{ name: 'no cap', law: 'turns count', history: { constructed: 'far above the cap' }, corrupt: (trace) => corruptAt(trace, 'count', () => 99) }],
});
