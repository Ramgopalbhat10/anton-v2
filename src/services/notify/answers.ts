import { ConflictError, InvalidInputError, NotFoundError } from '../../core/errors.ts';
import { PLAN_APPROVED } from '../../core/plan-approval.ts';
import { getNotificationRecord } from '../../db/notifications.ts';
import { getSessionRecord, updateSession } from '../../db/sessions.ts';
import { resetFollowUps } from '../git/follow-ups.ts';
import { isWorking, noteSending } from '../tasks/activity.ts';
import { sendToAgent } from '../tasks/agent-runner.ts';
import { editSession } from '../tasks/sessions.ts';
import { markNotifications } from './notifications.ts';

/** An approval names the plan it approves: the one the Inbox showed. */
export type InboxAnswer = { text: string } | { approve: true; plan: string };

/** Tasks an Inbox answer is being checked and sent for; a second answer to the same task is refused until it lands. */
const answering = new Set<string>();

/**
 * Answers the question or plan an Inbox row stands for, only while that row is still what the task waits on. A newer
 * reply replaces the row (`insertNotification` deletes by key), so a row that is gone means Anton has moved on.
 */
export async function answerNotification(notificationId: string, answer: InboxAnswer): Promise<void> {
	const row = await getNotificationRecord(notificationId);
	if (!row?.sessionId || !row.key.startsWith('reply:')) throw new ConflictError('Anton has moved on since. Open the thread to see where it is.');
	if (row.kind !== 'question' && row.kind !== 'plan') throw new InvalidInputError('Only a question or a plan can be answered from the Inbox.');
	if ('approve' in answer && row.kind !== 'plan') throw new InvalidInputError('Only a plan can be approved.');
	const id = row.sessionId;
	if (answering.has(id)) throw new ConflictError('An answer to this task is already on its way.');
	answering.add(id);
	try {
		const task = await getSessionRecord(id);
		if (!task) throw new NotFoundError('The task is gone.');
		if (isWorking(id)) throw new ConflictError('Anton is already working on this task.');
		if (row.kind === 'question' && !task.asking) throw new ConflictError('This question was already answered.');
		if (row.kind === 'plan' && !(task.planMode && task.plan)) throw new ConflictError('This plan was already approved or changed.');
		// A message given once the row was written (in the thread, say) answered it, even before the reply it started writes its own row. The row comes at a reply's end, long after the message that started it, so the same millisecond counts as after.
		if (task.lastInputAt && Date.parse(task.lastInputAt) >= Date.parse(row.createdAt)) throw new ConflictError('Anton has moved on since. Open the thread to see where it is.');
		if ('approve' in answer && answer.plan !== task.plan) throw new ConflictError('The plan changed since. Read the new one before approving it.');
		const turnedAway = noteSending(id);
		try {
			// As the plan card does: plan mode goes off first, so the approval reaches an agent with its full tools.
			if ('approve' in answer) await editSession(id, { planMode: false });
			await resetFollowUps(id, task);
			await sendToAgent(id, 'approve' in answer ? PLAN_APPROVED : answer.text, 'coder', [], { fromPerson: !('approve' in answer) });
		} catch (error) {
			turnedAway();
			// An approval the agent never got leaves the plan waiting, so it can be approved again.
			if ('approve' in answer) await updateSession(id, { planMode: true, plan: task.plan }).catch(() => undefined);
			throw error;
		}
	} finally {
		answering.delete(id);
	}
	await markNotifications({ ids: [row.id] }, true);
}
