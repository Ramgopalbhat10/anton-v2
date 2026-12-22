import { useEffect, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Btn, IconBtn, Menu, MenuContent, MenuItem, MenuTrigger, PickerChip } from '@/components/kit/signal';
import { api, type GeneralProfileChange, type GeneralProfiles } from '@/lib/api/general';
import type { GeneralSettings } from '@/lib/api/settings';
import { MoreHorizontal, Pencil, Plus, Settings2, Trash2 } from '@/lib/icons';
import { Block, FIELD, SettingRow } from './parts';

export const PROFILE_KEY = ['general-settings', 'profiles'];
type Action = 'create' | 'rename' | 'delete';

export function useProfileEditor(latest: GeneralProfiles) {
	const client = useQueryClient();
	const [selectedId, select] = useState<string | null>(null);
	// Keep the original profile and revision with a draft across updates from another tab.
	const [draft, setDraft] = useState<{ base: GeneralProfiles; settings: GeneralSettings } | null>(null);
	const [operation, setOperation] = useState<{ action: Action; previous: typeof draft } | null>(null);
	const action = operation?.action;
	const [name, setName] = useState('');
	const view = draft?.base ?? latest;
	const active = view.profiles.find((p) => p.id === view.activeId)!;
	const selected = view.profiles.find((p) => p.id === selectedId) ?? active;
	const settings = draft?.settings ?? selected.settings;
	const dirty = draft !== null && JSON.stringify(settings) !== JSON.stringify(selected.settings);
	const save = useMutation({
		mutationFn: (change: GeneralProfileChange) => api.changeGeneralProfile(view.revision, change),
		onSuccess: (saved, change) => {
			// A live refresh from another tab can overtake this PUT response.
			const directory = client.setQueryData<GeneralProfiles>(PROFILE_KEY, (cached) =>
				cached && cached.revision > saved.revision ? cached : saved,
			);
			if (change.action === 'activate' || (change.action === 'save' && change.id === saved.activeId)) {
				void client.invalidateQueries({ queryKey: ['general-settings'], exact: true });
				void client.invalidateQueries({ queryKey: ['models'] });
			}
			if (change.action === 'delete' || change.action === 'activate' || directory?.revision !== saved.revision) select(null);
			else select(change.action === 'create' ? saved.profiles.at(-1)!.id : change.id);
			setDraft(null);
			setOperation(null);
		},
		onError: () => void client.invalidateQueries({ queryKey: PROFILE_KEY }),
	});
	function edit(patch: Partial<GeneralSettings>) {
		if (save.isPending) return;
		const next = { ...settings, ...patch };
		setDraft(!action && JSON.stringify(next) === JSON.stringify(selected.settings) ? null : { base: view, settings: next });
	}
	function begin(mode: Action) {
		save.reset();
		setDraft({ base: view, settings });
		setOperation({ action: mode, previous: draft });
		setName(mode === 'rename' ? selected.name : '');
	}
	function cancel() {
		save.reset();
		setOperation(null);
		setDraft(operation?.previous ?? null);
	}
	const trimmed = name.trim();
	const duplicate = view.profiles.some((p) => (action !== 'rename' || p !== selected) && p.name.toLowerCase() === trimmed.toLowerCase());
	const canSubmit = !save.isPending && (action === 'delete' || (action ? Boolean(trimmed) && !duplicate : dirty));
	function submit() {
		if (!canSubmit) return;
		const id = selected.id;
		switch (action) {
			case 'create': return save.mutate({ action, name: trimmed, settings });
			case 'rename': return save.mutate({ action, name: trimmed, id });
			case 'delete': return save.mutate({ action, id });
			default: return save.mutate({ action: 'save', id, settings });
		}
	}
	return { view, active, selected, select, settings, dirty, edit, action, begin, cancel, name, setName, duplicate, canSubmit, submit, save };
}

type Editor = ReturnType<typeof useProfileEditor>;

