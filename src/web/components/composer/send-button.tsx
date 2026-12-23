import { ArrowUp, ChevronDown, ListPlus, Zap } from '@/lib/icons';
import { Btn, Icon, IconBtn, Kbd, Menu, MenuContent, MenuTrigger } from '@/components/kit/signal';
import { DropdownMenu } from 'radix-ui';
import type { ReactNode } from 'react';
import type { IconComponent } from '@/lib/icons';

function Choice({ icon, title, body, keys, onSelect }: { icon: IconComponent; title: string; body: string; keys: ReactNode; onSelect: () => void }) {
	return (
		<DropdownMenu.Item onSelect={onSelect} className="flex cursor-default items-start gap-2.5 rounded-inner px-2 py-1.5 outline-none data-[highlighted]:bg-(--bg-active)">
			<Icon icon={icon} size={14} className="mt-[3px] text-(--text-3)" />
			<span className="flex min-w-0 flex-1 flex-col">
				<span className="text-body text-(--text)">{title}</span>
				<span className="text-small text-(--text-3)">{body}</span>
			</span>
			<span className="mt-0.5 shrink-0">{keys}</span>
		</DropdownMenu.Item>
	);
}

/** Send, and while Anton works a chevron joined to it: Send queues the message, and the menu can send it into the reply in progress instead. */
export function SendButton({ busy, ready, onSendNow, onQueue, onClosed }: { busy: boolean; ready: boolean; onSendNow: () => void; onQueue: () => void; onClosed: () => void }) {
	if (!busy) return <IconBtn type="submit" icon={ArrowUp} variant="inverse" label="Send message" disabled={!ready} />;
	return (
		<div role="group" aria-label="Send" className="sg-btn-group shrink-0">
			<IconBtn type="submit" icon={ArrowUp} variant="inverse" label="Queue message" title="Send when this reply ends" disabled={!ready} />
			<Menu>
				<MenuTrigger asChild>
					<Btn variant="inverse" aria-label="More ways to send" title="More ways to send" disabled={!ready} className="w-6 px-0!">
						<Icon icon={ChevronDown} size={12} />
					</Btn>
				</MenuTrigger>
				<MenuContent
					side="top"
					align="end"
					sideOffset={8}
					collisionPadding={12}
					className="w-[260px]"
					onCloseAutoFocus={(event) => {
						event.preventDefault();
						onClosed();
					}}
				>
					<Choice icon={ListPlus} title="Queue" body="Sent when this reply ends" keys={<Kbd keys="enter" size="sm" />} onSelect={onQueue} />
					<Choice icon={Zap} title="Send now" body="Joins what Anton is doing" keys={<Kbd keys="mod+enter" size="sm" />} onSelect={onSendNow} />
				</MenuContent>
			</Menu>
		</div>
	);
}
