import { Paperclip, Plus } from '@/lib/icons';
import { type ComponentType, lazy, memo, Suspense, useRef, useState } from 'react';
import type { Attachments } from '@/components/composer/attachments';
import { IconBtn, Menu, MenuContent, MenuItem, MenuTrigger } from '@/components/kit/signal';
import type { RunOn } from '@/lib/api/sessions';

/** Where a task's commands run, chosen per task; `locked` says why it cannot change now. */
export type RunChoice = { value: RunOn; onChange: (next: RunOn) => void; locked?: string | null; note?: string | null };

export const RUN_ON_PROVIDERS: Record<string, string> = { modal: 'Modal', docker: 'Docker', local: 'a folder' };
export const RUN_ON_NOTE = "This server runs the task's commands in a folder on the machine Anton runs on, from its address. It is not isolated from that machine, so keep it for tasks you trust.";

/** The chat's own secrets: how many it has, and what opens their form. */
export type SecretsChoice = { count: number; onOpen: () => void };

type MenusComponent = ComponentType<{ attachments: Attachments; run?: RunChoice; secrets?: SecretsChoice }>;
let resolvedMenus: MenusComponent | null = null;
let loadedMenus: Promise<{ default: MenusComponent }> | null = null;
function loadComposerPlusMenus() {
	loadedMenus ??= import('@/components/composer/composer-plus-menus').then((module) => {
		resolvedMenus = module.ComposerPlusMenus;
		return { default: module.ComposerPlusMenus };
	});
	return loadedMenus;
}
const LazyComposerPlusMenus = lazy(loadComposerPlusMenus);

export function preloadComposerPlusMenus() {
	return loadComposerPlusMenus();
}

/** A connector's switch is one state for every task; its tools load only when a task uses them, so flipping one never changes the cached prompt. */
export const ComposerPlus = memo(function ComposerPlus({ attachments, label = 'Attach files', side = 'top', run, secrets }: { attachments: Attachments; label?: string; side?: 'top' | 'bottom'; run?: RunChoice; secrets?: SecretsChoice }) {
	const picker = useRef<HTMLInputElement>(null);
	const toSecrets = useRef(false);
	const [menuOpen, setMenuOpen] = useState(false);
	const Menus = resolvedMenus ?? LazyComposerPlusMenus;
	return (
		<>
			<input
				ref={picker}
				type="file"
				multiple
				hidden
				onChange={(event) => {
					void attachments.attach([...(event.target.files ?? [])]);
					event.target.value = '';
				}}
			/>
			<Menu
				open={menuOpen}
				onOpenChange={(next) => {
					if (next) void loadComposerPlusMenus();
					setMenuOpen(next);
				}}
			>
				<MenuTrigger asChild>
					<IconBtn
						icon={Plus}
						size="sm"
						label={secrets ? 'Add files, secrets and connectors' : 'Add files and connectors'}
						onMouseEnter={() => void loadComposerPlusMenus()}
						onFocus={() => void loadComposerPlusMenus()}
						onPointerDown={() => void loadComposerPlusMenus()}
					/>
				</MenuTrigger>
				<MenuContent
					align="start"
					side={side}
					className="min-w-[220px]"
					// The form opens once the menu is gone, or the menu would take the focus back from it.
					onCloseAutoFocus={(event) => {
						if (!toSecrets.current) return;
						toSecrets.current = false;
						event.preventDefault();
						secrets?.onOpen();
					}}
				>
					<MenuItem icon={Paperclip} disabled={attachments.full} onSelect={() => picker.current?.click()}>
						{label}
					</MenuItem>
					{menuOpen ? (
						<Suspense fallback={null}>
							<Menus
								attachments={attachments}
								run={run}
								secrets={
									secrets && {
										count: secrets.count,
										onOpen: () => {
											toSecrets.current = true;
										},
									}
								}
							/>
						</Suspense>
					) : null}
				</MenuContent>
			</Menu>
		</>
	);
});
