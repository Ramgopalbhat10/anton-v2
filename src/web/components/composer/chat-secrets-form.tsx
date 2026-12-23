import { useMutation } from '@tanstack/react-query';
import { type ClipboardEvent, type RefObject, useEffect, useState } from 'react';
import { Btn, Icon, IconBtn } from '@/components/kit/signal';
import type { ChatSecrets } from '@/lib/chat-secrets';
import { KeyRound, Trash2 } from '@/lib/icons';
import { envName, parseEnv } from '@/lib/secret-text';

const FIELD = 'sg-field h-7 w-full min-w-0 px-2 font-mono text-small';

export type SecretsFormProps = { secrets: ChatSecrets; nameRef: RefObject<HTMLInputElement | null> };

export function SecretsForm({ secrets, nameRef }: SecretsFormProps) {
	// Loaded after the popover opened: the focus it holds moves to the first field.
	useEffect(() => {
		if (nameRef.current?.closest('[role="dialog"]')?.contains(document.activeElement)) nameRef.current.focus();
	}, [nameRef]);
	const [name, setName] = useState('');
	const [value, setValue] = useState('');
	const add = useMutation({
		mutationFn: secrets.add,
		onSuccess: () => {
			setName('');
			setValue('');
			nameRef.current?.focus();
		},
	});
	const remove = useMutation({ mutationFn: secrets.remove, onSuccess: () => nameRef.current?.focus() });
	const problem = (add.error ?? remove.error)?.message ?? secrets.problem;
	// .env lines are added as they are pasted: a one-line value may hold an = of its own, so there only several lines count.
	const onPaste = (event: ClipboardEvent<HTMLInputElement>) => {
		const text = event.clipboardData.getData('text/plain').trim();
		if (event.currentTarget !== nameRef.current && !text.includes('\n')) return;
		const env = parseEnv(text);
		if (!Object.keys(env).length) return;
		event.preventDefault();
		remove.reset();
		add.mutate(env);
	};
	return (
		<>
			{secrets.names.length ? (
				<ul aria-label="Secrets in this chat" className="m-0 max-h-[210px] shrink-0 list-none overflow-y-auto border-b border-(--line) p-1.5">
					{secrets.names.map((item) => (
						<li key={item} className="flex min-h-8 items-center gap-2.5 rounded-control py-0.5 pr-1 pl-2 hover:bg-(--bg-hover)">
							<Icon icon={KeyRound} size={13} className="text-(--text-3)" />
							<span className="min-w-0 flex-1 truncate font-mono text-small" title={item}>
								{item}
							</span>
							<IconBtn
								icon={Trash2}
								size="sm"
								label={`Remove ${item}`}
								disabled={remove.isPending}
								onClick={() => {
									add.reset();
									remove.mutate(item);
								}}
							/>
						</li>
					))}
				</ul>
			) : null}
			<form
				className="flex flex-col gap-2.5 p-3"
				onSubmit={(event) => {
					event.preventDefault();
					// React carries events out of a portal to the composer around it, which would send the message.
					event.stopPropagation();
					if (!name || !value || add.isPending) return;
					remove.reset();
					add.mutate({ [name]: value });
				}}
			>
				<div className="grid grid-cols-[1fr_1fr_auto] items-end gap-2 max-sm:grid-cols-1">
					<label className="flex min-w-0 flex-col gap-1 text-small text-(--text-2)">
						Name
						<input ref={nameRef} value={name} onChange={(event) => setName(envName(event.target.value))} onPaste={onPaste} placeholder="STRIPE_KEY" autoComplete="off" autoCapitalize="characters" spellCheck={false} className={FIELD} />
					</label>
					<label className="flex min-w-0 flex-col gap-1 text-small text-(--text-2)">
						Value
						<input type="password" value={value} onChange={(event) => setValue(event.target.value)} onPaste={onPaste} placeholder="Hidden once added" autoComplete="off" className={FIELD} />
					</label>
					<Btn type="submit" variant="primary" className="max-sm:justify-self-end" disabled={!name || !value || add.isPending}>
						{add.isPending ? 'Adding…' : secrets.names.includes(name) ? 'Replace' : 'Add'}
					</Btn>
				</div>
				{problem ? (
					<p role="alert" className="m-0 text-small text-(--bad)">
						{problem}
					</p>
				) : null}
				<p className="m-0 text-small leading-[17px] text-pretty text-(--text-3)">Paste .env lines to add several at once. Commands in this chat can read them. They are deleted with the chat.</p>
			</form>
		</>
	);
}
