import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

/*
 * Files and walkthrough chapters you marked as read in a pull request, kept in this browser. Each mark holds a hash of
 * what you read, so a file that changed since shows as changed rather than read.
 */

export type ViewedState = 'unseen' | 'viewed' | 'changed';

const PREFIX = 'anton.viewed.';

export function contentHash(text: string): string {
	let hash = 5381;
	for (let index = 0; index < text.length; index++) hash = (hash * 33 + text.charCodeAt(index)) | 0;
	return `${(hash >>> 0).toString(36)}.${text.length.toString(36)}`;
}

function read(key: string): Record<string, string> {
	try {
		return JSON.parse(localStorage.getItem(PREFIX + key) ?? '{}') as Record<string, string>;
	} catch {
		return {};
	}
}

function write(key: string, marks: Record<string, string>) {
	try {
		if (Object.keys(marks).length) localStorage.setItem(PREFIX + key, JSON.stringify(marks));
		else localStorage.removeItem(PREFIX + key);
	} catch {
		// A private window or full storage: the marks last as long as the page.
	}
}

export function useViewed(key: string) {
	const [marks, setMarks] = useState(() => read(key));
	const marksRef = useRef(marks);
	useLayoutEffect(() => {
		marksRef.current = marks;
	}, [marks]);
	useEffect(() => {
		const loaded = read(key);
		marksRef.current = loaded;
		setMarks(loaded);
	}, [key]);
	const set = useCallback(
		(id: string, content: string, on: boolean) => {
			const next = { ...marksRef.current };
			if (on) next[id] = contentHash(content);
			else delete next[id];
			marksRef.current = next;
			setMarks(next);
			write(key, next);
		},
		[key],
	);
	const state = useCallback((id: string, content: string): ViewedState => (marks[id] === undefined ? 'unseen' : marks[id] === contentHash(content) ? 'viewed' : 'changed'), [marks]);
	return { state, set };
}

export type Viewed = ReturnType<typeof useViewed>;