function ProfileAction({ editor }: { editor: Editor }) {
	const { active, selected, action, cancel, name, setName, duplicate, canSubmit, submit, save } = editor;
	const form = useRef<HTMLFormElement>(null);
	useEffect(() => {
		// The settings dialog handles Escape on document capture, before React's form handler.
		const escape = (event: KeyboardEvent) => {
			if (event.key !== 'Escape' || !(event.target instanceof Node) || !form.current?.contains(event.target)) return;
			event.preventDefault();
			event.stopPropagation();
			if (!save.isPending) cancel();
		};
		window.addEventListener('keydown', escape, true);
		return () => window.removeEventListener('keydown', escape, true);
	}, [cancel, save.isPending]);
	return (
		<form ref={form} className="flex flex-col gap-2" onSubmit={(event) => { event.preventDefault(); submit(); }}>
			<div className="flex flex-wrap items-center gap-2">
				{action === 'delete' ? (
					<span className="min-w-0 flex-1 basis-40 text-body wrap-anywhere">Delete “{selected.name}” and its settings?</span>
				) : (
					<input autoFocus aria-label="Profile name" placeholder="Profile name" className={`${FIELD} flex-1 basis-44`} maxLength={60} value={name} disabled={save.isPending} onChange={(event) => setName(event.target.value)} />
				)}
				<div className="ml-auto flex gap-2">
					<Btn size="sm" variant="ghost" autoFocus={action === 'delete'} onClick={cancel} disabled={save.isPending}>Cancel</Btn>
					<Btn size="sm" type="submit" variant={action === 'delete' ? 'danger' : 'primary'} disabled={!canSubmit}>
						{action === 'delete' ? 'Delete profile' : action === 'rename' ? 'Rename' : 'Save profile'}
					</Btn>
				</div>
			</div>
			{duplicate && <span role="alert" className="text-small text-(--bad)">A profile with that name already exists.</span>}
			{action === 'create' && <span className="text-small text-(--text-3) wrap-anywhere">Save the settings below as a new profile. “{active.name}” stays active.</span>}
		</form>
	);
}

export function ProfileControls({ editor }: { editor: Editor }) {
	const { view, active, selected, select, dirty, action, begin, save } = editor;
	const current = selected === active;
	const locked = dirty || save.isPending;
	const help = dirty ? 'Save or cancel your changes before switching profiles.' : current
		? 'Sets defaults across Anton. Tasks and projects can override them.'
		: <span className="wrap-anywhere">“{active.name}” is still active across Anton.</span>;
	return (
		<Block title="Profiles" aside={!action && <Btn size="sm" icon={Plus} disabled={save.isPending} onClick={() => begin('create')}>{dirty ? 'Save as new' : 'New profile'}</Btn>}>
			{action ? <ProfileAction editor={editor} /> : (
				<SettingRow title={current ? 'Active profile' : 'Editing profile'} help={help}>
					<Menu>
						<MenuTrigger asChild disabled={locked}>
							<PickerChip icon={Settings2} label={selected.name} height={28} aria-label={`Choose profile: ${selected.name}`} title={selected.name} />
						</MenuTrigger>
						<MenuContent align="end" className="max-h-(--radix-dropdown-menu-content-available-height) max-w-[min(320px,85vw)] overflow-y-auto">
							{view.profiles.map((p) => (
								<MenuItem key={p.id} className="shrink-0" title={p.name} checked={p === selected} hint={p === active ? 'Active' : undefined} onSelect={() => { save.reset(); select(p.id); }}>
									{p.name}
								</MenuItem>
							))}
						</MenuContent>
					</Menu>
					{!current && !dirty && <Btn size="sm" variant="primary" disabled={locked} onClick={() => save.mutate({ action: 'activate', id: selected.id })}>{save.isPending ? 'Applying…' : 'Make active'}</Btn>}
					<Menu>
						<MenuTrigger asChild disabled={locked}><IconBtn size="sm" label="Profile actions" icon={MoreHorizontal} /></MenuTrigger>
						<MenuContent align="end">
							<MenuItem icon={Pencil} onSelect={() => begin('rename')}>Rename profile</MenuItem>
							{!current && <MenuItem icon={Trash2} onSelect={() => begin('delete')}>Delete profile</MenuItem>}
						</MenuContent>
					</Menu>
				</SettingRow>
			)}
			{dirty && !action && (
				<div className="flex justify-end gap-2">
					<Btn size="sm" variant="ghost" disabled={save.isPending} onClick={editor.cancel}>Discard changes</Btn>
					<Btn size="sm" variant="primary" disabled={!editor.canSubmit} onClick={editor.submit}>Save changes</Btn>
				</div>
			)}
			{save.error && <span role="alert" className="text-small text-(--bad) wrap-anywhere">{save.error.message}</span>}
		</Block>
	);
}
