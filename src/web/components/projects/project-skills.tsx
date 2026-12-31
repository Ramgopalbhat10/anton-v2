import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Caption } from '@/components/kit/instrument';
import { Btn, EmptyLine, Icon, IconBtn } from '@/components/kit/signal';
import { Block } from '@/components/settings/parts';
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { type ProjectSkill, projectSkillsApi } from '@/lib/api/project-skills';
import { tokens } from '@/lib/format';
import { Pin, Plus, Search, X } from '@/lib/icons';

/** Installed skills run to dozens, so the picker finds one by name, description or where it comes from. */
function AddSkill({ skills, disabled, onPick }: { skills: ProjectSkill[]; disabled: boolean; onPick: (name: string) => void }) {
	const [open, setOpen] = useState(false);
	const [query, setQuery] = useState('');
	const needle = query.trim().toLowerCase().replace(/^\//, '');
	const shown = skills.filter((skill) => [skill.name, skill.description, skill.from].some((text) => text.toLowerCase().includes(needle)));
	return (
		<Popover open={open} onOpenChange={(next) => { setOpen(next); setQuery(''); }}>
			<PopoverTrigger asChild>
				<Btn size="sm" variant="secondary" icon={Plus} disabled={skills.length === 0 || disabled}>
					Add
				</Btn>
			</PopoverTrigger>
			<PopoverContent align="end" className="w-[min(360px,calc(100vw-24px))] gap-0 overflow-hidden p-0">
				<InputGroup className="rounded-none border-0 border-b border-(--line) dark:bg-transparent">
					<InputGroupAddon>
						<Search />
					</InputGroupAddon>
					<InputGroupInput autoFocus aria-label="Find a skill" placeholder="Find a skill" value={query} onChange={(event) => setQuery(event.target.value)} />
				</InputGroup>
				<div role="listbox" aria-label="Skills" className="max-h-[300px] overflow-y-auto p-1">
					{shown.length === 0 ? <EmptyLine className="px-2 py-3">No skill matches</EmptyLine> : null}
					{shown.map((skill) => (
						<button
							key={skill.name}
							type="button"
							role="option"
							aria-selected={false}
							onClick={() => {
								onPick(skill.name);
								setOpen(false);
							}}
							className="flex w-full flex-col rounded-control px-2 py-1.5 text-left outline-none hover:bg-accent focus-visible:bg-accent"
						>
							<span className="flex w-full min-w-0 items-baseline gap-2">
								<span className="min-w-0 flex-1 truncate font-mono text-small text-(--text)">/{skill.name}</span>
								<span className="in-num shrink-0 text-micro text-(--text-3)">~{tokens(skill.tokens)}</span>
							</span>
							<span className="w-full truncate text-micro text-(--text-3)">{skill.from} · {skill.description || 'No description.'}</span>
						</button>
					))}
				</div>
			</PopoverContent>
		</Popover>
	);
}

/** The skills every thread in a project starts with in its system prompt, picked from its repositories' own and the installed ones. */
export function ProjectSkills({ spaceId, pinned, saving, error, onChange }: {
	spaceId: string;
	pinned: string[];
	saving: boolean;
	error?: string;
	onChange: (pinned: string[]) => void;
}) {
	const skills = useQuery({ queryKey: ['project-skills', spaceId], queryFn: () => projectSkillsApi.skills(spaceId) });
	const byName = new Map(skills.data?.skills.map((skill) => [skill.name, skill]));
	const others = (skills.data?.skills ?? []).filter((skill) => !pinned.includes(skill.name));
	const total = pinned.reduce((sum, name) => sum + (byName.get(name)?.tokens ?? 0), 0);
	return (
		<Block
			title="Always-on skills"
			icon={Pin}
			help="In every thread's system prompt from its first message, without activating them."
			info="They stay through compaction, and each adds its instructions to every model call, so pin only what most threads need. The coordinator, and tasks and chats outside this project, don't get them."
			aside={<AddSkill skills={others} disabled={saving} onPick={(name) => onChange([...pinned, name])} />}
			footer={
				<>
					{error ? <span className="text-small text-(--bad)">{error}</span> : null}
					{total > 0 ? <Caption>~{tokens(total)} tokens in every thread's system prompt</Caption> : null}
				</>
			}
		>
			<div className="flex flex-col">
				{pinned.map((name) => {
					const skill = byName.get(name);
					return (
						<div key={name} className="flex min-h-10 items-center gap-2.5 border-t border-(--line) py-1.5 first:border-t-0">
							<Icon icon={Pin} size={13} className="shrink-0 text-(--accent-text)" />
							<div className="flex min-w-0 flex-1 flex-col">
								<span className="truncate font-mono text-body">/{name}</span>
								<span className="truncate text-small text-(--text-3)">
									{skill ? skill.description || 'No description.' : skills.isPending ? '…' : 'Not in these repositories or the installed skills, so threads skip it.'}
								</span>
							</div>
							{skill ? <Caption className="hidden shrink-0 sm:block">{skill.from} · ~{tokens(skill.tokens)}</Caption> : null}
							<IconBtn icon={X} size="xs" label={`Stop always loading /${name}`} disabled={saving} onClick={() => onChange(pinned.filter((item) => item !== name))} />
						</div>
					);
				})}
				{pinned.length === 0 ? (
					<div className="flex h-10 items-center text-body text-(--text-3)">
						{skills.data && !skills.data.skills.length ? 'None. Install a skill, or add one to a repository, to pin it here.' : 'None. Threads activate skills when they need them.'}
					</div>
				) : null}
			</div>
		</Block>
	);
}
