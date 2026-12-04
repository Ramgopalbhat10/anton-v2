import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { sqlite } from '@flue/runtime/node';
import type {
	AgentSubmission,
	AgentSubmissionStore,
	AttachmentStore,
	ConversationStreamStore,
	GetAttachmentInput,
	PersistenceAdapter,
	PersistenceStores,
	PutAttachmentInput,
} from '@flue/runtime/adapter';
import { parseSessionStorageKey } from '@flue/runtime/adapter';
import { config } from '../config.ts';
import { INCOGNITO_PREFIX } from '../core/incognito.ts';

/**
 * Incognito ids (`inco_…`) go to a second, in-memory database, so their conversations are never written to disk.
 * Every Flue key that carries the instance id contains the prefix, which is how each store picks a side.
 */
const durable = sqlite(path.join(config.dataDir, 'flue.db'));
// Shared cache, so this handle sees the adapter's database and can purge an incognito chat when its window closes.
const EPHEMERAL_URI = 'file:anton-incognito?mode=memory&cache=shared';
const ephemeral = sqlite(EPHEMERAL_URI);
const ephemeralSql = new DatabaseSync(EPHEMERAL_URI);

const ephemeralKey = (value: string): boolean => value.includes(INCOGNITO_PREFIX);

/** Learned at admission, probed once after. */
type Side = 'durable' | 'ephemeral';

function routeSubmissions(disk: AgentSubmissionStore, mem: AgentSubmissionStore): AgentSubmissionStore {
	const known = new Map<string, Side>();
	const remember = (id: string, side: Side) => {
		if (!known.has(id) && known.size >= 2000) known.delete(known.keys().next().value!);
		known.set(id, side);
	};
	const sideOf = (submission: AgentSubmission | null): Side => {
		if (!submission) return 'durable';
		const instance = parseSessionStorageKey(submission.sessionKey)?.instanceId;
		return instance && ephemeralKey(instance) ? 'ephemeral' : 'durable';
	};
	const pick = async (submissionId: string): Promise<AgentSubmissionStore> => {
		const hit = known.get(submissionId);
		if (hit) return hit === 'ephemeral' ? mem : disk;
		const found = await mem.getSubmission(submissionId);
		const side = sideOf(found);
		remember(submissionId, side);
		return side === 'ephemeral' ? mem : disk;
	};
	const bySessionKey = (sessionKey: string): AgentSubmissionStore => {
		const instance = parseSessionStorageKey(sessionKey)?.instanceId;
		return instance && ephemeralKey(instance) ? mem : disk;
	};
	/** A session's rows all live on one side, so per-session order is untouched. */
	const merged = (left: AgentSubmission[], right: AgentSubmission[]): AgentSubmission[] =>
		[...left, ...right].sort((a, b) => a.acceptedAt - b.acceptedAt || a.submissionId.localeCompare(b.submissionId));
	const byInput = (input: { id: string }): AgentSubmissionStore => (ephemeralKey(input.id) ? mem : disk);
	return {
		async getSubmission(submissionId) {
			const hit = known.get(submissionId);
			if (hit) return hit === 'ephemeral' ? mem.getSubmission(submissionId) : disk.getSubmission(submissionId);
			const [ephemeralFound, durableFound] = await Promise.all([mem.getSubmission(submissionId), disk.getSubmission(submissionId)]);
			const found = ephemeralFound ?? durableFound;
			if (found) remember(submissionId, sideOf(found));
			return found;
		},
		async hasUnsettledSubmissions() {
			const [hasMem, hasDisk] = await Promise.all([mem.hasUnsettledSubmissions(), disk.hasUnsettledSubmissions()]);
			return hasMem || hasDisk;
		},
		async listRunnableSubmissions() {
			const [left, right] = await Promise.all([mem.listRunnableSubmissions(), disk.listRunnableSubmissions()]);
			return merged(left, right);
		},
		async listUnreadySubmissions() {
			const [left, right] = await Promise.all([mem.listUnreadySubmissions(), disk.listUnreadySubmissions()]);
			return merged(left, right);
		},
		async listRunningSubmissions() {
			const [left, right] = await Promise.all([mem.listRunningSubmissions(), disk.listRunningSubmissions()]);
			return merged(left, right);
		},
		async listPendingSubmissionSettlements() {
			const [left, right] = await Promise.all([mem.listPendingSubmissionSettlements(), disk.listPendingSubmissionSettlements()]);
			return [...left, ...right];
		},
		async replaceSubmissionAttempt(attempt, nextAttemptId, lease) {
			return (await pick(attempt.submissionId)).replaceSubmissionAttempt(attempt, nextAttemptId, lease);
		},
		async admitDispatch(input) {
			const store = byInput(input);
			const admission = await store.admitDispatch(input);
			if (admission.kind === 'submission') remember(admission.submission.submissionId, store === mem ? 'ephemeral' : 'durable');
			return admission;
		},
		async admitDirect(input) {
			const store = byInput(input);
			const submission = await store.admitDirect(input);
			remember(submission.submissionId, store === mem ? 'ephemeral' : 'durable');
			return submission;
		},
		async markSubmissionCanonicalReady(submissionId) {
			return (await pick(submissionId)).markSubmissionCanonicalReady(submissionId);
		},
		async settleQueuedSubmission(submissionId, outcome, error) {
			return (await pick(submissionId)).settleQueuedSubmission(submissionId, outcome, error);
		},
		async claimSubmission(claim) {
			return (await pick(claim.submissionId)).claimSubmission(claim);
		},
		async markSubmissionInputApplied(attempt, durability) {
			return (await pick(attempt.submissionId)).markSubmissionInputApplied(attempt, durability);
		},
		async requestSessionAbort(sessionKey) {
			return bySessionKey(sessionKey).requestSessionAbort(sessionKey);
		},
		async requeueSubmission(attempt) {
			return (await pick(attempt.submissionId)).requeueSubmission(attempt);
		},
		async reserveSubmissionSettlement(attempt, settlement) {
			return (await pick(attempt.submissionId)).reserveSubmissionSettlement(attempt, settlement);
		},
		async finalizeSubmissionSettlement(attempt, recordId, options) {
			return (await pick(attempt.submissionId)).finalizeSubmissionSettlement(attempt, recordId, options);
		},
		async completeSubmission(attempt) {
			return (await pick(attempt.submissionId)).completeSubmission(attempt);
		},
		async failSubmission(attempt, error) {
			return (await pick(attempt.submissionId)).failSubmission(attempt, error);
		},
		async claimJoinableSubmissions(host, agentName) {
			return (await pick(host.submissionId)).claimJoinableSubmissions(host, agentName);
		},
		async finalizeJoinedSubmission(host, submissionId) {
			return (await pick(host.submissionId)).finalizeJoinedSubmission(host, submissionId);
		},
		async revertJoiningSubmission(host, submissionId) {
			return (await pick(host.submissionId)).revertJoiningSubmission(host, submissionId);
		},
		async listJoinedSubmissions(hostSubmissionId) {
			return (await pick(hostSubmissionId)).listJoinedSubmissions(hostSubmissionId);
		},
		async renewLeases(ownerId, submissionIds) {
			const groups = new Map<AgentSubmissionStore, string[]>();
			const stores = await Promise.all(submissionIds.map((id) => pick(id)));
			submissionIds.forEach((id, index) => {
				const store = stores[index]!;
				const list = groups.get(store);
				if (list) list.push(id);
				else groups.set(store, [id]);
			});
			await Promise.all([...groups].map(([store, ids]) => store.renewLeases(ownerId, ids)));
		},
		async listExpiredSubmissions() {
			const [left, right] = await Promise.all([mem.listExpiredSubmissions(), disk.listExpiredSubmissions()]);
			return merged(left, right);
		},
	};
}

