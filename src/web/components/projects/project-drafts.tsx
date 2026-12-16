import { createContext, type ReactNode, useContext, useMemo } from 'react';
import type { ModelChoice } from '@/lib/api/plans';
import type { FileAttachment, ImageAttachment } from '@/lib/attachments';

/** A coordinator's message not sent yet, by the coordinator's id. */
export type Unsent = { text: string; images: ImageAttachment[]; files: FileAttachment[]; notice?: string | null };

type NewThreadDraft = {
	brief: string;
	repoId: string | null;
	choice: Partial<ModelChoice>;
	planMode: boolean;
	pickedChannel: string | null | undefined;
	images: ImageAttachment[];
	files: FileAttachment[];
};

/**
 * An open New thread form's state as it changes. The feed around the form remounts per coordinator and renders the next
 * form before the last one unmounts, so it is written on every change rather than when the form goes.
 */
export class KeptNewThread {
	current: NewThreadDraft | null = null;
	private live: ((read: Pick<NewThreadDraft, 'images' | 'files'>) => void) | null = null;

	/** The form showing now takes files read after their own form went; the returned function lets go. */
	show(take: (read: Pick<NewThreadDraft, 'images' | 'files'>) => void): () => void {
		this.live = take;
		return () => {
			if (this.live === take) this.live = null;
		};
	}

	late(read: Pick<NewThreadDraft, 'images' | 'files'>): void {
		if (this.live) this.live(read);
		else if (this.current) this.current = { ...this.current, images: [...this.current.images, ...read.images], files: [...this.current.files, ...read.files] };
	}

	clear(): void {
		this.current = null;
	}
}

/**
 * Each coordinator's unsent message and files, by the coordinator's id, kept while the pane shows another. What comes
 * back after its composer went (a send that failed, a file read late) goes to the composer showing that coordinator now,
 * or waits here for it.
 */
export class UnsentDrafts {
	/** The open New thread form's, which no one coordinator owns. */
	readonly newThread = new KeptNewThread();
	private kept = new Map<string, Unsent>();
	private shown = new Map<string, (back: Unsent) => void>();

	get(key: string): Unsent | undefined {
		return this.kept.get(key);
	}

	keep(key: string, draft: Unsent): void {
		if (draft.text.trim() || draft.images.length || draft.files.length) this.kept.set(key, draft);
		else this.kept.delete(key);
	}

	/** The composer now showing `key` takes what comes back to it; the returned function lets go. */
	show(key: string, take: (back: Unsent) => void): () => void {
		this.shown.set(key, take);
		return () => {
			if (this.shown.get(key) === take) this.shown.delete(key);
		};
	}

	/** Comes back first, before anything typed since, as a failed send does in its own composer. */
	giveBack(key: string, back: Unsent): void {
		const take = this.shown.get(key);
		if (take) return take(back);
		const before = this.kept.get(key);
		this.kept.set(key, {
			text: [back.text, before?.text].filter(Boolean).join('\n\n'),
			images: [...back.images, ...(before?.images ?? [])],
			files: [...back.files, ...(before?.files ?? [])],
			notice: back.notice ?? before?.notice ?? null,
		});
	}
}

const Drafts = createContext<UnsentDrafts | null>(null);

/** Keep File objects in memory through thread visits, only until the user leaves the project. */
export function ProjectDrafts({ spaceId, children }: { spaceId?: string; children: ReactNode }) {
	const store = useMemo(() => spaceId ? new UnsentDrafts() : null, [spaceId]);
	return <Drafts.Provider value={store}>{children}</Drafts.Provider>;
}

export function useProjectDrafts() {
	const shared = useContext(Drafts);
	return useMemo(() => shared ?? new UnsentDrafts(), [shared]);
}
