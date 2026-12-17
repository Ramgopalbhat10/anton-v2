/**
 * Where the agent read a message sent while it worked: after which visible tool call (or null when the reply
 * had only produced text or reasoning so far), whether the reply had already finished a non-tool message, and
 * the host reply's submission id when known.
 */
export type Join = {
	text: string;
	afterTool: string | null;
	final: boolean;
	at: string;
	hostSubmissionId?: string;
};