function routeStreams(disk: ConversationStreamStore, mem: ConversationStreamStore): ConversationStreamStore {
	const pick = (path: string): ConversationStreamStore => (ephemeralKey(path) ? mem : disk);
	return {
		createStream: (p, identity) => pick(p).createStream(p, identity),
		acquireProducer: (p, producerId) => pick(p).acquireProducer(p, producerId),
		append: (input) => pick(input.path).append(input),
		read: (p, options) => pick(p).read(p, options),
		getMeta: (p) => pick(p).getMeta(p),
		subscribe: (p, listener) => pick(p).subscribe(p, listener),
		putFoldCheckpoint: (p, checkpoint) => pick(p).putFoldCheckpoint?.(p, checkpoint) ?? Promise.resolve(),
		getFoldCheckpoint: (p, options) => pick(p).getFoldCheckpoint?.(p, options) ?? Promise.resolve(null),
	};
}

function routeAttachments(disk: AttachmentStore, mem: AttachmentStore): AttachmentStore {
	// The stream path (`agents/<agent>/<instance id>`) names the conversation.
	const pick = (streamPath: string): AttachmentStore => (ephemeralKey(streamPath) ? mem : disk);
	return {
		put: (input: PutAttachmentInput) => pick(input.streamPath).put(input),
		get: (input: GetAttachmentInput) => pick(input.streamPath).get(input),
	};
}

/** The schema is Flue's own and its tables internal, so this mirrors the adapter's DDL. */
export function purgeIncognito(id: string): void {
	try {
		const like = `%${id}%`;
		const run = (sql: string) => ephemeralSql.prepare(sql).run(like);
		run('DELETE FROM flue_conversation_stream_batch_chunks WHERE path LIKE ?');
		run('DELETE FROM flue_conversation_stream_batches WHERE path LIKE ?');
		run('DELETE FROM flue_conversation_streams WHERE path LIKE ?');
		run('DELETE FROM flue_conversation_fold_checkpoint_chunks WHERE path LIKE ?');
		run('DELETE FROM flue_conversation_fold_checkpoints WHERE path LIKE ?');
		run('DELETE FROM flue_attachment_chunks WHERE stream_path LIKE ?');
		run('DELETE FROM flue_attachments WHERE stream_path LIKE ?');
		run('DELETE FROM flue_submission_chunks WHERE submission_id IN (SELECT submission_id FROM flue_agent_submissions WHERE session_key LIKE ?)');
		run('DELETE FROM flue_agent_submissions WHERE session_key LIKE ?');
	} catch {
		// Ephemeral rows only; a missing table just means there was nothing to purge.
	}
}

export default {
	async migrate() {
		await durable.migrate?.();
		await ephemeral.migrate?.();
	},
	async connect(): Promise<PersistenceStores> {
		const [d, m] = await Promise.all([durable.connect(), ephemeral.connect()]);
		return {
			submissionStore: routeSubmissions(d.submissionStore, m.submissionStore),
			conversationStreamStore: routeStreams(d.conversationStreamStore, m.conversationStreamStore),
			attachmentStore: routeAttachments(d.attachmentStore, m.attachmentStore),
		};
	},
	async close() {
		await durable.close?.();
		await ephemeral.close?.();
	},
} satisfies PersistenceAdapter;
