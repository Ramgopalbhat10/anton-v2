export type CustomEndpoint = {
	baseUrl: string;
	protocol: 'chat' | 'responses';
	auth: 'bearer' | 'api-key' | 'none';
	preset?: string;
	modelIds: string[];
};

export type CustomProviderInput = CustomEndpoint & { name: string; key?: string };

/** Settings shows a model ID field only when connecting fails with exactly this. */
export const NO_MODELS_LISTED = 'This endpoint does not list its models. Enter one model ID to test the connection.';

/** Embeddings, speech and image models list beside chat ones but cannot answer the connection test. */
export const unlikelyChatModel = (id: string) => /embed|whisper|tts|transcri|dall-e|image|moderation|rerank|audio|speech/i.test(id);

/** Image generation models listed by OpenAI-compatible `/models` endpoints (excluding embeddings, audio and video). */
export const isLikelyImageModel = (id: string): boolean =>
	!/(?:embed|whisper|tts|transcri|moderation|rerank|audio|speech|video|sora|veo)/i.test(id) &&
	/(?:^|[/_-])(?:gpt-image|dall-e|imagen|flux|recraft|ideogram|seedream|grok-imagine|nano-banana|stable-diffusion|sdxl|sd3|qwen-image|mai-image|image-gen)|(?:^|[/_-])image(?:$|[/_.-])/i.test(id);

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
