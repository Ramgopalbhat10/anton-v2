import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useCallback } from 'react';
import { api } from '@/lib/api';
import type { ModelRoute, Reasoning } from '@/lib/api/plans';
import type { RunOn } from '@/lib/api/sessions';
import type { FileAttachment, ImageAttachment } from '@/lib/attachments';
import { askToNotify } from '@/lib/notifications';
import { setPendingPrompt } from '@/lib/pending-prompt';
import { NO_REPO, rememberProject } from '@/lib/projects';
import { draftSession, madeAlready, newTaskId, startInBackground, titleFrom } from '@/lib/starting';
import { withAttachments } from '../../core/attachments';

export type NewChat = {
	/** The id the page woke a sandbox under while the prompt was typed (`useDraftWake`); a new one otherwise. */
	id?: string;
	projectId?: string;
	/** `owner/name` of the repository, for the task's row while it is made. */
	repo?: string;
	branch?: string;
	model?: string;
	reasoning?: Reasoning;
	route?: ModelRoute | null;
	planMode?: boolean;
	runOn?: RunOn;
	prompt?: string;
	images?: ImageAttachment[];
	/** Saved to the new task's Library and read as text for the first message. */
	files?: FileAttachment[];
	/** Saved with the new task, for it alone. */
	secrets?: Record<string, string>;
};

/** Creates a task (a chat without `projectId`) and opens it at once; its page shows a skeleton while the server makes it. */
export function useCreateChat(): (chat: NewChat) => void {
	const navigate = useNavigate();
	const queryClient = useQueryClient();
	return useCallback(
		({ id: chosen, prompt: raw, images = [], files = [], secrets = {}, repo, ...input }: NewChat) => {
			askToNotify();
			const id = chosen ?? newTaskId();
			const prompt = raw?.trim() ?? '';
			const named = prompt || files[0]?.name || (images.length ? 'Look at the attached image' : '');
			// The start of the prompt names it until a fast model gives it a short title.
			const title = named ? titleFrom(named) : input.projectId ? 'New task' : 'New chat';
			const draft = draftSession({ id, title, prompt: named, projectId: input.projectId, repo, branch: input.branch, model: input.model ?? '', reasoning: input.reasoning, planMode: input.planMode, runOn: input.runOn });
			const preview = {
				pictures: images.map((image) => ({ src: image.preview, name: image.filename })),
				files: files.map((file) => ({ name: file.name, size: file.size })),
			};
			startInBackground(
				queryClient,
				draft,
				prompt,
				async () => {
					const session = await api
						.createSession({ id, ...input, title, ...(prompt ? { titleFrom: prompt } : {}) })
						.catch((error: unknown) => madeAlready(id, error, api.session));
					rememberProject(input.projectId ?? NO_REPO);
					// In hand before its page sends the first message, which names them to the agent.
					if (Object.keys(secrets).length) queryClient.setQueryData(['chat-secrets', session.id], await api.saveChatSecrets(session.id, secrets));
					const attached = await Promise.all(files.map((file) => api.attachToTask(session.id, file.file)));
					const message = withAttachments(prompt || (images.length && !attached.length ? 'Look at the attached image.' : ''), attached, 'task');
					if (message) setPendingPrompt(session.id, message, images);
					return { session, opening: message || undefined };
				},
				preview,
			);
			// A chat opens on the conversation alone; its workspace opens when the agent browses or you open it.
			void navigate({ to: '/agents/$sessionId', params: { sessionId: id }, search: { app: input.projectId ? 'code' : 'closed' } });
		},
		[navigate, queryClient],
	);
}
