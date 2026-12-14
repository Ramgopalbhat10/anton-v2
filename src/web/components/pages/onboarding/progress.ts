import { useState } from 'react';

export const goals = ['build', 'design', 'plan'] as const;
export type Goal = (typeof goals)[number];
export const steps = ['goal', 'model', 'connectors', 'skills', 'review'] as const;
export type Step = (typeof steps)[number];
export type Progress = { step: Step; goal: Goal | null };
const key = 'anton.onboarding';

// Connector OAuth can replace the page. Resume only this tab's step and goal, never credentials or drafts.
function resume(): Progress | 'done' | null {
	try {
		if (localStorage.getItem(key) === 'done') return 'done';
		const saved = JSON.parse(sessionStorage.getItem(key) ?? 'null');
		if (steps.includes(saved?.step) && (saved.goal === null || goals.includes(saved.goal))) return { step: saved.step, goal: saved.goal };
	} catch {}
	return null;
}

export function useOnboarding() {
	const [progress, setProgress] = useState(resume);
	function update(next: Progress | 'done') {
		setProgress(next);
		try {
			if (next === 'done') {
				sessionStorage.removeItem(key);
				localStorage.setItem(key, 'done');
			} else {
				localStorage.removeItem(key);
				sessionStorage.setItem(key, JSON.stringify(next));
			}
		} catch {}
	}
	return { progress, update };
}
