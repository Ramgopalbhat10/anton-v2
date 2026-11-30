import { json, post } from './http';

export type Severity = 'critical' | 'high' | 'medium' | 'low';
export type FindingStatus = 'open' | 'fixed' | 'invalid';

/** A problem a review found in the task's change: before a push (its reviewer subagent) or on the pull request. */
export type Finding = {
	id: string;
	/** What the agent answers it by, such as bug-3. */
	ref: string;
	number: number;
	source: 'pre-push' | 'pr';
	/** The reviewer subagent run that found it. */
	runId: string | null;
	prUrl: string | null;
	severity: Severity;
	kind: 'bug' | 'security';
	title: string;
	body: string;
	exploit: string | null;
	path: string | null;
	line: number | null;
	status: FindingStatus;
	resolvedBy: 'agent' | 'user' | null;
	/** The agent's answer, when it gave one. */
	note: string | null;
	/** The pull request comment it is, once known (`line-123`). */
	commentId: string | null;
	postedAt: string | null;
	/** Handed to a reply (Fix on its own, a follow-up, or your Fix): it is being fixed while the task works. */
	claimedAt: string | null;
	/** Where it is on GitHub; null while only Anton has it. */
	url: string | null;
	createdAt: string;
	updatedAt: string;
};

type Findings = { findings: Finding[] };

export const findingsApi = {
	findings: (id: string) => json<Findings>(`/api/sessions/${id}/findings`),
	setFindingStatus: (id: string, number: number, status: FindingStatus) =>
		json<Findings>(`/api/sessions/${id}/findings/${number}`, { method: 'PATCH', body: JSON.stringify({ status }) }),
	postFinding: (id: string, number: number) => post<Findings>(`/api/sessions/${id}/findings/${number}/post`),
	claimFindings: (id: string, numbers: number[]) => post<Findings>(`/api/sessions/${id}/findings/claim`, { numbers }),
};
