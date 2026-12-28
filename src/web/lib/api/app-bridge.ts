import { post, request } from './http';

/** Kept out of `lib/api.ts` so the Home entry bundle never downloads bridge RPC helpers. */
export const appBridgeApi = {
	registerAppBridge: (payload: {
		clientId: string;
		chatSessionId: string;
		slug: string;
		appSessionId: string;
		appPath: string;
		title: string;
		tools: Array<{
			name: string;
			title?: string;
			description: string;
			inputSchema?: Record<string, unknown> | null;
			outputSchema?: Record<string, unknown> | null;
			annotations?: {
				readOnlyHint?: boolean;
				consequentialHint?: boolean;
				untrustedContentHint?: boolean;
				debugging?: boolean;
			} | null;
		}>;
	}) => post<{ ok: true }>('/api/apps/bridge/register', payload),
	unregisterAppBridge: async (clientId: string) =>
		void (await request('/api/apps/bridge/unregister', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ clientId }),
			keepalive: true,
		})),
	submitAppBridgeResult: (payload: {
		clientId: string;
		callId: string;
		result?: unknown;
		isError?: boolean;
		error?: string;
	}) => post<{ ok: true }>('/api/apps/bridge/result', payload),
	decideAppBridgeApproval: (payload: {
		clientId: string;
		approvalId: string;
		approved: boolean;
		result?: unknown;
		isError?: boolean;
		error?: string;
	}) => post<{ ok: true }>('/api/apps/bridge/approve', payload),
};
