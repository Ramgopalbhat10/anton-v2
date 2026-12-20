export type CustomEndpoint = {
	baseUrl: string;
	protocol: 'chat' | 'responses';
	auth: 'bearer' | 'api-key' | 'none';
	preset?: string;
	modelIds: string[];
};

export type CustomProviderInput = CustomEndpoint & { name: string; key?: string };

export type ProviderPreset = {
	id: string;
	name: string;
	doc?: string;
	baseUrl?: string;
	compatible: boolean;
	models: Array<{
		id: string;
		name: string;
		contextLength?: number;
		maxOutput?: number;
		vision: boolean;
		price?: { input: number; output: number; cacheRead: number; cacheWrite: number };
	}>;
};

export const validCustomModelId = (id: string) => id.length > 0 && id.length <= 148 && !/[\s#\x00-\x1f\x7f]/.test(id);
