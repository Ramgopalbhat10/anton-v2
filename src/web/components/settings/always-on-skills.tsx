import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Btn, Icon } from '@/components/kit/signal';
import { api } from '@/lib/api';
import { alwaysOnApi } from '@/lib/api/always-on';
import { Pin, X } from '@/lib/icons';
import { cn } from '@/lib/utils';
import { FIELD } from './parts';

type PluginsView = Awaited<ReturnType<typeof api.plugins>>;

/** The pinned skill names. Pins are saved one after another, each as the whole list, so quick clicks never undo each other. */
function useAlwaysOn() {
	const queryClient = useQueryClient();
	const pinned = useQuery({ queryKey: ['plugins'], queryFn: api.plugins }).data?.alwaysOn ?? [];
	const save = useMutation({
		scope: { id: 'always-on-skills' },
		mutationFn: (names: string[]) => alwaysOnApi.setAlwaysOnSkills(names),
		onError: () => void queryClient.invalidateQueries({ queryKey: ['plugins'] }),
	});
	function pin(name: string, on: boolean) {
		const current = queryClient.getQueryData<PluginsView>(['plugins'])?.alwaysOn ?? [];
		const next = on ? [...new Set([...current, name])] : current.filter((item) => item !== name);
		queryClient.setQueryData<PluginsView>(['plugins'], (view) => view && { ...view, alwaysOn: next });
		save.mutate(next);
	}
	return { pinned, pin, error: save.error };
}

export function AlwaysOnButton({ name }: { name: string }) {
	const { pinned, pin } = useAlwaysOn();
	const on = pinned.includes(name);
	return (
		<button type="button" aria-pressed={on} aria-label={`Always load /${name}`} onClick={() => pin(name, !on)} title={on ? `/${name} is in every system prompt` : `Put /${name} in every system prompt`}
			className={cn(
				'relative inline-flex h-6 shrink-0 items-center gap-1 rounded-control border px-2 text-micro font-medium focus-visible:outline-hidden focus-visible:shadow-(--focus)',
				on ? 'border-(--accent-line) bg-(--accent-soft) text-(--accent-text)' : 'border-(--line-strong) text-(--text-3) hover:bg-(--bg-hover) hover:text-(--text)',
			)}>
			<Icon icon={Pin} size={11} />
			{on ? 'Always on' : 'Pin'}
		</button>
	);
}

/** The pinned skills, with a way to pin a repository's own skill, which has no row to pin from. */
export function AlwaysOnSkills() {
	const { pinned, pin, error } = useAlwaysOn();
	const [name, setName] = useState('');
	return (
		<section aria-label="Always-on skills" className="in-card flex min-w-0 flex-col gap-2.5 px-3.5 py-3">
			<div className="flex flex-wrap items-center gap-2">
				<span className="inline-flex items-center gap-1.5 text-small font-medium"><Icon icon={Pin} size={13} className="text-(--accent-text)" />Always on</span>
				<span className="text-small text-(--text-3)">In the system prompt of every new chat and task.</span>
			</div>
			{pinned.length > 0 && (
				<div className="flex flex-wrap gap-1.5">
					{pinned.map((skill) => (
						<span key={skill} className="inline-flex h-6 items-center gap-1 rounded-control border border-(--accent-line) bg-(--accent-soft) pr-1 pl-2 font-mono text-micro text-(--accent-text)">
							/{skill}
							<button type="button" aria-label={`Stop always loading /${skill}`} onClick={() => pin(skill, false)}
								className="inline-flex size-4 items-center justify-center rounded-inner text-(--text-3) hover:bg-(--bg-active) hover:text-(--text) focus-visible:outline-hidden focus-visible:shadow-(--focus)">
								<Icon icon={X} size={10} />
							</button>
						</span>
					))}
				</div>
			)}
			<form className="flex items-center gap-1.5" onSubmit={(event) => {
				event.preventDefault();
				const skill = name.trim().replace(/^\/+/, '').toLowerCase();
				if (!skill) return;
				pin(skill, true);
				setName('');
			}}>
				<input value={name} onChange={(event) => setName(event.target.value)} placeholder="A repository skill's name" aria-label="Skill name to always load" className={cn(FIELD, 'h-7 max-w-64 flex-1 font-mono')} />
				<Btn type="submit" size="sm" variant="ghost" disabled={!name.trim()}>Add</Btn>
				{error ? <span role="alert" className="text-small text-(--bad)">{error.message}</span> : null}
			</form>
		</section>
	);
}
