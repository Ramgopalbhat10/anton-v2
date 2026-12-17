export const DIGEST_MODES = ['off', 'lands', 'hours', 'daily'] as const;
export type DigestMode = (typeof DIGEST_MODES)[number];

export type DigestSettings = {
	mode: DigestMode;
	timeZone: string;
	model: string | null;
	excluded: string[];
};

export const DIGEST_SECTIONS = ['Needs you', 'Ready for review', 'Landed', 'Waiting', 'Progress'] as const;
export type DigestItem = {
	section: (typeof DIGEST_SECTIONS)[number];
	channelId: string;
	channel: string;
	threadId?: string;
	prUrl?: string | null;
	title: string;
	detail: string;
};

export type ProjectDigest = {
	at: number;
	manual: boolean;
	model: string;
	summary: string;
	items: DigestItem[];
	changes: number;
};

export type DigestView = {
	settings: DigestSettings;
	defaultModel: string;
	nextAt: number | null;
	posts: ProjectDigest[];
	skippedAt: number | null;
	error: string | null;
};
