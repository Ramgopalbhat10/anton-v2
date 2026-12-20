/** A reply's calls to the Auto advisor: counted against its limit and kept on the reply's metadata. In memory, per reply. */

export type Consult = { model: string; inputTokens: number; outputTokens: number; cost: number; ms: number; handOver: boolean; failed?: boolean };

const replies = new Map<string, Consult[]>();

export function startConsults(id: string): void {
	replies.set(id, []);
}

export function noteConsult(id: string, consult: Consult): void {
	const list = replies.get(id);
	if (list) list.push(consult);
	else replies.set(id, [consult]);
}

export const consultsThisReply = (id: string): number => replies.get(id)?.length ?? 0;

export type ConsultSummary = { calls: number; failed: number; cost: number; inputTokens: number; outputTokens: number; ms: number; handOver: boolean; model: string | null };

/** Null when the reply asked nothing. */
export function finishConsults(id: string): ConsultSummary | null {
	const list = replies.get(id) ?? [];
	replies.delete(id);
	if (!list.length) return null;
	return {
		calls: list.length,
		failed: list.filter((consult) => consult.failed).length,
		cost: list.reduce((sum, consult) => sum + consult.cost, 0),
		inputTokens: list.reduce((sum, consult) => sum + consult.inputTokens, 0),
		outputTokens: list.reduce((sum, consult) => sum + consult.outputTokens, 0),
		ms: list.reduce((sum, consult) => sum + consult.ms, 0),
		handOver: list.some((consult) => consult.handOver),
		model: list[0].model,
	};
}
