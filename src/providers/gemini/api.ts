export type GeminiListedModel = {
	name?: string;
	version?: string;
	displayName?: string;
	description?: string;
	inputTokenLimit?: number;
	outputTokenLimit?: number;
	supportedGenerationMethods?: string[];
	thinking?: boolean;
};

type Page = { models?: GeminiListedModel[]; nextPageToken?: string };

const TIMEOUT_MS = 15_000;

export async function geminiModelsPage(apiUrl: string, key: string, pageToken?: string): Promise<Page> {
	const url = new URL(`${apiUrl.replace(/\/$/, '')}/models`);
	url.searchParams.set('pageSize', '100');
	if (pageToken) url.searchParams.set('pageToken', pageToken);
	const response = await fetch(url, { headers: { 'x-goog-api-key': key }, signal: AbortSignal.timeout(TIMEOUT_MS) });
	if (!response.ok) throw new Error(`Gemini API /models answered ${response.status}`);
	return (await response.json()) as Page;
}

/** The list is small (about one page); bound pagination anyway so a bad answer cannot loop forever. */
export async function listGeminiModels(apiUrl: string, key: string): Promise<GeminiListedModel[]> {
	const models: GeminiListedModel[] = [];
	let pageToken: string | undefined;
	for (let page = 0; page < 10; page++) {
		const answer = await geminiModelsPage(apiUrl, key, pageToken);
		models.push(...(answer.models ?? []));
		if (!answer.nextPageToken) return models;
		pageToken = answer.nextPageToken;
	}
	return models;
}
