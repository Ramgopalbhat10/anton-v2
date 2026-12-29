import { json, post } from './http';
import type { GoldenCase, SkillEvalView } from './plugins';

// Only the lazy Skills editor needs replay controls. Home loads the skill list through pluginsApi.
export const api = {
	skillEvals: (name: string) => json<SkillEvalView>(`/api/insights/skills/${encodeURIComponent(name)}/evals`),
	startSkillEval: (name: string, size: number) => post<{ id: string }>(`/api/insights/skills/${encodeURIComponent(name)}/evals`, { size }),
	stopSkillEval: (id: string) => post<{ ok: true }>(`/api/skill-evals/${id}/stop`, {}),
	judgeEvalRun: (id: string, pick: 'A' | 'B' | 'tie') => post<{ ok: true }>(`/api/skill-evals/runs/${id}/judge`, { pick }),
	draftSkillFix: (id: string) => post<{ draft: string }>(`/api/skill-evals/${id}/draft-fix`, {}),
	addGoldenCase: (name: string, input: { projectId: string; prompt: string; expectation: string }) =>
		post<GoldenCase>(`/api/insights/skills/${encodeURIComponent(name)}/golden`, input),
	removeGoldenCase: (name: string, id: string) => json<{ ok: true }>(`/api/insights/skills/${encodeURIComponent(name)}/golden/${id}`, { method: 'DELETE' }),
};
