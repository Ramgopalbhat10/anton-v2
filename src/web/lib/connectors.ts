import type { QueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import type { ComposioAccount, ConnectorAccount, ConnectorMailbox, ConnectorsView, McpServer } from '@/lib/api/connectors';

/** One on/off state per connector for every task; the agent loads a connector's tools only when it uses them, so a toggle never changes the cached prompt. */

export type ConnectorState = 'on' | 'off' | 'needs-sign-in';

export type ConnectorItem =
	| { key: string; kind: 'mailbox'; name: string; state: ConnectorState; mailbox: ConnectorMailbox; account: ConnectorAccount }
	| { key: string; kind: 'mcp'; name: string; state: ConnectorState; server: McpServer }
	| { key: string; kind: 'composio'; name: string; state: ConnectorState; account: ComposioAccount };

export const connectorKey = { mailbox: (id: string) => `mail:${id}`, mcp: (name: string) => `mcp:${name}`, composio: (toolkit: string) => `composio:${toolkit}` };

export function connectorItems(view: ConnectorsView | undefined): ConnectorItem[] {
	if (!view) return [];
	const mailboxes = view.mailboxes.flatMap((mailbox): ConnectorItem[] => {
		const account = view.accounts.find((item) => item.id === mailbox.account);
		if (!account?.connectedAt) return [];
		const state: ConnectorState = !mailbox.options.enabled ? 'off' : account.problem ? 'needs-sign-in' : 'on';
		return [{ key: connectorKey.mailbox(mailbox.id), kind: 'mailbox', name: mailbox.name, state, mailbox, account }];
	});
	const servers = view.mcpServers.map((server): ConnectorItem => {
		const hasAuthHeader = (server.headerNames ?? []).some((name) => name.toLowerCase() === 'authorization');
		return {
			key: connectorKey.mcp(server.name),
			kind: 'mcp',
			name: server.name,
			state: !server.enabled ? 'off' : !hasAuthHeader && server.signIn.state === 'needed' ? 'needs-sign-in' : 'on',
			server,
		};
	});
	const composio = view.composio.accounts.map((account): ConnectorItem => {
		const state: ConnectorState = !account.enabled ? 'off' : !view.composio.configured || account.status !== 'active' ? 'needs-sign-in' : 'on';
		return { key: connectorKey.composio(account.toolkit), kind: 'composio', name: account.name, state, account };
	});
	return [...mailboxes, ...servers, ...composio];
}

const connectorSeq = new Map<string, number>();

/** Turns a connector on or off for every task, shown at once and replaced by the server's answer. */
export async function setConnectorOn(queryClient: QueryClient, item: ConnectorItem, on: boolean): Promise<void> {
	const seq = (connectorSeq.get(item.key) ?? 0) + 1;
	connectorSeq.set(item.key, seq);
	void queryClient.cancelQueries({ queryKey: ['connectors'] });
	const patch = (view: ConnectorsView, enabled: boolean): ConnectorsView =>
		item.kind === 'mailbox'
			? { ...view, mailboxes: view.mailboxes.map((mailbox) => (mailbox.id === item.mailbox.id ? { ...mailbox, options: { ...mailbox.options, enabled } } : mailbox)) }
			: item.kind === 'composio'
				? { ...view, composio: { ...view.composio, accounts: view.composio.accounts.map((account) => (account.toolkit === item.account.toolkit ? { ...account, enabled } : account)) } }
				: { ...view, mcpServers: view.mcpServers.map((server) => (server.name === item.server.name ? { ...server, enabled } : server)) };
	queryClient.setQueryData<ConnectorsView>(['connectors'], (current) => (current ? patch(current, on) : current));
	try {
		if (item.kind === 'mailbox') {
			const next = await api.setMailboxOptions(item.mailbox.id, { ...item.mailbox.options, enabled: on });
			if (connectorSeq.get(item.key) !== seq) return;
			queryClient.setQueryData<ConnectorsView>(['connectors'], (current) => (current ? { ...current, ...next } : current));
		} else if (item.kind === 'composio') {
			const composio = await api.setComposioEnabled(item.account.toolkit, on);
			if (connectorSeq.get(item.key) !== seq) return;
			queryClient.setQueryData<ConnectorsView>(['connectors'], (current) => (current ? { ...current, composio } : current));
		} else {
			const next = await api.setMcpServerEnabled(item.server.name, on);
			if (connectorSeq.get(item.key) !== seq) return;
			queryClient.setQueryData<ConnectorsView>(['connectors'], (current) => (current ? { ...current, ...next } : current));
		}
	} catch (error) {
		if (connectorSeq.get(item.key) === seq) {
			queryClient.setQueryData<ConnectorsView>(['connectors'], (current) => (current ? patch(current, !on) : current));
		}
		throw error;
	}
}
