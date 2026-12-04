import { type QueryClient, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bell } from '@/lib/icons';
import { memo, useEffect } from 'react';
import { IconBtn } from '@/components/kit/signal';
import { api, SAFETY_NET_MS } from '@/lib/api';
import type { NotificationCategory, NotificationsView } from '@/lib/api/notify';
import { cn } from '@/lib/utils';

export function optimisticReadNotifications(
	queryClient: QueryClient,
	which: { all?: boolean; ids?: string[]; sessionId?: string },
): NotificationsView | undefined {
	void queryClient.cancelQueries({ queryKey: ['notifications'] });
	const prev = queryClient.getQueryData<NotificationsView>(['notifications']);
	if (!prev) return prev;
	const ids = which.ids ? new Set(which.ids) : null;
	const matches = (item: NotificationsView['notifications'][number]) =>
		Boolean(which.all || (ids && ids.has(item.id)) || (which.sessionId && item.sessionId === which.sessionId));
	const unread = { ...prev.unread };
	let changed = false;
	const notifications = prev.notifications.map((item) => {
		if (item.read || !matches(item)) return item;
		changed = true;
		unread[item.category] = Math.max(0, (unread[item.category] ?? 0) - 1);
		return { ...item, read: true };
	});
	if (changed) queryClient.setQueryData<NotificationsView>(['notifications'], { ...prev, notifications, unread });
	return prev;
}

export const CATEGORIES: Array<{ id: NotificationCategory; label: string }> = [
	{ id: 'needs-you', label: 'Needs you' },
	{ id: 'failures', label: 'Failures' },
	{ id: 'done', label: 'Done' },
	{ id: 'replies', label: 'Replies' },
	{ id: 'sandboxes', label: 'Sandboxes' },
];

/** Sandboxes starting and stopping are for looking up, not for calling you over: the bell's count leaves them out. */
const QUIET: NotificationCategory[] = ['sandboxes'];

export function useNotifications() {
	return useQuery({ queryKey: ['notifications'], queryFn: api.notifications, refetchInterval: SAFETY_NET_MS });
}

export const loudUnread = (unread: NotificationsView['unread'] | undefined) =>
	unread ? CATEGORIES.filter((category) => !QUIET.includes(category.id)).reduce((sum, category) => sum + (unread[category.id] ?? 0), 0) : 0;

export function NotificationsBell({ onOpen, size = 'xs', className }: { onOpen: () => void; size?: 'xs' | 'sm'; className?: string }) {
	const { data } = useNotifications();
	const count = loudUnread(data?.unread);
	// An answer from an older server may carry no counts; the bell then shows none rather than taking the page down.
	const tone = data?.unread?.failures ? 'bg-(--bad)' : data?.unread?.['needs-you'] ? 'bg-(--warn)' : 'bg-(--accent)';
	return (
		<span className={cn('relative inline-flex shrink-0', className)}>
			<IconBtn icon={Bell} size={size} label={count ? `Notifications, ${count} unread` : 'Notifications'} onClick={onOpen} />
			{count ? (
				<span
					aria-hidden
					className={cn(
						'pointer-events-none absolute -top-1 -right-1 flex h-[14px] min-w-[14px] items-center justify-center rounded-full px-[3px] text-nano leading-none font-semibold text-(--bg-app) tabular-nums shadow-[0_0_0_2px_var(--bg-panel)]',
						tone,
					)}
				>
					{count > 99 ? '99+' : count}
				</span>
			) : null}
		</span>
	);
}

/** A component of its own, so the list changing never re-renders the task. Memoized: the task page draws on every chunk of a reply. */
export const ReadNotificationsOf = memo(function ReadNotificationsOf({ sessionId }: { sessionId: string }): null {
	const queryClient = useQueryClient();
	const { data } = useNotifications();
	const unread = data?.notifications.some((notification) => notification.sessionId === sessionId && !notification.read) ?? false;
	useEffect(() => {
		if (!unread || document.hidden) return;
		const prev = optimisticReadNotifications(queryClient, { sessionId });
		void api
			.readNotifications({ sessionId })
			.then((view) => queryClient.setQueryData(['notifications'], view))
			.catch(() => {
				if (prev !== undefined) queryClient.setQueryData(['notifications'], prev);
			});
	}, [unread, sessionId, queryClient]);
	// A row that came while the tab was in the background is read once you come back to it.
	useEffect(() => {
		if (!unread) return;
		const onVisible = () => {
			if (document.hidden) return;
			const prev = optimisticReadNotifications(queryClient, { sessionId });
			void api
				.readNotifications({ sessionId })
				.then((view) => queryClient.setQueryData(['notifications'], view))
				.catch(() => {
					if (prev !== undefined) queryClient.setQueryData(['notifications'], prev);
				});
		};
		document.addEventListener('visibilitychange', onVisible);
		return () => document.removeEventListener('visibilitychange', onVisible);
	}, [unread, sessionId, queryClient]);
	return null;
});
