import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { backAsText, type DraftSecret, renameIn, takeSecrets } from '@/lib/secret-text';
import { taskQueries } from '@/lib/task-queries';
import { chatSecretsProblem } from '../../core/chat-secrets';

export type ChatSecrets = ReturnType<typeof useChatSecrets>;

const asEnv = (secrets: DraftSecret[]): Record<string, string> => Object.fromEntries(secrets.map(({ name, value }) => [name, value]));

/**
 * The secrets of one chat. Those added in the form are saved at once, or held here until the chat is made; those taken
 * out of a pasted message (`drafted`) belong to the draft until it is sent. Values are only ever in this page's memory.
 */
export function useChatSecrets(sessionId?: string, enabled = true) {
	const queryClient = useQueryClient();
	const saved = useQuery({ ...taskQueries.chatSecrets(sessionId ?? ''), enabled: enabled && Boolean(sessionId) });
	const [held, setHeld] = useState<Record<string, string>>({});
	const [drafted, setDrafted] = useState<DraftSecret[]>([]);
	/** Those of a draft set aside while a queued message is edited. Their names stay in use. */
	const [aside, setAside] = useState<DraftSecret[]>([]);
	const names = useMemo(() => (sessionId ? (saved.data?.names ?? []) : Object.keys(held).sort()), [sessionId, saved.data, held]);
	const latest = useRef({ names, drafted, held, aside });
	useLayoutEffect(() => {
		latest.current = { names, drafted, held, aside };
	}, [names, drafted, held, aside]);
	/** For a chat not made yet, whose secrets the server has not seen: why it would refuse them. */
	const problem = useMemo(() => (sessionId ? null : chatSecretsProblem({ ...held, ...asEnv(drafted) })), [sessionId, held, drafted]);

	const show = useCallback(
		async (answer: Promise<{ names: string[] }>) => {
			const next = await answer;
			// A read under way may have left before this change.
			await queryClient.cancelQueries({ queryKey: ['chat-secrets', sessionId] });
			queryClient.setQueryData(['chat-secrets', sessionId], next);
		},
		[queryClient, sessionId],
	);
	const add = useCallback(
		async (env: Record<string, string>): Promise<void> => {
			if (sessionId) return show(api.saveChatSecrets(sessionId, env));
			setHeld((current) => ({ ...current, ...env }));
		},
		[sessionId, show],
	);
	const remove = useCallback(
		async (name: string): Promise<void> => {
			if (sessionId) return void (await show(api.deleteChatSecret(sessionId, name)));
			setHeld(({ [name]: _, ...rest }) => rest);
		},
		[sessionId, show],
	);
	/** The text to insert for what was pasted. */
	const onPasteText = useCallback((text: string): string => {
		const { names, drafted, aside } = latest.current;
		const { text: left, found } = takeSecrets(text, [...names, ...aside.map((secret) => secret.name)], drafted);
		if (found.length) setDrafted((current) => [...current.filter((secret) => !found.some((next) => next.name === secret.name)), ...found]);
		return left;
	}, []);
	/** The draft's text under the new name; null when the name cannot be used. */
	const rename = useCallback((text: string, from: string, to: string): string | null => {
		const { names, drafted, aside } = latest.current;
		if (!to || names.includes(to) || [...drafted, ...aside].some((secret) => secret.name === to)) return null;
		setDrafted((current) => current.map((secret) => (secret.name === from ? { ...secret, name: to } : secret)));
		return renameIn(text, from, to);
	}, []);
	const drop = useCallback((name: string) => setDrafted((current) => current.filter((secret) => secret.name !== name)), []);
	const keepAsText = useCallback((text: string): string => {
		setDrafted([]);
		return backAsText(text, latest.current.drafted);
	}, []);
	const take = useCallback((): DraftSecret[] => {
		setDrafted([]);
		return latest.current.drafted;
	}, []);
	const restore = useCallback((taken: DraftSecret[]) => setDrafted((current) => [...taken.filter((secret) => !current.some((next) => next.name === secret.name)), ...current]), []);
	const park = useCallback(() => setAside(take()), [take]);
	/** The draft set aside comes back, with those of the edit when it becomes part of it. */
	const unpark = useCallback(
		(withEdit = false) => {
			if (!withEdit) take();
			restore(latest.current.aside);
			setAside([]);
		},
		[take, restore],
	);
	/** What a message being sent took with it. */
	const save = useCallback((taken: DraftSecret[]) => add(asEnv(taken)), [add]);
	/** For a chat not made yet: everything it starts with. */
	const all = useCallback((): Record<string, string> => ({ ...latest.current.held, ...asEnv(latest.current.drafted) }), []);

	return useMemo(
		() => ({ enabled, names, drafted, problem, add, remove, onPasteText, rename, drop, keepAsText, take, restore, park, unpark, save, all }),
		[enabled, names, drafted, problem, add, remove, onPasteText, rename, drop, keepAsText, take, restore, park, unpark, save, all],
	);
}
